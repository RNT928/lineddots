/*
 *  Scanners for OneNote files, LHA/LZH archives, ALZ archives and CSS images.
 *  These were written in Rust; this file is the C++ version.
 *
 *  Copyright (C) 2023-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <cstdint>
#include <exception>
#include <string>
#include <vector>

extern "C" {
#include "clamav.h"
#include "others.h"
#include "scanners.h"
#include "matcher.h"
}

#include "archives.h"
#include "internal.h"

namespace {

/* The bytes of the layer that is being scanned, and its name. */
struct Layer {
    const uint8_t *data = nullptr;
    size_t size = 0;
    std::string name;
};

bool current_layer(cli_ctx *ctx, Layer &layer)
{
    if (ctx == nullptr) {
        cli_warnmsg("The scan context is NULL.\n");
        return false;
    }
    if (ctx->fmap == nullptr) {
        cli_warnmsg("The current layer has no file map.\n");
        return false;
    }

    fmap_t *map = ctx->fmap;
    layer.size = static_cast<size_t>(map->len);
    layer.name = (map->name != nullptr) ? map->name : "";

    if (layer.size == 0) {
        return true;
    }

    const void *bytes = map->need(map, 0, layer.size, 1);
    if (bytes == nullptr) {
        cli_errmsg("Cannot read the %zu bytes of the current layer.\n", layer.size);
        return false;
    }

    layer.data = static_cast<const uint8_t *>(bytes);
    return true;
}

cl_error_t magic_scan(cli_ctx *ctx, const uint8_t *data, size_t size, const std::string &name)
{
    if (size == 0) {
        return CL_SUCCESS;
    }

    cli_dbgmsg("Scanning %zu-byte file named \"%s\".\n", size, name.c_str());

    cl_error_t ret = cli_magic_scan_buff(data, size, ctx, name.c_str(), 0);
    if (ret != CL_SUCCESS) {
        cli_dbgmsg("cli_magic_scan_buff returned error: %d\n", static_cast<int>(ret));
    }
    return ret;
}

cl_error_t check_limits(const char *who, cli_ctx *ctx, uint64_t need)
{
    return cli_checklimits(who, ctx, need, 0, 0);
}

/* Scan the archive record of one entry, the same way the C archives do. */
cl_error_t scan_metadata(cli_ctx *ctx, const lg::ArchiveEntry &entry)
{
    return cli_matchmeta(ctx, entry.name.c_str(),
                         static_cast<size_t>(entry.compressed_size),
                         static_cast<size_t>(entry.uncompressed_size),
                         entry.is_encrypted ? 1 : 0,
                         static_cast<unsigned int>(entry.filepos),
                         static_cast<int>(entry.crc));
}

/* The engine keeps the pointer to a heuristic name, so it must live on. */
char kMaxScanSize[] = "Heuristics.Limits.Exceeded.MaxScanSize";
char kMaxFiles[] = "Heuristics.Limits.Exceeded.MaxFiles";

} // namespace

extern "C" {

cl_error_t scan_onenote(cli_ctx *ctx)
{
    try {
        Layer layer;
        if (!current_layer(ctx, layer)) {
            return CL_ERROR;
        }

        std::vector<lg::ArchiveEntry> entries;
        std::string error;
        if (!lg::onenote_extract(layer.data, layer.size, layer.name, entries, error)) {
            cli_errmsg("Failed to parse OneNote file: %s\n", error.c_str());
            return CL_ERROR;
        }

        for (const lg::ArchiveEntry &entry : entries) {
            cli_dbgmsg("Extracted %zu-byte attachment with name: \"%s\"\n",
                       entry.data.size(), entry.name.c_str());

            cl_error_t ret = magic_scan(ctx, entry.data.data(), entry.data.size(), entry.name);
            if (ret != CL_SUCCESS) {
                return ret;
            }
        }

        return CL_SUCCESS;
    } catch (const std::exception &error) {
        cli_errmsg("scan_onenote failed: %s\n", error.what());
        return CL_ERROR;
    } catch (...) {
        cli_errmsg("scan_onenote failed with an unknown error.\n");
        return CL_ERROR;
    }
}

cl_error_t scan_lha_lzh(cli_ctx *ctx)
{
    try {
        Layer layer;
        if (!current_layer(ctx, layer)) {
            return CL_ERROR;
        }

        cli_dbgmsg("Attempting to parse the LHA/LZH file data.\n");

        std::vector<lg::ArchiveEntry> entries;
        std::string error;
        if (!lg::lha_extract(layer.data, layer.size, entries, error)) {
            cli_dbgmsg("Unable to parse LHA archive: %s\n", error.c_str());
            return CL_EFORMAT;
        }

        cli_dbgmsg("Opened the LHA/LZH archive\n");

        size_t index = 0;
        for (lg::ArchiveEntry entry : entries) {
            /* Stop when the scan limits are passed. */
            if (check_limits("LHA", ctx, 0) != CL_SUCCESS) {
                cli_dbgmsg("Exceeded scan limits. Bailing out.\n");
                break;
            }

            if (entry.is_directory) {
                cli_dbgmsg("Skipping directory \"%s\"\n", entry.name.c_str());
                continue;
            }

            cli_dbgmsg("Found file in LHA archive: \"%s\"\n", entry.name.c_str());
            entry.filepos = index;

            if (entry.unsupported) {
                cli_dbgmsg("Skipping \"%s\": unsupported compression method.\n", entry.name.c_str());
                index++;
                continue;
            }

            if (scan_metadata(ctx, entry) != CL_SUCCESS) {
                cli_dbgmsg("Extracted file \"%s\" would exceed size limits. Skipping.\n",
                           entry.name.c_str());
                index++;
                continue;
            }

            if (check_limits("LHA", ctx, entry.uncompressed_size) != CL_SUCCESS) {
                cli_dbgmsg("Extracted file \"%s\" would exceed size limits. Skipping.\n",
                           entry.name.c_str());
                index++;
                continue;
            }

            if (entry.data.empty()) {
                cli_dbgmsg("Read zero-byte file.\n");
                index++;
                continue;
            }

            cl_error_t ret = magic_scan(ctx, entry.data.data(), entry.data.size(), entry.name);
            if (ret != CL_SUCCESS) {
                return ret;
            }

            index++;
        }

        return CL_SUCCESS;
    } catch (const std::exception &error) {
        cli_errmsg("scan_lha_lzh failed: %s\n", error.what());
        return CL_EFORMAT;
    } catch (...) {
        cli_errmsg("scan_lha_lzh failed with an unknown error.\n");
        return CL_EFORMAT;
    }
}

cl_error_t cli_scanalz(cli_ctx *ctx)
{
    try {
        Layer layer;
        if (!current_layer(ctx, layer)) {
            return CL_ERROR;
        }

        std::vector<lg::ArchiveEntry> entries;
        std::string error;
        if (!lg::alz_extract(layer.data, layer.size, entries, error)) {
            cli_dbgmsg("Failed to parse Alz file: %s\n", error.c_str());
            return CL_EFORMAT;
        }

        cl_error_t archive_ret = CL_SUCCESS;
        bool max_files = false;
        bool max_size = false;

        for (const lg::ArchiveEntry &entry : entries) {
            if (entry.is_directory) {
                cl_error_t limit_ret = cli_checktimelimit(ctx);
                if (limit_ret != CL_SUCCESS) {
                    archive_ret = limit_ret;
                    break;
                }
                continue;
            }

            cl_error_t limit_ret = check_limits("ALZ", ctx, 0);
            if (limit_ret == CL_EMAXFILES) {
                max_files = true;
                break;
            }
            if (limit_ret != CL_SUCCESS) {
                archive_ret = limit_ret;
                break;
            }

            if (entry.unsupported) {
                cli_dbgmsg("Skipping \"%s\": unsupported compression method.\n", entry.name.c_str());
                continue;
            }

            cl_error_t metadata_ret = scan_metadata(ctx, entry);
            if (metadata_ret != CL_SUCCESS && metadata_ret != CL_EFORMAT) {
                archive_ret = metadata_ret;
                break;
            }

            if (entry.uncompressed_size > 0) {
                cl_error_t size_ret = check_limits("ALZ", ctx, entry.uncompressed_size);
                if (size_ret == CL_EMAXSIZE) {
                    max_size = true;
                    continue;
                }
                if (size_ret != CL_SUCCESS) {
                    archive_ret = size_ret;
                    break;
                }
            }

            cl_error_t ret = magic_scan(ctx, entry.data.data(), entry.data.size(), entry.name);
            if (ret != CL_SUCCESS) {
                return ret;
            }
        }

        if (archive_ret != CL_SUCCESS) {
            return archive_ret;
        }

        if (max_size) {
            cli_append_potentially_unwanted_if_heur_exceedsmax(ctx, kMaxScanSize);
        }
        if (max_files) {
            cli_append_potentially_unwanted_if_heur_exceedsmax(ctx, kMaxFiles);
        }

        return CL_SUCCESS;
    } catch (const std::exception &error) {
        cli_dbgmsg("Failed to parse Alz file: %s\n", error.what());
        return CL_EFORMAT;
    } catch (...) {
        cli_dbgmsg("Failed to parse Alz file.\n");
        return CL_EFORMAT;
    }
}

} // extern "C"
