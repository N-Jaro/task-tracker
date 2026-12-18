'use strict';
// Usage: npm run hash-password          (asks for the password)
//        node scripts/hash-password.js 'my password'
const { hashPassword } = require('../src/auth');
const done = pw => {
  if (!pw || pw.length < 10) { console.error('Use at least 10 characters.'); process.exit(1); }
  console.log('\nPut this line in your .env file:\n\nADMIN_PASSWORD_HASH=' + hashPassword(pw) + '\n');
};
if (process.argv[2]) done(process.argv[2]);
else {
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  rl.question('New password: ', pw => { rl.close(); done(pw.trim()); });
}
