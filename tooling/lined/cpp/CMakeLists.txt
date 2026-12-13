cmake_minimum_required(VERSION 3.20)
project(linedx_cpp LANGUAGES C CXX)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(linedx STATIC
  src/args.cpp
  src/bundle.cpp
  src/execute.cpp
  src/plan.cpp
  src/process.cpp
  src/script.cpp
)
target_include_directories(linedx PUBLIC include)
if(MSVC)
  target_compile_options(linedx PRIVATE /W4)
else()
  target_compile_options(linedx PRIVATE -Wall -Wextra)
endif()

add_executable(linedx-decide src/main.cpp)
target_link_libraries(linedx-decide PRIVATE linedx)

add_library(quickjs STATIC
  runtime/quickjs/quickjs.c
  runtime/quickjs/libregexp.c
  runtime/quickjs/libunicode.c
  runtime/quickjs/dtoa.c
)
target_include_directories(quickjs PUBLIC runtime/quickjs)
if(NOT MSVC)
  target_compile_options(quickjs PRIVATE -w)
endif()

add_executable(linedx-bundle src/bundler_main.cpp)
target_link_libraries(linedx-bundle PRIVATE linedx)

add_executable(lined-js runtime/lined_js.cpp runtime/stdlib.cpp runtime/crypto.cpp runtime/child.cpp)
target_link_libraries(lined-js PRIVATE quickjs)
if(NOT WIN32)
  target_link_libraries(lined-js PRIVATE m)
endif()

add_executable(linedx_shared_cases_test tests/shared_cases_test.cpp tests/execute_cases.cpp tests/bundle_cases.cpp)
target_link_libraries(linedx_shared_cases_test PRIVATE linedx)
target_include_directories(linedx_shared_cases_test PRIVATE tests)
target_compile_definitions(linedx_shared_cases_test PRIVATE
  LINEDX_CASES_JSON="${CMAKE_CURRENT_SOURCE_DIR}/../crates/lined_global_cli/src/commands/linedx_script_cases.json")

enable_testing()
add_test(NAME shared_cases COMMAND linedx_shared_cases_test)
