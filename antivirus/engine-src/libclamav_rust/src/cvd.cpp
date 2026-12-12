/*
 *  CVD files: the ClamAV signature database format.
 *
 *  A CVD file is a 512-byte text header, then a tar archive of the signature
 *  files, either compressed with gzip or not, and a detached signature in a
 *  file next to it.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <cstdio>
#include <cstring>
#include <exception>
#include <filesystem>
#include <string>
#include <system_error>
#include <vector>

#include <zlib.h>
#include <openssl/evp.h>

#include "codesign.h"
#include "internal.h"
#include "tar.h"

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

extern "C" {
/* From the engine. Declared here so the C headers are not pulled into C++. */
cl_error_t cli_versig(const char *md5, const char *dsig);
void cli_dbgmsg(const char *str, ...);
void cli_warnmsg(const char *str, ...);
void cli_errmsg(const char *str, ...);
}

namespace {

const size_t kHeaderSize = 512;
const char *const kMagic = "Lined Guard-VDB";

struct Cvd {
    std::string name;
    std::string path;
    std::string builder;
    std::string md5;      /* Empty when the header has none. */
    std::string rsa_dsig; /* Empty when the header has none. */
    uint64_t time_creation = 0;
    uint32_t version = 0;
    uint32_t num_sigs = 0;
    uint32_t min_flevel = 0;
    bool is_compressed = true;
    int file_descriptor = -1;
    void *file_handle = nullptr;
};

Cvd *as_cvd(const void *pointer)
{
    return const_cast<Cvd *>(static_cast<const Cvd *>(pointer));
}

/* Turn a path into its full form. A path that does not exist is an error. */
bool full_path(const std::string &path, std::string &out, const char *what, std::string &error)
{
    std::error_code code;
    std::filesystem::path full = std::filesystem::canonical(std::filesystem::path(path), code);
    if (code) {
        error = std::string(what) + ": " + path + ": " + code.message();
        return false;
    }
    out = full.string();
    return true;
}

/* The part of the file name before the first '-' or '.'. */
std::string database_name(const std::string &path)
{
    std::string stem = std::filesystem::path(path).stem().string();
    const size_t cut = stem.find_first_of("-.");
    if (cut != std::string::npos) {
        stem = stem.substr(0, cut);
    }
    return stem;
}

std::string field_text(const std::vector<uint8_t> &header, size_t start, size_t length)
{
    return std::string(reinterpret_cast<const char *>(header.data() + start), length);
}

/* Split the header on ':'. There are nine fields we need. */
std::vector<std::pair<size_t, size_t>> split_header(const std::vector<uint8_t> &header)
{
    std::vector<std::pair<size_t, size_t>> fields;
    size_t start = 0;
    for (size_t i = 0; i < header.size(); i++) {
        if (header[i] == ':') {
            fields.emplace_back(start, i - start);
            start = i + 1;
        }
    }
    fields.emplace_back(start, header.size() - start);
    return fields;
}

bool parse_u32(const std::string &text, uint32_t &out, const char *what, std::string &error)
{
    if (text.empty()) {
        error = std::string("Invalid CVD file: ") + what + " is empty";
        return false;
    }

    uint64_t value = 0;
    for (char letter : text) {
        if (letter < '0' || letter > '9') {
            error = std::string("Invalid CVD file: ") + what + " is not a number: " + text;
            return false;
        }
        value = value * 10 + static_cast<uint64_t>(letter - '0');
        if (value > 0xFFFFFFFFULL) {
            error = std::string("Invalid CVD file: ") + what + " is too large: " + text;
            return false;
        }
    }

    out = static_cast<uint32_t>(value);
    return true;
}

bool parse_u64(const std::string &text, uint64_t &out, const char *what, std::string &error)
{
    if (text.empty()) {
        error = std::string("Invalid CVD file: ") + what + " is empty";
        return false;
    }

    uint64_t value = 0;
    for (char letter : text) {
        if (letter < '0' || letter > '9') {
            error = std::string("Invalid CVD file: ") + what + " is not a number: " + text;
            return false;
        }
        const uint64_t before = value;
        value = value * 10 + static_cast<uint64_t>(letter - '0');
        if (value / 10 != before && before != 0) {
            error = std::string("Invalid CVD file: ") + what + " is too large: " + text;
            return false;
        }
    }

    out = value;
    return true;
}

std::string trim_end(const std::string &text)
{
    size_t end = text.size();
    while (end > 0) {
        const char letter = text[end - 1];
        if (letter == ' ' || letter == '\t' || letter == '\r' || letter == '\n' || letter == '\0') {
            end--;
            continue;
        }
        break;
    }
    return text.substr(0, end);
}

/* Read the header of an open CVD file. */
bool parse_header(const std::string &path, Cvd &cvd, std::string &error)
{
    std::vector<uint8_t> bytes;
    if (!lg::read_file(path, bytes, error)) {
        error = "Failed to open file: " + path;
        return false;
    }
    if (bytes.size() < kHeaderSize) {
        error = "File is smaller than 512-byte CVD header";
        return false;
    }

    if (bytes.size() < kHeaderSize + 7) {
        error = "Can't read first 7 bytes of the tar file following the header.";
        return false;
    }

    /* An uncompressed CVD starts with the COPYING file of its tar archive. */
    cvd.is_compressed = true;
    if (memcmp(bytes.data() + kHeaderSize, "COPYING", 7) == 0) {
        cvd.is_compressed = false;
    }

    std::vector<uint8_t> header(bytes.begin(), bytes.begin() + static_cast<std::ptrdiff_t>(kHeaderSize));
    const std::vector<std::pair<size_t, size_t>> fields = split_header(header);
    if (fields.size() < 9) {
        error = "Invalid CVD file: too few header fields";
        return false;
    }

    const std::string magic = field_text(header, fields[0].first, fields[0].second);
    if (magic != kMagic) {
        error = "Invalid CVD file: First field does not match magic bytes for CVD file";
        return false;
    }

    const std::string version_text = field_text(header, fields[2].first, fields[2].second);
    if (!parse_u32(version_text, cvd.version, "version", error)) {
        return false;
    }

    const std::string num_sigs_text = field_text(header, fields[3].first, fields[3].second);
    if (!parse_u32(num_sigs_text, cvd.num_sigs, "signature count", error)) {
        return false;
    }

    const std::string flevel_text = field_text(header, fields[4].first, fields[4].second);
    if (!parse_u32(flevel_text, cvd.min_flevel, "minimum functionality level", error)) {
        return false;
    }

    const std::string md5_text = field_text(header, fields[5].first, fields[5].second);
    if (md5_text.size() == 32) {
        cvd.md5 = md5_text;
    } else {
        cli_dbgmsg("cvd: MD5 hash string not present.\n");
    }

    /* The field is empty, or holds 'x', when there is no signature. */
    const std::string dsig_text = field_text(header, fields[6].first, fields[6].second);
    if (dsig_text.size() > 1) {
        cvd.rsa_dsig = dsig_text;
    }

    cvd.builder = field_text(header, fields[7].first, fields[7].second);

    const std::string time_text = trim_end(field_text(header, fields[8].first, fields[8].second));
    if (!parse_u64(time_text, cvd.time_creation, "creation time", error)) {
        return false;
    }

    cvd.name = database_name(path);
    cvd.path = path;
    return true;
}

/* Unpack a gzip stream. */
bool gunzip(const std::vector<uint8_t> &in, std::vector<uint8_t> &out, std::string &error)
{
    if (in.size() > 0xFFFFFFFFULL) {
        error = "the gzip stream is too large";
        return false;
    }

    z_stream stream;
    memset(&stream, 0, sizeof(stream));
    if (inflateInit2(&stream, 15 + 32) != Z_OK) {
        error = "cannot start the gzip reader";
        return false;
    }

    stream.next_in = const_cast<Bytef *>(in.data());
    stream.avail_in = static_cast<uInt>(in.size());

    uint8_t buffer[65536];
    for (;;) {
        stream.next_out = buffer;
        stream.avail_out = static_cast<uInt>(sizeof(buffer));
        const int status = inflate(&stream, Z_NO_FLUSH);
        const size_t made = sizeof(buffer) - stream.avail_out;
        if (made > 0) {
            out.insert(out.end(), buffer, buffer + made);
        }
        if (status == Z_STREAM_END) {
            break;
        }
        if (status != Z_OK || (stream.avail_in == 0 && made == 0)) {
            inflateEnd(&stream);
            error = "cannot unpack the gzip stream";
            return false;
        }
    }

    inflateEnd(&stream);
    return true;
}

/* Take the bytes after the header out of the file. */
bool read_body(const Cvd &cvd, std::vector<uint8_t> &body, std::string &error)
{
    std::vector<uint8_t> all;
    if (!lg::read_file(cvd.path, all, error)) {
        return false;
    }
    if (all.size() < kHeaderSize) {
        error = "File is smaller than 512-byte CVD header";
        return false;
    }
    body.assign(all.begin() + static_cast<long>(kHeaderSize), all.end());
    return true;
}

bool unpack(const Cvd &cvd, const std::string &folder, std::string &error)
{
    std::vector<uint8_t> body;
    if (!read_body(cvd, body, error)) {
        return false;
    }

    std::vector<uint8_t> tar_bytes;
    if (cvd.is_compressed) {
        if (!gunzip(body, tar_bytes, error)) {
            return false;
        }
    } else {
        tar_bytes.swap(body);
    }

    std::vector<lg::TarEntry> entries;
    if (!lg::tar_read(tar_bytes.data(), tar_bytes.size(), entries, error)) {
        error = "Failed to enumerate files in signature archive: " + error;
        return false;
    }

    for (const lg::TarEntry &entry : entries) {
        const std::string target = lg::join_path(folder, entry.name);
        if (entry.is_directory) {
            std::string folder_error;
            if (!lg::make_folder(target, folder_error)) {
                cli_errmsg("cvd: Unpack failed: %s\n", folder_error.c_str());
            }
            continue;
        }

        cli_dbgmsg("cvd: Unpacking %s to: %s\n", entry.name.c_str(), target.c_str());
        std::string write_error;
        if (!lg::write_file(target, entry.data.data(), entry.data.size(), write_error)) {
            cli_errmsg("cvd: Unpack failed: %s\n", write_error.c_str());
        }
    }

    return true;
}

std::string hex_lower(const unsigned char *bytes, size_t size)
{
    static const char *digits = "0123456789abcdef";
    std::string text;
    text.reserve(size * 2);
    for (size_t i = 0; i < size; i++) {
        text.push_back(digits[bytes[i] >> 4]);
        text.push_back(digits[bytes[i] & 0x0F]);
    }
    return text;
}

/* Check the MD5 hash and the old RSA signature that sits in the header. */
bool verify_rsa_dsig(const Cvd &cvd, std::string &error)
{
    std::vector<uint8_t> body;
    if (!read_body(cvd, body, error)) {
        return false;
    }

    unsigned char digest[EVP_MAX_MD_SIZE];
    unsigned int digest_size = 0;
    if (EVP_Digest(body.data(), body.size(), digest, &digest_size, EVP_md5(), nullptr) != 1) {
        error = "Error verifying signature: cannot compute the MD5 hash";
        return false;
    }
    const std::string calculated = hex_lower(digest, digest_size);
    cli_dbgmsg("cvd: MD5 hash: %s\n", calculated.c_str());

    if (!cvd.md5.empty() && calculated != cvd.md5) {
        cli_warnmsg("cvd: MD5 hash does not match the expected hash\n");
        error = "Error verifying signature: MD5 hash does not match the expected hash";
        return false;
    }

    if (cvd.rsa_dsig.empty()) {
        cli_warnmsg("cvd: RSA digital signature is not present in the CVD file\n");
        error = "Error verifying signature: RSA digital signature is not present in the CVD file";
        return false;
    }

    const cl_error_t result = cli_versig(calculated.c_str(), cvd.rsa_dsig.c_str());
    if (result != CL_SUCCESS) {
        cli_warnmsg("cvd: RSA digital signature verification failed\n");
        error = "Error verifying signature: RSA digital signature verification failed";
        return false;
    }

    cli_dbgmsg("cvd: RSA digital signature verification succeeded\n");
    return true;
}

/* Check the file against the detached "<name>-<version>.cvd.sign" file. */
bool verify_sign_file(const Cvd &cvd, lg::Verifier *verifier, std::string &signer, std::string &error,
                      bool &signature_present)
{
    signature_present = false;

    const std::string folder = lg::parent_path(cvd.path);
    const std::string signature_file =
        lg::join_path(folder, cvd.name + "-" + std::to_string(cvd.version) + ".cvd.sign");

    std::error_code code;
    if (!std::filesystem::is_regular_file(std::filesystem::path(signature_file), code)) {
        error = "no signature file: " + signature_file;
        return false;
    }

    std::vector<uint8_t> content;
    std::string read_error;
    if (!lg::read_file(cvd.path, content, read_error)) {
        error = "cannot read " + cvd.path;
        return false;
    }

    std::vector<uint8_t> signature;
    if (!lg::read_file(signature_file, signature, read_error)) {
        error = "cannot read " + signature_file;
        return false;
    }

    signature_present = true;
    std::string signer_name;
    if (!lg::verify_detached(verifier, content, signature, signer_name, error)) {
        error = "Error verifying signature: " + error;
        return false;
    }

    signer = signer_name;
    return true;
}

/* Verify a CVD file. A detached signature is tried first, then the old
 * MD5-based RSA signature in the header. */
bool verify(const Cvd &cvd, lg::Verifier *verifier, bool disable_legacy_dsig, std::string &signer,
            std::string &error)
{
    if (verifier != nullptr) {
        bool signature_present = false;
        std::string sign_file_error;
        std::string signer_name;
        if (verify_sign_file(cvd, verifier, signer_name, sign_file_error, signature_present)) {
            cli_dbgmsg("cvd: CVD verified successfully with detached signature file\n");
            signer = signer_name;
            return true;
        }

        /* A signature file that is there but wrong is a hard failure. */
        if (signature_present) {
            error = sign_file_error;
            return false;
        }

        cli_dbgmsg("cvd: Failed to verify with detached signature file: %s\n", sign_file_error.c_str());
    } else {
        cli_dbgmsg("cvd: No certs directory provided. Skipping external signature verification.\n");
    }

    if (disable_legacy_dsig) {
        cli_warnmsg("cvd: Unable to verify CVD with detached signature file and MD5 verification is disabled\n");
        error = "Can't verify: Unable to verify CVD with detached signature file and MD5 verification is disabled";
        return false;
    }

    if (!verify_rsa_dsig(cvd, error)) {
        return false;
    }

    signer = "Legacy Lined Guard RSA Public Key";
    return true;
}

} // namespace

extern "C" {

bool cvd_check(const char *cvd_file_path_str, const char *certs_directory_str, bool skip_sign_verify,
               bool disable_legacy_dsig, char **signer_name, FFIError **err)
{
    try {
        if (cvd_file_path_str == nullptr) {
            return lg::fail(err, "cvd_check: cvd_file_path_str is NULL");
        }
        if (certs_directory_str == nullptr) {
            return lg::fail(err, "cvd_check: certs_directory_str is NULL");
        }

        std::string path;
        std::string error;
        if (!full_path(lg::str(cvd_file_path_str), path, "Invalid CVD file path", error)) {
            return lg::fail(err, error);
        }

        lg::Verifier *verifier = lg::verifier_new(lg::str(certs_directory_str), error);
        if (verifier == nullptr) {
            return lg::fail(err, error);
        }

        Cvd cvd;
        if (!parse_header(path, cvd, error)) {
            lg::verifier_free(verifier);
            return lg::fail(err, "Can't verify: Failed to parse CVD: " + error);
        }

        if (skip_sign_verify) {
            cli_dbgmsg("cvd: CVD parsed successfully, but we're skipping signature verification.\n");
            lg::verifier_free(verifier);
            return true;
        }

        std::string signer;
        const bool good = verify(cvd, verifier, disable_legacy_dsig, signer, error);
        lg::verifier_free(verifier);
        if (!good) {
            return lg::fail(err, error);
        }

        if (signer_name != nullptr) {
            *signer_name = lg::dup_for_c(signer);
        }
        return true;
    } catch (const std::exception &caught) {
        return lg::fail(err, std::string("cvd_check: ") + caught.what());
    } catch (...) {
        return lg::fail(err, "cvd_check: unknown error");
    }
}

bool cvd_unpack(void *cvd, const char *destination_path_str, FFIError **err)
{
    try {
        if (cvd == nullptr) {
            return lg::fail(err, "cvd_unpack: cvd is NULL");
        }
        if (destination_path_str == nullptr) {
            return lg::fail(err, "cvd_unpack: destination_path_str is NULL");
        }

        std::string folder;
        std::string error;
        if (!full_path(lg::str(destination_path_str), folder, "Invalid destination path", error)) {
            return lg::fail(err, error);
        }

        if (!unpack(*as_cvd(cvd), folder, error)) {
            return lg::fail(err, error);
        }

        cli_dbgmsg("cvd: CVD unpacked successfully\n");
        return true;
    } catch (const std::exception &caught) {
        return lg::fail(err, std::string("cvd_unpack: ") + caught.what());
    } catch (...) {
        return lg::fail(err, "cvd_unpack: unknown error");
    }
}

void *cvd_open(const char *cvd_file_path_str, FFIError **err)
{
    try {
        if (cvd_file_path_str == nullptr) {
            lg::fail(err, "cvd_open: cvd_file_path_str is NULL");
            return nullptr;
        }

        std::string path;
        std::string error;
        if (!full_path(lg::str(cvd_file_path_str), path, "Invalid CVD file path", error)) {
            lg::fail(err, error);
            return nullptr;
        }

        Cvd *cvd = new Cvd();
        if (!parse_header(path, *cvd, error)) {
            delete cvd;
            lg::fail(err, "Can't verify: Failed to parse CVD: " + error);
            return nullptr;
        }

#ifdef _WIN32
        cvd->file_descriptor = _open(path.c_str(), _O_RDONLY | _O_BINARY);
        if (cvd->file_descriptor < 0) {
            delete cvd;
            lg::fail(err, "Failed to open file: " + path);
            return nullptr;
        }
        cvd->file_handle = reinterpret_cast<void *>(static_cast<intptr_t>(_get_osfhandle(cvd->file_descriptor)));
#else
        cvd->file_descriptor = open(path.c_str(), O_RDONLY);
        if (cvd->file_descriptor < 0) {
            delete cvd;
            lg::fail(err, "Failed to open file: " + path);
            return nullptr;
        }
#endif

        return cvd;
    } catch (const std::exception &caught) {
        lg::fail(err, std::string("cvd_open: ") + caught.what());
        return nullptr;
    } catch (...) {
        lg::fail(err, "cvd_open: unknown error");
        return nullptr;
    }
}

bool cvd_verify(const void *cvd, const void *verifier_ptr, bool disable_legacy_dsig, char **signer_name,
                FFIError **err)
{
    try {
        if (cvd == nullptr) {
            return lg::fail(err, "cvd_verify: cvd is NULL");
        }

        lg::Verifier *verifier = const_cast<lg::Verifier *>(static_cast<const lg::Verifier *>(verifier_ptr));

        std::string signer;
        std::string error;
        if (!verify(*as_cvd(cvd), verifier, disable_legacy_dsig, signer, error)) {
            return lg::fail(err, error);
        }

        if (signer_name != nullptr) {
            *signer_name = lg::dup_for_c(signer);
        }
        return true;
    } catch (const std::exception &caught) {
        return lg::fail(err, std::string("cvd_verify: ") + caught.what());
    } catch (...) {
        return lg::fail(err, "cvd_verify: unknown error");
    }
}

void cvd_free(void *cvd)
{
    Cvd *ours = as_cvd(cvd);
    if (ours == nullptr) {
        cli_warnmsg("cvd: Attempted to free a NULL CVD pointer.\n");
        return;
    }

    if (ours->file_descriptor >= 0) {
#ifdef _WIN32
        _close(ours->file_descriptor);
#else
        close(ours->file_descriptor);
#endif
    }
    delete ours;
}

uint64_t cvd_get_time_creation(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? 0 : ours->time_creation;
}

uint32_t cvd_get_version(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? 0 : ours->version;
}

char *cvd_get_name(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? nullptr : lg::dup_for_c(ours->name);
}

uint32_t cvd_get_num_sigs(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? 0 : ours->num_sigs;
}

uint32_t cvd_get_min_flevel(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? 0 : ours->min_flevel;
}

char *cvd_get_builder(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? nullptr : lg::dup_for_c(ours->builder);
}

int32_t cvd_get_file_descriptor(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? -1 : static_cast<int32_t>(ours->file_descriptor);
}

void *cvd_get_file_handle(const void *cvd)
{
    const Cvd *ours = as_cvd(cvd);
    return ours == nullptr ? nullptr : ours->file_handle;
}

} // extern "C"
