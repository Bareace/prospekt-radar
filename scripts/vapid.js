// Prints a fresh VAPID key pair for Web Push. Run once: npm run vapid
import { generateVapidKeys } from '../src/webpush.js';

const { publicKey, privateKey } = generateVapidKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
