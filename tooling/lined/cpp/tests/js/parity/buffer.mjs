// `Buffer`: bytes and the encodings Node.js knows.
//
// The random cases print only a shape, so two runs are still comparable.
import { randomBytes, timingSafeEqual } from 'node:crypto';

const text = 'lined \u2603\n';
const buffer = Buffer.from(text);
console.log('len', buffer.length, Buffer.byteLength(text), Buffer.byteLength('abc', 'utf16le'));
console.log('hex', buffer.toString('hex'));
console.log('base64', buffer.toString('base64'));
console.log('roundtrip', Buffer.from(buffer.toString('base64'), 'base64').toString('utf8') === text);
console.log('hex-in', Buffer.from('4c696e6564', 'hex').toString());
console.log('latin1', Buffer.from('h\u00e9llo', 'latin1').toString('hex'));
console.log('utf16', Buffer.from('hi', 'utf16le').toString('hex'), Buffer.from('68006900', 'hex').toString('utf16le'));
console.log('slice-of-text', buffer.toString('utf8', 6));
console.log('is', Buffer.isBuffer(buffer), Buffer.isBuffer(new Uint8Array(1)));

console.log('alloc', [...Buffer.alloc(4, 7)], [...Buffer.alloc(3)]);
const joined = Buffer.concat([Buffer.from('ab'), Buffer.from('cd')]);
console.log('concat', joined.toString(), joined.length, [...Buffer.concat([Buffer.from('ab'), Buffer.from('cd')], 3)]);
const view = joined.slice(1, 3);
console.log('slice', view.toString(), Buffer.isBuffer(view), view.buffer === joined.buffer);
console.log('equals', joined.equals(Buffer.from('abcd')), joined.equals(Buffer.from('abce')));
console.log('json', JSON.stringify(Buffer.from([1, 2, 255])));

const bytes = randomBytes(8);
console.log('random', bytes.length, Buffer.isBuffer(bytes), /^[0-9a-f]{16}$/.test(bytes.toString('hex')));
console.log(
  'timing-safe',
  timingSafeEqual(Buffer.from('abc'), Buffer.from('abc')),
  timingSafeEqual(Buffer.from('abc'), Buffer.from('abd')),
);
try {
  timingSafeEqual(Buffer.from('abc'), Buffer.from('ab'));
} catch (error) {
  console.log('unequal', error.name, error.code, error.message);
}

// Printing a Buffer shows its bytes in hex, and stops at 50 bytes.
console.log(Buffer.from([1, 2, 3, 255]));
console.log(Buffer.from('hi'));
console.log({ body: Buffer.from([0, 1]) });
console.log(Buffer.alloc(60).fill(7));
