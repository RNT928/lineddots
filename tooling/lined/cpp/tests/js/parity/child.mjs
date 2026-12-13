// Child processes: the same programs, the same bytes, the same exit codes.
//
// Every case runs a real program through `spawn` or `execFileSync`, so the
// comparison against Node.js is a comparison of two real process trees.
import { execFileSync, spawn } from 'node:child_process';

const run = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    const state = { code: null, signal: null, out: '', err: '' };
    if (child.stdout !== null) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        state.out += chunk;
      });
    }
    if (child.stderr !== null) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        state.err += chunk;
      });
    }
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      state.code = code;
      state.signal = signal;
    });
    child.on('close', () => resolve(state));
  });

const stdio = ['ignore', 'pipe', 'pipe'];

// stdout, stderr and an exit code of a program that fails on purpose.
let result = await run(
  'sh',
  ['-c', 'printf "out:%s\\n" "$1"; printf "err:%s\\n" "$2" >&2; exit 3', 'sh', 'hello world', 'second'],
  { stdio },
);
console.log('exit', result.code, result.signal, JSON.stringify(result.out), JSON.stringify(result.err));

// No shell: spaces, quotes, `$` and `;` arrive as written.
result = await run(
  'sh',
  ['-c', 'printf "<%s>\\n" "$@"', 'sh', 'a b', "it's", '$HOME', 'x;y', ''],
  { stdio },
);
console.log('argv', result.code, JSON.stringify(result.out));

// The working directory and the environment.
result = await run('sh', ['-c', 'printf "%s\\n" "$LINED_TEST"; pwd'], { stdio, cwd: '/tmp', env: { PATH: process.env.PATH, LINED_TEST: 'set' } });
console.log('env', result.code, JSON.stringify(result.out));

// A stream that inherits prints through us, in order.
result = await run('sh', ['-c', 'printf "inherited\\n"'], { stdio: ['ignore', 'inherit', 'inherit'] });
console.log('inherit', result.code, result.signal);

// A missing program reports the error Node.js reports.
const missing = spawn('lined-no-such-program', [], { stdio });
const spawnError = new Promise((resolve) => missing.on('error', resolve));
const spawnClose = new Promise((resolve) =>
  missing.on('close', (code, signal) => resolve({ code, signal })),
);
const reported = await spawnError;
console.log('missing', reported.code, reported.errno, reported.syscall, reported.path, reported.message);
console.log('missing-close', JSON.stringify(await spawnClose));

// A signal ends the child, and the exit event says which one.
const killing = spawn('sh', ['-c', 'sleep 5'], { stdio });
const killed = new Promise((resolve) => killing.on('exit', (code, signal) => resolve({ code, signal })));
killing.kill('SIGTERM');
console.log('killed', JSON.stringify(await killed));

// execFileSync returns stdout, with the text as it is.
console.log(
  'sync',
  JSON.stringify(execFileSync('sh', ['-c', 'printf "sync:%s\\n" "$1"', 'sh', 'ok'], { encoding: 'utf8' })),
);

// execFileSync throws with Node.js's fields on a non-zero exit.
try {
  execFileSync('sh', ['-c', 'printf "bad\\n" >&2; exit 4'], { encoding: 'utf8' });
} catch (error) {
  console.log('sync-failed', error.status, error.signal, JSON.stringify(error.stdout), JSON.stringify(error.stderr));
  console.log('sync-message', error.message.split('\n')[0]);
}

// execFileSync on a missing program throws with ENOENT.
try {
  execFileSync('lined-no-such-program', []);
} catch (error) {
  console.log('sync-missing', error.code, error.errno, error.syscall, error.message);
}

// Two children at the same time keep their own output.
const first = run('sh', ['-c', 'sleep 0.05; printf "first\\n"'], { stdio });
const second = run('sh', ['-c', 'printf "second\\n"'], { stdio });
console.log('both', JSON.stringify((await second).out), JSON.stringify((await first).out));
