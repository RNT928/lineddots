/*
 *  Shared helpers for the C++ engine library.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#ifndef LINED_GUARD_LIBCLAMAV_INTERNAL_H
#define LINED_GUARD_LIBCLAMAV_INTERNAL_H

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "clamav_rust.h"

/* The error a C caller gets back. It owns its text. */
struct FFIError {
    std::string text;
};

namespace lg {

/* Copy a C string. NULL gives an empty string. */
std::string str(const char *text);

/* Make an error for the C side. The caller owns it. */
FFIError *make_error(const std::string &text);

/* Set *err and return false. */
bool fail(FFIError **err, const std::string &text);
bool fail(FFIError **err, const char *text);

/* Copy a text into memory the C side can free with ffi_cstring_free(). */
char *dup_for_c(const std::string &text);

/* Read a whole file. */
bool read_file(const std::string &path, std::vector<uint8_t> &out, std::string &error);

/* Write a whole file. */
bool write_file(const std::string &path, const void *data, size_t size, std::string &error);

/* Join a folder and a name with one separator. */
std::string join_path(const std::string &folder, const std::string &name);

/* Folder part of a path, without the last name. */
std::string parent_path(const std::string &path);

/* Last name of a path. */
std::string file_name(const std::string &path);

/* Lower case copy. */
std::string lower(std::string text);

bool ends_with(const std::string &text, const std::string &suffix);

/* Make a folder, and its parents. */
bool make_folder(const std::string &path, std::string &error);

/* Remove a folder and all that is inside it. */
void remove_tree(const std::string &path);

/* Bytes of a file inside memory. */
struct Slice {
    const uint8_t *data = nullptr;
    size_t size = 0;

    bool has(size_t offset, size_t len) const { return offset <= size && len <= size - offset; }
    const uint8_t *at(size_t offset) const { return data + offset; }
};

} // namespace lg

#endif
