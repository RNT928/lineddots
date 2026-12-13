// Parity case: node:url, node:module and node:fs/promises, happy and error paths.
import { fileURLToPath, pathToFileURL, URL, URLSearchParams } from 'node:url';
import { createRequire, builtinModules } from 'node:module';
import { mkdir, writeFile, readFile, readdir, stat, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dir = path.join(os.tmpdir(), `lined-parity-${process.pid}`);

await rm(dir, { recursive: true, force: true });

// Object printing: the same shapes Node.js prints with util.inspect.
const printed = {
  a: 1,
  'b-c': [1, 2],
  nested: { deep: { deeper: { x: 1 } } },
  get getter() { return 1; },
  set setter(value) {},
};
const circular = { name: 'c' };
circular.self = circular;
console.log(printed);
console.log(circular);
console.log(new Map([['a', 1]]), new Set([1, 'two']));
console.log(Object.create(null), [], {});
console.log(function named() {}, class K { static v = 1; });
console.log([1, [2, [3]]], "it's", 'say "hi"');

// Node's array layout: columns for short entries, one per line when long.
console.log(Array.from({ length: 12 }, (_, index) => index));
console.log(Array.from({ length: 110 }, (_, index) => index));
console.log(['a', 1, 'bb', 2, 'ccc', 3, 'dddd', 4, 'eeeee', 5]);
console.log({ rows: Array.from({ length: 12 }, (_, index) => index) });
console.log(Array.from({ length: 20 }, (_, index) => index * 100));

// Errors print the way Node.js prints them.
const plain = new Error('plain boom');
console.log(plain);
function thrower() {
  throw new TypeError('bad value');
}
try {
  thrower();
} catch (error) {
  console.log(error);
}
console.log({ wrapped: new RangeError('out of range') });
