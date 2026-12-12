/*
 *  Small image decoders, used to make image fuzzy hashes.
 *
 *  Copyright (C) 2022-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#ifndef LINED_GUARD_LIBCLAMAV_IMAGE_DECODE_H
#define LINED_GUARD_LIBCLAMAV_IMAGE_DECODE_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace lg {

/* Decode an image to 8-bit RGB, with the alpha channel dropped.
 * rgb holds width * height * 3 bytes when the call succeeds.
 * Returns false and sets error when the format is not known or the data is bad. */
bool decode_image_rgb(const uint8_t *data, size_t size, std::vector<uint8_t> &rgb,
                      uint32_t &width, uint32_t &height, std::string &error);

} // namespace lg

#endif
