CXX ?= c++
CC ?= cc
CXXFLAGS ?= -std=c++20 -O2 -Wall -Wextra
CFLAGS ?= -O2
INCLUDES := -Iinclude -Itests
CASES ?= ../crates/lined_global_cli/src/commands/linedx_script_cases.json
BUILD := build
QJS := runtime/quickjs
QJS_SOURCES := $(QJS)/quickjs.c $(QJS)/libregexp.c $(QJS)/libunicode.c $(QJS)/dtoa.c
QJS_OBJECTS := $(patsubst $(QJS)/%.c,$(BUILD)/qjs/%.o,$(QJS_SOURCES))

SOURCES := src/args.cpp src/bundle.cpp src/execute.cpp src/plan.cpp src/process.cpp src/script.cpp

.PHONY: all test js-test parity clean

all: $(BUILD)/linedx-decide $(BUILD)/linedx-bundle $(BUILD)/lined-js

$(BUILD)/linedx-decide: $(SOURCES) src/main.cpp include/linedx/linedx.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $(SOURCES) src/main.cpp -o $@

$(BUILD)/linedx-bundle: src/bundle.cpp src/bundler_main.cpp include/linedx/linedx.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) src/bundle.cpp src/bundler_main.cpp -o $@

$(BUILD)/qjs/%.o: $(QJS)/%.c
	@mkdir -p $(BUILD)/qjs
	$(CC) $(CFLAGS) -D_GNU_SOURCE -w -I$(QJS) -c $< -o $@

$(BUILD)/lined-js: runtime/lined_js.cpp runtime/stdlib.cpp runtime/crypto.cpp runtime/child.cpp $(QJS_OBJECTS) $(QJS)/quickjs.h
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) runtime/lined_js.cpp runtime/stdlib.cpp runtime/crypto.cpp runtime/child.cpp $(QJS_OBJECTS) -o $@ -lm -ldl -lpthread

$(BUILD)/linedx_shared_cases_test: $(SOURCES) tests/shared_cases_test.cpp tests/execute_cases.cpp \
		tests/bundle_cases.cpp tests/json.hpp include/linedx/linedx.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) -DLINEDX_CASES_JSON='"$(abspath $(CASES))"' \
		$(SOURCES) tests/shared_cases_test.cpp tests/execute_cases.cpp tests/bundle_cases.cpp -o $@

parity: $(BUILD)/lined-js
	tests/js/parity.sh

test: $(BUILD)/linedx_shared_cases_test
	$(BUILD)/linedx_shared_cases_test

js-test: $(BUILD)/lined-js
	$(BUILD)/lined-js tests/js/main.js one two > $(BUILD)/js-out.txt
	diff -u tests/js/expected.txt $(BUILD)/js-out.txt
	$(BUILD)/lined-js tests/js/timers.js > $(BUILD)/js-timers.txt
	diff -u tests/js/timers.expected.txt $(BUILD)/js-timers.txt
	$(BUILD)/lined-js tests/js/esm/main.mjs > $(BUILD)/js-esm.txt
	diff -u tests/js/esm.expected.txt $(BUILD)/js-esm.txt
	@if command -v node >/dev/null 2>&1; then \
		node tests/js/child.cjs > $(BUILD)/child-node.txt; \
		$(BUILD)/lined-js tests/js/child.cjs > $(BUILD)/child-lined.txt; \
		diff -u $(BUILD)/child-node.txt $(BUILD)/child-lined.txt; \
		node $(abspath ../../../scripts/lan-url.mjs) > $(BUILD)/lan-node.txt; \
		$(BUILD)/lined-js $(abspath ../../../scripts/lan-url.mjs) > $(BUILD)/lan-lined.txt; \
		diff -u $(BUILD)/lan-node.txt $(BUILD)/lan-lined.txt; \
	else \
		$(BUILD)/lined-js $(abspath ../../../scripts/lan-url.mjs) > /dev/null; \
	fi
	rm -f tests/js/written.txt
	@echo "lined-js prints what the expected files say"

clean:
	rm -rf $(BUILD) tests/js/written.txt
