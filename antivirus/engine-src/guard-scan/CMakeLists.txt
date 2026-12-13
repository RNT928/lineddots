# Copyright (C) 2020-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.

if(WIN32)
    add_definitions(-DWIN32_LEAN_AND_MEAN)
    add_definitions(-D_CRT_SECURE_NO_WARNINGS)
    add_definitions(-D_CRT_SECURE_NO_DEPRECATE)
    add_definitions(-D_CRT_NONSTDC_NO_DEPRECATE)

    # Windows compatibility headers
    include_directories(${CMAKE_SOURCE_DIR}/win32/compat)
endif()

# The guard-scan executable.
add_executable( guard-scan )
target_sources( guard-scan
    PRIVATE
        guard-scan.c
        client.c
        client.h
        proto.c
        proto.h )
if(WIN32)
    target_sources( guard-scan
    PRIVATE
        ${CMAKE_SOURCE_DIR}/win32/res/guard-scan.rc
        ${CMAKE_SOURCE_DIR}/win32/res/guard.manifest )
endif()
target_include_directories( guard-scan
    PRIVATE ${CMAKE_BINARY_DIR} # For clamav-config.h
)
set_target_properties( guard-scan PROPERTIES COMPILE_FLAGS "${WARNCFLAGS}" )

if (APPLE AND CLAMAV_SIGN_FILE)
    set_target_properties( guard-scan PROPERTIES
        XCODE_ATTRIBUTE_CODE_SIGN_IDENTITY ${CODE_SIGN_IDENTITY}
        XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ${DEVELOPMENT_TEAM_ID}
    )
endif()

target_link_libraries( guard-scan
    PRIVATE
        LinedGuard::libclamav
        LinedGuard::common )
if(WIN32)
    install(TARGETS guard-scan DESTINATION . COMPONENT programs)
    install(FILES $<TARGET_PDB_FILE:guard-scan> DESTINATION . OPTIONAL COMPONENT programs)
else()
    install(TARGETS guard-scan DESTINATION ${CMAKE_INSTALL_BINDIR} COMPONENT programs)
endif()
