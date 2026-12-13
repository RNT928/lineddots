#include "crypto.h"

#include <cstdint>
#include <cstring>
#include <vector>

namespace lined {
namespace {

uint32_t load32(const unsigned char* p) {
  return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) | static_cast<uint32_t>(p[3]);
}

void store32(uint32_t value, unsigned char* p) {
  p[0] = static_cast<unsigned char>(value >> 24);
  p[1] = static_cast<unsigned char>(value >> 16);
  p[2] = static_cast<unsigned char>(value >> 8);
  p[3] = static_cast<unsigned char>(value);
}

uint32_t rotl32(uint32_t value, int count) { return (value << count) | (value >> (32 - count)); }
uint32_t rotr32(uint32_t value, int count) { return (value >> count) | (value << (32 - count)); }
uint64_t rotr64(uint64_t value, int count) { return (value >> count) | (value << (64 - count)); }

std::string to_bytes(const std::vector<uint32_t>& words) {
  std::string out(words.size() * 4, '\0');
  for (size_t index = 0; index < words.size(); ++index) {
    store32(words[index], reinterpret_cast<unsigned char*>(&out[index * 4]));
  }
  return out;
}

std::vector<unsigned char> padded(const std::string& data, size_t block, bool big_endian_length) {
  std::vector<unsigned char> message(data.begin(), data.end());
  const uint64_t bits = static_cast<uint64_t>(data.size()) * 8;
  message.push_back(0x80);
  while (message.size() % block != block - 8) {
    message.push_back(0);
  }
  for (int byte = 7; byte >= 0; --byte) {
    message.push_back(static_cast<unsigned char>(bits >> (byte * 8)));
  }
  (void)big_endian_length;
  return message;
}

std::string sha1(const std::string& data) {
  uint32_t h[5] = {0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0};
  const std::vector<unsigned char> message = padded(data, 64, true);
  for (size_t offset = 0; offset < message.size(); offset += 64) {
    uint32_t w[80];
    for (int index = 0; index < 16; ++index) {
      w[index] = load32(&message[offset + index * 4]);
    }
    for (int index = 16; index < 80; ++index) {
      w[index] = rotl32(w[index - 3] ^ w[index - 8] ^ w[index - 14] ^ w[index - 16], 1);
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
    for (int index = 0; index < 80; ++index) {
      uint32_t f = 0, k = 0;
      if (index < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (index < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (index < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const uint32_t temp = rotl32(a, 5) + f + e + k + w[index];
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
  }
  return to_bytes({h[0], h[1], h[2], h[3], h[4]});
}

std::string sha256(const std::string& data) {
  static const uint32_t k[64] = {
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
      0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
      0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
      0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
      0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
      0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
      0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
      0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
      0xc67178f2};
  uint32_t h[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                   0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  const std::vector<unsigned char> message = padded(data, 64, true);
  for (size_t offset = 0; offset < message.size(); offset += 64) {
    uint32_t w[64];
    for (int index = 0; index < 16; ++index) {
      w[index] = load32(&message[offset + index * 4]);
    }
    for (int index = 16; index < 64; ++index) {
      const uint32_t s0 = rotr32(w[index - 15], 7) ^ rotr32(w[index - 15], 18) ^ (w[index - 15] >> 3);
      const uint32_t s1 = rotr32(w[index - 2], 17) ^ rotr32(w[index - 2], 19) ^ (w[index - 2] >> 10);
      w[index] = w[index - 16] + s0 + w[index - 7] + s1;
    }
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int index = 0; index < 64; ++index) {
      const uint32_t s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const uint32_t ch = (e & f) ^ (~e & g);
      const uint32_t temp1 = hh + s1 + ch + k[index] + w[index];
      const uint32_t s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
      const uint32_t temp2 = s0 + maj;
      hh = g;
      g = f;
      f = e;
      e = d + temp1;
      d = c;
      c = b;
      b = a;
      a = temp1 + temp2;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return to_bytes({h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]});
}

std::string sha512(const std::string& data) {
  static const uint64_t k[80] = {
      0x428a2f98d728ae22ULL, 0x7137449123ef65cdULL, 0xb5c0fbcfec4d3b2fULL, 0xe9b5dba58189dbbcULL,
      0x3956c25bf348b538ULL, 0x59f111f1b605d019ULL, 0x923f82a4af194f9bULL, 0xab1c5ed5da6d8118ULL,
      0xd807aa98a3030242ULL, 0x12835b0145706fbeULL, 0x243185be4ee4b28cULL, 0x550c7dc3d5ffb4e2ULL,
      0x72be5d74f27b896fULL, 0x80deb1fe3b1696b1ULL, 0x9bdc06a725c71235ULL, 0xc19bf174cf692694ULL,
      0xe49b69c19ef14ad2ULL, 0xefbe4786384f25e3ULL, 0x0fc19dc68b8cd5b5ULL, 0x240ca1cc77ac9c65ULL,
      0x2de92c6f592b0275ULL, 0x4a7484aa6ea6e483ULL, 0x5cb0a9dcbd41fbd4ULL, 0x76f988da831153b5ULL,
      0x983e5152ee66dfabULL, 0xa831c66d2db43210ULL, 0xb00327c898fb213fULL, 0xbf597fc7beef0ee4ULL,
      0xc6e00bf33da88fc2ULL, 0xd5a79147930aa725ULL, 0x06ca6351e003826fULL, 0x142929670a0e6e70ULL,
      0x27b70a8546d22ffcULL, 0x2e1b21385c26c926ULL, 0x4d2c6dfc5ac42aedULL, 0x53380d139d95b3dfULL,
      0x650a73548baf63deULL, 0x766a0abb3c77b2a8ULL, 0x81c2c92e47edaee6ULL, 0x92722c851482353bULL,
      0xa2bfe8a14cf10364ULL, 0xa81a664bbc423001ULL, 0xc24b8b70d0f89791ULL, 0xc76c51a30654be30ULL,
      0xd192e819d6ef5218ULL, 0xd69906245565a910ULL, 0xf40e35855771202aULL, 0x106aa07032bbd1b8ULL,
      0x19a4c116b8d2d0c8ULL, 0x1e376c085141ab53ULL, 0x2748774cdf8eeb99ULL, 0x34b0bcb5e19b48a8ULL,
      0x391c0cb3c5c95a63ULL, 0x4ed8aa4ae3418acbULL, 0x5b9cca4f7763e373ULL, 0x682e6ff3d6b2b8a3ULL,
      0x748f82ee5defb2fcULL, 0x78a5636f43172f60ULL, 0x84c87814a1f0ab72ULL, 0x8cc702081a6439ecULL,
      0x90befffa23631e28ULL, 0xa4506cebde82bde9ULL, 0xbef9a3f7b2c67915ULL, 0xc67178f2e372532bULL,
      0xca273eceea26619cULL, 0xd186b8c721c0c207ULL, 0xeada7dd6cde0eb1eULL, 0xf57d4f7fee6ed178ULL,
      0x06f067aa72176fbaULL, 0x0a637dc5a2c898a6ULL, 0x113f9804bef90daeULL, 0x1b710b35131c471bULL,
      0x28db77f523047d84ULL, 0x32caab7b40c72493ULL, 0x3c9ebe0a15c9bebcULL, 0x431d67c49c100d4cULL,
      0x4cc5d4becb3e42b6ULL, 0x597f299cfc657e2aULL, 0x5fcb6fab3ad6faecULL, 0x6c44198c4a475817ULL};
  uint64_t h[8] = {0x6a09e667f3bcc908ULL, 0xbb67ae8584caa73bULL, 0x3c6ef372fe94f82bULL,
                   0xa54ff53a5f1d36f1ULL, 0x510e527fade682d1ULL, 0x9b05688c2b3e6c1fULL,
                   0x1f83d9abfb41bd6bULL, 0x5be0cd19137e2179ULL};
  std::vector<unsigned char> message(data.begin(), data.end());
  const uint64_t bits = static_cast<uint64_t>(data.size()) * 8;
  message.push_back(0x80);
  while (message.size() % 128 != 120) {
    message.push_back(0);
  }
  for (int byte = 7; byte >= 0; --byte) {
    message.push_back(static_cast<unsigned char>(bits >> (byte * 8)));
  }
  for (size_t offset = 0; offset < message.size(); offset += 128) {
    uint64_t w[80];
    for (int index = 0; index < 16; ++index) {
      uint64_t word = 0;
      for (int byte = 0; byte < 8; ++byte) {
        word = (word << 8) | message[offset + index * 8 + byte];
      }
      w[index] = word;
    }
    for (int index = 16; index < 80; ++index) {
      const uint64_t s0 = rotr64(w[index - 15], 1) ^ rotr64(w[index - 15], 8) ^ (w[index - 15] >> 7);
      const uint64_t s1 = rotr64(w[index - 2], 19) ^ rotr64(w[index - 2], 61) ^ (w[index - 2] >> 6);
      w[index] = w[index - 16] + s0 + w[index - 7] + s1;
    }
    uint64_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (int index = 0; index < 80; ++index) {
      const uint64_t s1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
      const uint64_t ch = (e & f) ^ (~e & g);
      const uint64_t temp1 = hh + s1 + ch + k[index] + w[index];
      const uint64_t s0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
      const uint64_t maj = (a & b) ^ (a & c) ^ (b & c);
      const uint64_t temp2 = s0 + maj;
      hh = g;
      g = f;
      f = e;
      e = d + temp1;
      d = c;
      c = b;
      b = a;
      a = temp1 + temp2;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  std::string out;
  for (size_t index = 0; index < 8; ++index) {
    for (int byte = 7; byte >= 0; --byte) {
      out.push_back(static_cast<char>(h[index] >> (byte * 8)));
    }
  }
  return out;
}

std::string digest(const std::string& algorithm, const std::string& data) {
  if (algorithm == "sha256") return sha256(data);
  if (algorithm == "sha1") return sha1(data);
  if (algorithm == "sha512") return sha512(data);
  return std::string();
}

}  // namespace

bool hash_known(const std::string& algorithm) {
  return algorithm == "sha256" || algorithm == "sha1" || algorithm == "sha512";
}

std::string hash_bytes(const std::string& algorithm, const std::string& data) {
  return digest(algorithm, data);
}

std::string hmac_bytes(const std::string& algorithm, const std::string& key,
                       const std::string& data) {
  size_t block = algorithm == "sha512" ? 128 : 64;
  std::string padded_key = key;
  if (padded_key.size() > block) {
    padded_key = digest(algorithm, padded_key);
  }
  padded_key.resize(block, '\0');
  std::string inner(block, '\0');
  std::string outer(block, '\0');
  for (size_t index = 0; index < block; ++index) {
    inner[index] = static_cast<char>(static_cast<unsigned char>(padded_key[index]) ^ 0x36);
    outer[index] = static_cast<char>(static_cast<unsigned char>(padded_key[index]) ^ 0x5c);
  }
  return digest(algorithm, outer + digest(algorithm, inner + data));
}

std::string hex_text(const std::string& bytes) {
  static const char* digits = "0123456789abcdef";
  std::string out;
  out.reserve(bytes.size() * 2);
  for (const char byte : bytes) {
    out.push_back(digits[(static_cast<unsigned char>(byte) >> 4) & 0xf]);
    out.push_back(digits[static_cast<unsigned char>(byte) & 0xf]);
  }
  return out;
}

std::string base64_text(const std::string& bytes) {
  static const char* alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  size_t index = 0;
  while (index + 2 < bytes.size()) {
    const uint32_t value = (static_cast<unsigned char>(bytes[index]) << 16) |
                           (static_cast<unsigned char>(bytes[index + 1]) << 8) |
                           static_cast<unsigned char>(bytes[index + 2]);
    out.push_back(alphabet[(value >> 18) & 0x3f]);
    out.push_back(alphabet[(value >> 12) & 0x3f]);
    out.push_back(alphabet[(value >> 6) & 0x3f]);
    out.push_back(alphabet[value & 0x3f]);
    index += 3;
  }
  const size_t left = bytes.size() - index;
  if (left == 1) {
    const uint32_t value = static_cast<unsigned char>(bytes[index]) << 16;
    out.push_back(alphabet[(value >> 18) & 0x3f]);
    out.push_back(alphabet[(value >> 12) & 0x3f]);
    out += "==";
  } else if (left == 2) {
    const uint32_t value = (static_cast<unsigned char>(bytes[index]) << 16) |
                           (static_cast<unsigned char>(bytes[index + 1]) << 8);
    out.push_back(alphabet[(value >> 18) & 0x3f]);
    out.push_back(alphabet[(value >> 12) & 0x3f]);
    out.push_back(alphabet[(value >> 6) & 0x3f]);
    out.push_back('=');
  }
  return out;
}

}  // namespace lined
