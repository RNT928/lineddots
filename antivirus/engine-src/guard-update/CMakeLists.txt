# Copyright (C) 2020-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.

if(WIN32)
    add_definitions(-DWIN32_LEAN_AND_MEAN)
    add_definitions(-D_CRT_SECURE_NO_WARNINGS)
    add_definitions(-D_CRT_SECURE_NO_DEPRECATE)
    add_definitions(-D_CRT_NONSTDC_NO_DEPRECATE)

    # Windows compatibility headers
    include_directories(${CMAKE_SOURCE_DIR}/win32/compat)
endif()

# The guard-update executable.
add_executable( guard-update-bin )
target_sources( guard-update-bin
    PRIVATE
        guard-update.c
        execute.c
        execute.h
        notify.c
        notify.h )
if(WIN32)
    target_sources( guard-update-bin
        PRIVATE
            ${CMAKE_SOURCE_DIR}/win32/res/guard-update.rc
            ${CMAKE_SOURCE_DIR}/win32/res/guard.manifest )
endif()
set_target_properties( guard-update-bin PROPERTIES COMPILE_FLAGS "${WARNCFLAGS}" )

if (APPLE AND CLAMAV_SIGN_FILE)
    set_target_properties( guard-update-bin PROPERTIES
        XCODE_ATTRIBUTE_CODE_SIGN_IDENTITY ${CODE_SIGN_IDENTITY}
        XCODE_ATTRIBUTE_DEVELOPMENT_TEAM ${DEVELOPMENT_TEAM_ID}
    )
endif()

target_link_libraries(guard-update-bin
    PRIVATE
        LinedGuard::libfreshclam
        LinedGuard::libclamav
        LinedGuard::common )
if(WIN32)
    install(TARGETS guard-update-bin DESTINATION . COMPONENT programs)
    install(FILES $<TARGET_PDB_FILE:guard-update-bin> DESTINATION . OPTIONAL COMPONENT programs)
else()
    install(TARGETS guard-update-bin DESTINATION ${CMAKE_INSTALL_BINDIR} COMPONENT programs)
endif()

# Now we rename guard-update-bin executable to guard-update using target properties
set_target_properties( guard-update-bin
        PROPERTIES OUTPUT_NAME guard-update )

if(SYSTEMD_FOUND)
    configure_file(
        ${CMAKE_CURRENT_SOURCE_DIR}/guard-update.service.in
        ${CMAKE_CURRENT_BINARY_DIR}/guard-update.service @ONLY)
    install(
        FILES ${CMAKE_CURRENT_BINARY_DIR}/guard-update.service
        DESTINATION ${SYSTEMD_UNIT_DIR}
        COMPONENT programs)
    configure_file(
        ${CMAKE_CURRENT_SOURCE_DIR}/guard-update-once.service.in
        ${CMAKE_CURRENT_BINARY_DIR}/guard-update-once.service @ONLY)
    install(
        FILES ${CMAKE_CURRENT_BINARY_DIR}/guard-update-once.service
        DESTINATION ${SYSTEMD_UNIT_DIR}
        COMPONENT programs)
    configure_file(
        ${CMAKE_CURRENT_SOURCE_DIR}/guard-update-once.timer.in
        ${CMAKE_CURRENT_BINARY_DIR}/guard-update-once.timer @ONLY)
    install(
        FILES ${CMAKE_CURRENT_BINARY_DIR}/guard-update-once.timer
        DESTINATION ${SYSTEMD_UNIT_DIR}
        COMPONENT programs)
endif()
