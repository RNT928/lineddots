// Lined's own bundler: `linedx-bundle`.
//
// It reads an entry module, follows its `import` statements, and writes one file
// that Node.js runs. Each module keeps its own scope inside a wrapper function,
// and `__require` caches it, so the output behaves like the module graph.
//
// The supported subset is deliberate:
//   - `import d from`, `import { a as b } from`, `import * as ns from`,
//     `import "x"`, and the same forms without `from` for exports.
//   - `export default`, `export const/let/var`, `export function`, `export class`,
//     `export { a as b }`, `export * from`.
//   - JSON files, as a default export.
//   - Bare specifiers through `node_modules`, honouring `module` and `main`.
// Not supported: TypeScript or JSX syntax, CommonJS `require`, dynamic `import()`,
// and top-level `await`. `cpp/README.md` lists this too.
#include <algorithm>
#include <cctype>
#include <fstream>
#include <functional>
#include <map>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "linedx/linedx.hpp"

namespace linedx {

namespace {

bool ident_start(char character) {
  return std::isalpha(static_cast<unsigned char>(character)) != 0 || character == '_' ||
         character == '$';
}

bool ident_char(char character) {
  return std::isalnum(static_cast<unsigned char>(character)) != 0 || character == '_' ||
         character == '$';
}

bool blank(char character) {
  return character == ' ' || character == '\t' || character == '\r' || character == '\n';
}

std::string trimmed(const std::string& text) {
  size_t begin = 0;
  size_t end = text.size();
  while (begin < end && blank(text[begin])) {
    ++begin;
  }
  while (end > begin && blank(text[end - 1])) {
    --end;
  }
  return text.substr(begin, end - begin);
}

std::string read_file(const fs::path& path) {
  std::ifstream input(path, std::ios::binary);
  std::ostringstream text;
  text << input.rdbuf();
  return text.str();
}

/// One replacement in a module body. `text` can hold `\x01<N>\x01`, a module id
/// that is not known until the whole graph is resolved.
struct Edit {
  size_t begin = 0;
  size_t end = 0;
  std::string text;
};

struct Named {
  std::string original;
  std::string local;
};

struct ParsedModule {
  std::vector<std::string> specs;
  std::vector<Edit> edits;
  std::vector<std::pair<std::string, std::string>> appends;
  std::string error;
};

std::string marker(size_t index) {
  return std::string("\x01") + std::to_string(index) + std::string("\x01");
}

size_t skip_string(const std::string& source, size_t index) {
  const char quote = source[index];
  size_t cursor = index + 1;
  while (cursor < source.size()) {
    if (source[cursor] == '\\') {
      cursor += 2;
      continue;
    }
    if (source[cursor] == quote) {
      return cursor + 1;
    }
    ++cursor;
  }
  return source.size();
}

/// The index after the `}` that matches the `{` at `open`.
size_t skip_brace(const std::string& source, size_t open) {
  int depth = 0;
  size_t cursor = open;
  while (cursor < source.size()) {
    const char character = source[cursor];
    if (character == '\'' || character == '"' || character == '`') {
      cursor = skip_string(source, cursor);
      continue;
    }
    if (character == '/' && cursor + 1 < source.size() && source[cursor + 1] == '/') {
      while (cursor < source.size() && source[cursor] != '\n') {
        ++cursor;
      }
      continue;
    }
    if (character == '/' && cursor + 1 < source.size() && source[cursor + 1] == '*') {
      cursor += 2;
      while (cursor + 1 < source.size() &&
             !(source[cursor] == '*' && source[cursor + 1] == '/')) {
        ++cursor;
      }
      cursor = std::min(cursor + 2, source.size());
      continue;
    }
    if (character == '{') {
      ++depth;
    } else if (character == '}') {
      --depth;
      if (depth == 0) {
        return cursor + 1;
      }
    }
    ++cursor;
  }
  return source.size();
}

std::vector<std::string> split_commas(const std::string& text) {
  std::vector<std::string> parts;
  std::string current;
  int depth = 0;
  for (size_t index = 0; index < text.size(); ++index) {
    const char character = text[index];
    if (character == '{' || character == '[' || character == '(') {
      ++depth;
    } else if (character == '}' || character == ']' || character == ')') {
      --depth;
    } else if (character == '\'' || character == '"' || character == '`') {
      const size_t after = skip_string(text, index);
      current += text.substr(index, after - index);
      index = after - 1;
      continue;
    }
    if (character == ',' && depth == 0) {
      parts.push_back(trimmed(current));
      current.clear();
      continue;
    }
    current += character;
  }
  if (!trimmed(current).empty()) {
    parts.push_back(trimmed(current));
  }
  return parts;
}

/// `{ a, b as c }` to its bindings.
std::vector<Named> parse_named(const std::string& clause) {
  std::vector<Named> names;
  std::string inner = trimmed(clause);
  if (!inner.empty() && inner.front() == '{') {
    inner = inner.substr(1);
  }
  if (!inner.empty() && inner.back() == '}') {
    inner.pop_back();
  }
  for (const std::string& part : split_commas(inner)) {
    if (part.empty()) {
      continue;
    }
    const size_t as = part.find(" as ");
    Named name;
    if (as == std::string::npos) {
      name.original = trimmed(part);
      name.local = name.original;
    } else {
      name.original = trimmed(part.substr(0, as));
      name.local = trimmed(part.substr(as + 4));
    }
    if (!name.local.empty()) {
      names.push_back(name);
    }
  }
  return names;
}

/// The index after the `}` or `]` that closes the destructuring pattern at `open`.
size_t skip_pattern(const std::string& source, size_t open) {
  int depth = 0;
  size_t cursor = open;
  while (cursor < source.size()) {
    const char character = source[cursor];
    if (character == '\'' || character == '"' || character == '`') {
      cursor = skip_string(source, cursor);
      continue;
    }
    if (character == '{' || character == '[') {
      ++depth;
    } else if (character == '}' || character == ']') {
      --depth;
      if (depth == 0) {
        return cursor + 1;
      }
    }
    ++cursor;
  }
  return source.size();
}

/// The names a `const`/`let`/`var` statement binds, from `start` up to the `;`
/// that ends it. Patterns contribute the names they bind, not their keys.
struct Declarators {
  std::vector<std::string> names;
  size_t end = 0;
};

Declarators read_declarators(const std::string& source, size_t start) {
  Declarators out;
  size_t cursor = start;
  int depth = 0;
  bool expect_name = true;
  while (cursor < source.size()) {
    const char character = source[cursor];
    if (character == '\'' || character == '"' || character == '`') {
      cursor = skip_string(source, cursor);
      continue;
    }
    if (character == '/' && cursor + 1 < source.size() && source[cursor + 1] == '/') {
      while (cursor < source.size() && source[cursor] != '\n') {
        ++cursor;
      }
      continue;
    }
    if (character == '{' || character == '[' || character == '(') {
      ++depth;
      // Inside a destructuring pattern the bound names are the identifiers.
      if (character == '{' || character == '[') {
        const size_t after = skip_pattern(source, cursor);
        const std::string pattern = source.substr(cursor, after - cursor);
        std::vector<std::string> seen;
        for (size_t index = 0; index < pattern.size();) {
          if (ident_start(pattern[index])) {
            const size_t word_begin = index;
            while (index < pattern.size() && ident_char(pattern[index])) {
              ++index;
            }
            const std::string word = pattern.substr(word_begin, index - word_begin);
            size_t look = index;
            while (look < pattern.size() && (pattern[look] == ' ' || pattern[look] == '\t')) {
              ++look;
            }
            const bool is_key = look < pattern.size() && pattern[look] == ':';
            if (!is_key) {
              seen.push_back(word);
            }
            continue;
          }
          ++index;
        }
        out.names.insert(out.names.end(), seen.begin(), seen.end());
        cursor = after;
        if (cursor > source.size()) {
          cursor = source.size();
        }
        expect_name = false;
        continue;
      }
      ++cursor;
      continue;
    }
    if (character == '}' || character == ']' || character == ')') {
      --depth;
      ++cursor;
      continue;
    }
    if (depth == 0 && character == ';') {
      out.end = cursor + 1;
      return out;
    }
    if (depth == 0 && character == ',') {
      expect_name = true;
      ++cursor;
      continue;
    }
    if (depth == 0 && expect_name && ident_start(character)) {
      const size_t word_begin = cursor;
      while (cursor < source.size() && ident_char(source[cursor])) {
        ++cursor;
      }
      out.names.push_back(source.substr(word_begin, cursor - word_begin));
      expect_name = false;
      continue;
    }
    ++cursor;
  }
  out.end = source.size();
  return out;
}

/// Reads the `from "<spec>"` after a clause. Returns the index of the word `from`,
/// or `npos`.
size_t find_from_spec(const std::string& source, size_t start) {
  int depth = 0;
  size_t cursor = start;
  while (cursor < source.size()) {
    const char character = source[cursor];
    if (character == '\'' || character == '"' || character == '`') {
      cursor = skip_string(source, cursor);
      continue;
    }
    if (character == '{' || character == '(' || character == '[') {
      ++depth;
    } else if (character == '}' || character == ')' || character == ']') {
      --depth;
    } else if (depth == 0 && ident_start(character)) {
      const size_t word_begin = cursor;
      while (cursor < source.size() && ident_char(source[cursor])) {
        ++cursor;
      }
      if (source.substr(word_begin, cursor - word_begin) == "from") {
        size_t look = cursor;
        while (look < source.size() && blank(source[look])) {
          ++look;
        }
        if (look < source.size() && (source[look] == '\'' || source[look] == '"')) {
          return word_begin;
        }
      }
      continue;
    }
    ++cursor;
  }
  return std::string::npos;
}

size_t statement_end(const std::string& source, size_t after) {
  size_t cursor = after;
  while (cursor < source.size() && (source[cursor] == ' ' || source[cursor] == '\t' ||
                                   source[cursor] == '\r')) {
    ++cursor;
  }
  if (cursor < source.size() && source[cursor] == ';') {
    return cursor + 1;
  }
  return after;
}

ParsedModule scan(const std::string& source) {
  ParsedModule out;
  size_t cursor = 0;
  size_t temps = 0;
  int depth = 0;
  bool statement_start = true;

  const auto require_of = [&](size_t dep) { return "__require(\"" + marker(dep) + "\")"; };

  while (cursor < source.size()) {
    const char character = source[cursor];

    if (character == '/' && cursor + 1 < source.size() && source[cursor + 1] == '/') {
      while (cursor < source.size() && source[cursor] != '\n') {
        ++cursor;
      }
      continue;
    }
    if (character == '/' && cursor + 1 < source.size() && source[cursor + 1] == '*') {
      cursor += 2;
      while (cursor + 1 < source.size() &&
             !(source[cursor] == '*' && source[cursor + 1] == '/')) {
        ++cursor;
      }
      cursor = std::min(cursor + 2, source.size());
      continue;
    }
    if (character == '\'' || character == '"' || character == '`') {
      cursor = skip_string(source, cursor);
      statement_start = false;
      continue;
    }
    if (character == '\n') {
      if (depth == 0) {
        statement_start = true;
      }
      ++cursor;
      continue;
    }
    if (character == '{') {
      ++depth;
      statement_start = false;
      ++cursor;
      continue;
    }
    if (character == '}') {
      --depth;
      statement_start = depth == 0;
      ++cursor;
      continue;
    }
    if (character == ';') {
      statement_start = depth == 0;
      ++cursor;
      continue;
    }
    if (character == ' ' || character == '\t' || character == '\r') {
      ++cursor;
      continue;
    }
    if (!ident_start(character)) {
      statement_start = false;
      ++cursor;
      continue;
    }

    const size_t word_begin = cursor;
    while (cursor < source.size() && ident_char(source[cursor])) {
      ++cursor;
    }
    const std::string word = source.substr(word_begin, cursor - word_begin);

    if (depth != 0 || !statement_start) {
      statement_start = false;
      continue;
    }

    if (word == "import") {
      size_t look = cursor;
      while (look < source.size() && blank(source[look])) {
        ++look;
      }
      // `import(...)` and `import.meta` are not part of this bundler yet.
      if (look < source.size() && (source[look] == '(' || source[look] == '.')) {
        statement_start = false;
        continue;
      }
      if (look < source.size() && (source[look] == '\'' || source[look] == '"')) {
        const size_t after = skip_string(source, look);
        const std::string spec = source.substr(look + 1, after - look - 2);
        const size_t end = statement_end(source, after);
        const size_t dep = out.specs.size();
        out.specs.push_back(spec);
        out.edits.push_back(Edit{word_begin, end, require_of(dep) + ";"});
        cursor = end;
        statement_start = false;
        continue;
      }
      const size_t from = find_from_spec(source, cursor);
      if (from == std::string::npos) {
        out.error = "an import statement has no `from`";
        return out;
      }
      const std::string clause = source.substr(cursor, from - cursor);
      size_t quote = from + 4;
      while (quote < source.size() && blank(source[quote])) {
        ++quote;
      }
      const size_t after = skip_string(source, quote);
      const std::string spec = source.substr(quote + 1, after - quote - 2);
      const size_t end = statement_end(source, after);
      const size_t dep = out.specs.size();
      out.specs.push_back(spec);

      const std::string temp = "__m" + std::to_string(temps++);
      std::string code = "var " + temp + " = " + require_of(dep);
      for (const std::string& part : split_commas(trimmed(clause))) {
        if (part.empty()) {
          continue;
        }
        if (part.rfind("* as ", 0) == 0) {
          code += ", " + trimmed(part.substr(5)) + " = " + temp;
        } else if (part.front() == '{') {
          const std::vector<Named> names = parse_named(part);
          if (!names.empty()) {
            code += ", {";
            for (size_t index = 0; index < names.size(); ++index) {
              if (index != 0) {
                code += ", ";
              }
              code += names[index].original == names[index].local
                          ? names[index].original
                          : names[index].original + ": " + names[index].local;
            }
            code += "} = " + temp;
          }
        } else {
          code += ", " + part + " = " + temp + ".default";
        }
      }
      code += ";";
      out.edits.push_back(Edit{word_begin, end, code});
      cursor = end;
      statement_start = false;
      continue;
    }

    if (word == "export") {
      size_t look = cursor;
      while (look < source.size() && blank(source[look])) {
        ++look;
      }
      if (look >= source.size()) {
        out.error = "the file ends inside an `export`";
        return out;
      }
      const char next = source[look];

      if (next == '{') {
        const size_t brace_end = skip_brace(source, look);
        const std::vector<Named> names = parse_named(source.substr(look, brace_end - look));
        size_t end = brace_end;
        size_t spec_pos = std::string::npos;
        size_t after_word = brace_end;
        while (after_word < source.size() && blank(source[after_word])) {
          ++after_word;
        }
        if (after_word < source.size() && ident_start(source[after_word])) {
          const size_t from_word = after_word;
          while (after_word < source.size() && ident_char(source[after_word])) {
            ++after_word;
          }
          if (source.substr(from_word, after_word - from_word) == "from") {
            while (after_word < source.size() && blank(source[after_word])) {
              ++after_word;
            }
            if (after_word < source.size() &&
                (source[after_word] == '\'' || source[after_word] == '"')) {
              spec_pos = after_word;
              end = skip_string(source, after_word);
            }
          }
        }
        end = statement_end(source, end);

        std::string code;
        if (spec_pos != std::string::npos) {
          const size_t dep = out.specs.size();
          out.specs.push_back(source.substr(spec_pos + 1, skip_string(source, spec_pos) - spec_pos - 2));
          const std::string temp = "__m" + std::to_string(temps++);
          code = "var " + temp + " = " + require_of(dep) + ";";
          for (const Named& name : names) {
            code += " __exports." + name.local + " = " + temp + "." + name.original + ";";
          }
        } else {
          for (const Named& name : names) {
            code += "__exports." + name.local + " = " + name.original + "; ";
          }
        }
        out.edits.push_back(Edit{word_begin, end, code});
        cursor = end;
        statement_start = false;
        continue;
      }

      if (next == '*') {
        size_t after_star = look + 1;
        while (after_star < source.size() && blank(source[after_star])) {
          ++after_star;
        }
        std::string namespace_name;
        if (after_star < source.size() && ident_start(source[after_star])) {
          const size_t word_start = after_star;
          while (after_star < source.size() && ident_char(source[after_star])) {
            ++after_star;
          }
          const std::string keyword = source.substr(word_start, after_star - word_start);
          if (keyword == "as") {
            while (after_star < source.size() && blank(source[after_star])) {
              ++after_star;
            }
            const size_t name_begin = after_star;
            while (after_star < source.size() && ident_char(source[after_star])) {
              ++after_star;
            }
            namespace_name = source.substr(name_begin, after_star - name_begin);
            while (after_star < source.size() && blank(source[after_star])) {
              ++after_star;
            }
            if (source.substr(after_star, 4) == "from") {
              after_star += 4;
            }
          } else if (keyword == "from") {
            after_star = word_start + 4;
          }
        }
        size_t quote = after_star;
        while (quote < source.size() && blank(source[quote])) {
          ++quote;
        }
        if (quote >= source.size() || (source[quote] != '\'' && source[quote] != '"')) {
          out.error = "an `export *` has no module specifier";
          return out;
        }
        const size_t after = skip_string(source, quote);
        const std::string spec = source.substr(quote + 1, after - quote - 2);
        const size_t end = statement_end(source, after);
        const size_t dep = out.specs.size();
        out.specs.push_back(spec);
        const std::string temp = "__m" + std::to_string(temps++);
        std::string code = "var " + temp + " = " + require_of(dep) + ";";
        if (namespace_name.empty()) {
          code += " Object.keys(" + temp +
                  ").forEach(function (__k) { if (__k !== \"default\" && __k !== \"__esModule\") "
                  "__exports[__k] = " +
                  temp + "[__k]; });";
        } else {
          code += " __exports." + namespace_name + " = " + temp + ";";
        }
        out.edits.push_back(Edit{word_begin, end, code});
        cursor = end;
        statement_start = false;
        continue;
      }

      if (ident_start(next)) {
        const size_t word_two_begin = look;
        while (look < source.size() && ident_char(source[look])) {
          ++look;
        }
        const std::string keyword = source.substr(word_two_begin, look - word_two_begin);
        const size_t declaration = word_two_begin;

        if (keyword == "default") {
          size_t value_begin = look;
          while (value_begin < source.size() && blank(source[value_begin])) {
            ++value_begin;
          }
          if (value_begin >= source.size()) {
            out.error = "`export default` has no value";
            return out;
          }
          const bool is_function = source.compare(value_begin, 8, "function") == 0;
          const bool is_class = source.compare(value_begin, 5, "class") == 0;
          const bool is_async_function = source.compare(value_begin, 14, "async function") == 0;
          if (is_function || is_class || is_async_function) {
            size_t name_cursor = value_begin;
            if (is_async_function) {
              name_cursor += 14;
            } else if (is_function) {
              name_cursor += 8;
            } else {
              name_cursor += 5;
            }
            while (name_cursor < source.size() && blank(source[name_cursor])) {
              ++name_cursor;
            }
            std::string name;
            if (name_cursor < source.size() && ident_start(source[name_cursor])) {
              const size_t begin = name_cursor;
              while (name_cursor < source.size() && ident_char(source[name_cursor])) {
                ++name_cursor;
              }
              name = source.substr(begin, name_cursor - begin);
            }
            if (name.empty()) {
              out.edits.push_back(Edit{word_begin, value_begin, "__exports.default = "});
            } else {
              out.edits.push_back(Edit{word_begin, value_begin, ""});
              out.appends.emplace_back("default", name);
            }
            cursor = name_cursor;
            statement_start = false;
            continue;
          }
          out.edits.push_back(Edit{word_begin, value_begin, "__exports.default = "});
          cursor = value_begin;
          statement_start = false;
          continue;
        }

        if (keyword == "const" || keyword == "let" || keyword == "var") {
          const Declarators declarators = read_declarators(source, look);
          out.edits.push_back(Edit{word_begin, declaration, ""});
          for (const std::string& name : declarators.names) {
            out.appends.emplace_back(name, name);
          }
          cursor = std::max(declarators.end, look);
          statement_start = false;
          continue;
        }

        if (keyword == "function" || keyword == "class" || keyword == "async") {
          size_t name_cursor = look;
          if (keyword == "async") {
            while (name_cursor < source.size() && blank(source[name_cursor])) {
              ++name_cursor;
            }
            if (source.compare(name_cursor, 8, "function") != 0) {
              out.error = "`export async` must be followed by a function";
              return out;
            }
            name_cursor += 8;
          }
          while (name_cursor < source.size() && blank(source[name_cursor])) {
            ++name_cursor;
          }
          const size_t begin = name_cursor;
          while (name_cursor < source.size() && ident_char(source[name_cursor])) {
            ++name_cursor;
          }
          const std::string name = source.substr(begin, name_cursor - begin);
          if (name.empty()) {
            out.error = "an exported function or class has no name";
            return out;
          }
          out.edits.push_back(Edit{word_begin, declaration, ""});
          out.appends.emplace_back(name, name);
          cursor = name_cursor;
          statement_start = false;
          continue;
        }
      }

      out.error = "an `export` form is not supported here";
      return out;
    }

    statement_start = false;
  }
  return out;
}

std::optional<fs::path> as_file(const fs::path& path) {
  std::error_code code;
  if (!fs::is_regular_file(path, code)) {
    return std::nullopt;
  }
  const fs::path real = fs::weakly_canonical(path, code);
  return code ? path : real;
}

std::optional<std::string> json_field(const std::string& text, const std::string& key) {
  const std::string needle = "\"" + key + "\"";
  size_t position = text.find(needle);
  if (position == std::string::npos) {
    return std::nullopt;
  }
  const size_t colon = text.find(':', position + needle.size());
  if (colon == std::string::npos) {
    return std::nullopt;
  }
  const size_t quote = text.find('"', colon);
  if (quote == std::string::npos) {
    return std::nullopt;
  }
  size_t end = quote + 1;
  while (end < text.size() && text[end] != '"') {
    if (text[end] == '\\') {
      ++end;
    }
    ++end;
  }
  return text.substr(quote + 1, end - quote - 1);
}

/// A path with a known extension, an extension added, an `index` file, or a
/// package directory with `module` or `main`.
std::optional<fs::path> resolve_path(const fs::path& base, int depth) {
  if (depth > 8) {
    return std::nullopt;
  }
  if (auto hit = as_file(base)) {
    return hit;
  }
  for (const char* extension : {".js", ".mjs", ".cjs", ".json"}) {
    if (auto hit = as_file(fs::path(base.string() + extension))) {
      return hit;
    }
  }
  for (const char* index : {"index.js", "index.mjs", "index.json"}) {
    if (auto hit = as_file(base / index)) {
      return hit;
    }
  }
  std::error_code code;
  if (fs::is_directory(base, code)) {
    const fs::path manifest = base / "package.json";
    if (auto file = as_file(manifest)) {
      const std::string text = read_file(*file);
      for (const char* key : {"module", "main"}) {
        if (const auto entry = json_field(text, key)) {
          if (auto hit = resolve_path(base / *entry, depth + 1)) {
            return hit;
          }
        }
      }
    }
  }
  return std::nullopt;
}

std::optional<fs::path> resolve_spec(const std::string& spec, const fs::path& from_dir) {
  if (spec.empty()) {
    return std::nullopt;
  }
  const bool relative = spec.rfind("./", 0) == 0 || spec.rfind("../", 0) == 0 || spec == "." ||
                        spec == "..";
  const bool absolute = fs::path(spec).is_absolute();
  if (relative || absolute) {
    return resolve_path(absolute ? fs::path(spec) : from_dir / spec, 0);
  }
  // A bare specifier: `@scope/name` or `name`, then a walk up to the root.
  std::string package = spec;
  std::string subpath;
  const size_t scope = spec.rfind('@');
  const size_t slash = spec.find('/');
  if (!spec.empty() && spec[0] == '@' && slash != std::string::npos) {
    const size_t second = spec.find('/', slash + 1);
    if (second != std::string::npos) {
      package = spec.substr(0, second);
      subpath = spec.substr(second + 1);
    }
  } else if (slash != std::string::npos && (scope == std::string::npos || scope == 0)) {
    package = spec.substr(0, slash);
    subpath = spec.substr(slash + 1);
  }
  fs::path directory = fs::absolute(from_dir);
  while (true) {
    const fs::path candidate = directory / "node_modules" / package;
    if (subpath.empty()) {
      if (auto hit = resolve_path(candidate, 0)) {
        return hit;
      }
    } else if (auto hit = resolve_path(candidate / subpath, 0)) {
      return hit;
    }
    if (!directory.has_parent_path() || directory.parent_path() == directory) {
      return std::nullopt;
    }
    directory = directory.parent_path();
  }
}

std::string apply_edits(const std::string& source,
                        const std::vector<Edit>& edits,
                        const std::vector<size_t>& deps) {
  std::string body;
  size_t cursor = 0;
  for (const Edit& edit : edits) {
    if (edit.begin < cursor) {
      continue;
    }
    body += source.substr(cursor, edit.begin - cursor);
    // Replace the `\x01<N>\x01` markers with the resolved module ids.
    std::string text = edit.text;
    std::string replaced;
    for (size_t index = 0; index < text.size();) {
      if (text[index] == '\x01') {
        const size_t close = text.find('\x01', index + 1);
        if (close == std::string::npos) {
          replaced += text.substr(index);
          break;
        }
        const size_t number = std::stoul(text.substr(index + 1, close - index - 1));
        replaced += std::to_string(number < deps.size() ? deps[number] : 0);
        index = close + 1;
        continue;
      }
      replaced += text[index];
      ++index;
    }
    body += replaced;
    cursor = edit.end;
  }
  body += source.substr(std::min(cursor, source.size()));
  return body;
}

}  // namespace

BundleResult bundle_project(const BundleRequest& request) {
  BundleResult result;
  std::error_code code;
  const std::optional<fs::path> entry = resolve_path(fs::absolute(request.entry, code), 0);
  if (!entry.has_value()) {
    result.error = "cannot resolve the entry: " + request.entry.string();
    return result;
  }

  struct Loaded {
    fs::path path;
    std::string source;
    ParsedModule parsed;
    std::vector<size_t> deps;
  };

  std::vector<Loaded> modules;
  std::map<std::string, size_t> known;

  const std::function<std::optional<size_t>(const fs::path&)> add =
      [&](const fs::path& path) -> std::optional<size_t> {
    const std::string key = path.string();
    if (const auto found = known.find(key); found != known.end()) {
      return found->second;
    }
    Loaded module;
    module.path = path;
    module.source = read_file(path);
    if (path.extension() != ".json") {
      module.parsed = scan(module.source);
      if (!module.parsed.error.empty()) {
        result.error = path.string() + ": " + module.parsed.error;
        return std::nullopt;
      }
    }
    const size_t id = modules.size();
    known.emplace(key, id);
    modules.push_back(std::move(module));
    return id;
  };

  if (!add(*entry).has_value()) {
    return result;
  }

  for (size_t id = 0; id < modules.size(); ++id) {
    if (modules[id].path.extension() == ".json") {
      continue;
    }
    // Copy first: adding a module can move the vector that holds `specs`.
    const std::vector<std::string> specs = modules[id].parsed.specs;
    const fs::path from = modules[id].path.parent_path();
    for (const std::string& spec : specs) {
      const std::optional<fs::path> resolved = resolve_spec(spec, from);
      if (!resolved.has_value()) {
        result.error = modules[id].path.string() + ": cannot resolve \"" + spec + "\"";
        return result;
      }
      const std::optional<size_t> dep = add(*resolved);
      if (!dep.has_value()) {
        return result;
      }
      modules[id].deps.push_back(*dep);
    }
  }

  std::string output;
  output += "// Generated by linedx-bundle (Lined). " + std::to_string(modules.size()) +
            " modules.\n";
  output +=
      "(function () {\n"
      "\"use strict\";\n"
      "var __defs = {};\n"
      "var __cache = {};\n"
      "function __require(id) {\n"
      "  if (__cache[id]) return __cache[id].exports;\n"
      "  var module = { exports: {} };\n"
      "  __cache[id] = module;\n"
      "  __defs[id](module.exports, __require, module);\n"
      "  return module.exports;\n"
      "}\n";
  for (size_t id = 0; id < modules.size(); ++id) {
    const Loaded& module = modules[id];
    output += "__defs[\"" + std::to_string(id) +
              "\"] = function (__exports, __require, __module) {\n";
    if (module.path.extension() == ".json") {
      output += "__exports.__esModule = true;\n__exports.default = " + module.source + ";\n";
    } else {
      output += "__exports.__esModule = true;\n";
      output += apply_edits(module.source, module.parsed.edits, module.deps);
      output += "\n";
      for (const auto& [name, value] : module.parsed.appends) {
        output += "__exports." + name + " = " + value + ";\n";
      }
    }
    output += "};\n";
  }
  output += "__require(\"0\");\n})();\n";

  std::ofstream file(request.output, std::ios::binary);
  if (!file) {
    result.error = "cannot write " + request.output.string();
    return result;
  }
  file << output;
  file.close();
  if (!file) {
    result.error = "cannot write " + request.output.string();
    return result;
  }
  result.ok = true;
  result.modules = modules.size();
  return result;
}

}  // namespace linedx
