const fs = require('fs');
const message = require('./lib/message.js');

console.log(message.greet('lined'));
console.log('json', require('./data.json').answer);
fs.writeFileSync(__dirname + '/written.txt', 'ok');
console.log('read', fs.readFileSync(__dirname + '/written.txt', 'utf8'));
console.log('argv', process.argv.slice(2).join(','));
console.log('obj', { name: 'lined', n: 2 });
