import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';

// src/worker.js is an ES module without a package-level "type": "module".
// Import it through a data URL so Node parses it as ESM without changing the
// module system used by Next.js.
const workerSource = fs.readFileSync(new URL('../../src/worker.js', import.meta.url), 'utf8');
const { default: worker } = await import(
  `data:text/javascript;base64,${Buffer.from(workerSource).toString('base64')}`
);

const SITE = 'https://mostafayasser.online';
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const env = {
  TURNSTILE_SECRET_KEY: 'test-secret',
  FIREBASE_CLIENT_EMAIL: 'worker@example.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: privateKey,
  FIREBASE_PROJECT_ID: 'demo-jidhe',
  SITE_URL: SITE,
};

const realFetch = globalThis.fetch;
let calls;
let turnstileSuccess;
let firestoreStatus;

before(() => {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push({ url, init });

    if (url.includes('challenges.cloudflare.com/turnstile')) {
      return new Response(JSON.stringify({ success: turnstileSuccess }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'fake-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('firestore.googleapis.com')) {
      return new Response(JSON.stringify({ name: 'projects/demo/databases/(default)/documents/messages/1' }), {
        status: firestoreStatus,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('api.telegram.org/bot')) {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };
});

after(() => {
  globalThis.fetch = realFetch;
});

function reset({ success = true, fbStatus = 200 } = {}) {
  calls = [];
  turnstileSuccess = success;
  firestoreStatus = fbStatus;
}

function formRequest(path, body, { method = 'POST', origin = SITE } = {}) {
  return new Request(`${SITE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'CF-Connecting-IP': `10.0.0.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  });
}

const validMessage = {
  name: 'زائر',
  email: 'visitor@example.com',
  message: 'رسالة تجريبية طويلة بما يكفي',
  turnstileToken: 'token',
};

test('accepts a valid contact message and writes server timestamps', async () => {
  reset();
  const res = await worker.fetch(
    formRequest('/api/forms/messages', validMessage),
    env,
    {}
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });

  const write = calls.find((call) => call.url.includes('firestore.googleapis.com'));
  assert.ok(write, 'expected a Firestore write');
  assert.ok(write.url.endsWith('/documents/messages'));
  const payload = JSON.parse(write.init.body);
  assert.equal(payload.fields.name.stringValue, 'زائر');
  assert.equal(payload.fields.email.stringValue, 'visitor@example.com');
  assert.equal(payload.fields.read.booleanValue, false);
  assert.ok(payload.fields.createdAt.timestampValue);
  assert.ok(payload.fields.updatedAt.timestampValue);
});

test('rejects a failed Turnstile challenge', async () => {
  reset({ success: false });
  const res = await worker.fetch(formRequest('/api/forms/messages', validMessage), env, {});
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /روبوت/);
  assert.equal(calls.some((call) => call.url.includes('firestore.googleapis.com')), false);
});

test('rejects invalid payloads before writing', async () => {
  reset();
  const res = await worker.fetch(
    formRequest('/api/forms/messages', { ...validMessage, email: 'not-an-email' }),
    env,
    {}
  );
  assert.equal(res.status, 400);
  assert.equal(calls.some((call) => call.url.includes('firestore.googleapis.com')), false);
});

test('silently accepts honeypot submissions without writing', async () => {
  reset();
  const res = await worker.fetch(
    formRequest('/api/forms/messages', { ...validMessage, website: 'spam.example' }),
    env,
    {}
  );
  assert.equal(res.status, 200);
  assert.equal(calls.some((call) => call.url.includes('firestore.googleapis.com')), false);
});

test('rejects cross-origin submissions', async () => {
  reset();
  const res = await worker.fetch(
    formRequest('/api/forms/messages', validMessage, { origin: 'https://evil.example' }),
    env,
    {}
  );
  assert.equal(res.status, 403);
});

test('rejects non-POST methods', async () => {
  reset();
  const res = await worker.fetch(
    formRequest('/api/forms/messages', null, { method: 'GET' }),
    env,
    {}
  );
  assert.equal(res.status, 405);
});

test('returns a safe error when Firestore rejects the write', async () => {
  reset({ fbStatus: 500 });
  const res = await worker.fetch(formRequest('/api/forms/messages', validMessage), env, {});
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /تعذر حفظ/);
});

test('validates review and donation suggestion endpoints', async () => {
  reset();
  const review = await worker.fetch(
    formRequest('/api/forms/reviews', {
      clientName: 'عميل',
      serviceName: 'تطوير',
      reviewText: 'تجربة ممتازة ومفيدة جداً',
      turnstileToken: 'token',
    }),
    env,
    {}
  );
  assert.equal(review.status, 200);

  reset();
  const donation = await worker.fetch(
    formRequest('/api/forms/donation-suggestions', {
      name: '',
      message: 'أقترح إضافة وسيلة دعم جديدة',
      turnstileToken: 'token',
    }),
    env,
    {}
  );
  assert.equal(donation.status, 200);
  const write = calls.find((call) => call.url.includes('donation_suggestions'));
  assert.ok(write);
  const payload = JSON.parse(write.init.body);
  assert.equal(payload.fields.name.stringValue, 'فاعل خير');
});

test('returns 503 when the form backend is not configured', async () => {
  reset();
  const res = await worker.fetch(
    formRequest('/api/forms/messages', validMessage),
    { ...env, TURNSTILE_SECRET_KEY: '' },
    {}
  );
  assert.equal(res.status, 503);
});

test('unknown form routes return 404', async () => {
  reset();
  const res = await worker.fetch(formRequest('/api/forms/unknown', validMessage), env, {});
  assert.equal(res.status, 404);
});

test('accepts feedback submission, writes to Firestore, and notifies Telegram', async () => {
  reset();
  const tgEnv = {
    ...env,
    TELEGRAM_BOT_TOKEN: 'bot-token',
    TELEGRAM_ADMIN_CHAT_ID: '1331044953',
  };
  const res = await worker.fetch(
    formRequest('/api/forms/feedback', {
      type: 'complaint',
      projectSlug: 'al-ribat-life-manager',
      projectName: 'الرباط — إدارة الحياة حول الصلوات',
      name: 'أحمد',
      contact: '@ahmed',
      message: 'تواجهني مشكلة في تنبيهات صلاة الفجر على أندرويد.',
      turnstileToken: 'token',
    }),
    tgEnv,
    {}
  );
  assert.equal(res.status, 200);
  const write = calls.find((c) => c.url.includes('/documents/feedback'));
  assert.ok(write);
  const payload = JSON.parse(write.init.body);
  assert.equal(payload.fields.type.stringValue, 'complaint');
  assert.equal(payload.fields.projectSlug.stringValue, 'al-ribat-life-manager');
  assert.equal(payload.fields.status.stringValue, 'open');

  const tgSend = calls.find((c) => c.url.includes('api.telegram.org/bot'));
  assert.ok(tgSend);
  const tgBody = JSON.parse(tgSend.init.body);
  assert.match(tgBody.text, /شكوى/);
  assert.match(tgBody.text, /الرباط/);
});

test('notifies Telegram on new contact message submission', async () => {
  reset();
  const tgEnv = {
    ...env,
    TELEGRAM_BOT_TOKEN: 'bot-token',
    TELEGRAM_ADMIN_CHAT_ID: '1331044953',
  };
  const res = await worker.fetch(
    formRequest('/api/forms/messages', validMessage),
    tgEnv,
    {}
  );
  assert.equal(res.status, 200);
  const tgSend = calls.find((c) => c.url.includes('api.telegram.org/bot'));
  assert.ok(tgSend);
  const tgBody = JSON.parse(tgSend.init.body);
  assert.match(tgBody.text, /رسالة تواصل جديدة/);
  assert.match(tgBody.text, /visitor@example\.com/);
});
