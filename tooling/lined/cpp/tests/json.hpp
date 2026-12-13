// A small read-only JSON reader, enough for the shared case table. No dependency.
#pragma once

#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace linedx::test {

struct Json {
  enum class Type { Null, Bool, Number, String, Array, Object };

  Type type = Type::Null;
  bool boolean = false;
  double number = 0;
  std::string str;
  std::vector<Json> array;
  std::vector<std::pair<std::string, Json>> object;

  bool is_string() const { return type == Type::String; }
  bool is_array() const { return type == Type::Array; }
  bool is_object() const { return type == Type::Object; }

  /// A member of an object, or null.
  const Json* get(const std::string& key) const {
    if (type != Type::Object) {
      return nullptr;
    }
    for (const auto& [name, value] : object) {
      if (name == key) {
        return &value;
      }
    }
    return nullptr;
  }
};

class JsonParser {
 public:
  explicit JsonParser(const std::string& text) : text_(text) {}

  Json parse() {
    skip_space();
    Json value = parse_value();
    skip_space();
    if (position_ != text_.size()) {
      fail("trailing data");
    }
    return value;
  }

 private:
  const std::string& text_;
  size_t position_ = 0;

  [[noreturn]] void fail(const std::string& what) const {
    throw std::runtime_error("json: " + what + " at offset " + std::to_string(position_));
  }

  bool done() const { return position_ >= text_.size(); }
  char peek() const { return done() ? '\0' : text_[position_]; }

  void skip_space() {
    while (!done()) {
      const char byte = text_[position_];
      if (byte == ' ' || byte == '\t' || byte == '\n' || byte == '\r') {
        position_ += 1;
      } else {
        break;
      }
    }
  }

  void expect(char byte) {
    if (peek() != byte) {
      fail(std::string("expected '") + byte + "'");
    }
    position_ += 1;
  }

  bool consume_literal(const char* literal) {
    const std::string word(literal);
    if (text_.compare(position_, word.size(), word) != 0) {
      return false;
    }
    position_ += word.size();
    return true;
  }

  Json parse_value() {
    skip_space();
    if (done()) {
      fail("unexpected end");
    }
    switch (peek()) {
      case '{':
        return parse_object();
      case '[':
        return parse_array();
      case '"': {
        Json value;
        value.type = Json::Type::String;
        value.str = parse_string();
        return value;
      }
      case 't': {
        if (!consume_literal("true")) {
          fail("bad literal");
        }
        Json value;
        value.type = Json::Type::Bool;
        value.boolean = true;
        return value;
      }
      case 'f': {
        if (!consume_literal("false")) {
          fail("bad literal");
        }
        Json value;
        value.type = Json::Type::Bool;
        return value;
      }
      case 'n': {
        if (!consume_literal("null")) {
          fail("bad literal");
        }
        return Json();
      }
      default:
        return parse_number();
    }
  }

  Json parse_object() {
    Json value;
    value.type = Json::Type::Object;
    expect('{');
    skip_space();
    if (peek() == '}') {
      position_ += 1;
      return value;
    }
    while (true) {
      skip_space();
      std::string key = parse_string();
      skip_space();
      expect(':');
      Json member = parse_value();
      value.object.emplace_back(std::move(key), std::move(member));
      skip_space();
      if (peek() == ',') {
        position_ += 1;
        continue;
      }
      expect('}');
      return value;
    }
  }

  Json parse_array() {
    Json value;
    value.type = Json::Type::Array;
    expect('[');
    skip_space();
    if (peek() == ']') {
      position_ += 1;
      return value;
    }
    while (true) {
      value.array.push_back(parse_value());
      skip_space();
      if (peek() == ',') {
        position_ += 1;
        continue;
      }
      expect(']');
      return value;
    }
  }

  Json parse_number() {
    const size_t start = position_;
    if (peek() == '-') {
      position_ += 1;
    }
    while (!done()) {
      const char byte = text_[position_];
      const bool part = (byte >= '0' && byte <= '9') || byte == '.' || byte == 'e' ||
                        byte == 'E' || byte == '+' || byte == '-';
      if (!part) {
        break;
      }
      position_ += 1;
    }
    if (position_ == start) {
      fail("unexpected character");
    }
    Json value;
    value.type = Json::Type::Number;
    value.number = std::stod(text_.substr(start, position_ - start));
    return value;
  }

  std::string parse_string() {
    expect('"');
    std::string out;
    while (true) {
      if (done()) {
        fail("unterminated string");
      }
      const char byte = text_[position_];
      position_ += 1;
      if (byte == '"') {
        return out;
      }
      if (byte != '\\') {
        out.push_back(byte);
        continue;
      }
      if (done()) {
        fail("unterminated escape");
      }
      const char escape = text_[position_];
      position_ += 1;
      switch (escape) {
        case '"':
          out.push_back('"');
          break;
        case '\\':
          out.push_back('\\');
          break;
        case '/':
          out.push_back('/');
          break;
        case 'b':
          out.push_back('\b');
          break;
        case 'f':
          out.push_back('\f');
          break;
        case 'n':
          out.push_back('\n');
          break;
        case 'r':
          out.push_back('\r');
          break;
        case 't':
          out.push_back('\t');
          break;
        case 'u':
          append_utf8(out, parse_hex4());
          break;
        default:
          fail("unknown escape");
      }
    }
  }

  unsigned parse_hex4() {
    if (position_ + 4 > text_.size()) {
      fail("short \\u escape");
    }
    unsigned value = 0;
    for (int index = 0; index < 4; ++index) {
      const char byte = text_[position_ + static_cast<size_t>(index)];
      value <<= 4;
      if (byte >= '0' && byte <= '9') {
        value += static_cast<unsigned>(byte - '0');
      } else if (byte >= 'a' && byte <= 'f') {
        value += static_cast<unsigned>(byte - 'a' + 10);
      } else if (byte >= 'A' && byte <= 'F') {
        value += static_cast<unsigned>(byte - 'A' + 10);
      } else {
        fail("bad hex digit");
      }
    }
    position_ += 4;
    return value;
  }

  static void append_utf8(std::string& out, unsigned code_point) {
    if (code_point < 0x80) {
      out.push_back(static_cast<char>(code_point));
    } else if (code_point < 0x800) {
      out.push_back(static_cast<char>(0xC0 | (code_point >> 6)));
      out.push_back(static_cast<char>(0x80 | (code_point & 0x3F)));
    } else if (code_point < 0x10000) {
      out.push_back(static_cast<char>(0xE0 | (code_point >> 12)));
      out.push_back(static_cast<char>(0x80 | ((code_point >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (code_point & 0x3F)));
    } else {
      out.push_back(static_cast<char>(0xF0 | (code_point >> 18)));
      out.push_back(static_cast<char>(0x80 | ((code_point >> 12) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | ((code_point >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (code_point & 0x3F)));
    }
  }
};

inline Json parse_json(const std::string& text) {
  return JsonParser(text).parse();
}

}  // namespace linedx::test
