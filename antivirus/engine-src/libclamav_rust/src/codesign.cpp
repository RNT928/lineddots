/*
 *  Code signing: detached RSA signatures for CVD files and CDIFF patches.
 *
 *  Copyright (C) 2024-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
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
#include <exception>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <system_error>
#include <vector>

#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/pkcs7.h>
#include <openssl/x509.h>
#include <openssl/x509_vfy.h>

extern "C" {
#include "clamav.h"
void cli_dbgmsg(const char *str, ...);
void cli_warnmsg(const char *str, ...);
void cli_errmsg(const char *str, ...);
}

#include "codesign.h"
#include "internal.h"

namespace {

/* The feature level of a PKCS#7 signature in a .sign file. The engine accepts
 * signatures at or above this level, and the local engine is above it. */
const unsigned int kPkcs7PemFlevel = 230;

/* The signature line in a .sign file: <min>::pkcs7-pem:<pem body> */
const char kSignatureFormat[] = "pkcs7-pem";

const char kSignFileHeader[] = "#clamsign-1.0";

void log_debug(const std::string &text)
{
    cli_dbgmsg("%s\n", text.c_str());
}

void log_warn(const std::string &text)
{
    cli_warnmsg("%s\n", text.c_str());
}

/* Take the messages OpenSSL queued and clear the queue. */
std::string openssl_errors()
{
    std::string text;
    unsigned long code = 0;
    char buffer[256];

    while ((code = ERR_get_error()) != 0) {
        ERR_error_string_n(code, buffer, sizeof(buffer));
        if (!text.empty()) {
            text += ": ";
        }
        text += buffer;
    }

    if (text.empty()) {
        text = "unknown OpenSSL error";
    }
    return text;
}

struct X509Free {
    void operator()(X509 *cert) const { X509_free(cert); }
};

struct Pkcs7Free {
    void operator()(PKCS7 *p7) const { PKCS7_free(p7); }
};

struct StoreFree {
    void operator()(X509_STORE *store) const { X509_STORE_free(store); }
};

struct KeyFree {
    void operator()(EVP_PKEY *key) const { EVP_PKEY_free(key); }
};

struct BioFree {
    void operator()(BIO *bio) const { BIO_free(bio); }
};

using X509Ptr = std::unique_ptr<X509, X509Free>;
using Pkcs7Ptr = std::unique_ptr<PKCS7, Pkcs7Free>;
using StorePtr = std::unique_ptr<X509_STORE, StoreFree>;
using KeyPtr = std::unique_ptr<EVP_PKEY, KeyFree>;
using BioPtr = std::unique_ptr<BIO, BioFree>;

/* The common name of a certificate, or an empty string. */
std::string common_name(X509 *cert)
{
    if (cert == nullptr) {
        return std::string();
    }

    X509_NAME *subject = X509_get_subject_name(cert);
    if (subject == nullptr) {
        return std::string();
    }

    int index = X509_NAME_get_index_by_NID(subject, NID_commonName, -1);
    if (index < 0) {
        return std::string();
    }

    X509_NAME_ENTRY *entry = X509_NAME_get_entry(subject, index);
    if (entry == nullptr) {
        return std::string();
    }

    ASN1_STRING *data = X509_NAME_ENTRY_get_data(entry);
    if (data == nullptr) {
        return std::string();
    }

    unsigned char *text = nullptr;
    int length = ASN1_STRING_to_UTF8(&text, data);
    if (length < 0) {
        return std::string();
    }

    std::string name(reinterpret_cast<char *>(text), static_cast<size_t>(length));
    OPENSSL_free(text);
    return name;
}

/* Read every certificate in one PEM file. */
bool read_certs(const std::string &path, std::vector<X509Ptr> &certs, std::string &error)
{
    BioPtr file(BIO_new_file(path.c_str(), "rb"));
    if (!file) {
        error = "cannot open certificate file '" + path + "': " + openssl_errors();
        return false;
    }

    while (true) {
        X509 *cert = PEM_read_bio_X509(file.get(), nullptr, nullptr, nullptr);
        if (cert == nullptr) {
            /* No more certificates in this file. Clear the "no start line"
             * error when the file was read to the end. */
            ERR_clear_error();
            break;
        }
        certs.emplace_back(cert);
    }

    if (certs.empty()) {
        error = "no certificate found in '" + path + "'";
        return false;
    }
    return true;
}

/* Read one private key in PEM form. */
KeyPtr read_private_key(const std::string &path, std::string &error)
{
    BioPtr file(BIO_new_file(path.c_str(), "rb"));
    if (!file) {
        error = "cannot open signing key '" + path + "': " + openssl_errors();
        return KeyPtr();
    }

    EVP_PKEY *key = PEM_read_bio_PrivateKey(file.get(), nullptr, nullptr, nullptr);
    if (key == nullptr) {
        error = "cannot read signing key '" + path + "': " + openssl_errors();
        return KeyPtr();
    }
    return KeyPtr(key);
}

/* Make a PKCS#7 structure from PEM text or from DER bytes. */
Pkcs7Ptr read_pkcs7(const std::vector<uint8_t> &signature, std::string &error)
{
    if (signature.empty()) {
        error = "the signature is empty";
        return Pkcs7Ptr();
    }

    /* PEM text starts with a dash. */
    if (signature[0] == '-') {
        BioPtr bio(BIO_new_mem_buf(signature.data(), static_cast<int>(signature.size())));
        if (!bio) {
            error = "cannot read the signature: " + openssl_errors();
            return Pkcs7Ptr();
        }
        PKCS7 *p7 = PEM_read_bio_PKCS7(bio.get(), nullptr, nullptr, nullptr);
        if (p7 == nullptr) {
            error = "cannot read the PKCS#7 signature: " + openssl_errors();
            return Pkcs7Ptr();
        }
        return Pkcs7Ptr(p7);
    }

    const unsigned char *start = signature.data();
    PKCS7 *p7 = d2i_PKCS7(nullptr, &start, static_cast<long>(signature.size()));
    if (p7 == nullptr) {
        error = "cannot read the PKCS#7 signature: " + openssl_errors();
        return Pkcs7Ptr();
    }
    return Pkcs7Ptr(p7);
}

/* Turn a .sign file body into PEM text the OpenSSL reader accepts. */
std::vector<uint8_t> pem_from_body(const std::string &body)
{
    std::string text = "-----BEGIN PKCS7-----\n";
    text += body;
    text += "\n-----END PKCS7-----\n";
    return std::vector<uint8_t>(text.begin(), text.end());
}

/* The PEM body of a PKCS#7 structure, without the begin and end lines and
 * without white space. This is what a .sign file holds. */
bool pkcs7_body(PKCS7 *p7, std::string &body, std::string &error)
{
    BioPtr bio(BIO_new(BIO_s_mem()));
    if (!bio) {
        error = "cannot make the signature: " + openssl_errors();
        return false;
    }

    if (PEM_write_bio_PKCS7(bio.get(), p7) != 1) {
        error = "cannot write the PKCS#7 signature: " + openssl_errors();
        return false;
    }

    char *data = nullptr;
    long length = BIO_get_mem_data(bio.get(), &data);
    if (data == nullptr || length <= 0) {
        error = "cannot read the PKCS#7 signature";
        return false;
    }

    const std::string pem(data, static_cast<size_t>(length));

    /* Drop the begin and end lines, and all white space. */
    body.clear();
    size_t start = 0;
    while (start <= pem.size()) {
        size_t end = pem.find('\n', start);
        std::string line = pem.substr(start, end == std::string::npos ? std::string::npos : end - start);
        start = (end == std::string::npos) ? pem.size() + 1 : end + 1;

        if (line.rfind("-----BEGIN PKCS7-----", 0) == 0 || line.rfind("-----END PKCS7-----", 0) == 0) {
            continue;
        }
        for (char letter : line) {
            if (letter != '\r' && letter != '\n' && letter != ' ' && letter != '\t') {
                body += letter;
            }
        }
    }

    if (body.empty()) {
        error = "the PKCS#7 signature is empty";
        return false;
    }
    return true;
}

/* Remove the begin and end lines and the white space of PEM text. */
std::string pem_to_body(const std::string &pem)
{
    std::string body;
    size_t start = 0;
    while (start <= pem.size()) {
        size_t end = pem.find('\n', start);
        std::string line = pem.substr(start, end == std::string::npos ? std::string::npos : end - start);
        start = (end == std::string::npos) ? pem.size() + 1 : end + 1;

        if (line.rfind("-----BEGIN PKCS7-----", 0) == 0 || line.rfind("-----END PKCS7-----", 0) == 0) {
            continue;
        }
        for (char letter : line) {
            if (letter != '\r' && letter != '\n' && letter != ' ' && letter != '\t') {
                body += letter;
            }
        }
    }
    return body;
}

/* Ask a certificate store if the signature over content is good. */
bool check_signature(X509_STORE *store, const std::vector<uint8_t> &content,
                     const std::vector<uint8_t> &signature, std::string &signer_names,
                     std::string &error)
{
    Pkcs7Ptr p7 = read_pkcs7(signature, error);
    if (!p7) {
        return false;
    }

    static const uint8_t empty[1] = {0};
    const void *content_data = content.empty() ? static_cast<const void *>(empty)
                                               : static_cast<const void *>(content.data());
    BioPtr input(BIO_new_mem_buf(content_data, static_cast<int>(content.size())));
    if (!input) {
        error = "cannot read the file data: " + openssl_errors();
        return false;
    }

    const int flags = PKCS7_DETACHED | PKCS7_BINARY | PKCS7_NOCRL;

    /* The names of the signers, so a good result can say who signed. */
    STACK_OF(X509) *signers = PKCS7_get0_signers(p7.get(), nullptr, flags);
    std::string names;
    if (signers != nullptr) {
        for (int i = 0; i < sk_X509_num(signers); i++) {
            const std::string name = common_name(sk_X509_value(signers, i));
            if (name.empty()) {
                continue;
            }
            if (!names.empty()) {
                names += ", ";
            }
            names += name;
        }
        sk_X509_free(signers);
    }

    if (PKCS7_verify(p7.get(), nullptr, store, input.get(), nullptr, flags) != 1) {
        const std::string reason = openssl_errors();
        if (!names.empty()) {
            log_warn("Error verifying signature signed by " + names + ": " + reason);
        }
        error = "Signature verification failed: " + reason;
        return false;
    }

    log_debug("Successfully verified signature signed by: " + names);
    signer_names = names;
    return true;
}

/* The paths in one .sign file line. Empty when the line is not a signature. */
struct SignLine {
    unsigned int min_flevel = 0;
    bool has_max_flevel = false;
    unsigned int max_flevel = 0;
    std::string format;
    std::string body;
};

bool parse_sign_line(const std::string &line, SignLine &out)
{
    /* <min>:<max>:<format>:<body> */
    const size_t first = line.find(':');
    if (first == std::string::npos) {
        return false;
    }
    const size_t second = line.find(':', first + 1);
    if (second == std::string::npos) {
        return false;
    }
    const size_t third = line.find(':', second + 1);
    if (third == std::string::npos) {
        return false;
    }

    const std::string min_text = line.substr(0, first);
    const std::string max_text = line.substr(first + 1, second - first - 1);

    if (min_text.empty()) {
        return false;
    }
    for (char letter : min_text) {
        if (letter < '0' || letter > '9') {
            return false;
        }
    }
    out.min_flevel = static_cast<unsigned int>(std::strtoul(min_text.c_str(), nullptr, 10));

    out.has_max_flevel = !max_text.empty();
    if (out.has_max_flevel) {
        for (char letter : max_text) {
            if (letter < '0' || letter > '9') {
                return false;
            }
        }
        out.max_flevel = static_cast<unsigned int>(std::strtoul(max_text.c_str(), nullptr, 10));
    }

    out.format = line.substr(second + 1, third - second - 1);
    out.body = line.substr(third + 1);
    return true;
}

bool read_text_file(const std::string &path, std::string &text, std::string &error)
{
    std::ifstream file(path, std::ios::binary);
    if (!file) {
        error = "cannot open '" + path + "'";
        return false;
    }

    std::string all((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
    if (file.bad()) {
        error = "cannot read '" + path + "'";
        return false;
    }
    text.swap(all);
    return true;
}

/* Paths that exist, in full form, like the Rust code did. */
bool full_path(const std::string &path, std::string &out, std::string &error, const std::string &what)
{
    std::error_code code;
    std::filesystem::path full = std::filesystem::canonical(std::filesystem::path(path), code);
    if (code) {
        error = "Invalid " + what + " '" + path + "': " + code.message();
        return false;
    }
    out = full.string();
    return true;
}

/* Make the signature file from content already read. */
bool write_signature_file(const std::string &signature_file_path, const std::string &body,
                          bool append, std::string &error)
{
    std::error_code code;
    const bool exists = std::filesystem::exists(std::filesystem::path(signature_file_path), code);
    if (code) {
        error = "cannot look for '" + signature_file_path + "': " + code.message();
        return false;
    }

    const bool need_header = !(exists && append);

    std::ios::openmode mode = std::ios::binary | std::ios::out;
    if (exists && append) {
        mode |= std::ios::app;
    } else {
        mode |= std::ios::trunc;
    }

    std::ofstream file(signature_file_path, mode);
    if (!file) {
        error = "cannot write '" + signature_file_path + "'";
        return false;
    }

    if (need_header) {
        file << kSignFileHeader << "\n";
    } else {
        file << "\n";
    }

    file << body << "\n";

    if (!file) {
        error = "cannot write '" + signature_file_path + "'";
        return false;
    }
    return true;
}

} // namespace

namespace lg {

/* A set of trusted certificates. */
class Verifier {
public:
    X509_STORE *store = nullptr;
    std::string certs_directory;

    ~Verifier()
    {
        if (store != nullptr) {
            X509_STORE_free(store);
        }
    }
};

Verifier *verifier_new(const std::string &certs_directory, std::string &error)
{
    std::error_code code;
    if (!std::filesystem::is_directory(std::filesystem::path(certs_directory), code) || code) {
        error = "Invalid certs directory '" + certs_directory + "'";
        return nullptr;
    }

    StorePtr store(X509_STORE_new());
    if (!store) {
        error = "Cert Store: " + openssl_errors();
        return nullptr;
    }

    std::vector<std::string> common_names;

    std::filesystem::directory_iterator it(std::filesystem::path(certs_directory), code);
    if (code) {
        error = "Cert Store: cannot read '" + certs_directory + "': " + code.message();
        return nullptr;
    }

    for (const std::filesystem::directory_entry &entry : it) {
        std::error_code file_code;
        if (!entry.is_regular_file(file_code) || file_code) {
            continue;
        }

        const std::string extension = lg::lower(entry.path().extension().string());
        if (extension != ".pem" && extension != ".crt") {
            continue;
        }

        std::vector<X509Ptr> certs;
        std::string read_error;
        if (!read_certs(entry.path().string(), certs, read_error)) {
            log_debug("Error reading certificate file '" + entry.path().string() + "': " + read_error);
            continue;
        }

        for (X509Ptr &cert : certs) {
            const std::string name = common_name(cert.get());
            if (std::find(common_names.begin(), common_names.end(), name) != common_names.end()) {
                error = "Cert Store: More than one certificate with the same common name '" + name +
                        "' found in the certs directory. Ref: https://github.com/openssl/openssl/issues/16304";
                return nullptr;
            }
            common_names.push_back(name);

            log_debug("Adding certificate to verifier store: " + name);
            if (X509_STORE_add_cert(store.get(), cert.get()) != 1) {
                error = "Cert Store: " + openssl_errors();
                return nullptr;
            }
        }
    }

    Verifier *verifier = new Verifier();
    verifier->store = store.release();
    verifier->certs_directory = certs_directory;
    return verifier;
}

void verifier_free(Verifier *verifier)
{
    delete verifier;
}

bool verify_detached(Verifier *verifier, const std::vector<uint8_t> &content,
                     const std::vector<uint8_t> &signature, std::string &signer_name,
                     std::string &error)
{
    if (verifier == nullptr || verifier->store == nullptr) {
        error = "Can't verify: the certificate store is missing";
        return false;
    }

    std::string names;
    if (!check_signature(verifier->store, content, signature, names, error)) {
        return false;
    }
    signer_name = names;
    return true;
}

bool sign_detached(const std::vector<std::string> &cert_paths, const std::string &key_path,
                   const std::vector<uint8_t> &content, std::vector<uint8_t> &signature,
                   std::string &error)
{
    /* The first certificate signs. The others form the chain. */
    X509 *signing_cert = nullptr;
    STACK_OF(X509) *chain = sk_X509_new_null();
    if (chain == nullptr) {
        error = "Can't sign: out of memory";
        return false;
    }

    for (const std::string &path : cert_paths) {
        std::vector<X509Ptr> certs;
        if (!read_certs(path, certs, error)) {
            sk_X509_free(chain);
            return false;
        }

        for (X509Ptr &cert : certs) {
            if (signing_cert == nullptr) {
                X509_up_ref(cert.get());
                signing_cert = cert.get();
                log_debug("Signing cert: " + common_name(cert.get()));
            } else {
                X509_up_ref(cert.get());
                if (sk_X509_push(chain, cert.get()) == 0) {
                    error = "Can't sign: out of memory";
                    X509_free(cert.get());
                    X509_free(signing_cert);
                    sk_X509_free(chain);
                    return false;
                }
                log_debug("Trust chain cert: " + common_name(cert.get()));
            }
        }
    }

    if (signing_cert == nullptr) {
        sk_X509_free(chain);
        error = "Cannot sign: No signing certificate found in the provided certificate file";
        return false;
    }

    KeyPtr key = read_private_key(key_path, error);
    if (!key) {
        X509_free(signing_cert);
        sk_X509_free(chain);
        return false;
    }
    log_debug("Signing key read");

    static const uint8_t empty[1] = {0};
    const void *content_data = content.empty() ? static_cast<const void *>(empty)
                                               : static_cast<const void *>(content.data());
    BioPtr input(BIO_new_mem_buf(content_data, static_cast<int>(content.size())));
    if (!input) {
        X509_free(signing_cert);
        sk_X509_free(chain);
        error = "Can't sign: " + openssl_errors();
        return false;
    }

    PKCS7 *p7 = PKCS7_sign(signing_cert, key.get(), chain, input.get(), PKCS7_DETACHED | PKCS7_BINARY);

    X509_free(signing_cert);
    sk_X509_free(chain); /* The chain certificates belong to the PKCS#7 now. */

    if (p7 == nullptr) {
        error = "Can't sign: " + openssl_errors();
        return false;
    }
    Pkcs7Ptr holder(p7);

    std::string body;
    if (!pkcs7_body(holder.get(), body, error)) {
        return false;
    }

    /* The caller gets PEM text, which read_pkcs7() accepts back. */
    std::string pem = "-----BEGIN PKCS7-----\n";
    pem += body;
    pem += "\n-----END PKCS7-----\n";

    signature.assign(pem.begin(), pem.end());
    return true;
}

} // namespace lg

extern "C" {

bool codesign_sign_file(const char *target_file_path_str, const char *signature_file_path_str,
                        const char *signing_key_path_str, const char *const *cert_paths_str,
                        size_t cert_paths_len, bool append, FFIError **err)
{
    try {
        if (target_file_path_str == nullptr) {
            return lg::fail(err, "Can't sign: the target file path is NULL");
        }
        if (signature_file_path_str == nullptr) {
            return lg::fail(err, "Can't sign: the signature file path is NULL");
        }
        if (signing_key_path_str == nullptr) {
            return lg::fail(err, "Can't sign: the signing key path is NULL");
        }
        if (cert_paths_str == nullptr && cert_paths_len > 0) {
            return lg::fail(err, "Can't sign: the certificate paths are NULL");
        }

        std::string error;
        std::string target;
        if (!full_path(target_file_path_str, target, error, "target file path")) {
            return lg::fail(err, "Can't sign: " + error);
        }

        std::vector<std::string> cert_paths;
        for (size_t i = 0; i < cert_paths_len; i++) {
            if (cert_paths_str[i] == nullptr) {
                return lg::fail(err, "Can't sign: Intermediate certificate path is NULL");
            }
            std::string path;
            if (!full_path(cert_paths_str[i], path, error, "intermediate certificate path")) {
                log_warn(error);
                return lg::fail(err, "Can't sign: " + error);
            }
            cert_paths.push_back(path);
        }

        std::string key_path;
        if (!full_path(signing_key_path_str, key_path, error, "signing key path")) {
            return lg::fail(err, "Can't sign: " + error);
        }

        std::vector<uint8_t> content;
        if (!lg::read_file(target, content, error)) {
            return lg::fail(err, "Can't sign: " + error);
        }

        std::vector<uint8_t> signature;
        if (!lg::sign_detached(cert_paths, key_path, content, signature, error)) {
            return lg::fail(err, error);
        }

        /* The signature file holds one line: 230::pkcs7-pem:<body> */
        const std::string body = pem_to_body(std::string(signature.begin(), signature.end()));
        if (body.empty()) {
            return lg::fail(err, "Can't sign: the PKCS#7 signature is empty");
        }

        std::string line = std::to_string(kPkcs7PemFlevel);
        line += "::";
        line += kSignatureFormat;
        line += ":";
        line += body;

        if (!write_signature_file(signature_file_path_str, line, append, error)) {
            return lg::fail(err, "Can't sign: " + error);
        }

        log_debug("File signed successfully");
        return true;
    } catch (const std::exception &problem) {
        return lg::fail(err, std::string("Can't sign: ") + problem.what());
    } catch (...) {
        return lg::fail(err, "Can't sign: unknown error");
    }
}

bool codesign_verify_file(const char *signed_file_path_str, const char *signature_file_path_str,
                          const void *verifier_ptr, char **signer_name, FFIError **err)
{
    try {
        if (signed_file_path_str == nullptr) {
            return lg::fail(err, "Can't verify: the signed file path is NULL");
        }
        if (signature_file_path_str == nullptr) {
            return lg::fail(err, "Can't verify: the signature file path is NULL");
        }
        if (verifier_ptr == nullptr) {
            return lg::fail(err, "Can't verify: the verifier is NULL");
        }
        if (signer_name == nullptr) {
            return lg::fail(err, "Can't verify: signer_name output parameter is NULL");
        }

        std::string error;
        std::string signed_path;
        if (!full_path(signed_file_path_str, signed_path, error, "signed file path")) {
            return lg::fail(err, "Can't verify: " + error);
        }
        std::string signature_path;
        if (!full_path(signature_file_path_str, signature_path, error, "signature file path")) {
            return lg::fail(err, "Can't verify: " + error);
        }

        lg::Verifier *verifier = static_cast<lg::Verifier *>(const_cast<void *>(verifier_ptr));

        std::vector<uint8_t> content;
        if (!lg::read_file(signed_path, content, error)) {
            return lg::fail(err, "Can't verify: " + error);
        }

        std::string text;
        if (!read_text_file(signature_path, text, error)) {
            return lg::fail(err, "Can't verify: " + error);
        }

        const unsigned int current_flevel = cl_retflevel();

        size_t start = 0;
        size_t index = 0;
        bool first_line = true;
        while (start <= text.size()) {
            size_t end = text.find('\n', start);
            std::string line = text.substr(start, end == std::string::npos ? std::string::npos : end - start);
            start = (end == std::string::npos) ? text.size() + 1 : end + 1;

            if (!line.empty() && line.back() == '\r') {
                line.pop_back();
            }

            if (first_line) {
                first_line = false;
                if (line.rfind("#clamsign", 0) != 0) {
                    return lg::fail(err, "Can't verify: Unsupported signature file format, expected first line start with '#clamsign-1.0'");
                }
                const size_t dash = line.find('-');
                const std::string version = dash == std::string::npos ? std::string() : line.substr(dash + 1);
                if (version != "1.0") {
                    return lg::fail(err, "Can't verify: Unsupported signature file version, expected '1.0'");
                }
                index++;
                continue;
            }

            /* Drop the spaces around the line. */
            const size_t first = line.find_first_not_of(" \t");
            if (first == std::string::npos) {
                index++;
                continue;
            }
            line = line.substr(first, line.find_last_not_of(" \t") - first + 1);

            if (line.empty() || line[0] == '#') {
                index++;
                continue;
            }

            SignLine parsed;
            if (!parse_sign_line(line, parsed)) {
                return lg::fail(err, "Can't verify: Error parsing signature at line " + std::to_string(index));
            }

            if (parsed.format != kSignatureFormat) {
                return lg::fail(err, "Can't verify: Unsupported signature format '" + parsed.format + "'");
            }

            if (current_flevel < parsed.min_flevel ||
                (parsed.has_max_flevel && current_flevel > parsed.max_flevel)) {
                log_debug("Signature at line " + std::to_string(index) +
                          " has a feature level range that does not include this engine");
                index++;
                continue;
            }

            const std::vector<uint8_t> pem = pem_from_body(parsed.body);
            std::string signer;
            std::string verify_error;
            if (lg::verify_detached(verifier, content, pem, signer, verify_error)) {
                *signer_name = lg::dup_for_c(signer);
                if (*signer_name == nullptr) {
                    return lg::fail(err, "Can't verify: out of memory");
                }
                log_debug("CVD verified successfully");
                return true;
            }

            /* A signature that does not verify against this store stops the
             * check, like the Rust code did. */
            return lg::fail(err, "Can't verify: " + verify_error);
        }

        return lg::fail(err, "Can't verify: Unable to verify any digital signatures");
    } catch (const std::exception &problem) {
        return lg::fail(err, std::string("Can't verify: ") + problem.what());
    } catch (...) {
        return lg::fail(err, "Can't verify: unknown error");
    }
}

bool codesign_verifier_new(const char *certs_directory_str, void **verifier, FFIError **err)
{
    try {
        if (certs_directory_str == nullptr) {
            return lg::fail(err, "Can't verify: the certs directory is NULL");
        }
        if (verifier == nullptr) {
            return lg::fail(err, "Can't verify: verifier output parameter is NULL");
        }

        std::string error;
        std::string directory;
        if (!full_path(certs_directory_str, directory, error, "certs directory")) {
            return lg::fail(err, "Can't verify: " + error);
        }

        lg::Verifier *created = lg::verifier_new(directory, error);
        if (created == nullptr) {
            return lg::fail(err, "Can't verify: " + error);
        }

        *verifier = static_cast<void *>(created);
        log_debug("Verifier created successfully");
        return true;
    } catch (const std::exception &problem) {
        return lg::fail(err, std::string("Can't verify: ") + problem.what());
    } catch (...) {
        return lg::fail(err, "Can't verify: unknown error");
    }
}

void codesign_verifier_free(void *verifier)
{
    if (verifier == nullptr) {
        return;
    }
    lg::verifier_free(static_cast<lg::Verifier *>(verifier));
}

} // extern "C"
