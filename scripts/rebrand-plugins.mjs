// Point the React and Tailwind plugins at Lined's core instead of the `vite`
// name, so nothing in the build graph imports `vite` any more.
//
// Both plugins are upstream packages (MIT) that import `vite` and
// `vite/internal`; their code is unchanged, only the specifier is rewritten to
// the core package the toolchain links into node_modules. The rewrite runs on
// the installed tree, so it is idempotent and safe to run before every task:
// a file that already says `@lined/core` is left alone.
//
//     node scripts/rebrand-plugins.mjs [nodeModulesDir]
//
// Exported so a test can run it against a fixture.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Packages whose published code imports the `vite` name. */
export const PLUGIN_PACKAGES = ['@vitejs/plugin-react', '@tailwindcss/vite'];

const EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'];

// `from 'vite'`, `from 'vite/internal'`, `import('vite')`, and the bare side
// effect `import 'vite'`. A deep path keeps its tail: `vite/internal` becomes
// `@lined/core/internal`. `vitest` and `vitejs` never match because the quote
// or the path separator must follow.
const SPECIFIER = /(['"])vite(\/[\w./-]+)?\1/g;

export function rewriteSpecifiers(source) {
  return source.replace(SPECIFIER, (_match, quote, rest) => `${quote}@lined/core${rest ?? ''}${quote}`);
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walk(full);
    } else if (EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      yield full;
    }
  }
}

/**
 * Rewrite the `vite` specifier in each installed plugin package.
 * Returns the files it changed, relative to `nodeModulesDir`.
 */
export function rebrandPlugins(nodeModulesDir, packages = PLUGIN_PACKAGES) {
  const changed = [];
  for (const name of packages) {
    const pkgDir = join(nodeModulesDir, name);
    if (!existsSync(pkgDir) || !statSync(pkgDir).isDirectory()) {
      continue;
    }
    for (const file of walk(pkgDir)) {
      const source = readFileSync(file, 'utf8');
      const next = rewriteSpecifiers(source);
      if (next !== source) {
        writeFileSync(file, next);
        changed.push(file.slice(nodeModulesDir.length + 1));
      }
    }
  }
  return changed;
}

if (import.meta.filename === process.argv[1]) {
  const target = process.argv[2] ?? join(process.cwd(), 'node_modules');
  if (!existsSync(target)) {
    // Nothing installed yet: `lined install` runs before this.
    process.exit(0);
  }
  const changed = rebrandPlugins(target);
  console.log(
    changed.length === 0
      ? 'plugins already import @lined/core'
      : `rewrote the vite specifier in ${changed.length} file(s): ${changed.join(', ')}`,
  );
}
