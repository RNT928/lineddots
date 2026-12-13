// Parity case: node:url, node:module and node:fs/promises, happy and error paths.
import { fileURLToPath, pathToFileURL, URL, URLSearchParams } from 'node:url';
import { createRequire, builtinModules } from 'node:module';
import { mkdir, writeFile, readFile, readdir, stat, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dir = path.join(os.tmpdir(), `lined-parity-${process.pid}`);

await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
await writeFile(path.join(dir, 'a.txt'), 'hello', 'utf8');
console.log(await readFile(path.join(dir, 'a.txt'), 'utf8'));

const names = (await readdir(dir, { withFileTypes: true })).map(
  (entry) => `${entry.name}:${entry.isFile()}:${entry.isDirectory()}`,
);
console.log(names.join(','));

const info = await stat(path.join(dir, 'a.txt'));
console.log('stat', info.isFile(), info.isDirectory());

const resolved = new URL('../x/./y/../z?q=1#h', 'file:///tmp/base/dir/index.js');
console.log('href', resolved.href);
console.log('parts', resolved.pathname, resolved.search, resolved.hash);
console.log('roundtrip', fileURLToPath(pathToFileURL('/tmp/a b/ü.txt')));
console.log('params', new URLSearchParams('a=1&b=two%20words').get('b'));

const require = createRequire(import.meta.url);
console.log('resolve', path.basename(require.resolve('./data.json')));
console.log('builtin', Array.isArray(builtinModules), typeof createRequire);

// A stat of this file. It does not change between the two runs, so both sides
// must report the same size and the same rounded write time.
const meta = await stat(fileURLToPath(import.meta.url));
console.log('meta', meta.size, Math.round(meta.mtimeMs), meta.ctimeMs > 0, meta.atimeMs > 0);

for (const [label, call] of [
  ['readFile-dir', () => readFile(dir, 'utf8')],
  ['readFileSync-dir', () => readFileSync(dir, 'utf8')],
  ['missing', () => readFile(path.join(dir, 'missing.txt'), 'utf8')],
  ['mkdir', () => mkdir(path.join(dir, 'a.txt'))],
  ['readdir', () => readdir(path.join(dir, 'a.txt'))],
  ['rm', () => rm(path.join(dir, 'missing2.txt'))],
  ['stat', () => stat(path.join(dir, 'missing3.txt'))],
]) {
  try {
    await call();
    console.log(label, 'no error');
  } catch (error) {
    console.log(label, error.code, error.errno, error.syscall, error.path === undefined,
      error.message.replaceAll(dir, '<dir>'));
  }
}

await rm(dir, { recursive: true, force: true });
