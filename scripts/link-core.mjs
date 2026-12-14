// Point the build-tool specifiers at Lined's own build tool.
//
// `lined.config.ts` imports `defineConfig` from `@lined/core`, and the React and
// Tailwind plugins are rewritten to import it too (rebrand-plugins.mjs).
// `node_modules/vite` is still linked, because a published package that reaches
// for the old name has to resolve to something. That package is not upstream
// Vite: it is `@lined/core` in `tooling/lined`, built by the toolchain from the
// vendored Vite sources. Core is not published to npm and its `dist/` is build
// output, so link the built copy before a task runs.
//
// Order of the locations: `LINED_CORE_DIR`, the toolchain image, then the
// toolchain's own workspace (after `pnpm bootstrap-cli`).
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
// `@lined/core` is what our config imports; `vite` is what the third-party
// plugins import. Both point at the same built tree.
const LINKS = ['vite', '@lined/core'];
const candidates = [
  process.env.LINED_CORE_DIR,
  '/toolchain/packages/core',
  join(root, 'tooling', 'lined', 'packages', 'core'),
].filter(Boolean);

const core = candidates.find((dir) => existsSync(join(dir, 'dist', 'vite', 'node', 'index.js')));

if (!core) {
  console.error(
    [
      'Cannot resolve `vite`: Lined\'s core is not built here.',
      '',
      '`vite` is @lined/core from the toolchain, and its dist/ is build output.',
      'Build the toolchain first, then run this task again:',
      '',
      '  docker build -f toolchain.Dockerfile -t ghcr.io/lineddots/lined-toolchain:latest .',
      '',
      'or build it in place with `pnpm install && pnpm bootstrap-cli` in tooling/lined,',
      'or point LINED_CORE_DIR at a built packages/core.',
    ].join('\n'),
  );
  process.exit(1);
}

// Only patch an installed tree: before `lined install` there is nothing to patch.
if (!existsSync(join(root, 'node_modules'))) {
  process.exit(0);
}

for (const name of LINKS) {
  const link = join(root, 'node_modules', name);
  mkdirSync(dirname(link), { recursive: true });
  rmSync(link, { recursive: true, force: true });
  symlinkSync(relative(dirname(link), core), link, 'dir');
  console.log(`linked node_modules/${name} -> ${core}`);
}

// The React and Tailwind plugins are upstream packages that import `vite`.
// Rewrite that specifier to `@lined/core` so the build graph names no other
// build tool. Idempotent: it is a no-op once a tree has been rewritten.
const { rebrandPlugins } = await import('./rebrand-plugins.mjs');
const rewritten = rebrandPlugins(join(root, 'node_modules'));
if (rewritten.length > 0) {
  console.log(`rebranded the vite specifier in ${rewritten.join(', ')}`);
}
