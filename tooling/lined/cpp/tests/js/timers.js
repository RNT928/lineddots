const path = require('path');
const demo = require('demo-pkg');

console.log(path.join('a', 'b', '..', 'c.js'));
console.log(path.dirname('/x/y/z.js'), path.extname('/x/y/z.js'));
console.log('pkg', demo.name, typeof demo.hello);

setTimeout(() => console.log('later'), 5);
console.log('now');
