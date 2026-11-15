import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  collection,
  serverTimestamp,
} from 'firebase/firestore';

const ADMIN_EMAIL = 'moustafa0yasser123@gmail.com';
const PROJECT_ID = 'demo-jidhe-rules';

let testEnv;

const rules = fs.readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules },
  });
});

after(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

function anonymous() {
  return testEnv.unauthenticatedContext().firestore();
}

function adminByClaim() {
  return testEnv.authenticatedContext('admin-uid', { admin: true }).firestore();
}

function adminByEmail() {
  return testEnv.authenticatedContext('legacy-admin-uid', { email: ADMIN_EMAIL }).firestore();
}

function regularUser() {
  return testEnv.authenticatedContext('user-uid', { email: 'user@example.com' }).firestore();
}

async function seed(path, data) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), path), data);
  });
}

const article = (overrides = {}) => ({
  title: 'مقال تجريبي',
  slug: 'test-article',
  shortDescription: 'وصف',
  content: '<p>محتوى</p>',
  status: 'published',
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  ...overrides,
});

const project = (overrides = {}) => ({
  title: 'مشروع تجريبي',
  slug: 'test-project',
  shortDescription: 'وصف',
  fullDescription: '<p>محتوى</p>',
  status: 'published',
  featured: true,
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  ...overrides,
});

const service = (overrides = {}) => ({
  title: 'خدمة تجريبية',
  slug: 'test-service',
  description: '<p>وصف</p>',
  status: 'published',
  featured: true,
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  ...overrides,
});

/* -------------------------------------------------------------------------- */
/* Articles                                                                   */
/* -------------------------------------------------------------------------- */

test('anyone can read a published article', async () => {
  await seed('articles/a1', article());
  await assertSucceeds(getDoc(doc(anonymous(), 'articles/a1')));
});

test('anonymous users cannot read drafts or archived articles', async () => {
  await seed('articles/draft', article({ status: 'draft' }));
  await seed('articles/archived', article({ status: 'archived' }));

  await assertFails(getDoc(doc(anonymous(), 'articles/draft')));
  await assertFails(getDoc(doc(anonymous(), 'articles/archived')));
});

test('legacy articles without status are not public', async () => {
  const legacy = article();
  delete legacy.status;
  await seed('articles/legacy', legacy);

  await assertFails(getDoc(doc(anonymous(), 'articles/legacy')));
});

test('admins (claim or email fallback) can read drafts', async () => {
  await seed('articles/draft', article({ status: 'draft' }));

  await assertSucceeds(getDoc(doc(adminByClaim(), 'articles/draft')));
  await assertSucceeds(getDoc(doc(adminByEmail(), 'articles/draft')));
  await assertFails(getDoc(doc(regularUser(), 'articles/draft')));
});

test('admins create an article with server timestamps and a status', async () => {
  await assertSucceeds(addDoc(collection(adminByClaim(), 'articles'), article()));
  // Legacy underscore slugs must remain updatable.
  await assertSucceeds(
    addDoc(
      collection(adminByClaim(), 'articles'),
      article({ slug: 'download-al_ribat-app' })
    )
  );
});

test('article creation is rejected without status or with a forged timestamp', async () => {
  const missingStatus = article();
  delete missingStatus.status;
  await assertFails(addDoc(collection(adminByClaim(), 'articles'), missingStatus));

  await assertFails(
    addDoc(collection(adminByClaim(), 'articles'), article({ updatedAt: Date.now() }))
  );

  await assertFails(
    addDoc(collection(adminByClaim(), 'articles'), article({ slug: 'Invalid Slug!' }))
  );
});

test('non-admins cannot create or update articles', async () => {
  await seed('articles/a1', article());
  await assertFails(addDoc(collection(regularUser(), 'articles'), article()));
  await assertFails(
    updateDoc(doc(regularUser(), 'articles/a1'), { title: 'Hacked', updatedAt: serverTimestamp() })
  );
});

test('admins update an article with a server timestamp', async () => {
  await seed('articles/a1', article());
  await assertSucceeds(
    updateDoc(doc(adminByClaim(), 'articles/a1'), { status: 'draft', updatedAt: serverTimestamp() })
  );
});

test('article updates without a server timestamp are rejected', async () => {
  await seed('articles/a1', article());
  await assertFails(updateDoc(doc(adminByClaim(), 'articles/a1'), { title: 'New title' }));
});

/* -------------------------------------------------------------------------- */
/* Projects and services                                                      */
/* -------------------------------------------------------------------------- */

test('projects: published readable, drafts private, admin writes validated', async () => {
  await seed('projects/pub', project());
  await seed('projects/draft', project({ status: 'draft' }));

  await assertSucceeds(getDoc(doc(anonymous(), 'projects/pub')));
  await assertFails(getDoc(doc(anonymous(), 'projects/draft')));
  await assertSucceeds(addDoc(collection(adminByClaim(), 'projects'), project({ slug: 'another' })));
  await assertFails(
    addDoc(collection(adminByClaim(), 'projects'), project({ slug: 'third', updatedAt: Date.now() }))
  );
});

test('services: published readable, drafts private, admin writes validated', async () => {
  await seed('services/pub', service());
  await seed('services/draft', service({ status: 'draft' }));

  await assertSucceeds(getDoc(doc(anonymous(), 'services/pub')));
  await assertFails(getDoc(doc(anonymous(), 'services/draft')));
  await assertSucceeds(addDoc(collection(adminByClaim(), 'services'), service({ slug: 'another' })));
  await assertFails(
    addDoc(collection(adminByClaim(), 'services'), service({ slug: 'third', status: 'private' }))
  );
});

/* -------------------------------------------------------------------------- */
/* Donations, reviews, messages, settings, media                              */
/* -------------------------------------------------------------------------- */

test('inactive donations are hidden from the public', async () => {
  await seed('donations/active', {
    title: 'نشط',
    url: 'https://example.com',
    active: true,
    updatedAt: serverTimestamp(),
  });
  await seed('donations/inactive', {
    title: 'غير نشط',
    url: 'https://example.com',
    active: false,
    updatedAt: serverTimestamp(),
  });

  await assertSucceeds(getDoc(doc(anonymous(), 'donations/active')));
  await assertFails(getDoc(doc(anonymous(), 'donations/inactive')));
});

test('reviews are public only when visible', async () => {
  await seed('reviews/visible', { clientName: 'أ', reviewText: 'رائع', visible: true });
  await seed('reviews/hidden', { clientName: 'ب', reviewText: 'مخفي', visible: false });

  await assertSucceeds(getDoc(doc(anonymous(), 'reviews/visible')));
  await assertFails(getDoc(doc(anonymous(), 'reviews/hidden')));
  await assertSucceeds(
    updateDoc(doc(adminByClaim(), 'reviews/hidden'), { visible: true, updatedAt: serverTimestamp() })
  );
});

test('public writes to contact forms are closed', async () => {
  await assertFails(
    addDoc(collection(anonymous(), 'messages'), {
      name: 'زائر',
      email: 'a@b.com',
      message: 'مرحباً',
    })
  );
  await assertFails(
    addDoc(collection(anonymous(), 'reviews'), { clientName: 'زائر', reviewText: 'مرحباً' })
  );
  await assertFails(
    addDoc(collection(anonymous(), 'donation_suggestions'), { name: 'زائر', message: 'اقتراح' })
  );
});

test('settings: contact and general are public, everything else is admin-only', async () => {
  await seed('settings/contact', { email: 'a@b.com', updatedAt: serverTimestamp() });
  await seed('settings/general', { aboutText: 'نبذة', updatedAt: serverTimestamp() });
  await seed('settings/private', { secret: 'x', updatedAt: serverTimestamp() });

  await assertSucceeds(getDoc(doc(anonymous(), 'settings/contact')));
  await assertSucceeds(getDoc(doc(anonymous(), 'settings/general')));
  await assertFails(getDoc(doc(anonymous(), 'settings/private')));
  await assertSucceeds(getDoc(doc(adminByClaim(), 'settings/private')));
});

test('settings writes require the admin claim and a server timestamp', async () => {
  await assertSucceeds(
    setDoc(doc(adminByClaim(), 'settings/contact'), {
      email: 'new@example.com',
      updatedAt: serverTimestamp(),
    })
  );
  await assertFails(
    setDoc(doc(adminByClaim(), 'settings/contact'), {
      email: 'forged@example.com',
      updatedAt: Date.now(),
    })
  );
});

test('media is public only when flagged public', async () => {
  const media = {
    data: 'iVBORw0KGgo=',
    mime: 'image/png',
    hash: 'abc123',
    width: 10,
    height: 10,
    public: true,
    updatedAt: serverTimestamp(),
  };
  await seed('media/public', media);
  await seed('media/private', { ...media, public: false });

  await assertSucceeds(getDoc(doc(anonymous(), 'media/public')));
  await assertFails(getDoc(doc(anonymous(), 'media/private')));
});

test('unknown collections are denied for everyone', async () => {
  await assertFails(getDoc(doc(anonymous(), 'secrets/one')));
  await assertFails(
    setDoc(doc(adminByClaim(), 'secrets/one'), { value: 'x' })
  );
});
