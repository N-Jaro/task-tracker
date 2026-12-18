'use strict';
// Generates VAPID keys for Native Web Push (PWA notifications).
// Usage: npm run generate-vapid
const webpush = require('web-push');
const keys = webpush.generateVAPIDKeys();
console.log('\nAdd these lines to your .env file:\n');
console.log('VAPID_PUBLIC_KEY=' + keys.publicKey);
console.log('VAPID_PRIVATE_KEY=' + keys.privateKey + '\n');
