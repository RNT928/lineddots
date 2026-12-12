/*
 *  LHA/LZH archive reader. The Huffman decoder follows the public domain
 *  ar002 decoder by Haruhiko Okumura (the same code gzip uses in unlzh.c).
 *  This was written in Rust; this file is the C++ version.
 *
 *  Copyright (C) 2023-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include "archives.h"

namespace {

constexpr int kThreshold = 3;
constexpr int kMaxMatch = 256;
constexpr int kNC = 255 + kMaxMatch + 2 - kThreshold; /* 510 symbols */
constexpr int kCBit = 9;
constexpr int kCodeBit = 16;
constexpr int kNT = kCodeBit + 3; /* 19 */
constexpr int kTempTableBits = 5;
constexpr int kNPT = 1 << kTempTableBits;

uint16_t read_le16(const uint8_t *data)
{
    return static_cast<uint16_t>(data[0] | (data[1] << 8));
}

uint32_t read_le32(const uint8_t *data)
{
    return static_cast<uint32_t>(data[0]) | (static_cast<uint32_t>(data[1]) << 8) |
           (static_cast<uint32_t>(data[2]) << 16) | (static_cast<uint32_t>(data[3]) << 24);
}

/* CRC-16/IBM, the check value LHA puts in each header. */
uint16_t lha_crc16(const uint8_t *data, size_t size)
{
    uint16_t crc = 0;
    for (size_t i = 0; i < size; i++) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; bit++) {
            if (crc & 1) {
                crc = static_cast<uint16_t>((crc >> 1) ^ 0xA001);
            } else {
                crc = static_cast<uint16_t>(crc >> 1);
            }
        }
    }
    return crc;
}

/* Static Huffman decoder for the new style LHA methods (-lh4- to -lh7-). */
class LzhDecoder {
public:
    LzhDecoder(const uint8_t *data, size_t size, int dicbit)
        : data_(data), size_(size), dicsiz_(1u << dicbit), np_(dicbit + 1),
          pbit_(dicbit <= 13 ? 4 : 5)
    {
    }

    bool run(std::vector<uint8_t> &out)
    {
        out.clear();
        window_.assign(dicsiz_, 0);
        init_getbits();
        blocksize_ = 0;
        j_ = 0;
        i_ = 0;
        done_ = false;

        while (!done_) {
            size_t before = out.size();
            decode_chunk(out);
            if (failed_) {
                return false;
            }
            if (out.size() == before && !done_) {
                break;
            }
            /* A crafted archive must not fill the memory. */
            if (out.size() > (512u << 20)) {
                return false;
            }
        }

        return true;
    }

private:
    int next_byte()
    {
        if (pos_ >= size_) {
            return -1;
        }
        return data_[pos_++];
    }

    void fillbuf(int n)
    {
        bitbuf_ = static_cast<uint16_t>(bitbuf_ << n);
        while (n > bitcount_) {
            n -= bitcount_;
            bitbuf_ = static_cast<uint16_t>(bitbuf_ | (subbitbuf_ << n));
            int next = next_byte();
            subbitbuf_ = (next < 0) ? 0 : static_cast<unsigned>(next);
            bitcount_ = 8;
        }
        bitcount_ -= n;
        bitbuf_ = static_cast<uint16_t>(bitbuf_ | (subbitbuf_ >> bitcount_));
    }

    unsigned getbits(int n)
    {
        if (n == 0) {
            return 0;
        }
        unsigned value = static_cast<unsigned>(bitbuf_ >> (16 - n));
        fillbuf(n);
        return value;
    }

    void init_getbits()
    {
        bitbuf_ = 0;
        subbitbuf_ = 0;
        bitcount_ = 0;
        fillbuf(16);
    }

    bool make_table(int nchar, const uint8_t *bitlen, int tablebits, uint16_t *table)
    {
        unsigned count[17] = {0};
        unsigned weight[17] = {0};
        unsigned start[18] = {0};

        for (int i = 0; i < nchar; i++) {
            if (bitlen[i] > 16) {
                return false;
            }
            count[bitlen[i]]++;
        }

        start[1] = 0;
        for (int i = 1; i <= 16; i++) {
            start[i + 1] = start[i] + (count[i] << (16 - i));
        }
        if ((start[17] & 0xFFFFu) != 0) {
            return false;
        }

        unsigned jutbits = static_cast<unsigned>(16 - tablebits);
        int i = 1;
        for (; i <= tablebits; i++) {
            start[i] >>= jutbits;
            weight[i] = 1u << (tablebits - i);
        }
        for (; i <= 16; i++) {
            weight[i] = 1u << (16 - i);
        }

        unsigned filled = start[tablebits + 1] >> jutbits;
        if (filled != 0) {
            unsigned k = 1u << tablebits;
            while (filled != k) {
                if (filled >= (1u << tablebits)) {
                    return false;
                }
                table[filled++] = 0;
            }
        }

        unsigned avail = static_cast<unsigned>(nchar);
        unsigned mask = 1u << (15 - tablebits);

        for (int ch = 0; ch < nchar; ch++) {
            unsigned len = bitlen[ch];
            if (len == 0) {
                continue;
            }

            unsigned nextcode = start[len] + weight[len];
            if (len <= static_cast<unsigned>(tablebits)) {
                if ((1u << tablebits) < nextcode) {
                    return false;
                }
                for (unsigned at = start[len]; at < nextcode; at++) {
                    table[at] = static_cast<uint16_t>(ch);
                }
            } else {
                unsigned k = start[len];
                unsigned slot = k >> jutbits;
                uint16_t *entry = &table[slot];
                unsigned steps = len - static_cast<unsigned>(tablebits);
                while (steps != 0) {
                    if (*entry == 0) {
                        if (avail >= 2 * kNC) {
                            return false;
                        }
                        left_[avail] = 0;
                        right_[avail] = 0;
                        *entry = static_cast<uint16_t>(avail++);
                    }
                    if (k & mask) {
                        entry = &right_[*entry];
                    } else {
                        entry = &left_[*entry];
                    }
                    k <<= 1;
                    steps--;
                }
                *entry = static_cast<uint16_t>(ch);
            }
            start[len] = nextcode;
        }

        return true;
    }

    void read_pt_len(int nn, int nbit, int special)
    {
        int n = static_cast<int>(getbits(nbit));
        if (n == 0) {
            int c = static_cast<int>(getbits(nbit));
            for (int i = 0; i < nn; i++) {
                pt_len_[i] = 0;
            }
            for (int i = 0; i < 256; i++) {
                pt_table_[i] = static_cast<uint16_t>(c);
            }
            return;
        }

        if (n > nn) {
            n = nn;
        }

        int i = 0;
        while (i < n) {
            int c = static_cast<int>(bitbuf_ >> (16 - 3));
            if (c == 7) {
                unsigned mask = 1u << (16 - 1 - 3);
                while (mask & bitbuf_) {
                    mask >>= 1;
                    c++;
                }
                if (c > 16) {
                    failed_ = true;
                    return;
                }
            }
            fillbuf(c < 7 ? 3 : c - 3);
            if (i >= nn) {
                failed_ = true;
                return;
            }
            pt_len_[i++] = static_cast<uint8_t>(c);
            if (i == special) {
                c = static_cast<int>(getbits(2));
                while (--c >= 0) {
                    if (i >= nn) {
                        failed_ = true;
                        return;
                    }
                    pt_len_[i++] = 0;
                }
            }
        }
        while (i < nn) {
            pt_len_[i++] = 0;
        }

        if (!make_table(nn, pt_len_, 8, pt_table_)) {
            failed_ = true;
        }
    }

    void read_c_len()
    {
        int n = static_cast<int>(getbits(kCBit));
        if (n == 0) {
            int c = static_cast<int>(getbits(kCBit));
            for (int i = 0; i < kNC; i++) {
                c_len_[i] = 0;
            }
            for (int i = 0; i < 4096; i++) {
                c_table_[i] = static_cast<uint16_t>(c);
            }
            return;
        }

        int i = 0;
        while (i < n) {
            int c = pt_table_[bitbuf_ >> (16 - 8)];
            if (c >= kNT) {
                unsigned mask = 1u << (16 - 1 - 8);
                do {
                    if (c >= 2 * kNC) {
                        failed_ = true;
                        return;
                    }
                    c = (bitbuf_ & mask) ? right_[c] : left_[c];
                    mask >>= 1;
                } while (c >= kNT);
            }
            fillbuf(pt_len_[c]);
            if (c <= 2) {
                if (c == 0) {
                    c = 1;
                } else if (c == 1) {
                    c = static_cast<int>(getbits(4)) + 3;
                } else {
                    c = static_cast<int>(getbits(kCBit)) + 20;
                }
                while (--c >= 0) {
                    if (i >= kNC) {
                        failed_ = true;
                        return;
                    }
                    c_len_[i++] = 0;
                }
            } else {
                if (i >= kNC) {
                    failed_ = true;
                    return;
                }
                c_len_[i++] = static_cast<uint8_t>(c - 2);
            }
        }
        while (i < kNC) {
            c_len_[i++] = 0;
        }

        if (!make_table(kNC, c_len_, 12, c_table_)) {
            failed_ = true;
        }
    }

    unsigned decode_c()
    {
        if (blocksize_ == 0) {
            blocksize_ = getbits(16);
            if (blocksize_ == 0) {
                return kNC;
            }
            read_pt_len(kNT, kTempTableBits, 3);
            if (failed_) {
                return kNC;
            }
            read_c_len();
            if (failed_) {
                return kNC;
            }
            read_pt_len(np_, pbit_, -1);
            if (failed_) {
                return kNC;
            }
        }
        blocksize_--;

        unsigned j = c_table_[bitbuf_ >> (16 - 12)];
        if (j >= kNC) {
            unsigned mask = 1u << (16 - 1 - 12);
            do {
                if (j >= 2 * kNC) {
                    failed_ = true;
                    return kNC;
                }
                j = (bitbuf_ & mask) ? right_[j] : left_[j];
                mask >>= 1;
            } while (j >= kNC);
        }
        fillbuf(c_len_[j]);
        return j;
    }

    unsigned decode_p()
    {
        unsigned j = pt_table_[bitbuf_ >> (16 - 8)];
        if (j >= static_cast<unsigned>(np_)) {
            unsigned mask = 1u << (16 - 1 - 8);
            do {
                if (j >= 2 * kNC) {
                    failed_ = true;
                    return 0;
                }
                j = (bitbuf_ & mask) ? right_[j] : left_[j];
                mask >>= 1;
            } while (j >= static_cast<unsigned>(np_));
        }
        fillbuf(pt_len_[j]);
        if (j != 0) {
            j = (1u << (j - 1)) + getbits(static_cast<int>(j - 1));
        }
        return j;
    }

    void decode_chunk(std::vector<uint8_t> &out)
    {
        const size_t count = dicsiz_;
        size_t r = 0;

        while (--j_ >= 0) {
            window_[r] = window_[i_];
            i_ = (i_ + 1) & (dicsiz_ - 1);
            if (++r == count) {
                out.insert(out.end(), window_.begin(), window_.begin() + static_cast<long>(r));
                return;
            }
        }

        for (;;) {
            unsigned c = decode_c();
            if (c == kNC) {
                done_ = true;
                out.insert(out.end(), window_.begin(), window_.begin() + static_cast<long>(r));
                return;
            }

            if (c <= 255) {
                window_[r] = static_cast<uint8_t>(c);
                if (++r == count) {
                    out.insert(out.end(), window_.begin(), window_.begin() + static_cast<long>(r));
                    return;
                }
            } else {
                j_ = static_cast<int>(c) - (255 + 1 - kThreshold);
                unsigned position = decode_p();
                i_ = (r - position - 1) & (dicsiz_ - 1);
                while (--j_ >= 0) {
                    window_[r] = window_[i_];
                    i_ = (i_ + 1) & (dicsiz_ - 1);
                    if (++r == count) {
                        out.insert(out.end(), window_.begin(),
                                   window_.begin() + static_cast<long>(r));
                        return;
                    }
                }
            }

            if (failed_) {
                return;
            }
        }
    }

    const uint8_t *data_;
    size_t size_;
    size_t pos_ = 0;
    unsigned dicsiz_;
    int np_;
    int pbit_;

    uint16_t bitbuf_ = 0;
    unsigned subbitbuf_ = 0;
    int bitcount_ = 0;

    uint8_t pt_len_[kNPT] = {0};
    uint16_t pt_table_[256] = {0};
    uint8_t c_len_[kNC] = {0};
    uint16_t c_table_[4096] = {0};
    uint16_t left_[2 * kNC] = {0};
    uint16_t right_[2 * kNC] = {0};

    unsigned blocksize_ = 0;
    int j_ = 0;
    size_t i_ = 0;
    bool done_ = false;
    bool failed_ = false;
    std::vector<uint8_t> window_;
};

/* One LHA header. */
struct Header {
    size_t block_size = 0;
    std::string method;
    uint32_t packed_size = 0;
    uint32_t original_size = 0;
    uint16_t crc = 0;
    std::string name;
    bool directory = false;
};

std::string clean_name(const uint8_t *data, size_t size)
{
    std::string name;
    for (size_t i = 0; i < size; i++) {
        char c = static_cast<char>(data[i]);
        if (c == '\0') {
            break;
        }
        if (c == '\\') {
            c = '/';
        }
        name.push_back(c);
    }

    /* Drop leading separators. The name is only a label for the log. */
    size_t first = name.find_first_not_of('/');
    if (first == std::string::npos) {
        return std::string();
    }
    return name.substr(first);
}

bool read_method(const uint8_t *data, std::string &method)
{
    char text[6] = {0};
    for (int i = 0; i < 5; i++) {
        text[i] = static_cast<char>(data[i]);
    }
    if (text[0] != '-' || text[4] != '-') {
        return false;
    }
    for (int i = 0; i < 5; i++) {
        unsigned char c = static_cast<unsigned char>(text[i]);
        if (c < 0x20 || c > 0x7E) {
            return false;
        }
    }
    method.assign(text, 5);
    return true;
}

/* Level 0 and level 1 share the first part of the header. The level byte is
 * at offset 20 and the length of the name is at offset 21. */
bool parse_level01(const uint8_t *data, size_t size, size_t pos, size_t level, Header &header)
{
    if (pos + 22 > size) {
        return false;
    }

    size_t declared = data[pos];
    if (declared < 22 || pos + declared + 2 > size) {
        return false;
    }

    /* The check covers the header, but not its own two first bytes. */
    unsigned sum = 0;
    for (size_t i = pos + 2; i < pos + declared + 2; i++) {
        sum += data[i];
    }
    if (static_cast<uint8_t>(sum & 0xFF) != data[pos + 1]) {
        return false;
    }

    std::string method;
    if (!read_method(data + pos + 2, method)) {
        return false;
    }

    size_t name_len = data[pos + 21];
    if (22 + name_len + 2 > declared + 2) {
        return false;
    }

    header.method = method;
    header.packed_size = read_le32(data + pos + 7);
    header.original_size = read_le32(data + pos + 11);
    header.name = clean_name(data + pos + 22, name_len);
    header.crc = read_le16(data + pos + 22 + name_len);
    header.directory = (method == "-lhd-") || ((data[pos + 19] & 0x10) != 0);

    size_t block = declared + 2;

    if (level == 1) {
        /* The last two bytes of a block hold the size of the next extended
         * header, which follows right after them. The size of the packed
         * data includes those extended headers. */
        size_t field_at = pos + declared;
        for (;;) {
            if (field_at + 2 > size) {
                return false;
            }
            unsigned ext = read_le16(data + field_at);
            if (ext == 0) {
                break;
            }
            if (ext < 3 || field_at + 2 + ext > size) {
                return false;
            }
            size_t ext_start = field_at + 2;
            unsigned type = data[ext_start];
            if (type == 0x01 && header.name.empty()) {
                header.name = clean_name(data + ext_start + 1, ext - 3);
            }
            header.packed_size = (header.packed_size >= ext) ? header.packed_size - ext : 0;
            block += ext;
            field_at = ext_start + ext - 2;
        }
    }

    header.block_size = block;
    return true;
}

/* Level 2 has a two-byte header size and keeps the name in the extended
 * headers, which start at offset 24. */
bool parse_level2(const uint8_t *data, size_t size, size_t pos, Header &header)
{
    if (pos + 26 > size) {
        return false;
    }

    size_t block = read_le16(data + pos);
    if (block < 26 || pos + block > size) {
        return false;
    }

    std::string method;
    if (!read_method(data + pos + 2, method)) {
        return false;
    }

    header.block_size = block;
    header.method = method;
    header.packed_size = read_le32(data + pos + 7);
    header.original_size = read_le32(data + pos + 11);
    header.crc = read_le16(data + pos + 21);
    header.directory = (method == "-lhd-");

    size_t at = pos + 24;
    size_t end = pos + block;
    while (at + 3 <= end) {
        unsigned ext = read_le16(data + at);
        if (ext == 0) {
            break;
        }
        if (ext < 3 || at + ext > end) {
            break;
        }
        unsigned type = data[at + 2];
        if (type == 0x01 && header.name.empty()) {
            header.name = clean_name(data + at + 3, ext - 3);
        }
        at += ext;
    }

    return true;
}

bool parse_header(const uint8_t *data, size_t size, size_t pos, Header &header)
{
    header = Header();
    if (pos + 22 > size) {
        return false;
    }

    size_t level = data[pos + 20];
    if (level <= 1) {
        return parse_level01(data, size, pos, level, header);
    }
    if (level == 2) {
        return parse_level2(data, size, pos, header);
    }
    return false;
}

/* Decode the payload of one entry. Sets entry.unsupported when the method is
 * not one we can read. */
void read_entry(const Header &header, const uint8_t *data, size_t payload_size,
                lg::ArchiveEntry &entry)
{
    const std::string &method = header.method;

    if (method == "-lh0-") {
        entry.data.assign(data, data + payload_size);
        return;
    }

    int dicbit = 0;
    if (method == "-lh4-") {
        dicbit = 12;
    } else if (method == "-lh5-") {
        dicbit = 13;
    } else if (method == "-lh6-") {
        dicbit = 15;
    } else if (method == "-lh7-") {
        dicbit = 16;
    } else {
        entry.unsupported = true;
        return;
    }

    LzhDecoder decoder(data, payload_size, dicbit);
    if (!decoder.run(entry.data)) {
        entry.data.clear();
        entry.unsupported = true;
    }
}

} // namespace

namespace lg {

bool lha_extract(const uint8_t *data, size_t size, std::vector<ArchiveEntry> &out, std::string &error)
{
    out.clear();
    error.clear();

    if (data == nullptr || size < 22) {
        error = "the file is too small to be an LHA archive";
        return false;
    }

    size_t pos = 0;
    Header header;
    if (!parse_header(data, size, pos, header)) {
        error = "the first LHA header is not valid";
        return false;
    }

    size_t index = 0;
    for (;;) {
        ArchiveEntry entry;
        entry.name = header.name;
        entry.compressed_size = header.packed_size;
        entry.uncompressed_size = header.original_size;
        entry.crc = header.crc;
        entry.filepos = index;
        entry.is_directory = header.directory;

        const size_t payload_pos = pos + header.block_size;
        if (payload_pos > size) {
            break;
        }

        size_t payload_size = header.packed_size;
        if (payload_pos + payload_size > size) {
            payload_size = size - payload_pos;
        }

        if (!entry.is_directory && payload_size > 0) {
            read_entry(header, data + payload_pos, payload_size, entry);

            if (!entry.unsupported && header.original_size > 0) {
                uint16_t crc = lha_crc16(entry.data.data(), entry.data.size());
                if (crc != header.crc) {
                    entry.crc = crc;
                }
            }
        }

        out.push_back(std::move(entry));
        index++;

        /* The next header may start right after this block, or after the two
         * bytes that hold the size of the next header. Try both. */
        size_t next = payload_pos + payload_size;
        Header follow;
        if (next + 22 <= size && parse_header(data, size, next, follow)) {
            pos = next;
            header = follow;
            continue;
        }
        if (next + 24 <= size && parse_header(data, size, next + 2, follow)) {
            pos = next + 2;
            header = follow;
            continue;
        }
        break;
    }

    if (out.empty()) {
        error = "the archive holds no entries";
        return false;
    }

    return true;
}

} // namespace lg
