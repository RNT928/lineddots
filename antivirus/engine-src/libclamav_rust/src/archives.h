/*
 *  File and folder helpers, and the archive readers the scanners use.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#ifndef LINED_GUARD_LIBCLAMAV_ARCHIVES_H
#define LINED_GUARD_LIBCLAMAV_ARCHIVES_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace lg {

/* One file found inside another file. */
struct ArchiveEntry {
    std::string name;
    std::vector<uint8_t> data;
    uint64_t compressed_size = 0;
    uint64_t uncompressed_size = 0;
    uint32_t crc = 0;
    size_t filepos = 0;
    bool is_directory = false;
    bool is_encrypted = false;
    bool unsupported = false; /* A compression method we cannot read. */
};

/* OneNote: put the files embedded in a OneNote file into out.
 * Returns false and sets error when the file is not a OneNote file. */
bool onenote_extract(const uint8_t *data, size_t size, const std::string &source_name,
                     std::vector<ArchiveEntry> &out, std::string &error);

/* ALZ (AlZip): put the files in the archive into out.
 * Returns false and sets error when the file is not an ALZ archive. */
bool alz_extract(const uint8_t *data, size_t size, std::vector<ArchiveEntry> &out, std::string &error);

/* LHA/LZH: put the files in the archive into out.
 * Returns false and sets error when the file is not an LHA/LZH archive. */
bool lha_extract(const uint8_t *data, size_t size, std::vector<ArchiveEntry> &out, std::string &error);

/* True when the archive reader reported a parse error, and the scan should
 * answer CL_EFORMAT after the files that did come out were scanned. */

} // namespace lg

#endif
