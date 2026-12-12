/*
 *  Extract images that are written inside CSS style blocks as base64 data,
 *  and scan them. This was written in Rust; this file is the C++ version.
 *
 *  Copyright (C) 2023-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <cstdint>
#include <string>
#include <vector>

extern "C" {
#include "clamav.h"
#include "others.h"
#include "scanners.h"
}

#include "internal.h"

namespace {

bool is_space(char c)
{
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' || c == '\v';
}

int base64_value(char c)
{
    if (c >= 'A' && c <= 'Z') {
        return c - 'A';
    }
    if (c >= 'a' && c <= 'z') {
        return c - 'a' + 26;
    }
    if (c >= '0' && c <= '9') {
        return c - '0' + 52;
    }
    if (c == '+') {
        return 62;
    }
    if (c == '/') {
        return 63;
    }
    return -1;
}

/* Decode base64 text. Padding '=' at the end is optional. */
bool decode_base64(const std::string &text, std::vector<uint8_t> &out)
{
    out.clear();

    uint32_t bits = 0;
    int count = 0;
    size_t seen = 0;

    for (char c : text) {
        if (c == '=') {
            break;
        }
        if (is_space(c)) {
            continue;
        }
        int value = base64_value(c);
        if (value < 0) {
            return false;
        }

        bits = (bits << 6) | static_cast<uint32_t>(value);
        count += 6;
        seen++;

        if (count >= 8) {
            count -= 8;
            out.push_back(static_cast<uint8_t>((bits >> count) & 0xFF));
        }
    }

    if (seen == 0) {
        return false;
    }
    return true;
}

/* Read one url() value that holds "data:...;base64,<data>".
 * pos moves past the value. Returns false when there is no more such value. */
bool next_base64_image(const std::string &css, size_t &pos, std::string &base64_text)
{
    const size_t length = css.size();

    for (;;) {
        /* Find "url". */
        size_t found = css.find("url", pos);
        if (found == std::string::npos) {
            pos = length;
            return false;
        }
        pos = found + 3;

        /* Skip spaces and find the left bracket. */
        bool have_bracket = false;
        while (pos < length) {
            char c = css[pos];
            if (c == '(') {
                pos++;
                have_bracket = true;
                break;
            }
            if (!is_space(c)) {
                break;
            }
            pos++;
        }
        if (!have_bracket) {
            continue;
        }

        /* Find the matching right bracket. */
        size_t start = pos;
        int depth = 1;
        size_t end = std::string::npos;
        while (pos < length) {
            char c = css[pos];
            if (c == '(') {
                depth++;
            } else if (c == ')') {
                depth--;
                if (depth == 0) {
                    end = pos;
                    pos++;
                    break;
                }
            }
            pos++;
        }
        if (end == std::string::npos) {
            pos = length;
            return false;
        }

        std::string value = css.substr(start, end - start);

        /* Trim spaces, then quotes, then the spaces that were inside the quotes. */
        size_t first = 0;
        size_t last = value.size();
        while (first < last && is_space(value[first])) {
            first++;
        }
        while (last > first && is_space(value[last - 1])) {
            last--;
        }
        value = value.substr(first, last - first);

        first = 0;
        last = value.size();
        while (first < last && value[first] == '"') {
            first++;
        }
        while (last > first && value[last - 1] == '"') {
            last--;
        }
        value = value.substr(first, last - first);

        first = 0;
        last = value.size();
        while (first < last && is_space(value[first])) {
            first++;
        }
        while (last > first && is_space(value[last - 1])) {
            last--;
        }
        value = value.substr(first, last - first);

        if (value.compare(0, 5, "data:") != 0) {
            continue;
        }
        value = value.substr(5);

        /* The image type does not matter. Skip to just after the ';'. */
        size_t semicolon = value.find(';');
        if (semicolon == std::string::npos) {
            continue;
        }
        value = value.substr(semicolon + 1);

        /* Skip spaces and find the 'b' of "base64". */
        size_t at = 0;
        while (at < value.size() && is_space(value[at])) {
            at++;
        }
        if (at >= value.size() || value[at] != 'b') {
            continue;
        }
        at++;

        if (value.compare(at, 5, "ase64") != 0) {
            continue;
        }
        at += 5;

        /* Skip spaces and find the ','. */
        while (at < value.size() && is_space(value[at])) {
            at++;
        }
        if (at >= value.size() || value[at] != ',') {
            continue;
        }
        at++;

        while (at < value.size() && is_space(value[at])) {
            at++;
        }

        base64_text = value.substr(at);
        cli_dbgmsg("Found base64 image data in a CSS url() value.\n");
        return true;
    }
}

} // namespace

extern "C" {

cl_error_t html_style_block_handler(cli_ctx *ctx, const char *file_bytes)
{
    if (file_bytes == nullptr) {
        cli_warnmsg("html css buffer is NULL\n");
        return CL_ERROR;
    }
    if (ctx == nullptr) {
        return CL_ERROR;
    }

    try {
        const std::string css(file_bytes);
        size_t pos = 0;
        std::string base64_text;

        while (next_base64_image(css, pos, base64_text)) {
            std::vector<uint8_t> image;
            if (!decode_base64(base64_text, image)) {
                break;
            }

            cli_dbgmsg("Extracted %zu-byte image from the CSS\n", image.size());

            cl_error_t ret = cli_magic_scan_buff(image.data(), image.size(), ctx, nullptr, 0);
            if (ret != CL_SUCCESS) {
                return ret;
            }
        }

        return CL_SUCCESS;
    } catch (...) {
        return CL_ERROR;
    }
}

} // extern "C"
