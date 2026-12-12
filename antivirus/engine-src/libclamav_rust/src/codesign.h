/*
 *  Code signing: detached RSA signatures for CVD files and CDIFF patches.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#ifndef LINED_GUARD_LIBCLAMAV_CODESIGN_H
#define LINED_GUARD_LIBCLAMAV_CODESIGN_H

#include <cstdint>
#include <string>
#include <vector>

namespace lg {

/* A set of trusted certificates, loaded from one folder. */
class Verifier;

/* Load every certificate in the folder. Returns nullptr and sets error. */
Verifier *verifier_new(const std::string &certs_directory, std::string &error);
void verifier_free(Verifier *verifier);

/* Check a detached signature over content.
 * On success, signer_name holds the common name of the signer. */
bool verify_detached(Verifier *verifier, const std::vector<uint8_t> &content,
                     const std::vector<uint8_t> &signature, std::string &signer_name,
                     std::string &error);

/* Make a detached signature over content with a private key and certificates. */
bool sign_detached(const std::vector<std::string> &cert_paths, const std::string &key_path,
                   const std::vector<uint8_t> &content, std::vector<uint8_t> &signature,
                   std::string &error);

} // namespace lg

#endif
