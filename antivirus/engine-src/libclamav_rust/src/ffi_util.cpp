/*
 *  Error objects and small helpers shared by the C++ engine library.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <system_error>

#include "internal.h"

namespace lg {

std::string str(const char *text)
{
    if (text == nullptr) {
        return std::string();
    }
    return std::string(text);
}

FFIError *make_error(const std::string &text)
{
    FFIError *err = new FFIError();
    err->text = text;
    return err;
}

bool fail(FFIError **err, const std::string &text)
{
    if (err == nullptr) {
        return false;
    }
    *err = make_error(text);
    return false;
}

bool fail(FFIError **err, const char *text)
{
    return fail(err, std::string(text));
}

char *dup_for_c(const std::string &text)
{
    char *copy = static_cast<char *>(malloc(text.size() + 1));
    if (copy == nullptr) {
        return nullptr;
    }
    memcpy(copy, text.c_str(), text.size() + 1);
    return copy;
}

bool read_file(const std::string &path, std::vector<uint8_t> &out, std::string &error)
{
    std::ifstream file(path, std::ios::binary);
    if (!file) {
        error = "cannot open " + path;
        return false;
    }

    file.seekg(0, std::ios::end);
    std::streamoff size = file.tellg();
    if (size < 0) {
        error = "cannot read " + path;
        return false;
    }
    file.seekg(0, std::ios::beg);

    out.resize(static_cast<size_t>(size));
    if (size > 0) {
        file.read(reinterpret_cast<char *>(out.data()), size);
        if (!file) {
            error = "cannot read " + path;
            return false;
        }
    }
    return true;
}

bool write_file(const std::string &path, const void *data, size_t size, std::string &error)
{
    std::ofstream file(path, std::ios::binary | std::ios::trunc);
    if (!file) {
        error = "cannot create " + path;
        return false;
    }
    if (size > 0) {
        file.write(static_cast<const char *>(data), static_cast<std::streamsize>(size));
        if (!file) {
            error = "cannot write " + path;
            return false;
        }
    }
    return true;
}

std::string join_path(const std::string &folder, const std::string &name)
{
    if (folder.empty()) {
        return name;
    }
    char last = folder[folder.size() - 1];
    if (last == '/' || last == '\\') {
        return folder + name;
    }
    return folder + "/" + name;
}

std::string parent_path(const std::string &path)
{
    size_t cut = path.find_last_of("/\\");
    if (cut == std::string::npos) {
        return std::string();
    }
    return path.substr(0, cut);
}

std::string file_name(const std::string &path)
{
    size_t cut = path.find_last_of("/\\");
    if (cut == std::string::npos) {
        return path;
    }
    return path.substr(cut + 1);
}

std::string lower(std::string text)
{
    for (char &letter : text) {
        if (letter >= 'A' && letter <= 'Z') {
            letter = static_cast<char>(letter - 'A' + 'a');
        }
    }
    return text;
}

bool ends_with(const std::string &text, const std::string &suffix)
{
    if (suffix.size() > text.size()) {
        return false;
    }
    return text.compare(text.size() - suffix.size(), suffix.size(), suffix) == 0;
}

bool make_folder(const std::string &path, std::string &error)
{
    std::error_code code;
    std::filesystem::create_directories(std::filesystem::path(path), code);
    if (code) {
        error = "cannot create folder " + path + ": " + code.message();
        return false;
    }
    return true;
}

void remove_tree(const std::string &path)
{
    std::error_code code;
    std::filesystem::remove_all(std::filesystem::path(path), code);
}

} // namespace lg

extern "C" {

const char *ffierror_fmt(FFIError *err)
{
    if (err == nullptr) {
        return "<no error>";
    }
    return err->text.c_str();
}

void ffierror_free(FFIError *err)
{
    delete err;
}

void ffi_cstring_free(char *cstring)
{
    free(cstring);
}

} // extern "C"
