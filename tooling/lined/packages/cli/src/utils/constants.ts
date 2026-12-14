import { createRequire } from 'node:module';

import corePkg from '../../../core/package.json' with { type: 'json' };
import cliPkg from '../../package.json' with { type: 'json' };
import { parseJsonValue, isStringRecord } from './json-value.ts';

export const LINED_NAME = 'lined';
export const LINED_VERSION = process.env.LINED_VERSION || cliPkg.version;
export const LINED_CORE_NAME = '@lined/core';
// Projects and the CLI alias `vite` to the core: `vite: npm:@lined/core@<version>`.
export const LINED_CORE_ALIAS_PREFIX = `npm:${LINED_CORE_NAME}@`;

/** Returns the version of a core alias spec, or `undefined` for any other spec. */
export function coreAliasVersion(spec: string | undefined): string | undefined {
  return spec?.startsWith(LINED_CORE_ALIAS_PREFIX)
    ? spec.slice(LINED_CORE_ALIAS_PREFIX.length)
    : undefined;
}

// The core version encodes the bundled Vite version (rfcs/core-version-alignment.md),
// so it differs from the lined version. Release, preview, and local CI builds
// set the core manifest version before the build, so this is the packed version.
export const LINED_CORE_VERSION = corePkg.version;

// Mirrors Vite's DEFAULT_CONFIG_FILES order so readers and writers target the same file.
// `lined.config.*` comes first; `vite.config.*` stays for projects written earlier.
export const VITE_CONFIG_FILES = [
  'lined.config.js',
  'lined.config.mjs',
  'lined.config.ts',
  'lined.config.cjs',
  'lined.config.mts',
  'lined.config.cts',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.ts',
  'vite.config.cjs',
  'vite.config.mts',
  'vite.config.cts',
] as const;

export const VITEST_VERSION = '5.1.2';

// The TypeScript release that `lined migrate` installs for native declaration emit.
// The dependency upgrade keeps it at the stable release that the bundled
// rolldown-plugin-dts accepts, or else at the newest accepted rc or beta release.
export const NATIVE_DTS_TYPESCRIPT_VERSION = '7.1.0-beta';

// Exact action release used by generated workflows and the @v1 migration.
// The Renovate custom manager keeps this value current.
export const SETUP_VP_VERSION = 'v1.21.2';

export const TSDOWN_MIGRATION_SKILL_URL =
  'https://github.com/rolldown/tsdown/blob/main/skills/tsdown-migrate/SKILL.md';

function parseOverridePackages(text: string): Record<string, string> {
  const value = parseJsonValue(text);
  if (!isStringRecord(value)) {
    throw new TypeError('LINED_OVERRIDE_PACKAGES must map package names to version strings');
  }
  return value;
}

export const LINED_OVERRIDE_PACKAGES: Record<string, string> = process.env.LINED_OVERRIDE_PACKAGES
  ? parseOverridePackages(process.env.LINED_OVERRIDE_PACKAGES)
  : {
      vite: `${LINED_CORE_ALIAS_PREFIX}${LINED_CORE_VERSION}`,
      // The runner inlines its assertion and runner state. Its remaining
      // official dependencies use exact versions; community providers and
      // Istanbul internals have their own version ranges.
      // Coverage providers (`@vitest/coverage-v8` / `-istanbul`) are vitest PEER
      // deps the project installs and versions itself — lined never adds,
      // pins, or overrides them. The runtime guard in `define-config.ts` only
      // fail-fasts when an installed provider's version skews from the bundled
      // vitest (Vitest would otherwise silently run mixed versions).
      vitest: VITEST_VERSION,
    };

/**
 * Package-name patterns the migrator exempts from a package manager's
 * "minimum release age" gate (pnpm `minimumReleaseAgeExclude` / Yarn
 * `npmPreapprovedPackages`).
 *
 * Lined pins `vitest` to an exact, sometimes freshly published version, and the
 * in-tree `@vitest/*` siblings install transitively at that same version, so an
 * age gate would otherwise quarantine the Lined-managed family and break
 * `lined install`. The `@vitest/*` glob also covers the optional `@vitest/browser-*`
 * peers the migrator pins for browser projects. This does NOT pin or manage any
 * package — it only lets the chosen versions through the user's gate, including
 * the `@vitest/coverage-*` version the coverage guard asks the user to align to
 * the bundled vitest.
 */
export const VITEST_AGE_GATE_EXEMPT_PACKAGES = ['vitest', '@vitest/*'] as const;

/**
 * When LINED_FORCE_MIGRATE is set, force full dependency rewriting
 * even for projects already using lined. Used by ecosystem CI to
 * override dependencies with locally built tgz packages.
 */
export function isForceOverrideMode(): boolean {
  return process.env.LINED_FORCE_MIGRATE === '1';
}

const require = createRequire(import.meta.url);

export function resolve(path: string) {
  return require.resolve(path, {
    paths: [process.cwd(), import.meta.dirname],
  });
}

/**
 * Like {@link resolve}, but prefers the copy shipped with the CLI
 * (`import.meta.dirname`) over the project's (`process.cwd()`).
 *
 * Use this for runtime modules that MUST match what `lined/test*`
 * imports resolve to — chiefly the Vitest runner binary. The `lined/test`
 * shims `export * from 'vitest'`, which Node resolves to lined's own
 * bundled (pinned) Vitest. If `lined test` instead spawned a project-local
 * Vitest (a different physical copy/version), the runner and the imported
 * `vi`/`expect`/runner internals would come from two distinct Vitest
 * modules — a classic source of Vitest internal-state and mock-hoisting
 * mismatches. `process.cwd()` stays as a fallback for layouts where the
 * bundled copy is somehow unreachable, so this is never worse than {@link resolve}.
 */
export function resolveBundled(path: string) {
  return require.resolve(path, {
    paths: [import.meta.dirname, process.cwd()],
  });
}

export const BASEURL_TSCONFIG_WARNING =
  'Skipped typeAware/typeCheck: a tsconfig file contains baseUrl which is not yet supported by the oxlint type checker.\n' +
  '  Run `lined dlx @andrewbranch/ts5to6 --fixBaseUrl <tsconfig path>` to remove baseUrl from your tsconfig.';

export const BASEURL_TSCONFIG_FIX_PACKAGE = '@andrewbranch/ts5to6';
export const BASEURL_TSCONFIG_FIX_FLAG = '--fixBaseUrl';
export const BASEURL_TSCONFIG_FIX_DEFAULT_TARGET = '.';

export function createBaseUrlTsconfigFixArgs(target = BASEURL_TSCONFIG_FIX_DEFAULT_TARGET) {
  return [BASEURL_TSCONFIG_FIX_FLAG, target] as const;
}

export const DEFAULT_ENVS = {
  // Provide Node.js runtime information for oxfmt's telemetry/compatibility
  JS_RUNTIME_VERSION: process.versions.node,
  JS_RUNTIME_NAME: process.release.name,
  // Indicate that lined is the package manager
  NODE_PACKAGE_MANAGER: 'lined',
} as const;

// Env var set while `vite.config.ts` is loaded only to read a config block, not
// to run the Vite pipeline. `lazyPlugins` skips the user's plugin factory while
// it is `'1'`. Single source of truth shared by `withConfigMetadataResolution`
// (in-process) and the oxlint/oxfmt resolvers (which load the config in
// a subprocess).
export const CONFIG_METADATA_ENV = 'LINED_RESOLVING_CONFIG_METADATA';
