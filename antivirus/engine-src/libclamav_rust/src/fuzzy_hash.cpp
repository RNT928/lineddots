/*
 *  Image fuzzy hashes: storage, lookup, and the hash calculation.
 *
 *  This is the C++ form of fuzzy_hash.rs. The steps of the calculation follow
 *  the Rust code, including the order in which it moves its buffers: the values
 *  it takes the low-frequency block from are the resized grey pixels.
 *
 *  Copyright (C) 2022-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "image_decode.h"
#include "internal.h"

extern "C" {
#include "matcher-ac.h"
}

namespace {

const size_t kHashSize = 8;
const size_t kSide = 32;
const size_t kLowFreq = 8;

/* One signature that uses a fuzzy hash. */
struct FuzzyHashMeta {
    uint32_t lsig_id = 0;
    uint32_t subsig_id = 0;
};

/* The 8-byte hashes, each with the signatures that use it. */
struct FuzzyHashMap {
    std::map<uint64_t, std::vector<FuzzyHashMeta>> entries;
};

FuzzyHashMap *self(void *fuzzy_hashmap)
{
    return static_cast<FuzzyHashMap *>(fuzzy_hashmap);
}

uint64_t key_of(const uint8_t *hash)
{
    uint64_t key = 0;
    for (size_t i = 0; i < kHashSize; i++) {
        key = (key << 8) | hash[i];
    }
    return key;
}

bool hex_to_hash(const std::string &text, uint8_t *hash)
{
    if (text.size() != kHashSize * 2) {
        return false;
    }
    for (size_t i = 0; i < kHashSize; i++) {
        int high = 0;
        int low = 0;
        for (int half = 0; half < 2; half++) {
            const char letter = text[i * 2 + static_cast<size_t>(half)];
            int value = -1;
            if (letter >= '0' && letter <= '9') {
                value = letter - '0';
            } else if (letter >= 'a' && letter <= 'f') {
                value = letter - 'a' + 10;
            } else if (letter >= 'A' && letter <= 'F') {
                value = letter - 'A' + 10;
            }
            if (value < 0) {
                return false;
            }
            if (half == 0) {
                high = value;
            } else {
                low = value;
            }
        }
        hash[i] = static_cast<uint8_t>((high << 4) | low);
    }
    return true;
}

/* The Lanczos3 kernel the `image` crate uses. */
double lanczos3(double x)
{
    if (x == 0.0) {
        return 1.0;
    }
    if (x < -3.0 || x > 3.0) {
        return 0.0;
    }
    const double pix = x * 3.14159265358979323846;
    return 3.0 * std::sin(pix) * std::sin(pix / 3.0) / (pix * pix);
}

/* Shrink rows of a grey picture, the way image::imageops does it: weights from
 * the kernel, scaled by the size ratio, and a cut to 0..255 per pass. */
std::vector<uint8_t> shrink_horizontal(const std::vector<uint8_t> &source, uint32_t width,
                                       uint32_t height, uint32_t new_width)
{
    std::vector<uint8_t> out(static_cast<size_t>(new_width) * height, 0);

    const double ratio = static_cast<double>(width) / static_cast<double>(new_width);
    const double sratio = ratio < 1.0 ? 1.0 : ratio;
    const double support = 3.0 * sratio;

    for (uint32_t x = 0; x < new_width; x++) {
        const double centre = (static_cast<double>(x) + 0.5) * ratio;
        const double left_edge = centre - support;
        const double right_edge = centre + support;

        long left = static_cast<long>(std::floor(left_edge));
        long right = static_cast<long>(std::ceil(right_edge));
        if (left < 0) {
            left = 0;
        }
        if (right > static_cast<long>(width)) {
            right = static_cast<long>(width);
        }

        std::vector<double> weights;
        double total = 0.0;
        for (long i = left; i < right; i++) {
            const double weight = lanczos3((static_cast<double>(i) - centre + 0.5) / sratio);
            weights.push_back(weight);
            total += weight;
        }
        if (total == 0.0) {
            total = 1.0;
        }

        for (uint32_t y = 0; y < height; y++) {
            double sum = 0.0;
            for (long i = left; i < right; i++) {
                sum += static_cast<double>(source[static_cast<size_t>(y) * width + static_cast<uint32_t>(i)]) *
                       weights[static_cast<size_t>(i - left)];
            }
            double value = sum / total;
            if (value < 0.0) {
                value = 0.0;
            }
            if (value > 255.0) {
                value = 255.0;
            }
            out[static_cast<size_t>(y) * new_width + x] = static_cast<uint8_t>(value);
        }
    }

    return out;
}

std::vector<uint8_t> shrink_vertical(const std::vector<uint8_t> &source, uint32_t width,
                                     uint32_t height, uint32_t new_height)
{
    std::vector<uint8_t> out(static_cast<size_t>(width) * new_height, 0);

    const double ratio = static_cast<double>(height) / static_cast<double>(new_height);
    const double sratio = ratio < 1.0 ? 1.0 : ratio;
    const double support = 3.0 * sratio;

    for (uint32_t y = 0; y < new_height; y++) {
        const double centre = (static_cast<double>(y) + 0.5) * ratio;
        long top = static_cast<long>(std::floor(centre - support));
        long bottom = static_cast<long>(std::ceil(centre + support));
        if (top < 0) {
            top = 0;
        }
        if (bottom > static_cast<long>(height)) {
            bottom = static_cast<long>(height);
        }

        std::vector<double> weights;
        double total = 0.0;
        for (long i = top; i < bottom; i++) {
            const double weight = lanczos3((static_cast<double>(i) - centre + 0.5) / sratio);
            weights.push_back(weight);
            total += weight;
        }
        if (total == 0.0) {
            total = 1.0;
        }

        for (uint32_t x = 0; x < width; x++) {
            double sum = 0.0;
            for (long i = top; i < bottom; i++) {
                sum += static_cast<double>(source[static_cast<size_t>(i) * width + x]) *
                       weights[static_cast<size_t>(i - top)];
            }
            double value = sum / total;
            if (value < 0.0) {
                value = 0.0;
            }
            if (value > 255.0) {
                value = 255.0;
            }
            out[static_cast<size_t>(y) * width + x] = static_cast<uint8_t>(value);
        }
    }

    return out;
}

/* Grey picture at 32 by 32, with the same grey weights as Pillow. */
bool make_small_grey(const std::vector<uint8_t> &rgb, uint32_t width, uint32_t height,
                     std::array<float, kSide * kSide> &target)
{
    if (width == 0 || height == 0 || rgb.size() < static_cast<size_t>(width) * height * 3) {
        return false;
    }

    std::vector<uint8_t> grey(static_cast<size_t>(width) * height, 0);
    for (size_t i = 0; i < grey.size(); i++) {
        const double red = rgb[i * 3 + 0];
        const double green = rgb[i * 3 + 1];
        const double blue = rgb[i * 3 + 2];
        const double value = 0.299 * red + 0.587 * green + 0.114 * blue;
        grey[i] = static_cast<uint8_t>(std::lround(value));
    }

    std::vector<uint8_t> rows = shrink_horizontal(grey, width, height, static_cast<uint32_t>(kSide));
    std::vector<uint8_t> both = shrink_vertical(rows, static_cast<uint32_t>(kSide), height,
                                                static_cast<uint32_t>(kSide));

    for (size_t i = 0; i < target.size(); i++) {
        target[i] = static_cast<float>(both[i]);
    }
    return true;
}

void transpose(const float *input, float *output, size_t width, size_t height)
{
    for (size_t y = 0; y < height; y++) {
        for (size_t x = 0; x < width; x++) {
            output[x * height + y] = input[y * width + x];
        }
    }
}

/* The cosine table, built once. A function-local static is filled once, in a
 * thread-safe way, on every compiler we use. */
struct CosineTable {
    double value[kSide][kSide];

    CosineTable()
    {
        for (size_t k = 0; k < kSide; k++) {
            for (size_t n = 0; n < kSide; n++) {
                value[k][n] = std::cos(3.14159265358979323846 / static_cast<double>(kSide) *
                                       (static_cast<double>(n) + 0.5) * static_cast<double>(k));
            }
        }
    }
};

const CosineTable &cosine_table()
{
    static const CosineTable table;
    return table;
}

/* DCT-II of 32 values. The overall scale does not matter for the median test,
 * so the plain form is used. */
void dct2(const float *input, float *output)
{
    const CosineTable &table = cosine_table();

    for (size_t k = 0; k < kSide; k++) {
        double sum = 0.0;
        for (size_t n = 0; n < kSide; n++) {
            sum += table.value[k][n] * static_cast<double>(input[n]);
        }
        output[k] = static_cast<float>(sum);
    }
}

/* The eight bytes of an image fuzzy hash. */
bool hash_picture(const uint8_t *data, size_t size, uint8_t *hash_out)
{
    std::vector<uint8_t> rgb;
    uint32_t width = 0;
    uint32_t height = 0;
    std::string error;

    if (!lg::decode_image_rgb(data, size, rgb, width, height, error)) {
        return false;
    }

    std::array<float, kSide * kSide> first;
    if (!make_small_grey(rgb, width, height, first)) {
        return false;
    }

    std::array<float, kSide * kSide> second;
    second.fill(0.0f);

    transpose(first.data(), second.data(), kSide, kSide);
    for (size_t row = 0; row < kSide; row++) {
        dct2(second.data() + row * kSide, first.data() + row * kSide);
    }
    for (float &value : second) {
        value *= 2.0f;
    }

    transpose(second.data(), first.data(), kSide, kSide);
    for (size_t row = 0; row < kSide; row++) {
        dct2(first.data() + row * kSide, second.data() + row * kSide);
    }
    for (float &value : first) {
        value *= 2.0f;
    }

    /* The top-left 8 by 8 values, in the order the Rust code reads them. */
    std::array<float, kLowFreq * kLowFreq> low{};
    size_t at = 0;
    for (size_t row = 0; row < kLowFreq; row++) {
        for (size_t column = 0; column < kLowFreq; column++) {
            low[at++] = first[row * kSide + column];
        }
    }

    std::array<float, kLowFreq * kLowFreq> sorted = low;
    std::sort(sorted.begin(), sorted.end());
    const float median = (sorted[31] + sorted[32]) / 2.0f;

    /* One bit per value, 1 when it is above the median. The first bit of each
     * group of eight becomes the top bit of the byte. */
    for (size_t byte = 0; byte < kHashSize; byte++) {
        uint8_t value = 0;
        for (size_t bit = 0; bit < 8; bit++) {
            const float number = low[byte * 8 + bit];
            if (number > median) {
                value = static_cast<uint8_t>(value | (1u << (7 - bit)));
            }
        }
        hash_out[byte] = value;
    }

    return true;
}

} // namespace

extern "C" {

bool fuzzy_hash_calculate_image(const uint8_t *file_bytes, size_t file_size, uint8_t *hash_out,
                                size_t hash_out_len, FFIError **err)
{
    try {
        if (hash_out == nullptr) {
            return lg::fail(err, "hash_out parameter is NULL");
        }
        if (file_bytes == nullptr) {
            return lg::fail(err, "file_bytes parameter is NULL");
        }
        if (hash_out_len < kHashSize) {
            return lg::fail(err, "hash_bytes output parameter too small to hold the hash: " +
                                     std::to_string(hash_out_len) + " < " +
                                     std::to_string(kHashSize));
        }

        if (!hash_picture(file_bytes, file_size, hash_out)) {
            return lg::fail(err, "Failed to load image");
        }
        return true;
    } catch (const std::exception &error) {
        return lg::fail(err, std::string("Failed to load image: ") + error.what());
    } catch (...) {
        return lg::fail(err, "Failed to load image due to a bug in the image decoder");
    }
}

void *fuzzy_hashmap_new(void)
{
    try {
        return static_cast<void *>(new FuzzyHashMap());
    } catch (...) {
        return nullptr;
    }
}

void fuzzy_hash_free_hashmap(void *fuzzy_hashmap)
{
    delete self(fuzzy_hashmap);
}

bool fuzzy_hash_check(void *fuzzy_hashmap, struct cli_ac_data *mdata,
                      image_fuzzy_hash_t image_fuzzy_hash)
{
    if (fuzzy_hashmap == nullptr) {
        return false;
    }

    const uint64_t key = key_of(image_fuzzy_hash.hash);
    FuzzyHashMap *map = self(fuzzy_hashmap);
    const auto found = map->entries.find(key);
    if (found != map->entries.end()) {
        for (const FuzzyHashMeta &meta : found->second) {
            lsig_increment_subsig_match(mdata, meta.lsig_id, meta.subsig_id);
        }
    }
    return true;
}

bool fuzzy_hash_load_subsignature(void *fuzzy_hashmap, const char *hexsig, uint32_t lsig_id,
                                 uint32_t subsig_id, FFIError **err)
{
    try {
        if (hexsig == nullptr) {
            return lg::fail(err, "hexsig parameter is NULL");
        }
        if (fuzzy_hashmap == nullptr) {
            return lg::fail(err, "fuzzy_hashmap parameter is NULL");
        }

        const std::string text = hexsig;

        size_t first = text.find('#');
        if (first == std::string::npos) {
            return lg::fail(err, "Invalid format");
        }
        const std::string algorithm = text.substr(0, first);

        size_t second = text.find('#', first + 1);
        std::string hash_text;
        std::string distance_text;
        bool has_distance = false;

        if (second == std::string::npos) {
            hash_text = text.substr(first + 1);
        } else {
            hash_text = text.substr(first + 1, second - first - 1);
            distance_text = text.substr(second + 1);
            has_distance = true;
        }

        uint32_t distance = 0;
        if (has_distance) {
            bool good = !distance_text.empty();
            for (char letter : distance_text) {
                if (letter < '0' || letter > '9') {
                    good = false;
                }
            }
            if (!good) {
                return lg::fail(err, "Failed to convert hamming distance to unsigned 32bit integer: " +
                                         distance_text);
            }
            distance = static_cast<uint32_t>(std::stoul(distance_text));
        }

        if (distance != 0) {
            return lg::fail(err, "Invalid hamming distance: " + std::to_string(distance));
        }

        if (algorithm != "fuzzy_img") {
            return lg::fail(err, "Unknown algorithm: " + algorithm);
        }

        if (hash_text.size() != kHashSize * 2) {
            return lg::fail(err, "ImageFuzzyHash hash must be 16 characters in length");
        }

        uint8_t hash[kHashSize];
        if (!hex_to_hash(hash_text, hash)) {
            return lg::fail(err, "Invalid hash: " + hash_text);
        }

        FuzzyHashMeta meta;
        meta.lsig_id = lsig_id;
        meta.subsig_id = subsig_id;
        self(fuzzy_hashmap)->entries[key_of(hash)].push_back(meta);
        return true;
    } catch (const std::exception &error) {
        return lg::fail(err, std::string("Invalid hash: ") + error.what());
    } catch (...) {
        return lg::fail(err, "Invalid hash");
    }
}

} // extern "C"
