/*
 *  C interface of the engine parts that the Rust library used to provide.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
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

#ifndef __CLAMAV_RUST_H
#define __CLAMAV_RUST_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "clamav.h"
#include "other_types.h"

#ifdef __cplusplus
extern "C" {
#endif

/* An error from one of these functions, with its message inside. */
typedef struct FFIError FFIError;

typedef struct cli_ctx_tag cli_ctx;
struct cli_ac_data;

/* Kinds of evidence. A strong indicator alerts on its own. */
typedef enum IndicatorType {
    IndicatorType_Strong,
    IndicatorType_PotentiallyUnwanted,
    IndicatorType_Weak,
} IndicatorType;

/* Errors */
const char *ffierror_fmt(FFIError *err);
void ffierror_free(FFIError *err);
void ffi_cstring_free(char *cstring);

/* Logging */
bool clrs_log_init(void);
void clrs_eprint(const char *c_buf);

/* Files and directories */
bool glob_rm(const char *glob_str, FFIError **err);
bool mkdir_w32(const char *path, FFIError **err);

/* Evidence */
evidence_t evidence_new(void);
bool evidence_new_from_child(evidence_t child, evidence_t *evidence_out, bool from_normalized, FFIError **err);
bool evidence_add_child_evidence(evidence_t evidence, evidence_t child, bool from_normalized, FFIError **err);
void evidence_free(evidence_t evidence);
bool evidence_render_verdict(evidence_t evidence);
const char *evidence_get_last_alert(evidence_t evidence);
const char *evidence_get_indicator(evidence_t evidence, IndicatorType indicator_type, size_t index, size_t *out_depth, size_t *out_object_id);
size_t evidence_num_alerts(evidence_t evidence);
size_t evidence_num_indicators_type(evidence_t evidence, IndicatorType indicator_type);
bool evidence_add_indicator(evidence_t evidence, const char *name, IndicatorType indicator_type, size_t object_id, FFIError **err);
bool evidence_remove_indicator(evidence_t evidence, const char *name, IndicatorType indicator_type, FFIError **err);

/* Image fuzzy hashes */
bool fuzzy_hash_calculate_image(const uint8_t *file_bytes, size_t file_size, uint8_t *hash_out, size_t hash_out_len, FFIError **err);
void *fuzzy_hashmap_new(void);
void fuzzy_hash_free_hashmap(void *fuzzy_hashmap);
bool fuzzy_hash_check(void *fuzzy_hashmap, struct cli_ac_data *mdata, image_fuzzy_hash_t image_fuzzy_hash);
bool fuzzy_hash_load_subsignature(void *fuzzy_hashmap, const char *hexsig, uint32_t lsig_id, uint32_t subsig_id, FFIError **err);

/* Code signing */
bool codesign_sign_file(const char *target_file_path_str, const char *signature_file_path_str, const char *signing_key_path_str, const char *const *cert_paths_str, size_t cert_paths_len, bool append, FFIError **err);
bool codesign_verify_file(const char *signed_file_path_str, const char *signature_file_path_str, const void *verifier_ptr, char **signer_name, FFIError **err);
bool codesign_verifier_new(const char *certs_directory_str, void **verifier, FFIError **err);
void codesign_verifier_free(void *verifier);

/* CVD and CDIFF files */
bool cvd_check(const char *cvd_file_path_str, const char *certs_directory_str, bool skip_sign_verify, bool disable_legacy_dsig, char **signer_name, FFIError **err);
bool cvd_unpack(void *cvd, const char *destination_path_str, FFIError **err);
void *cvd_open(const char *cvd_file_path_str, FFIError **err);
bool cvd_verify(const void *cvd, const void *verifier_ptr, bool disable_legacy_dsig, char **signer_name, FFIError **err);
void cvd_free(void *cvd);
uint64_t cvd_get_time_creation(const void *cvd);
uint32_t cvd_get_version(const void *cvd);
char *cvd_get_name(const void *cvd);
uint32_t cvd_get_num_sigs(const void *cvd);
uint32_t cvd_get_min_flevel(const void *cvd);
char *cvd_get_builder(const void *cvd);
int32_t cvd_get_file_descriptor(const void *cvd);
void *cvd_get_file_handle(const void *cvd);

bool script2cdiff(const char *script, const char *builder, const char *server);
bool cdiff_apply(const char *cdiff_file_path_str, const void *verifier_ptr, uint16_t mode, FFIError **err);

/* Scanners that used to live in Rust */
cl_error_t scan_onenote(cli_ctx *ctx);
cl_error_t scan_lha_lzh(cli_ctx *ctx);
cl_error_t cli_scanalz(cli_ctx *ctx);
cl_error_t html_style_block_handler(cli_ctx *ctx, const char *file_bytes);

#ifdef __cplusplus
}
#endif

#endif /* __CLAMAV_RUST_H */
