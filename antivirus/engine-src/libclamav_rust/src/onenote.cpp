/*
 *  OneNote document parser, to extract the files embedded in it.
 *
 *  Copyright (C) 2023-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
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
 * How a OneNote file keeps an attached file:
 *
 * A revision store (.one) file holds objects. A file data store object starts
 * with the GUID below, then a u64 length, a u32 that we do not use, a u64 that
 * we do not use, and the bytes of the attached file. The GUID is unique enough
 * that we can find each object by looking for its bytes.
 *
 * The parser crate that the Rust version used also reads the page structure to
 * get the name of each attachment. We do not have that crate here, so every
 * attachment comes back without a name, which is the same result the Rust code
 * gave for older OneNote 2010 files.
 */

#include <cstring>
#include <utility>

#include "archives.h"
#include "internal.h"

namespace {

/* Identifies a OneNote file. */
const uint8_t ONE_MAGIC[16] = {0xe4, 0x52, 0x5c, 0x7b, 0x8c, 0xd8, 0xa7, 0x4d,
                               0xae, 0xb1, 0x53, 0x78, 0xd0, 0x29, 0x96, 0xd3};

/* Identifies the start of a file data store object. */
const uint8_t FILE_DATA_STORE_OBJECT[16] = {0xe7, 0x16, 0xe3, 0xbd, 0x65, 0x26, 0x11, 0x45,
                                            0xa4, 0xc4, 0x8d, 0x4d, 0x0b, 0x7a, 0x9e, 0xac};

/* guid_header[16] + cb_length[8] + unused[4] + reserved[8] */
const size_t FILE_DATA_HEADER_SIZE = 36;

/* Find the first place where needle starts inside data[from..]. */
size_t find_bytes(const uint8_t *data, size_t size, const uint8_t *needle, size_t needle_size, size_t from)
{
    if (needle_size == 0 || needle_size > size) {
        return std::string::npos;
    }
    for (size_t i = from; i + needle_size <= size; i++) {
        if (memcmp(data + i, needle, needle_size) == 0) {
            return i;
        }
    }
    return std::string::npos;
}

uint32_t read_u32(const uint8_t *p)
{
    return static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
}

} // namespace

namespace lg {

bool onenote_extract(const uint8_t *data, size_t size, const std::string &source_name,
                     std::vector<ArchiveEntry> &out, std::string &error)
{
    (void)source_name;

    try {
        if (data == nullptr || size < sizeof(ONE_MAGIC)) {
            error = "OneNote file is too small";
            return false;
        }

        if (memcmp(data, ONE_MAGIC, sizeof(ONE_MAGIC)) != 0) {
            error = "Not a OneNote file";
            return false;
        }

        size_t at = 0;
        while (at < size) {
            size_t start = find_bytes(data, size, FILE_DATA_STORE_OBJECT, sizeof(FILE_DATA_STORE_OBJECT), at);
            if (start == std::string::npos) {
                break;
            }

            /* The length field sits at the end of the GUID. */
            if (!(start + FILE_DATA_HEADER_SIZE <= size) || !(start + 20 <= size)) {
                break;
            }

            const uint64_t data_length = read_u32(data + start + 16);
            const size_t payload_start = start + FILE_DATA_HEADER_SIZE;
            if (data_length > size || payload_start + static_cast<size_t>(data_length) > size) {
                break;
            }

            if (data_length > 0) {
                ArchiveEntry entry;
                /* The name is not known without the page structure. */
                entry.name.clear();
                entry.data.assign(data + payload_start, data + payload_start + static_cast<size_t>(data_length));
                entry.compressed_size = data_length;
                entry.uncompressed_size = data_length;
                out.push_back(std::move(entry));
            }

            at = payload_start + static_cast<size_t>(data_length);
        }

        return true;
    } catch (const std::exception &e) {
        error = std::string("OneNote parser failed: ") + e.what();
        return false;
    } catch (...) {
        error = "OneNote parser failed";
        return false;
    }
}

} // namespace lg
