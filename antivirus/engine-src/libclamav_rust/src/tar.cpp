/*
 *  A small reader for tar archives. CVD files hold one.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include "tar.h"

#include <cstring>

namespace {

const size_t kBlock = 512;

/* Take a text field from a header. The field is not zero terminated. */
std::string field_text(const uint8_t *header, size_t offset, size_t length)
{
    size_t end = offset;
    while (end < offset + length && header[end] != 0) {
        end++;
    }
    return std::string(reinterpret_cast<const char *>(header + offset), end - offset);
}

/* A number in the header is octal, or base 256 for very large sizes. */
bool field_number(const uint8_t *header, size_t offset, size_t length, uint64_t &out)
{
    if ((header[offset] & 0x80) != 0) {
        /* Base 256: the first byte says how many bytes follow. */
        if ((header[offset] & 0x40) != 0) {
            return false; /* Negative sizes do not belong in a signature file. */
        }
        uint64_t value = 0;
        for (size_t i = 1; i < length; i++) {
            value = (value << 8) | header[offset + i];
        }
        out = value;
        return true;
    }

    size_t i = offset;
    while (i < offset + length && (header[i] == ' ' || header[i] == 0)) {
        i++;
    }

    uint64_t value = 0;
    bool saw_digit = false;
    for (; i < offset + length; i++) {
        if (header[i] < '0' || header[i] > '7') {
            break;
        }
        value = (value << 3) | static_cast<uint64_t>(header[i] - '0');
        saw_digit = true;
    }

    out = value;
    return saw_digit || value == 0;
}

bool block_is_empty(const uint8_t *block)
{
    for (size_t i = 0; i < kBlock; i++) {
        if (block[i] != 0) {
            return false;
        }
    }
    return true;
}

} // namespace

namespace lg {

bool tar_read(const uint8_t *data, size_t size, std::vector<TarEntry> &out, std::string &error)
{
    if (data == nullptr) {
        error = "no data to read as a tar archive";
        return false;
    }

    size_t offset = 0;
    std::string long_name;

    while (offset + kBlock <= size) {
        const uint8_t *header = data + offset;

        if (block_is_empty(header)) {
            break;
        }

        const std::string name = field_text(header, 0, 100);
        const std::string prefix = field_text(header, 345, 155);
        uint64_t entry_size = 0;
        if (!field_number(header, 124, 12, entry_size)) {
            error = "tar header has a bad size field";
            return false;
        }

        const char type = static_cast<char>(header[156]);
        const size_t data_offset = offset + kBlock;

        if (entry_size > size || data_offset > size - static_cast<size_t>(entry_size)) {
            error = "tar entry runs past the end of the file";
            return false;
        }

        const bool is_directory = (type == '5');

        /* A GNU long name comes just before the entry it belongs to. */
        if (type == 'L') {
            long_name.assign(reinterpret_cast<const char *>(data + data_offset),
                             static_cast<size_t>(entry_size));
            while (!long_name.empty() && long_name.back() == '\0') {
                long_name.pop_back();
            }
            offset = data_offset + ((static_cast<size_t>(entry_size) + kBlock - 1) / kBlock) * kBlock;
            continue;
        }

        /* Link names of other kinds carry no file content we need. */
        if (type == 'K' || type == 'x' || type == 'g') {
            offset = data_offset + ((static_cast<size_t>(entry_size) + kBlock - 1) / kBlock) * kBlock;
            continue;
        }

        std::string entry_name = name;
        if (!prefix.empty()) {
            entry_name = prefix + "/" + name;
        }
        if (!long_name.empty()) {
            entry_name = long_name;
            long_name.clear();
        }

        if (type == '0' || type == '\0' || is_directory) {
            /* Only keep the last name of the path: a CVD puts its signature
             * files in the folder given by the caller. */
            while (!entry_name.empty() && entry_name.back() == '/') {
                entry_name.pop_back();
            }
            const size_t cut = entry_name.find_last_of('/');
            if (cut != std::string::npos) {
                entry_name = entry_name.substr(cut + 1);
            }

            TarEntry entry;
            entry.name = entry_name;
            entry.is_directory = is_directory;
            if (!is_directory && entry_size > 0) {
                entry.data.assign(data + data_offset, data + data_offset + static_cast<size_t>(entry_size));
            }
            if (!entry.name.empty()) {
                out.push_back(std::move(entry));
            }
        }

        offset = data_offset + ((static_cast<size_t>(entry_size) + kBlock - 1) / kBlock) * kBlock;
    }

    return true;
}

} // namespace lg
