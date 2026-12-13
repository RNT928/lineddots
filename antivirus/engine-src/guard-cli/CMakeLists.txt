# Copyright (C) 2020-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.

if(WIN32)
    add_definitions(-DWIN32_LEAN_AND_MEAN)
    add_definitions(-D_CRT_SECURE_NO_WARNINGS)
    add_definitions(-D_CRT_SECURE_NO_DEPRECATE)
    add_definitions(-D_CRT_NONSTDC_NO_DEPRECATE)

    # Windows compatibility headers
    include_directories(${CMAKE_SOURCE_DIR}/win32/compat)
endif()

# The guard-cli executable.
add_executable( guard-cli )
target_sources( guard-cli
    PRIVATE
        guard-cli.c
        manager.c
        manager.h
        global.h )
if(WIN32)
    target_sources( guard-cli
    PRIVATE
        ${CMAKE_SOURCE_DIR}/win32/res/guard-cli.rc
        ${CMAKE_SOURCE_DIR}/win32/res/guard.manifest )
endif()
target_include_directories( guard-cli
    PRIVATE ${CMAKE_BINARY_DIR} # For clamav-config.h
)
set_target_properties( guard-cli PROPERTIES COMPILE_FLAGS "${WARNCFLAGS}" )

if (APPLE AND CLAMAV_SIGN_FILE)
    set_target_properties( guard-cli PROPERTIES
        XCODE_ATTRIBUTE_CODE_SIGN_IDENTITY ${CODE_SIGN_IDENTITY}
        XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ${DEVELOPMENT_TEAM_ID}
    )
endif()

target_link_libraries( guard-cli
    PRIVATE
        LinedGuard::libclamav
        LinedGuard::common )
if(WIN32)
    install(TARGETS guard-cli DESTINATION . COMPONENT programs)
    install(FILES $<TARGET_PDB_FILE:guard-cli> DESTINATION . OPTIONAL COMPONENT programs)
else()
    install(TARGETS guard-cli DESTINATION ${CMAKE_INSTALL_BINDIR} COMPONENT programs)
endif()
