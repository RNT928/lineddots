/*
 *  File helpers that the C code calls.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <filesystem>
#include <system_error>

#include "internal.h"

#ifdef _WIN32
#include <windows.h>
#endif

namespace {

/* Delete the files that match one simple pattern: a folder, and a name with
 * '*' and '?' in it. */
bool remove_matching_files(const std::string &pattern, std::string &error)
{
    const std::string folder = lg::parent_path(pattern);
    const std::string mask = lg::file_name(pattern);

    std::error_code code;
    std::filesystem::path start(folder.empty() ? std::string(".") : folder);

    std::filesystem::directory_iterator it(start, code);
    if (code) {
        error = "cannot read folder " + start.string() + ": " + code.message();
        return false;
    }

    for (const std::filesystem::directory_entry &entry : it) {
        const std::string name = entry.path().filename().string();
        if (name.empty()) {
            continue;
        }

        /* Simple match: '*' takes any run of letters, '?' takes one. */
        bool matched = true;
        size_t n = 0;
        size_t m = 0;
        while (n < name.size()) {
            if (m < mask.size() && mask[m] == '*') {
                if (m + 1 == mask.size()) {
                    m = mask.size();
                    n = name.size();
                    break;
                }
                size_t next = name.find(mask[m + 1], n);
                if (next == std::string::npos) {
                    matched = false;
                    break;
                }
                n = next;
                m += 1;
                continue;
            }
            if (m >= mask.size()) {
                matched = false;
                break;
            }
            if (mask[m] != '?' && mask[m] != name[n]) {
                matched = false;
                break;
            }
            n += 1;
            m += 1;
        }
        if (matched && m != mask.size()) {
            matched = false;
        }
        if (!matched) {
            continue;
        }

        std::error_code remove_code;
        std::filesystem::remove(entry.path(), remove_code);
        if (remove_code) {
            error = "cannot delete " + entry.path().string() + ": " + remove_code.message();
            return false;
        }
    }

    return true;
}

} // namespace

extern "C" {

bool glob_rm(const char *glob_str, FFIError **err)
{
    if (glob_str == nullptr) {
        return lg::fail(err, "glob_rm: glob_str is NULL");
    }

    std::string error;
    if (!remove_matching_files(glob_str, error)) {
        return lg::fail(err, error);
    }
    return true;
}

bool mkdir_w32(const char *path, FFIError **err)
{
    if (path == nullptr) {
        return lg::fail(err, "mkdir_w32: path is NULL");
    }

    std::string error;
    if (!lg::make_folder(path, error)) {
        return lg::fail(err, error);
    }
    return true;
}

} // extern "C"
