// Point the `vite` specifier at Lined's own build tool.
//
// `lined.config.ts` imports `defineConfig` from `vite`, and the React and
// Tailwind plugins import `vite` too. That package is not upstream Vite: it is
// `@lined/core` in `tooling/lined`, built by the toolchain from the vendored
// Vite sources. Core is not published to npm and its `dist/` is build output,
// so link the built copy in place of `node_modules/vite` before a task runs.
//
// Order of the locations: `LINED_CORE_DIR`, the toolchain image, then the
// toolchain's own workspace (after `pnpm bootstrap-cli`).
import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const link = join(root, 'node_modules', 'vite');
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

mkdirSync(join(root, 'node_modules'), { recursive: true });
rmSync(link, { recursive: true, force: true });
symlinkSync(relative(dirname(link), core), link, 'dir');
console.log(`linked node_modules/vite -> ${core}`);
