/*
 *  Small image decoders: PNG, BMP, GIF and baseline JPEG.
 *
 *  The Rust code used the `image` crate. We decode the four formats that
 *  appear in the files the engine scans, with zlib for PNG. A format we do not
 *  read gives an error, and no fuzzy hash is made for that file.
 *
 *  Copyright (C) 2022-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include "image_decode.h"

#include <cmath>
#include <cstring>

#include <zlib.h>

namespace {

/* Bigger images are not worth a fuzzy hash. */
const uint32_t kMaxPixels = 64u * 1024u * 1024u;

uint16_t read_be16(const uint8_t *p)
{
    return static_cast<uint16_t>((static_cast<uint16_t>(p[0]) << 8) | p[1]);
}

uint32_t read_be32(const uint8_t *p)
{
    return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
           (static_cast<uint32_t>(p[2]) << 8) | static_cast<uint32_t>(p[3]);
}

uint16_t read_le16(const uint8_t *p)
{
    return static_cast<uint16_t>((static_cast<uint16_t>(p[1]) << 8) | p[0]);
}

uint32_t read_le32(const uint8_t *p)
{
    return (static_cast<uint32_t>(p[3]) << 24) | (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[1]) << 8) | static_cast<uint32_t>(p[0]);
}

uint8_t clamp_byte(int value)
{
    if (value < 0) {
        return 0;
    }
    if (value > 255) {
        return 255;
    }
    return static_cast<uint8_t>(value);
}

bool bad_size(uint32_t width, uint32_t height, std::string &error)
{
    if (width == 0 || height == 0) {
        error = "image has no pixels";
        return true;
    }
    if (static_cast<uint64_t>(width) * static_cast<uint64_t>(height) > kMaxPixels) {
        error = "image is too large to hash";
        return true;
    }
    return false;
}

/* ---------------------------- PNG ---------------------------- */

struct PngHeader {
    uint32_t width = 0;
    uint32_t height = 0;
    int depth = 8;
    int color = 0;
    int interlace = 0;
    std::vector<uint8_t> palette;
    std::vector<uint8_t> idat;
};

int png_channels(int color)
{
    switch (color) {
        case 0:
            return 1; /* Grey */
        case 2:
            return 3; /* RGB */
        case 3:
            return 1; /* Palette index */
        case 4:
            return 2; /* Grey and alpha */
        case 6:
            return 4; /* RGB and alpha */
        default:
            return 0;
    }
}

bool zlib_inflate(const std::vector<uint8_t> &in, size_t expected, std::vector<uint8_t> &out,
                  std::string &error)
{
    if (in.empty()) {
        error = "PNG has no image data";
        return false;
    }

    z_stream stream;
    memset(&stream, 0, sizeof(stream));
    if (inflateInit(&stream) != Z_OK) {
        error = "cannot start zlib";
        return false;
    }

    out.clear();
    out.reserve(expected);

    stream.next_in = const_cast<Bytef *>(in.data());
    stream.avail_in = static_cast<uInt>(in.size());

    uint8_t piece[65536];
    int status = Z_OK;
    while (status == Z_OK) {
        stream.next_out = piece;
        stream.avail_out = sizeof(piece);
        status = inflate(&stream, Z_NO_FLUSH);
        if (status != Z_OK && status != Z_STREAM_END) {
            inflateEnd(&stream);
            error = "PNG image data is broken";
            return false;
        }
        out.insert(out.end(), piece, piece + (sizeof(piece) - stream.avail_out));
        if (out.size() > expected + 1024 * 1024) {
            inflateEnd(&stream);
            error = "PNG image data is larger than its header says";
            return false;
        }
    }

    inflateEnd(&stream);

    if (out.size() < expected) {
        error = "PNG image data is shorter than its header says";
        return false;
    }
    return true;
}

void png_unfilter_row(uint8_t *row, const uint8_t *prev, size_t length, size_t bpp, int filter)
{
    switch (filter) {
        case 0:
            break;
        case 1:
            for (size_t i = bpp; i < length; i++) {
                row[i] = static_cast<uint8_t>(row[i] + row[i - bpp]);
            }
            break;
        case 2:
            if (prev != nullptr) {
                for (size_t i = 0; i < length; i++) {
                    row[i] = static_cast<uint8_t>(row[i] + prev[i]);
                }
            }
            break;
        case 3:
            for (size_t i = 0; i < length; i++) {
                const int left = (i >= bpp) ? row[i - bpp] : 0;
                const int up = (prev != nullptr) ? prev[i] : 0;
                row[i] = static_cast<uint8_t>(row[i] + ((left + up) >> 1));
            }
            break;
        case 4:
            for (size_t i = 0; i < length; i++) {
                const int left = (i >= bpp) ? row[i - bpp] : 0;
                const int up = (prev != nullptr) ? prev[i] : 0;
                const int up_left = (prev != nullptr && i >= bpp) ? prev[i - bpp] : 0;
                const int estimate = left + up - up_left;
                const int dl = std::abs(estimate - left);
                const int du = std::abs(estimate - up);
                const int dul = std::abs(estimate - up_left);
                int best = left;
                if (du < dl && du <= dul) {
                    best = up;
                } else if (dul < dl) {
                    best = up_left;
                }
                row[i] = static_cast<uint8_t>(row[i] + best);
            }
            break;
        default:
            break;
    }
}

/* One sample as 8 bits. depth may be 1, 2, 4, 8 or 16. */
int png_sample(const uint8_t *row, size_t index, int depth)
{
    switch (depth) {
        case 1:
            return (row[index / 8] >> (7 - (index % 8))) & 0x01;
        case 2:
            return (row[index / 4] >> (6 - 2 * (index % 4))) & 0x03;
        case 4:
            return (row[index / 2] >> (4 - 4 * (index % 2))) & 0x0f;
        case 8:
            return row[index];
        case 16:
            return row[index * 2]; /* Take the high byte. */
        default:
            return 0;
    }
}

bool png_to_rgb(const PngHeader &header, const std::vector<uint8_t> &raw,
                std::vector<uint8_t> &rgb, std::string &error)
{
    const int channels = png_channels(header.color);
    if (channels == 0) {
        error = "PNG colour type is not known";
        return false;
    }
    if (header.color == 3 && header.palette.empty()) {
        error = "PNG has no colour table";
        return false;
    }

    const size_t bits_per_pixel = static_cast<size_t>(channels) * static_cast<size_t>(header.depth);
    rgb.assign(static_cast<size_t>(header.width) * header.height * 3, 0);

    static const uint32_t start_x[7] = {0, 4, 0, 2, 0, 1, 0};
    static const uint32_t start_y[7] = {0, 0, 4, 0, 2, 0, 1};
    static const uint32_t step_x[7] = {8, 8, 4, 4, 2, 2, 1};
    static const uint32_t step_y[7] = {8, 8, 8, 4, 4, 2, 2};

    const int passes = (header.interlace == 1) ? 7 : 1;
    size_t offset = 0;

    for (int pass = 0; pass < passes; pass++) {
        const uint32_t x0 = (passes == 1) ? 0 : start_x[pass];
        const uint32_t y0 = (passes == 1) ? 0 : start_y[pass];
        const uint32_t dx = (passes == 1) ? 1 : step_x[pass];
        const uint32_t dy = (passes == 1) ? 1 : step_y[pass];

        if (header.width <= x0 || header.height <= y0) {
            continue;
        }

        const uint32_t pass_width = (header.width - x0 + dx - 1) / dx;
        const uint32_t pass_height = (header.height - y0 + dy - 1) / dy;
        const size_t row_bytes = (static_cast<size_t>(pass_width) * bits_per_pixel + 7) / 8;
        const size_t filter_bytes = bits_per_pixel >= 8 ? bits_per_pixel / 8 : 1;

        std::vector<uint8_t> previous(row_bytes, 0);
        bool has_previous = false;
        std::vector<uint8_t> row(row_bytes, 0);

        for (uint32_t y = 0; y < pass_height; y++) {
            if (offset + 1 + row_bytes > raw.size()) {
                error = "PNG image data is short";
                return false;
            }

            const int filter = raw[offset];
            memcpy(row.data(), raw.data() + offset + 1, row_bytes);
            offset += 1 + row_bytes;

            png_unfilter_row(row.data(), has_previous ? previous.data() : nullptr, row_bytes,
                             filter_bytes, filter);
            memcpy(previous.data(), row.data(), row_bytes);
            has_previous = true;

            const uint32_t out_y = y0 + y * dy;
            for (uint32_t x = 0; x < pass_width; x++) {
                const uint32_t out_x = x0 + x * dx;
                const size_t pixel_index = static_cast<size_t>(x) * channels;

                uint8_t red = 0;
                uint8_t green = 0;
                uint8_t blue = 0;

                if (header.color == 0 || header.color == 4) {
                    const int value = png_sample(row.data(), pixel_index, header.depth);
                    const uint8_t grey = (header.depth == 16) ? static_cast<uint8_t>(value)
                                                              : clamp_byte(value * 255 / ((1 << header.depth) - 1));
                    red = green = blue = grey;
                } else if (header.color == 2 || header.color == 6) {
                    const int r = png_sample(row.data(), pixel_index + 0, header.depth);
                    const int g = png_sample(row.data(), pixel_index + 1, header.depth);
                    const int b = png_sample(row.data(), pixel_index + 2, header.depth);
                    red = clamp_byte(r);
                    green = clamp_byte(g);
                    blue = clamp_byte(b);
                } else {
                    const int index = png_sample(row.data(), pixel_index, header.depth);
                    const size_t table_at = static_cast<size_t>(index) * 3;
                    if (table_at + 3 <= header.palette.size()) {
                        red = header.palette[table_at + 0];
                        green = header.palette[table_at + 1];
                        blue = header.palette[table_at + 2];
                    }
                }

                const size_t out_at = (static_cast<size_t>(out_y) * header.width + out_x) * 3;
                rgb[out_at + 0] = red;
                rgb[out_at + 1] = green;
                rgb[out_at + 2] = blue;
            }
        }
    }

    return true;
}

bool decode_png(const uint8_t *data, size_t size, std::vector<uint8_t> &rgb, uint32_t &width,
                uint32_t &height, std::string &error)
{
    PngHeader header;
    bool has_header = false;

    size_t offset = 8;
    while (offset + 12 <= size) {
        const uint32_t length = read_be32(data + offset);
        if (length > size || offset + 12 + length > size) {
            error = "PNG chunk is broken";
            return false;
        }

        const uint8_t *type = data + offset + 4;
        const uint8_t *body = data + offset + 8;

        if (memcmp(type, "IHDR", 4) == 0) {
            if (length < 13) {
                error = "PNG header is short";
                return false;
            }
            header.width = read_be32(body);
            header.height = read_be32(body + 4);
            header.depth = body[8];
            header.color = body[9];
            header.interlace = body[12];
            has_header = true;
        } else if (memcmp(type, "PLTE", 4) == 0) {
            header.palette.assign(body, body + length);
        } else if (memcmp(type, "IDAT", 4) == 0) {
            header.idat.insert(header.idat.end(), body, body + length);
        } else if (memcmp(type, "IEND", 4) == 0) {
            break;
        }

        offset += 12 + length;
    }

    if (!has_header) {
        error = "PNG has no header";
        return false;
    }
    if (bad_size(header.width, header.height, error)) {
        return false;
    }
    if (header.depth != 1 && header.depth != 2 && header.depth != 4 && header.depth != 8 &&
        header.depth != 16) {
        error = "PNG bit depth is not known";
        return false;
    }

    const int channels = png_channels(header.color);
    const size_t bits_per_pixel = static_cast<size_t>(channels) * static_cast<size_t>(header.depth);

    /* Work out the size of the unfiltered data. */
    size_t expected = 0;
    static const uint32_t start_x[7] = {0, 4, 0, 2, 0, 1, 0};
    static const uint32_t start_y[7] = {0, 0, 4, 0, 2, 0, 1};
    static const uint32_t step_x[7] = {8, 8, 4, 4, 2, 2, 1};
    static const uint32_t step_y[7] = {8, 8, 8, 4, 4, 2, 2};
    const int passes = (header.interlace == 1) ? 7 : 1;

    for (int pass = 0; pass < passes; pass++) {
        const uint32_t x0 = (passes == 1) ? 0 : start_x[pass];
        const uint32_t y0 = (passes == 1) ? 0 : start_y[pass];
        const uint32_t dx = (passes == 1) ? 1 : step_x[pass];
        const uint32_t dy = (passes == 1) ? 1 : step_y[pass];
        if (header.width <= x0 || header.height <= y0) {
            continue;
        }
        const uint32_t pass_width = (header.width - x0 + dx - 1) / dx;
        const uint32_t pass_height = (header.height - y0 + dy - 1) / dy;
        const size_t row_bytes = (static_cast<size_t>(pass_width) * bits_per_pixel + 7) / 8;
        expected += static_cast<size_t>(pass_height) * (row_bytes + 1);
    }

    std::vector<uint8_t> raw;
    if (!zlib_inflate(header.idat, expected, raw, error)) {
        return false;
    }

    if (!png_to_rgb(header, raw, rgb, error)) {
        return false;
    }

    width = header.width;
    height = header.height;
    return true;
}

/* ---------------------------- BMP ---------------------------- */

bool decode_bmp(const uint8_t *data, size_t size, std::vector<uint8_t> &rgb, uint32_t &width,
                uint32_t &height, std::string &error)
{
    if (size < 26) {
        error = "BMP is short";
        return false;
    }

    const uint32_t pixel_offset = read_le32(data + 10);
    const uint32_t dib_size = read_le32(data + 14);
    if (dib_size < 12 || size < 14 + static_cast<size_t>(dib_size)) {
        error = "BMP header is not known";
        return false;
    }

    int32_t w = 0;
    int32_t h = 0;
    int bpp = 0;
    uint32_t compression = 0;
    uint32_t colours = 0;
    size_t palette_at = 0;
    int palette_step = 4;

    if (dib_size == 12) {
        w = read_le16(data + 18);
        h = read_le16(data + 20);
        bpp = read_le16(data + 24);
        palette_at = 14 + 12;
        palette_step = 3;
    } else {
        w = static_cast<int32_t>(read_le32(data + 18));
        h = static_cast<int32_t>(read_le32(data + 22));
        bpp = read_le16(data + 28);
        compression = read_le32(data + 30);
        colours = read_le32(data + 46);
        palette_at = 14 + dib_size;
    }

    if (compression != 0 && !(compression == 3 && bpp == 32)) {
        error = "BMP compression is not known";
        return false;
    }
    if (bpp != 1 && bpp != 4 && bpp != 8 && bpp != 24 && bpp != 32) {
        error = "BMP bit depth is not known";
        return false;
    }
    if (w <= 0 || h == 0) {
        error = "BMP size is not valid";
        return false;
    }

    const bool top_down = h < 0;
    const uint32_t aw = static_cast<uint32_t>(w);
    const uint32_t ah = static_cast<uint32_t>(top_down ? -h : h);
    if (bad_size(aw, ah, error)) {
        return false;
    }

    std::vector<uint8_t> palette;
    if (bpp <= 8) {
        uint32_t count = colours;
        if (count == 0) {
            count = 1u << bpp;
        }
        const size_t need = static_cast<size_t>(count) * palette_step;
        if (palette_at + need > size) {
            error = "BMP colour table is short";
            return false;
        }
        palette.resize(static_cast<size_t>(count) * 3);
        for (uint32_t i = 0; i < count; i++) {
            palette[i * 3 + 0] = data[palette_at + i * palette_step + 2];
            palette[i * 3 + 1] = data[palette_at + i * palette_step + 1];
            palette[i * 3 + 2] = data[palette_at + i * palette_step + 0];
        }
    }

    const size_t stride = ((static_cast<size_t>(aw) * bpp + 31) / 32) * 4;
    if (pixel_offset >= size || pixel_offset + stride * ah > size + stride) {
        error = "BMP pixel data is short";
        return false;
    }

    rgb.assign(static_cast<size_t>(aw) * ah * 3, 0);

    for (uint32_t y = 0; y < ah; y++) {
        const uint32_t source_y = top_down ? y : (ah - 1 - y);
        const size_t row_at = pixel_offset + static_cast<size_t>(source_y) * stride;
        if (row_at + stride > size) {
            break;
        }
        const uint8_t *row = data + row_at;

        for (uint32_t x = 0; x < aw; x++) {
            uint8_t red = 0;
            uint8_t green = 0;
            uint8_t blue = 0;

            if (bpp == 24 || bpp == 32) {
                const size_t at = static_cast<size_t>(x) * (bpp / 8);
                blue = row[at + 0];
                green = row[at + 1];
                red = row[at + 2];
            } else {
                int index = 0;
                if (bpp == 8) {
                    index = row[x];
                } else if (bpp == 4) {
                    index = (row[x / 2] >> (x % 2 == 0 ? 4 : 0)) & 0x0f;
                } else {
                    index = (row[x / 8] >> (7 - (x % 8))) & 0x01;
                }
                const size_t table_at = static_cast<size_t>(index) * 3;
                if (table_at + 3 <= palette.size()) {
                    red = palette[table_at + 0];
                    green = palette[table_at + 1];
                    blue = palette[table_at + 2];
                }
            }

            const size_t at = (static_cast<size_t>(y) * aw + x) * 3;
            rgb[at + 0] = red;
            rgb[at + 1] = green;
            rgb[at + 2] = blue;
        }
    }

    width = aw;
    height = ah;
    return true;
}

/* ---------------------------- GIF ---------------------------- */

bool gif_lzw(const uint8_t *data, size_t size, int min_code_size, size_t expected,
             std::vector<uint8_t> &out)
{
    if (min_code_size < 2 || min_code_size > 11) {
        return false;
    }

    const size_t table_size = 4096;
    std::vector<uint16_t> prefix(table_size, 0);
    std::vector<uint8_t> suffix(table_size, 0);
    std::vector<uint8_t> first(table_size, 0);

    int clear_code = 1 << min_code_size;
    int end_code = clear_code + 1;
    int next_code = end_code + 1;
    int code_size = min_code_size + 1;

    for (int i = 0; i < clear_code; i++) {
        suffix[i] = static_cast<uint8_t>(i);
        first[i] = static_cast<uint8_t>(i);
        prefix[i] = 0xffff;
    }

    out.clear();
    out.reserve(expected);

    uint32_t bits = 0;
    int bit_count = 0;
    size_t pos = 0;
    int previous = -1;
    std::vector<uint8_t> stack;
    stack.reserve(table_size);

    while (out.size() < expected) {
        while (bit_count < code_size) {
            if (pos >= size) {
                return out.size() == expected;
            }
            bits |= static_cast<uint32_t>(data[pos++]) << bit_count;
            bit_count += 8;
        }

        const int code = static_cast<int>(bits & ((1u << code_size) - 1));
        bits >>= code_size;
        bit_count -= code_size;

        if (code == clear_code) {
            code_size = min_code_size + 1;
            next_code = end_code + 1;
            previous = -1;
            continue;
        }
        if (code == end_code) {
            break;
        }

        if (previous < 0) {
            if (code >= clear_code) {
                return false;
            }
            out.push_back(suffix[code]);
            previous = code;
            continue;
        }

        int current = code;
        stack.clear();
        if (code >= next_code) {
            if (code > next_code) {
                return false;
            }
            stack.push_back(first[previous]);
            current = previous;
        }

        int steps = 0;
        while (current >= 0 && current != 0xffff && steps < 4096) {
            stack.push_back(suffix[current]);
            current = prefix[current];
            steps++;
        }
        if (current != 0xffff) {
            return false;
        }

        if (next_code < static_cast<int>(table_size)) {
            prefix[next_code] = static_cast<uint16_t>(previous);
            suffix[next_code] = stack.back();
            first[next_code] = first[previous];
            next_code++;
            if (next_code == (1 << code_size) && code_size < 12) {
                code_size++;
            }
        }

        for (size_t i = stack.size(); i > 0; i--) {
            if (out.size() < expected) {
                out.push_back(stack[i - 1]);
            }
        }
        previous = code;
    }

    return out.size() == expected;
}

bool decode_gif(const uint8_t *data, size_t size, std::vector<uint8_t> &rgb, uint32_t &width,
                uint32_t &height, std::string &error)
{
    if (size < 13) {
        error = "GIF is short";
        return false;
    }

    const uint32_t canvas_w = read_le16(data + 6);
    const uint32_t canvas_h = read_le16(data + 8);
    const uint8_t packed = data[10];
    size_t offset = 13;

    std::vector<uint8_t> global_table;
    if ((packed & 0x80) != 0) {
        const size_t entries = static_cast<size_t>(1) << ((packed & 0x07) + 1);
        if (offset + entries * 3 > size) {
            error = "GIF colour table is short";
            return false;
        }
        global_table.assign(data + offset, data + offset + entries * 3);
        offset += entries * 3;
    }

    if (bad_size(canvas_w, canvas_h, error)) {
        return false;
    }

    rgb.assign(static_cast<size_t>(canvas_w) * canvas_h * 3, 0);
    bool have_image = false;

    while (offset < size) {
        const uint8_t block = data[offset++];

        if (block == 0x3b) { /* End */
            break;
        }

        if (block == 0x21) { /* Extension */
            if (offset >= size) {
                break;
            }
            offset++; /* Extension type */
            while (offset < size) {
                const uint8_t length = data[offset++];
                if (length == 0) {
                    break;
                }
                if (offset + length > size) {
                    offset = size;
                    break;
                }
                offset += length;
            }
            continue;
        }

        if (block != 0x2c) { /* Anything else is not a picture. */
            break;
        }

        if (offset + 9 > size) {
            error = "GIF picture block is short";
            return false;
        }

        const uint32_t left = read_le16(data + offset);
        const uint32_t top = read_le16(data + offset + 2);
        const uint32_t w = read_le16(data + offset + 4);
        const uint32_t h = read_le16(data + offset + 6);
        const uint8_t image_packed = data[offset + 8];
        offset += 9;

        std::vector<uint8_t> table = global_table;
        if ((image_packed & 0x80) != 0) {
            const size_t entries = static_cast<size_t>(1) << ((image_packed & 0x07) + 1);
            if (offset + entries * 3 > size) {
                error = "GIF colour table is short";
                return false;
            }
            table.assign(data + offset, data + offset + entries * 3);
            offset += entries * 3;
        }

        if (offset >= size) {
            error = "GIF picture data is short";
            return false;
        }
        const int min_code_size = data[offset++];

        std::vector<uint8_t> compressed;
        while (offset < size) {
            const uint8_t length = data[offset++];
            if (length == 0) {
                break;
            }
            if (offset + length > size) {
                offset = size;
                break;
            }
            compressed.insert(compressed.end(), data + offset, data + offset + length);
            offset += length;
        }

        if (bad_size(w, h, error)) {
            return false;
        }

        std::vector<uint8_t> indices;
        if (!gif_lzw(compressed.data(), compressed.size(), min_code_size,
                     static_cast<size_t>(w) * h, indices)) {
            error = "GIF picture data is broken";
            return false;
        }

        const bool interlaced = (image_packed & 0x40) != 0;
        static const uint32_t start[4] = {0, 4, 2, 1};
        static const uint32_t step[4] = {8, 8, 4, 2};

        uint32_t row = 0;
        const int passes = interlaced ? 4 : 1;
        for (int pass = 0; pass < passes; pass++) {
            const uint32_t y_start = interlaced ? start[pass] : 0;
            const uint32_t y_step = interlaced ? step[pass] : 1;
            for (uint32_t y = y_start; y < h; y += y_step) {
                if (row >= h) {
                    break;
                }
                const uint32_t canvas_y = top + y;
                for (uint32_t x = 0; x < w; x++) {
                    const uint32_t canvas_x = left + x;
                    if (canvas_x >= canvas_w || canvas_y >= canvas_h) {
                        continue;
                    }
                    const uint8_t index = indices[static_cast<size_t>(y) * w + x];
                    const size_t table_at = static_cast<size_t>(index) * 3;
                    if (table_at + 3 > table.size()) {
                        continue;
                    }
                    const size_t at = (static_cast<size_t>(canvas_y) * canvas_w + canvas_x) * 3;
                    rgb[at + 0] = table[table_at + 0];
                    rgb[at + 1] = table[table_at + 1];
                    rgb[at + 2] = table[table_at + 2];
                }
                row++;
            }
        }

        have_image = true;
    }

    if (!have_image) {
        error = "GIF has no picture";
        return false;
    }

    width = canvas_w;
    height = canvas_h;
    return true;
}

/* ---------------------------- JPEG ---------------------------- */

struct JpegHuffman {
    int counts[17] = {0};
    uint8_t symbols[256] = {0};
    int16_t min_code[17] = {0};
    int16_t max_code[18] = {0};
    int16_t value_at[17] = {0};
    bool ready = false;

    void build()
    {
        int code = 0;
        int k = 0;
        for (int length = 1; length <= 16; length++) {
            value_at[length] = static_cast<int16_t>(k);
            min_code[length] = static_cast<int16_t>(code);
            code += counts[length];
            k += counts[length];
            max_code[length] = static_cast<int16_t>(code - 1);
            if (counts[length] == 0) {
                max_code[length] = -1;
            }
            code <<= 1;
        }
        max_code[17] = 0x7fff;
        ready = true;
    }
};

struct JpegBits {
    const uint8_t *data = nullptr;
    size_t size = 0;
    size_t pos = 0;
    uint32_t buffer = 0;
    int count = 0;
    bool hit_marker = false;

    int bit()
    {
        if (count == 0) {
            if (pos >= size) {
                return 0;
            }
            uint8_t byte = data[pos];
            if (byte == 0xff) {
                if (pos + 1 >= size) {
                    pos = size;
                    return 0;
                }
                const uint8_t next = data[pos + 1];
                if (next == 0x00) {
                    pos += 2;
                } else {
                    hit_marker = true;
                    return 0;
                }
            } else {
                pos++;
            }
            buffer = byte;
            count = 8;
        }
        count--;
        return (buffer >> count) & 1;
    }

    int bits(int n)
    {
        int value = 0;
        for (int i = 0; i < n; i++) {
            value = (value << 1) | bit();
        }
        return value;
    }

    void align() { count = 0; }

    /* Read the next marker, skipping the byte stuffing. */
    int next_marker()
    {
        align();
        hit_marker = false;
        while (pos + 1 < size) {
            if (data[pos] != 0xff) {
                pos++;
                continue;
            }
            const uint8_t code = data[pos + 1];
            if (code == 0x00 || code == 0xff) {
                pos += (code == 0xff) ? 1 : 2;
                continue;
            }
            pos += 2;
            return code;
        }
        pos = size;
        return -1;
    }
};

int jpeg_decode_symbol(JpegBits &bits, const JpegHuffman &table)
{
    int code = 0;
    for (int length = 1; length <= 16; length++) {
        code = (code << 1) | bits.bit();
        if (table.counts[length] > 0 && code <= table.max_code[length]) {
            const int index = table.value_at[length] + (code - table.min_code[length]);
            if (index >= 0 && index < 256) {
                return table.symbols[index];
            }
            return -1;
        }
    }
    return -1;
}

int jpeg_extend(int value, int length)
{
    if (length == 0) {
        return 0;
    }
    if (value < (1 << (length - 1))) {
        value -= (1 << length) - 1;
    }
    return value;
}

/* The inverse cosine table, built once, in a thread-safe way. */
struct InverseCosine {
    double value[8][8];

    InverseCosine()
    {
        for (int x = 0; x < 8; x++) {
            for (int u = 0; u < 8; u++) {
                const double cu = (u == 0) ? (1.0 / std::sqrt(2.0)) : 1.0;
                value[x][u] = cu * std::cos((2 * x + 1) * u * 3.14159265358979323846 / 16.0);
            }
        }
    }
};

const InverseCosine &inverse_cosine()
{
    static const InverseCosine table;
    return table;
}

void jpeg_idct(const float *input, uint8_t *output, int stride)
{
    const double(&cosine)[8][8] = inverse_cosine().value;

    double temp[64];
    for (int y = 0; y < 8; y++) {
        for (int x = 0; x < 8; x++) {
            double sum = 0;
            for (int u = 0; u < 8; u++) {
                sum += cosine[x][u] * input[y * 8 + u];
            }
            temp[y * 8 + x] = sum * 0.5;
        }
    }

    for (int x = 0; x < 8; x++) {
        for (int y = 0; y < 8; y++) {
            double sum = 0;
            for (int v = 0; v < 8; v++) {
                sum += cosine[y][v] * temp[v * 8 + x];
            }
            const int value = static_cast<int>(std::lround(sum * 0.5)) + 128;
            output[static_cast<size_t>(y) * stride + x] = clamp_byte(value);
        }
    }
}

struct JpegComponent {
    int id = 0;
    int h = 1;
    int v = 1;
    int quant = 0;
    int dc_table = 0;
    int ac_table = 0;
    int width = 0;
    int height = 0;
    int stride = 0;
    std::vector<uint8_t> plane;
};

bool decode_jpeg(const uint8_t *data, size_t size, std::vector<uint8_t> &rgb, uint32_t &width,
                 uint32_t &height, std::string &error)
{
    static const int zigzag[64] = {
        0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
        12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
        35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
        58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63};

    uint16_t quant[4][64];
    memset(quant, 0, sizeof(quant));
    bool have_quant[4] = {false, false, false, false};

    JpegHuffman dc_tables[4];
    JpegHuffman ac_tables[4];
    bool have_dc[4] = {false, false, false, false};
    bool have_ac[4] = {false, false, false, false};

    std::vector<JpegComponent> components;

    size_t pos = 2;
    int width_in_blocks = 0;
    int height_in_blocks = 0;
    int max_h = 1;
    int max_v = 1;
    int restart_interval = 0;
    bool have_frame = false;
    bool have_scan = false;

    while (pos + 1 < size) {
        if (data[pos] != 0xff) {
            pos++;
            continue;
        }

        const uint8_t marker = data[pos + 1];
        pos += 2;

        if (marker == 0xd8 || marker == 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
            continue;
        }
        if (marker == 0xff || marker == 0x01) {
            continue;
        }
        if (pos + 2 > size) {
            break;
        }

        const uint16_t length = read_be16(data + pos);
        if (length < 2 || pos + length > size) {
            error = "JPEG block is broken";
            return false;
        }
        const uint8_t *body = data + pos + 2;
        const size_t body_size = length - 2;

        switch (marker) {
            case 0xdb: { /* Quantization table */
                size_t at = 0;
                while (at < body_size) {
                    const int precision = body[at] >> 4;
                    const int id = body[at] & 0x0f;
                    at++;
                    if (id > 3) {
                        error = "JPEG table number is not known";
                        return false;
                    }
                    const size_t need = (precision == 0) ? 64 : 128;
                    if (at + need > body_size) {
                        error = "JPEG quantization table is short";
                        return false;
                    }
                    for (int i = 0; i < 64; i++) {
                        quant[id][i] = (precision == 0) ? body[at + i]
                                                        : read_be16(body + at + i * 2);
                    }
                    have_quant[id] = true;
                    at += need;
                }
                break;
            }

            case 0xc4: { /* Huffman table */
                size_t at = 0;
                while (at + 17 <= body_size) {
                    const int kind = body[at] >> 4;
                    const int id = body[at] & 0x0f;
                    JpegHuffman *table = nullptr;
                    if (kind == 0 && id < 4) {
                        table = &dc_tables[id];
                        have_dc[id] = true;
                    } else if (kind == 1 && id < 4) {
                        table = &ac_tables[id];
                        have_ac[id] = true;
                    } else {
                        error = "JPEG Huffman table is not known";
                        return false;
                    }

                    at++;
                    int total = 0;
                    for (int i = 1; i <= 16; i++) {
                        table->counts[i] = body[at + i - 1];
                        total += table->counts[i];
                    }
                    at += 16;
                    if (total > 256 || at + total > body_size) {
                        error = "JPEG Huffman table is short";
                        return false;
                    }
                    memcpy(table->symbols, body + at, static_cast<size_t>(total));
                    at += static_cast<size_t>(total);
                    table->build();
                }
                break;
            }

            case 0xc0: /* Baseline */
            case 0xc1: { /* Extended sequential */
                if (body_size < 6) {
                    error = "JPEG frame header is short";
                    return false;
                }
                if (body[0] != 8) {
                    error = "only 8-bit JPEG is supported";
                    return false;
                }
                height = read_be16(body + 1);
                width = read_be16(body + 3);
                const int count = body[5];
                if (count < 1 || count > 3) {
                    /* One component is grey, three are YCbCr. CMYK needs colour
                     * conversion we do not do, so it is refused. */
                    error = "unsupported JPEG colour";
                    return false;
                }
                if (body_size < static_cast<size_t>(6 + count * 3)) {
                    error = "JPEG frame header is broken";
                    return false;
                }
                if (bad_size(width, height, error)) {
                    return false;
                }

                components.clear();
                max_h = 1;
                max_v = 1;
                for (int i = 0; i < count; i++) {
                    JpegComponent component;
                    component.id = body[6 + i * 3];
                    component.h = body[7 + i * 3] >> 4;
                    component.v = body[7 + i * 3] & 0x0f;
                    component.quant = body[8 + i * 3];
                    if (component.h < 1 || component.h > 4 || component.v < 1 || component.v > 4) {
                        error = "JPEG sampling is not valid";
                        return false;
                    }
                    if (component.h > max_h) {
                        max_h = component.h;
                    }
                    if (component.v > max_v) {
                        max_v = component.v;
                    }
                    components.push_back(component);
                }

                width_in_blocks = (static_cast<int>(width) + 8 * max_h - 1) / (8 * max_h);
                height_in_blocks = (static_cast<int>(height) + 8 * max_v - 1) / (8 * max_v);

                for (JpegComponent &component : components) {
                    component.stride = width_in_blocks * component.h * 8;
                    component.width = component.stride;
                    component.height = height_in_blocks * component.v * 8;
                    component.plane.assign(static_cast<size_t>(component.width) * component.height, 0);
                }
                have_frame = true;
                break;
            }

            case 0xc2:
                error = "progressive JPEG is not supported";
                return false;

            case 0xdd: /* Restart interval */
                if (body_size >= 2) {
                    restart_interval = read_be16(body);
                }
                break;

            case 0xda: { /* Start of scan */
                if (!have_frame) {
                    error = "JPEG scan comes before the frame header";
                    return false;
                }
                if (have_scan) {
                    error = "JPEG with more than one scan is not supported";
                    return false;
                }
                if (body_size < 1) {
                    error = "JPEG scan header is short";
                    return false;
                }
                const int count = body[0];
                if (count < 1 || body_size < static_cast<size_t>(1 + count * 2 + 3)) {
                    error = "JPEG scan header is broken";
                    return false;
                }
                for (int i = 0; i < count; i++) {
                    const int id = body[1 + i * 2];
                    JpegComponent *found = nullptr;
                    for (JpegComponent &component : components) {
                        if (component.id == id) {
                            found = &component;
                        }
                    }
                    if (found == nullptr) {
                        error = "JPEG scan names a component that is not there";
                        return false;
                    }
                    found->dc_table = body[2 + i * 2] >> 4;
                    found->ac_table = body[2 + i * 2] & 0x0f;
                }

                for (size_t i = 0; i < components.size(); i++) {
                    const JpegComponent &component = components[i];
                    if (!have_quant[component.quant]) {
                        error = "JPEG quantization table is missing";
                        return false;
                    }
                    if (component.dc_table > 3 || component.ac_table > 3 ||
                        !have_dc[component.dc_table] || !have_ac[component.ac_table]) {
                        error = "JPEG Huffman table is missing";
                        return false;
                    }
                }

                /* The scan data starts here. */
                size_t scan_start = pos + length;
                size_t scan_end = scan_start;
                while (scan_end + 1 < size) {
                    if (data[scan_end] == 0xff) {
                        const uint8_t next = data[scan_end + 1];
                        if (next != 0x00 && !(next >= 0xd0 && next <= 0xd7) && next != 0xff) {
                            break;
                        }
                        scan_end += 2;
                        continue;
                    }
                    scan_end++;
                }

                JpegBits bits;
                bits.data = data;
                bits.size = scan_end;
                bits.pos = scan_start;

                int previous_dc[4] = {0, 0, 0, 0};
                int mcu_count = 0;

                for (int row = 0; row < height_in_blocks; row++) {
                    for (int column = 0; column < width_in_blocks; column++) {
                        if (restart_interval > 0 && mcu_count > 0 &&
                            (mcu_count % restart_interval) == 0) {
                            /* Skip to the next restart marker. */
                            bits.align();
                            while (bits.pos + 1 < bits.size) {
                                if (bits.data[bits.pos] == 0xff &&
                                    bits.data[bits.pos + 1] >= 0xd0 && bits.data[bits.pos + 1] <= 0xd7) {
                                    bits.pos += 2;
                                    break;
                                }
                                bits.pos++;
                            }
                            for (int i = 0; i < 4; i++) {
                                previous_dc[i] = 0;
                            }
                        }
                        mcu_count++;

                        for (size_t index = 0; index < components.size(); index++) {
                            JpegComponent &component = components[index];
                            for (int by = 0; by < component.v; by++) {
                                for (int bx = 0; bx < component.h; bx++) {
                                    float block[64];
                                    memset(block, 0, sizeof(block));

                                    const int dc_length =
                                        jpeg_decode_symbol(bits, dc_tables[component.dc_table]);
                                    if (dc_length < 0 || dc_length > 16) {
                                        error = "JPEG scan data is broken";
                                        return false;
                                    }
                                    const int dc_value =
                                        jpeg_extend(bits.bits(dc_length), dc_length);
                                    previous_dc[index] += dc_value;
                                    const int q = previous_dc[index];
                                    block[0] = static_cast<float>(
                                        q * static_cast<int>(quant[component.quant][0]));

                                    int at = 1;
                                    while (at < 64) {
                                        const int symbol =
                                            jpeg_decode_symbol(bits, ac_tables[component.ac_table]);
                                        if (symbol < 0) {
                                            error = "JPEG scan data is broken";
                                            return false;
                                        }
                                        const int run = symbol >> 4;
                                        const int size_of = symbol & 0x0f;
                                        if (size_of == 0) {
                                            if (run != 15) {
                                                break;
                                            }
                                            at += 16;
                                            continue;
                                        }
                                        at += run;
                                        if (at > 63) {
                                            break;
                                        }
                                        const int value =
                                            jpeg_extend(bits.bits(size_of), size_of);
                                        const int natural = zigzag[at];
                                        block[natural] = static_cast<float>(
                                            value * static_cast<int>(quant[component.quant][at]));
                                        at++;
                                    }

                                    const int out_x = (column * component.h + bx) * 8;
                                    const int out_y = (row * component.v + by) * 8;
                                    if (out_x + 8 <= component.width && out_y + 8 <= component.height) {
                                        jpeg_idct(block, component.plane.data() +
                                                             static_cast<size_t>(out_y) * component.stride + out_x,
                                                  component.stride);
                                    }
                                }
                            }
                        }
                    }
                }

                have_scan = true;
                pos = scan_end;
                continue;
            }

            case 0xd9: /* End of image */
                pos = size;
                break;

            default:
                break;
        }

        pos += length;
    }

    if (!have_scan || components.empty()) {
        error = "JPEG has no picture data";
        return false;
    }

    /* Write the picture in RGB. Chroma is copied, not filtered. */
    rgb.assign(static_cast<size_t>(width) * height * 3, 0);

    const bool colour = components.size() >= 3;
    const JpegComponent &luma = components[0];
    const JpegComponent &cb = colour ? components[1] : components[0];
    const JpegComponent &cr = colour ? components[2] : components[0];

    for (uint32_t y = 0; y < height; y++) {
        for (uint32_t x = 0; x < width; x++) {
            const size_t luma_at = static_cast<size_t>(y) * luma.stride + x;
            if (luma_at >= luma.plane.size()) {
                continue;
            }
            const int y_value = luma.plane[luma_at];

            int cb_value = 128;
            int cr_value = 128;
            if (colour) {
                const uint32_t cb_x = x * static_cast<uint32_t>(cb.h) / static_cast<uint32_t>(max_h);
                const uint32_t cb_y = y * static_cast<uint32_t>(cb.v) / static_cast<uint32_t>(max_v);
                const size_t at = static_cast<size_t>(cb_y) * cb.stride + cb_x;
                if (at < cb.plane.size()) {
                    cb_value = cb.plane[at];
                }
                const uint32_t cr_x = x * static_cast<uint32_t>(cr.h) / static_cast<uint32_t>(max_h);
                const uint32_t cr_y = y * static_cast<uint32_t>(cr.v) / static_cast<uint32_t>(max_v);
                const size_t cr_at = static_cast<size_t>(cr_y) * cr.stride + cr_x;
                if (cr_at < cr.plane.size()) {
                    cr_value = cr.plane[cr_at];
                }
            }

            const double cb_d = cb_value - 128;
            const double cr_d = cr_value - 128;
            const int red = static_cast<int>(std::lround(y_value + 1.402 * cr_d));
            const int green =
                static_cast<int>(std::lround(y_value - 0.344136 * cb_d - 0.714136 * cr_d));
            const int blue = static_cast<int>(std::lround(y_value + 1.772 * cb_d));

            const size_t at = (static_cast<size_t>(y) * width + x) * 3;
            rgb[at + 0] = clamp_byte(red);
            rgb[at + 1] = clamp_byte(green);
            rgb[at + 2] = clamp_byte(blue);
        }
    }

    return true;
}

} // namespace

namespace lg {

bool decode_image_rgb(const uint8_t *data, size_t size, std::vector<uint8_t> &rgb,
                      uint32_t &width, uint32_t &height, std::string &error)
{
    rgb.clear();
    width = 0;
    height = 0;

    if (data == nullptr || size < 2) {
        error = "image data is empty";
        return false;
    }

    if (size >= 8 && memcmp(data, "\x89PNG\r\n\x1a\n", 8) == 0) {
        return decode_png(data, size, rgb, width, height, error);
    }
    if (size >= 2 && data[0] == 'B' && data[1] == 'M') {
        return decode_bmp(data, size, rgb, width, height, error);
    }
    if (size >= 6 && (memcmp(data, "GIF87a", 6) == 0 || memcmp(data, "GIF89a", 6) == 0)) {
        return decode_gif(data, size, rgb, width, height, error);
    }
    if (size >= 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff) {
        return decode_jpeg(data, size, rgb, width, height, error);
    }

    error = "unsupported image format";
    return false;
}

} // namespace lg
