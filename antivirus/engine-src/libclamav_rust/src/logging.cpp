/*
 *  Logging entry points for the C code.
 *
 *  Copyright (C) 2021-2025 Cisco Systems, Inc. and/or its affiliates. All rights reserved.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License version 2 as
 *  published by the Free Software Foundation.
 */

#include <cstdio>

#include "internal.h"

extern "C" {

/* The C++ code logs through the engine's own log functions, so there is
 * nothing to set up. The symbol stays because the C code calls it. */
bool clrs_log_init(void)
{
    return true;
}

void clrs_eprint(const char *c_buf)
{
    if (c_buf == nullptr) {
        return;
    }
    fputs(c_buf, stderr);
    fflush(stderr);
}

} // extern "C"
