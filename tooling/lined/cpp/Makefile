CXX ?= c++
CXXFLAGS ?= -std=c++20 -O2 -Wall -Wextra
INCLUDES := -Iinclude -Itests
CASES ?= ../crates/lined_global_cli/src/commands/linedx_script_cases.json
BUILD := build

SOURCES := src/args.cpp src/bundle.cpp src/execute.cpp src/plan.cpp src/process.cpp src/script.cpp

.PHONY: all test clean

all: $(BUILD)/linedx-decide $(BUILD)/linedx-bundle

$(BUILD)/linedx-decide: $(SOURCES) src/main.cpp include/linedx/linedx.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $(SOURCES) src/main.cpp -o $@

$(BUILD)/linedx-bundle: src/bundle.cpp src/bundler_main.cpp include/linedx/linedx.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) src/bundle.cpp src/bundler_main.cpp -o $@

$(BUILD)/linedx_shared_cases_test: $(SOURCES) tests/shared_cases_test.cpp tests/execute_cases.cpp \
		tests/bundle_cases.cpp tests/json.hpp include/linedx/linedx.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) -DLINEDX_CASES_JSON='"$(abspath $(CASES))"' \
		$(SOURCES) tests/shared_cases_test.cpp tests/execute_cases.cpp tests/bundle_cases.cpp -o $@

test: $(BUILD)/linedx_shared_cases_test
	$(BUILD)/linedx_shared_cases_test

clean:
	rm -rf $(BUILD)
