/*
 *  ALZ (AlZip) archive extraction.
 *
 *  Copyright (C) 2024-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston,
 *  MA 02110-1301, USA.
 */

/*
 * An ALZ file holds a file header, then a run of entries. Each entry starts
 * with a 4-byte signature:
 *
 *   0x015a4c42  local file header, a file or folder inside the archive
 *   0x015a4c43  central directory header, which we skip
 *   0x025a4c43  end of the archive
 *
 * The compression method of a local file header is 0 for stored data, 1 for
 * bzip2 and 2 for raw deflate. Other methods and encrypted entries are left
 * out, the same way the Rust version left them out.
 */

#include <bzlib.h>
#include <zlib.h>

#include <cstring>
#include <limits>
#include <utility>

#include "archives.h"
#include "internal.h"

namespace {

const uint32_t ALZ_FILE_HEADER = 0x015a4c41;
const uint32_t ALZ_LOCAL_FILE_HEADER = 0x015a4c42;
const uint32_t ALZ_CENTRAL_DIRECTORY_HEADER = 0x015a4c43;
const uint32_t ALZ_END_OF_CENTRAL_DIRECTORY_HEADER = 0x025a4c43;

const uint8_t ALZ_COMP_NOCOMP = 0;
const uint8_t ALZ_COMP_BZIP2 = 1;
const uint8_t ALZ_COMP_DEFLATE = 2;

const uint32_t ALZ_ENCR_HEADER_LEN = 12;

/* The caller applies the engine's scan limits after we return, so this is only
 * a guard against a very large archive taking all the memory. */
const uint64_t MAX_TOTAL_EXTRACTED = 512ull * 1024ull * 1024ull;

/* Read little-endian numbers, and stop at the end of the buffer. */
class Reader {
public:
    Reader(const uint8_t *data, size_t size) : data_(data), size_(size) {}

    size_t position() const { return position_; }
    size_t size() const { return size_; }

    bool seek(size_t position)
    {
        if (position > size_) {
            return false;
        }
        position_ = position;
        return true;
    }

    bool has(size_t offset, size_t length) const
    {
        return offset <= size_ && length <= size_ - offset;
    }

    const uint8_t *at(size_t offset) const { return data_ + offset; }

    bool u8(uint8_t &value)
    {
        if (!has(position_, 1)) {
            return false;
        }
        value = data_[position_];
        position_ += 1;
        return true;
    }

    bool u16(uint16_t &value)
    {
        if (!has(position_, 2)) {
            return false;
        }
        value = static_cast<uint16_t>(data_[position_]) |
                static_cast<uint16_t>(static_cast<uint16_t>(data_[position_ + 1]) << 8);
        position_ += 2;
        return true;
    }

    bool u32(uint32_t &value)
    {
        if (!has(position_, 4)) {
            return false;
        }
        value = static_cast<uint32_t>(data_[position_]) |
                (static_cast<uint32_t>(data_[position_ + 1]) << 8) |
                (static_cast<uint32_t>(data_[position_ + 2]) << 16) |
                (static_cast<uint32_t>(data_[position_ + 3]) << 24);
        position_ += 4;
        return true;
    }

    bool u64(uint64_t &value)
    {
        uint32_t low = 0;
        uint32_t high = 0;
        if (!u32(low) || !u32(high)) {
            return false;
        }
        value = static_cast<uint64_t>(low) | (static_cast<uint64_t>(high) << 32);
        return true;
    }

private:
    const uint8_t *data_;
    size_t size_;
    size_t position_ = 0;
};

struct LocalHeader {
    uint16_t name_length = 0;
    uint8_t attribute = 0;
    uint32_t time_date = 0;
    uint8_t descriptor = 0;

    uint8_t compression = 0;
    uint32_t crc = 0;
    uint64_t compressed_size = 0;
    uint64_t uncompressed_size = 0;

    std::string name;
    size_t data_start = 0;
    bool bounds_ok = false;

    bool is_encrypted() const { return (descriptor & 0x1) != 0; }
    bool is_data_descriptor() const { return (descriptor & 0x8) != 0; }
    bool is_directory() const { return (attribute & 0x10) != 0; }

    bool compression_supported() const
    {
        return compression == ALZ_COMP_NOCOMP || compression == ALZ_COMP_BZIP2 ||
               compression == ALZ_COMP_DEFLATE;
    }
};

/* Read one local file header. The signature is already read. */
bool parse_local_header(Reader &reader, LocalHeader &header, std::string &error)
{
    /* Not named 'small': the Windows headers use that name for 'char'. */
    uint8_t flag = 0;

    if (!reader.u16(header.name_length) || !reader.u8(header.attribute) ||
        !reader.u32(header.time_date) || !reader.u8(header.descriptor) || !reader.u8(flag)) {
        error = "ALZ: cannot read the file header";
        return false;
    }

    if (header.name_length == 0) {
        error = "ALZ: the file name length is zero";
        return false;
    }

    const uint8_t size_bytes = static_cast<uint8_t>(header.descriptor / 0x10);
    if (size_bytes > 0) {
        if (!reader.u8(header.compression) || !reader.u8(flag) || !reader.u32(header.crc)) {
            error = "ALZ: cannot read the compression fields";
            return false;
        }

        switch (size_bytes) {
            case 1: {
                uint8_t compression_size = 0;
                uint8_t plain_size = 0;
                if (!reader.u8(compression_size) || !reader.u8(plain_size)) {
                    error = "ALZ: cannot read the sizes";
                    return false;
                }
                header.compressed_size = compression_size;
                header.uncompressed_size = plain_size;
                break;
            }
            case 2: {
                uint16_t compression_size = 0;
                uint16_t plain_size = 0;
                if (!reader.u16(compression_size) || !reader.u16(plain_size)) {
                    error = "ALZ: cannot read the sizes";
                    return false;
                }
                header.compressed_size = compression_size;
                header.uncompressed_size = plain_size;
                break;
            }
            case 4: {
                uint32_t compression_size = 0;
                uint32_t plain_size = 0;
                if (!reader.u32(compression_size) || !reader.u32(plain_size)) {
                    error = "ALZ: cannot read the sizes";
                    return false;
                }
                header.compressed_size = compression_size;
                header.uncompressed_size = plain_size;
                break;
            }
            case 8: {
                if (!reader.u64(header.compressed_size) || !reader.u64(header.uncompressed_size)) {
                    error = "ALZ: cannot read the sizes";
                    return false;
                }
                break;
            }
            default:
                error = "ALZ: unsupported size field";
                return false;
        }
    }

    const size_t name_start = reader.position();
    if (!reader.has(name_start, header.name_length)) {
        error = "ALZ: the file name is outside the archive";
        return false;
    }

    header.name.assign(reinterpret_cast<const char *>(reader.at(name_start)), header.name_length);
    if (!reader.seek(name_start + header.name_length)) {
        error = "ALZ: the file name is outside the archive";
        return false;
    }

    if (header.is_encrypted()) {
        /* The 12 bytes of the encryption header come before the data. */
        if (!reader.has(reader.position(), ALZ_ENCR_HEADER_LEN) ||
            !reader.seek(reader.position() + ALZ_ENCR_HEADER_LEN)) {
            error = "ALZ: cannot read the encryption header";
            return false;
        }
    }

    header.data_start = reader.position();
    header.bounds_ok = header.compressed_size <= reader.size() - header.data_start;

    if (header.bounds_ok) {
        reader.seek(header.data_start + static_cast<size_t>(header.compressed_size));
    }

    return true;
}

/* Stored data: copy the bytes. */
bool extract_stored(const uint8_t *data, const LocalHeader &header, uint64_t room, std::vector<uint8_t> &out)
{
    if (!header.bounds_ok) {
        return false;
    }

    uint64_t take = header.compressed_size;
    if (take > room) {
        take = room;
    }

    out.assign(data + header.data_start, data + header.data_start + static_cast<size_t>(take));
    return true;
}

/* Raw deflate data, as zlib expects it for an archive entry. */
bool extract_deflate(const uint8_t *data, const LocalHeader &header, uint64_t room, std::vector<uint8_t> &out)
{
    if (!header.bounds_ok) {
        return false;
    }

    /* The brackets keep the Windows 'max' macro out of the way. */
    if (header.compressed_size > (std::numeric_limits<uInt>::max)()) {
        return false;
    }

    z_stream stream;
    memset(&stream, 0, sizeof(stream));
    if (inflateInit2(&stream, -15) != Z_OK) {
        return false;
    }

    stream.next_in = const_cast<Bytef *>(data + header.data_start);
    stream.avail_in = static_cast<uInt>(header.compressed_size);

    std::vector<uint8_t> buffer(65536);
    bool failed = false;

    for (;;) {
        stream.next_out = buffer.data();
        stream.avail_out = static_cast<uInt>(buffer.size());

        int result = inflate(&stream, Z_NO_FLUSH);
        size_t made = buffer.size() - stream.avail_out;

        if (made > 0) {
            uint64_t remaining = out.size() < room ? room - out.size() : 0;
            size_t take = made < remaining ? made : static_cast<size_t>(remaining);
            out.insert(out.end(), buffer.data(), buffer.data() + take);
            if (take < made) {
                break;
            }
        }

        if (result == Z_STREAM_END) {
            break;
        }
        if (result != Z_OK) {
            failed = true;
            break;
        }
        if (stream.avail_in == 0 && made == 0) {
            failed = true;
            break;
        }
    }

    inflateEnd(&stream);

    /* The Rust code kept the bytes it had when the stream broke. */
    return !failed || !out.empty();
}

/* bzip2 data. */
bool extract_bzip2(const uint8_t *data, const LocalHeader &header, uint64_t room, std::vector<uint8_t> &out)
{
    if (!header.bounds_ok) {
        return false;
    }

    if (header.compressed_size > (std::numeric_limits<unsigned int>::max)()) {
        return false;
    }

    bz_stream stream;
    memset(&stream, 0, sizeof(stream));
    if (BZ2_bzDecompressInit(&stream, 0, 0) != BZ_OK) {
        return false;
    }

    stream.next_in = const_cast<char *>(reinterpret_cast<const char *>(data + header.data_start));
    stream.avail_in = static_cast<unsigned int>(header.compressed_size);

    std::vector<char> buffer(65536);
    bool failed = false;

    for (;;) {
        stream.next_out = buffer.data();
        stream.avail_out = static_cast<unsigned int>(buffer.size());

        int result = BZ2_bzDecompress(&stream);
        size_t made = buffer.size() - stream.avail_out;

        if (made > 0) {
            uint64_t remaining = out.size() < room ? room - out.size() : 0;
            size_t take = made < remaining ? made : static_cast<size_t>(remaining);
            out.insert(out.end(), reinterpret_cast<uint8_t *>(buffer.data()),
                       reinterpret_cast<uint8_t *>(buffer.data()) + take);
            if (take < made) {
                break;
            }
        }

        if (result == BZ_STREAM_END) {
            break;
        }
        if (result != BZ_OK) {
            failed = true;
            break;
        }
        if (stream.avail_in == 0 && made == 0) {
            failed = true;
            break;
        }
    }

    BZ2_bzDecompressEnd(&stream);
    return !failed || !out.empty();
}

} // namespace

namespace lg {

bool alz_extract(const uint8_t *data, size_t size, std::vector<ArchiveEntry> &out, std::string &error)
{
    try {
        if (data == nullptr || size < 8) {
            error = "ALZ file is too small";
            return false;
        }

        Reader reader(data, size);

        uint32_t signature = 0;
        if (!reader.u32(signature) || signature != ALZ_FILE_HEADER) {
            error = "ALZ: no ALZ file header";
            return false;
        }

        /* An unexplained u32 always follows the file header. */
        uint32_t ignored = 0;
        if (!reader.u32(ignored)) {
            error = "ALZ: cannot read the file header";
            return false;
        }

        uint64_t extracted_total = 0;
        size_t entries_seen = 1;

        for (;;) {
            if (!reader.u32(signature)) {
                break;
            }

            if (signature == ALZ_END_OF_CENTRAL_DIRECTORY_HEADER) {
                break;
            }

            if (signature == ALZ_CENTRAL_DIRECTORY_HEADER) {
                /* The central directory is not needed to read the entries. */
                uint64_t skip = 0;
                if (!reader.u64(skip)) {
                    break;
                }
                continue;
            }

            if (signature != ALZ_LOCAL_FILE_HEADER) {
                /* Not an entry: the rest is not readable. The files found so
                 * far are still good, so they stay. */
                if (entries_seen == 1) {
                    error = "ALZ: unknown entry signature";
                    return false;
                }
                break;
            }

            LocalHeader header;
            std::string header_error;
            if (!parse_local_header(reader, header, header_error)) {
                if (entries_seen == 1) {
                    error = header_error;
                    return false;
                }
                break;
            }

            ArchiveEntry entry;
            entry.name = header.name;
            entry.compressed_size = header.compressed_size;
            entry.uncompressed_size = header.uncompressed_size;
            entry.crc = header.crc;
            entry.filepos = entries_seen;
            entry.is_directory = header.is_directory();
            entry.is_encrypted = header.is_encrypted();
            entries_seen += 1;

            if (entry.is_directory) {
                out.push_back(std::move(entry));
                continue;
            }

            if (!header.bounds_ok) {
                if (out.empty()) {
                    error = "ALZ: the compressed data is outside the archive";
                    return false;
                }
                break;
            }

            if (header.is_encrypted() || header.is_data_descriptor() || !header.compression_supported()) {
                /* We cannot read this entry, but the archive is still an ALZ
                 * archive, so the scan goes on. */
                entry.unsupported = true;
                out.push_back(std::move(entry));
                continue;
            }

            const uint64_t room = extracted_total < MAX_TOTAL_EXTRACTED
                                      ? MAX_TOTAL_EXTRACTED - extracted_total
                                      : 0;
            if (room == 0) {
                entry.unsupported = true;
                out.push_back(std::move(entry));
                continue;
            }

            bool ok = false;
            switch (header.compression) {
                case ALZ_COMP_NOCOMP:
                    ok = extract_stored(data, header, room, entry.data);
                    break;
                case ALZ_COMP_BZIP2:
                    ok = extract_bzip2(data, header, room, entry.data);
                    break;
                case ALZ_COMP_DEFLATE:
                    ok = extract_deflate(data, header, room, entry.data);
                    break;
                default:
                    break;
            }

            if (!ok) {
                entry.unsupported = true;
                entry.data.clear();
            }

            extracted_total += entry.data.size();
            out.push_back(std::move(entry));
        }

        return true;
    } catch (const std::exception &e) {
        error = std::string("ALZ parser failed: ") + e.what();
        return false;
    } catch (...) {
        error = "ALZ parser failed";
        return false;
    }
}

} // namespace lg
