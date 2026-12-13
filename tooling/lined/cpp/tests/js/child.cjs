const { execSync, spawnSync } = require('child_process');
const util = require('util');

console.log(execSync('echo hi').toString().trim());
console.log(spawnSync('sh', ['-c', 'exit 3']).status);
console.log(util.format('%s-%d', 'a', 7));
console.log(util.inspect({ ok: true }));
