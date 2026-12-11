#!/usr/bin/env node
/**
 * Syncs updated and new GitHub portfolio projects into Firestore.
 *
 * Usage:
 *   node scripts/sync-github-projects.mjs --dry-run
 *   GOOGLE_APPLICATION_CREDENTIALS=/path/to/service-account.json node scripts/sync-github-projects.mjs
 */
import fs from 'fs';
import path from 'path';
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const isDryRun = process.argv.includes('--dry-run');
const dataPath = path.resolve(process.cwd(), 'scripts/projects-sync-data.json');
const syncData = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

function readServiceAccount() {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (inline) return JSON.parse(inline);

  const base64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (base64) return JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));

  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (file) {
    const resolved = path.isAbsolute(file) ? file : path.resolve(process.cwd(), file);
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }

  return null;
}

if (isDryRun) {
  console.log('--- DRY RUN: GitHub -> Firestore Projects Sync ---');
  console.log(`Archive (${syncData.archive.length}):`);
  for (const item of syncData.archive) {
    console.log(`  - [ARCHIVE] ${item.id}: ${item.reason}`);
  }
  console.log(`Updates (${syncData.updates.length}):`);
  for (const item of syncData.updates) {
    console.log(`  - [UPDATE] ${item.id} (${item.slug}): ${Object.keys(item).filter((k) => k !== 'id').join(', ')}`);
  }
  console.log(`Creates (${syncData.creates.length}):`);
  for (const item of syncData.creates) {
    console.log(`  - [CREATE] ${item.slug} | ${item.title}`);
  }
  process.exit(0);
}

const serviceAccount = readServiceAccount();
if (!serviceAccount && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  console.error(
    '❌ Missing Firebase Admin credentials. Set GOOGLE_APPLICATION_CREDENTIALS, FIREBASE_SERVICE_ACCOUNT, or FIREBASE_SERVICE_ACCOUNT_BASE64.'
  );
  process.exit(1);
}

const app = initializeApp({
  credential: serviceAccount ? cert(serviceAccount) : applicationDefault(),
  projectId:
    process.env.FIREBASE_PROJECT_ID ||
    serviceAccount?.project_id ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
});

const db = getFirestore(app);

async function main() {
  const col = db.collection('projects');

  // Load existing slugs to avoid accidental duplicates on re-runs
  const existingSnap = await col.get();
  const bySlug = new Map();
  for (const docSnap of existingSnap.docs) {
    const data = docSnap.data();
    if (data.slug) bySlug.set(String(data.slug), docSnap.id);
  }

  // 1. Archive duplicate records
  for (const item of syncData.archive) {
    await col.doc(item.id).update({
      status: 'archived',
      featured: false,
      updatedAt: FieldValue.serverTimestamp(),
    });
    console.log(`✅ Archived duplicate ${item.id}`);
  }

  // 2. Update existing projects
  for (const item of syncData.updates) {
    const { id, ...fields } = item;
    await col.doc(id).update({
      ...fields,
      status: 'published',
      updatedAt: FieldValue.serverTimestamp(),
    });
    console.log(`✅ Updated ${id} (${item.slug})`);
  }

  // 3. Create or update new projects (idempotent by slug)
  for (const item of syncData.creates) {
    const existingId = bySlug.get(item.slug);
    if (existingId) {
      await col.doc(existingId).update({
        ...item,
        status: 'published',
        updatedAt: FieldValue.serverTimestamp(),
      });
      console.log(`✅ Updated existing project by slug ${item.slug} (${existingId})`);
    } else {
      const ref = await col.add({
        ...item,
        status: 'published',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      console.log(`✅ Created ${item.slug} (${ref.id})`);
    }
  }

  console.log('🎉 Sync complete.');
}

main().catch((err) => {
  console.error('❌ Sync failed:', err.message || err);
  process.exit(1);
});
