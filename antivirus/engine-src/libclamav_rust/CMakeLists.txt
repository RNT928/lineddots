#
# The parts of the engine that were written in Rust, now in C++.
#
# Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
#

# One static library, same name and same C symbols as before, so libclamav
# links it the same way.
add_library(clamav_rust STATIC
    src/ffi_util.cpp
    src/logging.cpp
    src/util.cpp
    src/evidence.cpp
    src/fuzzy_hash.cpp
    src/image_decode.cpp
    src/codesign.cpp
    src/cvd.cpp
    src/tar.cpp
    src/cdiff.cpp
    src/onenote.cpp
    src/alz.cpp
    src/lha.cpp
    src/scanners.cpp
    src/css_image_extract.cpp
)

set_target_properties(clamav_rust PROPERTIES
    CXX_STANDARD 17
    CXX_STANDARD_REQUIRED ON
    CXX_EXTENSIONS OFF)

# include/ has clamav_rust.h, which the engine's C code includes.
target_include_directories(clamav_rust
    PUBLIC
        ${CMAKE_CURRENT_SOURCE_DIR}/include
    PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/src
        ${CMAKE_SOURCE_DIR}/libclamav
        ${CMAKE_SOURCE_DIR}/libclamunrar_iface
        ${CMAKE_SOURCE_DIR}/libclammspack
        ${CMAKE_BINARY_DIR}
        ${JSONC_INCLUDE_DIRS})

target_link_libraries(clamav_rust
    PUBLIC
        OpenSSL::SSL
        OpenSSL::Crypto
        ZLIB::ZLIB
        BZip2::BZip2)

# The engine headers need the Windows stand-ins for the POSIX calls, the same
# way libclamav gets them.
if(WIN32)
    target_include_directories(clamav_rust PRIVATE ${CMAKE_SOURCE_DIR}/win32/compat)
    target_link_libraries(clamav_rust PUBLIC LinedGuard::win32_compat Userenv)
endif()

if(WIN32)
    install(FILES $<TARGET_FILE:clamav_rust> DESTINATION . COMPONENT libraries)
else()
    install(FILES $<TARGET_FILE:clamav_rust> DESTINATION ${CMAKE_INSTALL_LIBDIR} COMPONENT libraries)
endif()

add_library(LinedGuard::libclamav_rust ALIAS clamav_rust)
