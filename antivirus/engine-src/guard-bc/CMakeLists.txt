# Copyright (C) 2020-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.

if(WIN32)
    add_definitions(-DWIN32_LEAN_AND_MEAN)
    add_definitions(-D_CRT_SECURE_NO_WARNINGS)
    add_definitions(-D_CRT_SECURE_NO_DEPRECATE)
    add_definitions(-D_CRT_NONSTDC_NO_DEPRECATE)

    # Windows compatibility headers
    include_directories(${CMAKE_SOURCE_DIR}/win32/compat)
endif()

# The guard-bc executable.
add_executable( guard-bc )
target_sources( guard-bc
    PRIVATE
        bcrun.c )
if(WIN32)
    target_sources( guard-bc PRIVATE 
    ${CMAKE_SOURCE_DIR}/win32/res/guard-bc.rc
    ${CMAKE_SOURCE_DIR}/win32/res/guard.manifest )
endif()
target_include_directories( guard-bc
    PRIVATE ${CMAKE_BINARY_DIR} # For clamav-config.h
)
set_target_properties( guard-bc PROPERTIES COMPILE_FLAGS "${WARNCFLAGS}" )

if (APPLE AND CLAMAV_SIGN_FILE)
    set_target_properties( guard-bc PROPERTIES
        XCODE_ATTRIBUTE_CODE_SIGN_IDENTITY ${CODE_SIGN_IDENTITY}
        XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ${DEVELOPMENT_TEAM_ID}
    )
endif()

target_link_libraries( guard-bc
    PRIVATE
        LinedGuard::libclamav
        LinedGuard::common )
if(WIN32)
    install(TARGETS guard-bc DESTINATION . COMPONENT programs)
    install(FILES $<TARGET_PDB_FILE:guard-bc> DESTINATION . OPTIONAL COMPONENT programs)
else()
    install(TARGETS guard-bc DESTINATION ${CMAKE_INSTALL_BINDIR} COMPONENT programs)
endif()
