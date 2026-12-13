// The hashes `node:crypto` needs here, and HMAC built on them.
#pragma once

#include <string>

namespace lined {

/// The raw digest bytes of `data`.
std::string hash_bytes(const std::string& algorithm, const std::string& data);

/// HMAC over `data` with `key`, as raw bytes.
std::string hmac_bytes(const std::string& algorithm, const std::string& key,
                       const std::string& data);

std::string hex_text(const std::string& bytes);
std::string base64_text(const std::string& bytes);

/// True when this build has the algorithm.
bool hash_known(const std::string& algorithm);

}  // namespace lined
