/*
 *  CDIFF: reading and writing the patch files that adjust the databases.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  Authors: John Humlick
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston,
 *  MA 02110-1301, USA.
 */

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <string>
#include <system_error>
#include <vector>

#include <openssl/evp.h>
#include <zlib.h>

#include "codesign.h"
#include "internal.h"

extern "C" {
#include "dsig.h"

/* From others.h. Declared here so this file does not need the whole header. */
void cli_errmsg(const char *str, ...);
void cli_dbgmsg_no_inline(const char *str, ...);
uint8_t cli_get_debug_flag(void);
}

/* The Windows stand-ins in w32_stat.h turn rename() into w32_rename(). This file
 * uses std::filesystem, so that name must go. */
#ifdef rename
#undef rename
#endif

namespace {

/* Size of a digital signature. */
const size_t SIG_SIZE = 350;

/* A sane buffer size for read operations. */
const size_t READ_SIZE = 8192;

/* The public key that signs CDIFF files, as a large decimal number. */
const char *PUBLIC_KEY_MODULUS =
    "1478390587407746709026222851655791757025459963837620353203198921410555284726"
    "9687489771975792123442185817287694951949800908791527542017115600501303394778"
    "6185358648452357000415900563182301024496122174585490160893133065913885907907"
    "9651581965410232072571230082235634872401123265483750324173617790778419870083"
    "4440681124727060540035754699658105895050096576226753008596881698828185652424"
    "9019216687583265784620032479064709820922981067896572119054889862810783463614"
    "6952448482955956088622719809199549844067663963983046359321138605506536028842"
    "2394053998134458623712540683294034953818412458362198117811990006021989844180"
    "721010947";
const char *PUBLIC_KEY_EXPONENT = "100002053";

/* One change to one line of an open database. */
struct EditNode {
    size_t line_no = 0;
    std::vector<uint8_t> orig_line;
    std::vector<uint8_t> new_line;
    bool has_new_line = false;
};

/* What the commands of one script have done so far. */
struct OpenContext {
    bool has_db = false;
    std::string open_db;
    std::map<size_t, EditNode> edits;
    std::vector<uint8_t> additions;
};

/* A line of the MOVE command. */
struct MoveOp {
    std::string src;
    std::string dst;
    size_t start_line_no = 0;
    std::string start_line;
    size_t end_line_no = 0;
    std::string end_line;
};

bool debug_enabled()
{
    return cli_get_debug_flag() != 0;
}

void debug(const std::string &text)
{
    cli_dbgmsg_no_inline("%s\n", text.c_str());
}

bool starts_with_bytes(const std::vector<uint8_t> &text, const std::vector<uint8_t> &prefix)
{
    if (prefix.size() > text.size()) {
        return false;
    }
    if (prefix.empty()) {
        return true;
    }
    return memcmp(text.data(), prefix.data(), prefix.size()) == 0;
}

bool digits_only(const std::string &text, size_t &value)
{
    if (text.empty() || text.size() > 20) {
        return false;
    }
    size_t result = 0;
    for (char letter : text) {
        if (letter < '0' || letter > '9') {
            return false;
        }
        result = result * 10 + static_cast<size_t>(letter - '0');
    }
    value = result;
    return true;
}

/* Database names are plain names in the working folder: letters, digits, '.'
 * and '_' only, and no folder part. */
bool check_db_name(const std::string &name, std::string &error)
{
    for (char letter : name) {
        const bool letter_ok = (letter >= 'a' && letter <= 'z') || (letter >= 'A' && letter <= 'Z') ||
                               (letter >= '0' && letter <= '9') || letter == '.' || letter == '_';
        if (!letter_ok) {
            error = "Invalid database name " + name + ". Characters must be alphanumeric or '.'";
            return false;
        }
    }

    if (name == "." || name == ".." || name.find('/') != std::string::npos ||
        name.find('\\') != std::string::npos) {
        error = "Invalid database name " + name + ". Must not specify parent directory.";
        return false;
    }

    return true;
}

/* Read one token, up to a space. pos moves past the space. */
bool take_token(const std::string &text, size_t &pos, std::string &token)
{
    if (pos > text.size() || pos == text.size()) {
        return false;
    }
    const size_t end = text.find(' ', pos);
    if (end == std::string::npos) {
        token = text.substr(pos);
        pos = text.size();
        return true;
    }
    token = text.substr(pos, end - pos);
    pos = end + 1;
    return true;
}

/* The part that is left, with the space before it already taken. */
bool take_rest(const std::string &text, size_t &pos, std::string &rest)
{
    if (pos >= text.size()) {
        return false;
    }
    rest = text.substr(pos);
    pos = text.size();
    return true;
}

bool make_temp_file(std::string &path, std::string &error)
{
    std::error_code code;
    const std::filesystem::path folder = std::filesystem::current_path(code);
    if (code) {
        error = "Failed to read the current directory: " + code.message();
        return false;
    }

    for (unsigned int i = 0; i < 10000; i++) {
        const std::filesystem::path candidate = folder / ("_tmp_move_file" + std::to_string(i));
        if (std::filesystem::exists(candidate, code)) {
            continue;
        }
        std::ofstream probe(candidate, std::ios::binary);
        if (probe) {
            probe.close();
            path = candidate.string();
            return true;
        }
    }

    error = "Failed to create a temp file in the current directory";
    return false;
}

bool hash_sha256(const uint8_t *data, size_t size, std::vector<uint8_t> &out, std::string &error)
{
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    if (ctx == nullptr) {
        error = "cannot start the hash";
        return false;
    }

    unsigned char digest[EVP_MAX_MD_SIZE];
    unsigned int digest_len = 0;

    bool ok = EVP_DigestInit_ex(ctx, EVP_sha256(), nullptr) == 1;
    if (ok && size > 0) {
        ok = EVP_DigestUpdate(ctx, data, size) == 1;
    }
    if (ok) {
        ok = EVP_DigestFinal_ex(ctx, digest, &digest_len) == 1;
    }
    EVP_MD_CTX_free(ctx);

    if (!ok) {
        error = "cannot compute the SHA-256 of the data";
        return false;
    }

    out.assign(digest, digest + digest_len);
    return true;
}

/* Unpack a gzip stream that starts at data. Bytes after the end of the stream
 * are ignored, because the signature follows the stream. */
bool gunzip(const uint8_t *data, size_t size, std::vector<uint8_t> &out, std::string &error)
{
    if (data == nullptr || size == 0) {
        error = "the file has no data to unpack";
        return false;
    }

    z_stream stream;
    memset(&stream, 0, sizeof(stream));
    if (inflateInit2(&stream, 16 + MAX_WBITS) != Z_OK) {
        error = "cannot start gzip";
        return false;
    }

    std::vector<uint8_t> chunk(16384);
    size_t used = 0;

    while (true) {
        if (stream.avail_in == 0 && used < size) {
            const size_t left = size - used;
            const uInt part = static_cast<uInt>(left > 0x10000000u ? 0x10000000u : left);
            stream.next_in = const_cast<Bytef *>(data + used);
            stream.avail_in = part;
            used += part;
        }

        stream.next_out = chunk.data();
        stream.avail_out = static_cast<uInt>(chunk.size());

        const int ret = inflate(&stream, Z_NO_FLUSH);
        if (ret != Z_OK && ret != Z_STREAM_END) {
            inflateEnd(&stream);
            error = "cannot unpack the gzip data";
            return false;
        }

        const size_t produced = chunk.size() - stream.avail_out;
        if (produced > 0) {
            out.insert(out.end(), chunk.begin(), chunk.begin() + static_cast<long>(produced));
        }

        if (ret == Z_STREAM_END) {
            break;
        }
        if (stream.avail_in == 0 && used >= size && produced == 0) {
            inflateEnd(&stream);
            error = "the gzip data ends too early";
            return false;
        }
    }

    inflateEnd(&stream);
    return true;
}

bool gzip(const std::vector<uint8_t> &data, std::vector<uint8_t> &out, std::string &error)
{
    z_stream stream;
    memset(&stream, 0, sizeof(stream));
    if (deflateInit2(&stream, Z_DEFAULT_COMPRESSION, Z_DEFLATED, 16 + MAX_WBITS, 8, Z_DEFAULT_STRATEGY) != Z_OK) {
        error = "cannot start gzip";
        return false;
    }

    std::vector<uint8_t> chunk(16384);
    size_t used = 0;
    int ret = Z_OK;

    while (true) {
        if (stream.avail_in == 0 && used < data.size()) {
            const size_t left = data.size() - used;
            const uInt part = static_cast<uInt>(left > 0x10000000u ? 0x10000000u : left);
            stream.next_in = const_cast<Bytef *>(data.data() + used);
            stream.avail_in = part;
            used += part;
        }
        const int flush = (used >= data.size() && stream.avail_in == 0) ? Z_FINISH : Z_NO_FLUSH;

        stream.next_out = chunk.data();
        stream.avail_out = static_cast<uInt>(chunk.size());

        ret = deflate(&stream, flush);
        if (ret != Z_OK && ret != Z_STREAM_END) {
            deflateEnd(&stream);
            error = "cannot pack the data";
            return false;
        }

        const size_t produced = chunk.size() - stream.avail_out;
        if (produced > 0) {
            out.insert(out.end(), chunk.begin(), chunk.begin() + static_cast<long>(produced));
        }

        if (ret == Z_STREAM_END) {
            break;
        }
    }

    deflateEnd(&stream);
    return true;
}

/* Header: "Lined Guard-Diff:<version>:<script length>:". Returns the script
 * length and the offset just after the header. */
bool read_size(const std::vector<uint8_t> &file, uint32_t &size, size_t &offset, std::string &error)
{
    const std::string prefix = "Lined Guard-Diff";
    if (file.size() < prefix.size() || memcmp(file.data(), prefix.data(), prefix.size()) != 0) {
        error = "Error in header: invalid magic";
        return false;
    }

    size_t colons = 0;
    std::string digits;

    const size_t limit = file.size() < prefix.size() + READ_SIZE ? file.size() : prefix.size() + READ_SIZE;
    for (size_t i = 0; i < limit; i++) {
        if (file[i] == ':') {
            colons += 1;
            if (colons == 3) {
                size_t value = 0;
                if (!digits_only(digits, value) || value > 0xFFFFFFFFu) {
                    error = "Error in header: invalid size";
                    return false;
                }
                size = static_cast<uint32_t>(value);
                offset = i + 1;
                return true;
            }
        } else if (colons == 2) {
            digits.push_back(static_cast<char>(file[i]));
        }
    }

    error = "Error in header: too-few colon-separated fields";
    return false;
}

/* Split the whole file into lines, each with its ending newline when it has
 * one. */
void split_lines(const std::vector<uint8_t> &data, std::vector<std::vector<uint8_t>> &lines,
                 std::vector<bool> &has_newline)
{
    size_t pos = 0;
    while (pos < data.size()) {
        size_t end = pos;
        while (end < data.size() && data[end] != '\n') {
            end += 1;
        }
        const bool newline = (end < data.size());
        const size_t stop = newline ? end + 1 : end;
        lines.emplace_back(data.begin() + static_cast<long>(pos), data.begin() + static_cast<long>(stop));
        has_newline.push_back(newline);
        if (!newline) {
            break;
        }
        pos = stop;
    }
}

bool cmd_open(OpenContext &ctx, const std::string &rest, bool has_rest, std::string &error)
{
    if (!has_rest) {
        error = "OPEN missing for line";
        return false;
    }
    if (ctx.has_db) {
        error = "File " + ctx.open_db + " not closed before opening " + rest;
        return false;
    }
    if (!check_db_name(rest, error)) {
        return false;
    }
    ctx.open_db = rest;
    ctx.has_db = true;
    return true;
}

bool cmd_add(OpenContext &ctx, const std::string &rest_with_newline, bool has_rest_with_newline, std::string &error)
{
    if (!ctx.has_db) {
        error = "No DB open for action ADD";
        return false;
    }
    if (!has_rest_with_newline) {
        error = "ADD missing for line";
        return false;
    }
    ctx.additions.insert(ctx.additions.end(), rest_with_newline.begin(), rest_with_newline.end());
    return true;
}

bool cmd_del(OpenContext &ctx, const std::string &rest, bool has_rest, std::string &error)
{
    if (!ctx.has_db) {
        error = "No DB open for action DEL";
        return false;
    }
    if (!has_rest) {
        error = "DEL missing for line_no";
        return false;
    }

    size_t pos = 0;
    std::string line_no_text;
    if (!take_token(rest, pos, line_no_text)) {
        error = "DEL missing for line_no";
        return false;
    }

    size_t line_no = 0;
    if (!digits_only(line_no_text, line_no)) {
        error = "Invalid line number: " + line_no_text;
        return false;
    }

    std::string orig;
    if (!take_rest(rest, pos, orig)) {
        error = "DEL missing for orig_line";
        return false;
    }

    EditNode edit;
    edit.line_no = line_no;
    edit.orig_line.assign(orig.begin(), orig.end());
    edit.has_new_line = false;
    ctx.edits.insert_or_assign(line_no, edit);
    return true;
}

bool cmd_xchg(OpenContext &ctx, const std::string &rest, bool has_rest, std::string &error)
{
    if (!ctx.has_db) {
        error = "No DB open for action XCHG";
        return false;
    }
    if (!has_rest) {
        error = "XCHG missing for line_no";
        return false;
    }

    size_t pos = 0;
    std::string line_no_text;
    if (!take_token(rest, pos, line_no_text)) {
        error = "XCHG missing for line_no";
        return false;
    }
    size_t line_no = 0;
    if (!digits_only(line_no_text, line_no)) {
        error = "Invalid line number: " + line_no_text;
        return false;
    }

    std::string orig;
    if (!take_token(rest, pos, orig)) {
        error = "XCHG missing for orig_line";
        return false;
    }

    std::string replacement;
    if (!take_rest(rest, pos, replacement)) {
        error = "XCHG missing for new_line";
        return false;
    }

    EditNode edit;
    edit.line_no = line_no;
    edit.orig_line.assign(orig.begin(), orig.end());
    edit.new_line.assign(replacement.begin(), replacement.end());
    edit.has_new_line = true;
    ctx.edits.insert_or_assign(line_no, edit);
    return true;
}

/* Put the lines of src between start and end into dst, and take them out of
 * src. */
bool cmd_move(OpenContext &ctx, const std::string &rest, bool has_rest, std::string &error)
{
    if (!has_rest) {
        error = "MOVE missing for src";
        return false;
    }
    if (ctx.has_db) {
        error = "File " + ctx.open_db + " not closed before calling action MOVE";
        return false;
    }

    MoveOp op;
    size_t pos = 0;
    std::string token;

    if (!take_token(rest, pos, op.src)) {
        error = "MOVE missing for src";
        return false;
    }
    if (!take_token(rest, pos, op.dst)) {
        error = "MOVE missing for dst";
        return false;
    }
    if (!take_token(rest, pos, token) || !digits_only(token, op.start_line_no)) {
        error = "Invalid line number: " + token;
        return false;
    }
    if (!take_token(rest, pos, op.start_line)) {
        error = "MOVE missing for start_line";
        return false;
    }
    if (!take_token(rest, pos, token) || !digits_only(token, op.end_line_no)) {
        error = "Invalid line number: " + token;
        return false;
    }
    if (!take_token(rest, pos, op.end_line)) {
        error = "MOVE missing for end_line";
        return false;
    }

    std::vector<uint8_t> src_data;
    std::string io_error;
    if (!lg::read_file(op.src, src_data, io_error)) {
        error = "Failed to open source file " + op.src + ": " + io_error + " for MOVE command";
        return false;
    }
    if (!std::filesystem::exists(std::filesystem::path(op.dst))) {
        error = "Failed to open destination file " + op.dst + " for MOVE command: no such file";
        return false;
    }

    std::string temp_path;
    if (!make_temp_file(temp_path, error)) {
        return false;
    }

    std::ofstream dst(op.dst, std::ios::binary | std::ios::app);
    std::ofstream temp(temp_path, std::ios::binary | std::ios::trunc);
    if (!dst || !temp) {
        std::error_code code;
        std::filesystem::remove(std::filesystem::path(temp_path), code);
        error = "Failed to open the files for the MOVE command";
        return false;
    }

    enum class State { Init, Move, End };
    State state = State::Init;

    std::vector<std::vector<uint8_t>> lines;
    std::vector<bool> has_newline;
    split_lines(src_data, lines, has_newline);

    bool failed = false;

    for (size_t i = 0; i < lines.size(); i++) {
        const size_t line_no = i + 1;
        const std::vector<uint8_t> &line = lines[i];
        const std::string text(line.begin(), line.end());

        if (state == State::Init && line_no == op.start_line_no) {
            if (text.compare(0, op.start_line.size(), op.start_line) == 0) {
                state = State::Move;
                dst.write(reinterpret_cast<const char *>(line.data()), static_cast<std::streamsize>(line.size()));
            } else {
                error = "Cannot perform action MOVE on line " + std::to_string(line_no) + " in file " + op.src +
                        ". Pattern does not match";
                failed = true;
                break;
            }
        } else if (state == State::Move) {
            dst.write(reinterpret_cast<const char *>(line.data()), static_cast<std::streamsize>(line.size()));
            if (line_no == op.end_line_no) {
                if (text.compare(0, op.end_line.size(), op.end_line) == 0) {
                    state = State::End;
                } else {
                    error = "Cannot perform action MOVE on line " + std::to_string(line_no) + " in file " + op.dst +
                            ". Pattern does not match";
                    failed = true;
                    break;
                }
            }
        } else {
            temp.write(reinterpret_cast<const char *>(line.data()), static_cast<std::streamsize>(line.size()));
        }

        if (!dst || !temp) {
            error = "Failed to write a line for the MOVE command";
            failed = true;
            break;
        }
    }

    dst.close();
    temp.close();

    if (!failed && state != State::End) {
        error = "Move operation failed";
        failed = true;
    }

    if (failed) {
        std::error_code code;
        std::filesystem::remove(std::filesystem::path(temp_path), code);
        return false;
    }

    std::error_code code;
    std::filesystem::remove(std::filesystem::path(op.src), code);
    if (code) {
        std::filesystem::remove(std::filesystem::path(temp_path), code);
        error = "Failed to remove original source file " + op.src + " for MOVE command: " + code.message();
        return false;
    }
    std::filesystem::rename(std::filesystem::path(temp_path), std::filesystem::path(op.src), code);
    if (code) {
        std::error_code remove_code;
        std::filesystem::remove(std::filesystem::path(temp_path), remove_code);
        error = "Failed to put the changed file back at " + op.src + " for MOVE command: " + code.message();
        return false;
    }

    return true;
}

/* Apply the changes of the open database, then add the new lines. */
bool cmd_close(OpenContext &ctx, std::string &error)
{
    if (!ctx.has_db) {
        error = "No DB open for action CLOSE";
        return false;
    }

    const std::string db = ctx.open_db;
    ctx.has_db = false;
    ctx.open_db.clear();

    if (!ctx.edits.empty()) {
        std::vector<uint8_t> data;
        std::string io_error;
        if (!lg::read_file(db, data, io_error)) {
            error = "Failed to open db file " + db + " for CLOSE command: " + io_error;
            return false;
        }

        std::vector<std::vector<uint8_t>> lines;
        std::vector<bool> has_newline;
        split_lines(data, lines, has_newline);

        std::vector<uint8_t> out;
        auto edit = ctx.edits.begin();

        for (size_t i = 0; i < lines.size(); i++) {
            const size_t line_no = i + 1;
            const std::vector<uint8_t> &line = lines[i];

            if (!has_newline[i]) {
                error = "no final newline";
                return false;
            }

            if (edit != ctx.edits.end() && edit->first == line_no) {
                EditNode &node = edit->second;
                if (!starts_with_bytes(line, node.orig_line)) {
                    error = std::string("Cannot perform action ") + (node.has_new_line ? "exchange" : "delete") +
                            " on line " + std::to_string(line_no) + " in file " + db + ". Pattern does not match";
                    return false;
                }
                if (node.has_new_line) {
                    out.insert(out.end(), node.new_line.begin(), node.new_line.end());
                    out.push_back('\n');
                }
                ++edit;
            } else {
                out.insert(out.end(), line.begin(), line.end());
            }
        }

        if (edit != ctx.edits.end()) {
            error = std::string("Not all edit processed at file end (") +
                    (edit->second.has_new_line ? "exchange" : "delete") + ")";
            return false;
        }

        std::string temp_path;
        if (!make_temp_file(temp_path, error)) {
            return false;
        }
        if (!lg::write_file(temp_path, out.data(), out.size(), io_error)) {
            std::error_code code;
            std::filesystem::remove(std::filesystem::path(temp_path), code);
            error = "Failed to write the changed database for CLOSE command: " + io_error;
            return false;
        }

        std::error_code code;
        std::filesystem::remove(std::filesystem::path(db), code);
        if (code) {
            std::error_code remove_code;
            std::filesystem::remove(std::filesystem::path(temp_path), remove_code);
            error = "Failed to remove open db file " + db + " for CLOSE command: " + code.message();
            return false;
        }
        std::filesystem::rename(std::filesystem::path(temp_path), std::filesystem::path(db), code);
        if (code) {
            std::error_code remove_code;
            std::filesystem::remove(std::filesystem::path(temp_path), remove_code);
            error = "Failed to put the changed database back at " + db + " for CLOSE command: " + code.message();
            return false;
        }

        ctx.edits.clear();
    }

    if (!ctx.additions.empty()) {
        std::ofstream db_file(db, std::ios::binary | std::ios::app);
        if (!db_file) {
            error = "Failed to open db file " + db + " for CLOSE command";
            return false;
        }
        db_file.write(reinterpret_cast<const char *>(ctx.additions.data()),
                      static_cast<std::streamsize>(ctx.additions.size()));
        if (!db_file) {
            error = "Failed to write add lines to db " + db + " for CLOSE command";
            return false;
        }
        ctx.additions.clear();
    }

    if (debug_enabled()) {
        debug("cmd_close: finished");
    }
    return true;
}

bool cmd_unlink(OpenContext &ctx, const std::string &rest, bool has_rest, std::string &error)
{
    if (!has_rest) {
        error = "UNLINK missing for db_name";
        return false;
    }
    if (ctx.has_db) {
        error = "Database file is still open: " + ctx.open_db;
        return false;
    }

    size_t pos = 0;
    std::string name;
    if (!take_token(rest, pos, name)) {
        error = "UNLINK missing for db_name";
        return false;
    }

    if (!check_db_name(name, error)) {
        return false;
    }

    std::error_code code;
    std::filesystem::remove(std::filesystem::path(name), code);
    if (code) {
        error = "Failed to remove db file " + name + " for UNLINK command: " + code.message();
        return false;
    }
    return true;
}

/* Run one command line. The line still holds its newline when it has one. */
bool process_line(OpenContext &ctx, const std::vector<uint8_t> &line, std::string &error)
{
    const std::string text(line.begin(), line.end());

    const size_t cut = text.find_first_of(" \n");
    const std::string cmd = (cut == std::string::npos) ? text : text.substr(0, cut);
    const std::string rest_with_newline = (cut == std::string::npos) ? std::string() : text.substr(cut + 1);

    const bool has_rest_with_newline = (cut != std::string::npos);
    const bool has_rest = !rest_with_newline.empty() && rest_with_newline.back() == '\n';
    const std::string rest = has_rest ? rest_with_newline.substr(0, rest_with_newline.size() - 1) : std::string();

    if (cmd == "OPEN") {
        return cmd_open(ctx, rest, has_rest, error);
    }
    if (cmd == "ADD") {
        return cmd_add(ctx, rest_with_newline, has_rest_with_newline, error);
    }
    if (cmd == "DEL") {
        return cmd_del(ctx, rest, has_rest, error);
    }
    if (cmd == "XCHG") {
        return cmd_xchg(ctx, rest, has_rest, error);
    }
    if (cmd == "MOVE") {
        return cmd_move(ctx, rest, has_rest, error);
    }
    if (cmd == "CLOSE") {
        return cmd_close(ctx, error);
    }
    if (cmd == "UNLINK") {
        return cmd_unlink(ctx, rest, has_rest, error);
    }

    error = "Unsupported command provided: " + cmd;
    return false;
}

bool process_lines(const std::vector<uint8_t> &body, std::string &error)
{
    OpenContext ctx;

    size_t pos = 0;
    size_t line_no = 0;

    while (pos < body.size()) {
        size_t end = pos;
        while (end < body.size() && body[end] != '\n') {
            end += 1;
        }
        const size_t stop = (end < body.size()) ? end + 1 : end;
        const std::vector<uint8_t> line(body.begin() + static_cast<long>(pos), body.begin() + static_cast<long>(stop));
        pos = stop;
        line_no += 1;

        if (!line.empty() && line[0] == '#') {
            continue;
        }

        std::string detail;
        if (!process_line(ctx, line, detail)) {
            error = detail + " on line " + std::to_string(line_no);
            return false;
        }
    }

    return true;
}

/* The path of the external signature of a cdiff file: the same name with
 * ".cdiff.sign". */
std::string signature_path(const std::string &cdiff_path)
{
    std::string base = cdiff_path;
    const std::string lowered = lg::lower(base);
    if (lg::ends_with(lowered, ".cdiff")) {
        return base + ".sign";
    }

    const size_t slash = base.find_last_of("/\\");
    const size_t dot = base.find_last_of('.');
    if (dot != std::string::npos && (slash == std::string::npos || dot > slash)) {
        base = base.substr(0, dot);
    }
    return base + ".cdiff.sign";
}

/* Check the signature inside the file, the way ClamAV always did. */
bool verify_internal_signature(const std::vector<uint8_t> &file, std::string &error)
{
    if (file.size() < SIG_SIZE) {
        error = "Fewer than " + std::to_string(SIG_SIZE) + " bytes remaining for signature";
        return false;
    }

    /* The signature sits after the last ':'. */
    const size_t from = file.size() - SIG_SIZE;
    size_t colon = std::string::npos;
    for (size_t i = file.size(); i > from; i--) {
        if (file[i - 1] == ':') {
            colon = i - 1;
            break;
        }
    }
    if (colon == std::string::npos) {
        error = "no signature delimiter found";
        return false;
    }

    const size_t dsig_size = file.size() - colon - 1;
    if (dsig_size > SIG_SIZE) {
        error = "Digital signature larger than " + std::to_string(SIG_SIZE) + " bytes";
        return false;
    }
    if (dsig_size == 0) {
        error = "Incorrect digital signature";
        return false;
    }

    const size_t footer_offset = file.size() - dsig_size - 1;

    std::vector<uint8_t> hash;
    if (!hash_sha256(file.data(), footer_offset, hash, error)) {
        return false;
    }

    std::string dsig(file.begin() + static_cast<long>(colon + 1), file.end());
    if (dsig.find('\0') != std::string::npos) {
        error = "NUL found within the digital signature";
        return false;
    }

    if (debug_enabled()) {
        debug("cdiff_apply: final dsig length is " + std::to_string(dsig.size()));
    }

    const cl_error_t result = cli_versig2(hash.data(), dsig.c_str(), PUBLIC_KEY_MODULUS, PUBLIC_KEY_EXPONENT);
    if (result != CL_SUCCESS) {
        error = "Incorrect digital signature";
        return false;
    }

    return true;
}

bool apply_cdiff(const std::string &cdiff_path, lg::Verifier *verifier, std::string &error)
{
    std::vector<uint8_t> file;
    std::string io_error;
    if (!lg::read_file(cdiff_path, file, io_error)) {
        error = "Unable to open file " + cdiff_path + ": " + io_error;
        return false;
    }

    /* First choice: the signature file next to the patch. */
    bool verified = false;
    const std::string sign_path = signature_path(cdiff_path);
    if (verifier != nullptr && std::filesystem::exists(std::filesystem::path(sign_path))) {
        std::vector<uint8_t> signature;
        std::string signer;
        std::string verify_error;
        if (lg::read_file(sign_path, signature, io_error) &&
            lg::verify_detached(verifier, file, signature, signer, verify_error)) {
            if (debug_enabled()) {
                debug("cdiff_apply: external signature verified. Signed by: " + signer);
            }
            verified = true;
        } else if (debug_enabled()) {
            debug("cdiff_apply: external signature was not used: " + verify_error);
        }
    }

    /* Second choice: the signature inside the file. */
    if (!verified && !verify_internal_signature(file, error)) {
        return false;
    }

    uint32_t script_size = 0;
    size_t body_offset = 0;
    if (!read_size(file, script_size, body_offset, error)) {
        return false;
    }

    std::vector<uint8_t> body;
    if (!gunzip(file.data() + body_offset, file.size() - body_offset, body, error)) {
        return false;
    }

    (void)script_size;
    return process_lines(body, error);
}

} // namespace

extern "C" {

bool script2cdiff(const char *script, const char *builder, const char *server)
{
    if (script == nullptr || builder == nullptr || server == nullptr) {
        cli_errmsg("script2cdiff: a parameter is NULL\n");
        return false;
    }

    try {
        std::string name = script;
        if (lg::ends_with(lg::lower(name), ".script")) {
            name = name.substr(0, name.size() - 7);
        }

        const size_t hyphen = name.rfind('-');
        if (hyphen == std::string::npos) {
            cli_errmsg("script2cdiff: Provided file name does not contain a hyphen\n");
            return false;
        }
        if (hyphen + 1 >= name.size()) {
            cli_errmsg("script2cdiff: Provided file name does not contain version\n");
            return false;
        }

        const std::string version_text = name.substr(hyphen + 1);
        size_t version = 0;
        if (!digits_only(version_text, version)) {
            cli_errmsg("script2cdiff: Unable to parse version number: %s\n", version_text.c_str());
            return false;
        }

        std::vector<uint8_t> script_data;
        std::string io_error;
        if (!lg::read_file(script, script_data, io_error)) {
            cli_errmsg("script2cdiff: Unable to open file %s: %s\n", script, io_error.c_str());
            return false;
        }

        std::vector<uint8_t> packed;
        if (!gzip(script_data, packed, io_error)) {
            cli_errmsg("script2cdiff: %s\n", io_error.c_str());
            return false;
        }

        const std::string header = "Lined Guard-Diff:" + std::to_string(version) + ":" + std::to_string(script_data.size()) + ":";

        std::vector<uint8_t> out(header.begin(), header.end());
        out.insert(out.end(), packed.begin(), packed.end());

        std::vector<uint8_t> hash;
        if (!hash_sha256(out.data(), out.size(), hash, io_error)) {
            cli_errmsg("script2cdiff: %s\n", io_error.c_str());
            return false;
        }

        char *signature = cli_getdsig(server, builder, hash.data(), static_cast<unsigned int>(hash.size()), 2);
        if (signature == nullptr) {
            cli_errmsg("script2cdiff: the signing server gave no signature\n");
            return false;
        }

        out.push_back(':');
        const size_t signature_len = strlen(signature);
        out.insert(out.end(), signature, signature + signature_len);
        free(signature);

        const std::string cdiff_name = name + ".cdiff";
        if (!lg::write_file(cdiff_name, out.data(), out.size(), io_error)) {
            cli_errmsg("script2cdiff: Unable to write to file %s: %s\n", cdiff_name.c_str(), io_error.c_str());
            return false;
        }

        if (debug_enabled()) {
            debug("script2cdiff: wrote " + std::to_string(out.size()) + " bytes to " + cdiff_name);
        }
        return true;
    } catch (const std::exception &error) {
        cli_errmsg("script2cdiff: %s\n", error.what());
        return false;
    } catch (...) {
        cli_errmsg("script2cdiff: unknown error\n");
        return false;
    }
}

bool cdiff_apply(const char *cdiff_file_path_str, const void *verifier_ptr, uint16_t mode, FFIError **err)
{
    if (cdiff_file_path_str == nullptr) {
        return lg::fail(err, "cdiff_apply: cdiff_file_path_str is NULL");
    }

    try {
        std::error_code code;
        const std::filesystem::path given(cdiff_file_path_str);
        std::filesystem::path full = std::filesystem::weakly_canonical(given, code);
        if (code) {
            return lg::fail(err, std::string("Invalid cdiff file path '") + cdiff_file_path_str + "': " + code.message());
        }

        lg::Verifier *verifier = const_cast<lg::Verifier *>(static_cast<const lg::Verifier *>(verifier_ptr));

        std::string error;
        const std::string path = full.string();

        if (mode == 1) {
            if (!apply_cdiff(path, verifier, error)) {
                cli_errmsg("cdiff_apply: Failed to apply %s: %s\n", path.c_str(), error.c_str());
                return lg::fail(err, error);
            }
            return true;
        }

        /* Script mode: the file is plain text. */
        std::vector<uint8_t> body;
        std::string io_error;
        if (!lg::read_file(path, body, io_error)) {
            error = "Unable to open file " + path + ": " + io_error;
            cli_errmsg("cdiff_apply: Failed to apply %s: %s\n", path.c_str(), error.c_str());
            return lg::fail(err, error);
        }
        if (!process_lines(body, error)) {
            cli_errmsg("cdiff_apply: Failed to apply %s: %s\n", path.c_str(), error.c_str());
            return lg::fail(err, error);
        }
        return true;
    } catch (const std::exception &error) {
        return lg::fail(err, error.what());
    } catch (...) {
        return lg::fail(err, "cdiff_apply: unknown error");
    }
}

} // extern "C"
