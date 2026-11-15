#!/usr/bin/env node
/**
 * Grants or removes the `admin` custom claim on a Firebase Auth user.
 *
 * Usage:
 *   npm run claims:grant -- owner@example.com
 *   npm run claims:remove -- owner@example.com
 *
 * Credentials (one of):
 *   GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/service-account.json
 *   FIREBASE_SERVICE_ACCOUNT='{"type":"service_account",...}'
 *   FIREBASE_SERVICE_ACCOUNT_BASE64='<base64 encoded JSON>'
 *
 * The custom claim is additive: it never removes claims managed elsewhere.
 */
import fs from 'fs';
import path from 'path';
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const action = process.argv[2];
const email = process.argv[3];

if (action !== 'grant' && action !== 'remove') {
  console.error('Usage: node scripts/set-admin-claim.mjs <grant|remove> <email>');
  process.exit(1);
}

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error('A valid admin email is required.');
  process.exit(1);
}

function readServiceAccount() {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (inline) {
    return JSON.parse(inline);
  }

  const base64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (base64) {
    return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  }

  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (file) {
    const resolved = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }

  return null;
}

const serviceAccount = readServiceAccount();

const app = initializeApp({
  credential: serviceAccount ? cert(serviceAccount) : applicationDefault(),
  projectId:
    process.env.FIREBASE_PROJECT_ID ||
    serviceAccount?.project_id ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
});

async function main() {
  const auth = getAuth(app);
  const user = await auth.getUserByEmail(email);
  const existing = user.customClaims || {};

  const claims =
    action === 'grant'
      ? { ...existing, admin: true }
      : Object.fromEntries(Object.entries(existing).filter(([key]) => key !== 'admin'));

  await auth.setCustomUserClaims(user.uid, claims);

  console.log(
    action === 'grant'
      ? `✅ admin claim granted to ${email} (uid: ${user.uid})`
      : `✅ admin claim removed from ${email} (uid: ${user.uid})`
  );
  console.log('The user must sign out and sign in again (or refresh their ID token) for the change to apply.');
}

main().catch((err) => {
  console.error('❌ Failed to update custom claims:', err.message || err);
  process.exit(1);
});
