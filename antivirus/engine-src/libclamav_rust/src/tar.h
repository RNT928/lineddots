/*
 *  A small reader for tar archives. CVD files hold one.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#ifndef LINED_GUARD_LIBCLAMAV_TAR_H
#define LINED_GUARD_LIBCLAMAV_TAR_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace lg {

/* One file or folder in a tar archive. */
struct TarEntry {
    std::string name;
    std::vector<uint8_t> data;
    bool is_directory = false;
};

/* Read a tar archive from memory. Returns false and sets error on bad input. */
bool tar_read(const uint8_t *data, size_t size, std::vector<TarEntry> &out, std::string &error);

} // namespace lg

#endif
