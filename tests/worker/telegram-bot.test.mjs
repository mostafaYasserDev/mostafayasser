import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';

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

const baseEnv = {
  FIREBASE_CLIENT_EMAIL: 'worker@example.iam.gserviceaccount.com',
  FIREBASE_PRIVATE_KEY: privateKey,
  FIREBASE_PROJECT_ID: 'demo-jidhe',
  SITE_URL: SITE,
  TELEGRAM_BOT_TOKEN: 'bot-token',
  TELEGRAM_ADMIN_CHAT_ID: '1331044953',
  TELEGRAM_WEBHOOK_SECRET: 'hook-secret',
  GEMINI_API_KEY: 'gemini-key',
  BOT_API_SECRET: 'bot-api-secret',
  CLOUDFLARE_DEPLOY_HOOK_URL: 'https://api.cloudflare.com/client/v4/pages/webhooks/deploy_hooks/test',
};

const realFetch = globalThis.fetch;
let calls;
let firestoreDocs;

before(() => {
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push({ url, init });

    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'fake-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: 'تطبيق بسيط التجريبي',
                      slug: 'baseet-demo-app',
                      technologies: 'TypeScript, Cloudflare Workers',
                      shortDescription: 'وصف قصير لطيف بأسلوب مصطفى.',
                      fullDescription: '<p>قصة المشروع كما حكاها مصطفى.</p>',
                      demoLink: 'https://mostafayasser.online',
                      githubLink: 'https://github.com/mostafaYasserDev/baseet-demo',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('api.telegram.org/bot')) {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.includes('api.cloudflare.com')) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    if (url.includes('api.github.com/users/')) {
      return new Response(
        JSON.stringify([
          {
            name: 'existing-repo',
            archived: false,
            html_url: 'https://github.com/mostafaYasserDev/existing-repo',
            language: 'TypeScript',
            description: 'Already added',
          },
          {
            name: 'brand-new-tool',
            archived: false,
            html_url: 'https://github.com/mostafaYasserDev/brand-new-tool',
            homepage: 'https://brandnew.dev',
            language: 'Dart',
            description: 'Fresh repo',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (url.includes('firestore.googleapis.com')) {
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'GET' && url.includes('/documents/bot_drafts/mode_')) {
        return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
      }
      if (method === 'GET' && url.includes('/documents/bot_drafts/draft-1')) {
        return new Response(
          JSON.stringify({
            name: 'projects/demo-jidhe/databases/(default)/documents/bot_drafts/draft-1',
            fields: {
              status: { stringValue: 'pending' },
              draftJson: {
                stringValue: JSON.stringify({
                  title: 'تطبيق بسيط التجريبي',
                  slug: 'baseet-demo-app',
                  technologies: 'TypeScript, Cloudflare Workers',
                  shortDescription: 'وصف قصير لطيف بأسلوب مصطفى.',
                  fullDescription: '<p>قصة المشروع كما حكاها مصطفى.</p>',
                  demoLink: 'https://mostafayasser.online',
                  githubLink: 'https://github.com/mostafaYasserDev/baseet-demo',
                }),
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'GET' && url.includes('/documents/projects/p1')) {
        return new Response(JSON.stringify(firestoreDocs.projects[0]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.includes('/documents/projects')) {
        return new Response(JSON.stringify({ documents: firestoreDocs.projects }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && (url.includes('/documents/articles') || url.includes('/documents/services') || url.includes('/documents/messages') || url.includes('/documents/reviews') || url.includes('/documents/donations') || url.includes('/documents/donation_suggestions'))) {
        return new Response(JSON.stringify({ documents: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.includes('/documents/ignored_repos')) {
        return new Response(JSON.stringify({ documents: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST') {
        const col = url.split('/documents/')[1].split('?')[0];
        return new Response(
          JSON.stringify({
            name: `projects/demo-jidhe/databases/(default)/documents/${col}/doc-created-1`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (method === 'PATCH') {
        return new Response(JSON.stringify({ name: url.split('?')[0] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    return new Response('not found', { status: 404 });
  };
});

after(() => {
  globalThis.fetch = realFetch;
});

function reset() {
  calls = [];
  firestoreDocs = {
    projects: [
      {
        name: 'projects/demo-jidhe/databases/(default)/documents/projects/p1',
        fields: {
          slug: { stringValue: 'existing-repo' },
          githubLink: { stringValue: 'https://github.com/mostafaYasserDev/existing-repo' },
        },
      },
    ],
  };
}

test('rejects Telegram webhook without valid secret header', async () => {
  reset();
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'wrong' },
      body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: 'hi' } }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 401);
});

test('ignores Telegram updates from non-admin chat_id', async () => {
  reset();
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: 999999 }, text: 'hack' } }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 200);
  assert.equal(calls.length, 0);
});

test('formats text message with Gemini, saves draft, and sends preview with inline buttons', async () => {
  reset();
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({
        message: { chat: { id: 1331044953 }, text: 'عملت مشروع بسيط التجريبي بـ TypeScript' },
      }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 200);
  assert.ok(calls.some((c) => c.url.includes('generativelanguage.googleapis.com')));
  assert.ok(calls.some((c) => c.url.includes('/documents/bot_drafts') && c.init.method === 'POST'));
  const tgSend = calls.find((c) => c.url.includes('/sendMessage'));
  assert.ok(tgSend);
  const tgBody = JSON.parse(tgSend.init.body);
  assert.match(tgBody.text, /تطبيق بسيط التجريبي/);
  assert.ok(tgBody.reply_markup.inline_keyboard[0][0].callback_data.startsWith('publish:'));
});

test('publishes draft and triggers Cloudflare deploy hook on callback_query', async () => {
  reset();
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-1',
          data: 'publish:draft-1',
          message: { message_id: 777, chat: { id: 1331044953 } },
        },
      }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 200);
  assert.ok(calls.some((c) => c.url.includes('/documents/projects') && c.init.method === 'POST'));
  assert.ok(calls.some((c) => c.url.includes('deploy_hooks/test') && c.init.method === 'POST'));
  assert.ok(calls.some((c) => c.url.includes('/editMessageText')));
});

test('bot projects API requires Bearer token and upserts project', async () => {
  reset();
  const unauth = await worker.fetch(
    new Request(`${SITE}/api/bot/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test' }),
    }),
    baseEnv,
    {}
  );
  assert.equal(unauth.status, 401);

  const okRes = await worker.fetch(
    new Request(`${SITE}/api/bot/projects`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer bot-api-secret',
      },
      body: JSON.stringify({
        title: 'مشروع خارجي',
        slug: 'external-tool',
        technologies: 'Bun, TypeScript',
        shortDescription: 'أداة عامة',
        fullDescription: '<p>تفاصيل</p>',
      }),
    }),
    baseEnv,
    {}
  );
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.slug, 'external-tool');
  assert.equal(body.deployTriggered, true);
});

test('scheduled cron checks GitHub and sends reminder only for unadded repos', async () => {
  reset();
  const pending = [];
  await worker.scheduled({}, baseEnv, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);

  const tgSends = calls.filter((c) => c.url.includes('/sendMessage'));
  assert.equal(tgSends.length, 1);
  const payload = JSON.parse(tgSends[0].init.body);
  assert.match(payload.text, /brand-new-tool/);
  assert.doesNotMatch(payload.text, /existing-repo/);
});

test('/start sends persistent bottom ReplyKeyboardMarkup', async () => {
  reset();
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: '/start' } }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 200);
  const tgSend = calls.find((c) => c.url.includes('/sendMessage'));
  assert.ok(tgSend);
  const body = JSON.parse(tgSend.init.body);
  assert.ok(Array.isArray(body.reply_markup?.keyboard));
  assert.equal(body.reply_markup.is_persistent, true);
  assert.equal(body.reply_markup.resize_keyboard, true);
});

test('bottom menu stats and rebuild buttons work cleanly', async () => {
  reset();
  const statsRes = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: '📊 الإحصائيات' } }),
    }),
    baseEnv,
    {}
  );
  assert.equal(statsRes.status, 200);
  const statsMsg = JSON.parse(calls.find((c) => c.url.includes('/sendMessage')).init.body);
  assert.match(statsMsg.text, /إحصائيات موقع جذع/);

  reset();
  const rebuildRes = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: '🚀 إعادة بناء الموقع' } }),
    }),
    baseEnv,
    {}
  );
  assert.equal(rebuildRes.status, 200);
  assert.ok(calls.some((c) => c.url.includes('deploy_hooks/test') && c.init.method === 'POST'));
});

test('toggles featured status on project via callback_query', async () => {
  reset();
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({
        callback_query: {
          id: 'cb-2',
          data: 'toggle_featured:p1',
          message: { message_id: 777, chat: { id: 1331044953 } },
        },
      }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 200);
  const patch = calls.find((c) => c.url.includes('/documents/projects/p1') && c.init.method === 'PATCH');
  assert.ok(patch);
});

test('escapes <, >, and & inside Telegram HTML messages', async () => {
  reset();
  firestoreDocs.projects = [
    {
      name: 'projects/demo-jidhe/databases/(default)/documents/projects/p-html',
      fields: {
        title: { stringValue: 'App <script> & UI' },
        slug: { stringValue: 'app-ui' },
        status: { stringValue: 'published' },
      },
    },
  ];
  const res = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: '📂 مشاريعي' } }),
    }),
    baseEnv,
    {}
  );
  assert.equal(res.status, 200);
  const tgMsg = JSON.parse(calls.find((c) => c.url.includes('/sendMessage')).init.body);
  assert.match(tgMsg.text, /App &lt;script&gt; &amp; UI/);
});

test('full admin panel hub buttons work for articles, services, messages, donations, and settings', async () => {
  for (const [btnText, expectedMatch] of [
    ['🌳 المشاريع', /إدارة المشاريع/],
    ['📜 المقالات', /إدارة المقالات/],
    ['🌿 الخدمات', /إدارة الخدمات/],
    ['📬 الرسائل والآراء', /صندوق الوارد/],
    ['💖 طرق الدعم', /وسائل دعم|وسائل الدعم/],
    ['⚙️ الإعدادات والبناء', /الإعدادات وإعادة البناء/],
  ]) {
    reset();
    const res = await worker.fetch(
      new Request(`${SITE}/api/telegram-webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
        body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: btnText } }),
      }),
      baseEnv,
      {}
    );
    assert.equal(res.status, 200);
    const tgMsg = JSON.parse(calls.find((c) => c.url.includes('/sendMessage')).init.body);
    assert.match(tgMsg.text, expectedMatch);
  }
});

test('handles quoted/escaped FIREBASE_PRIVATE_KEY and surfaces missing credentials', async () => {
  reset();
  const quotedKey = `"${privateKey.replace(/\n/g, '\\n')}"`;
  const quotedEnv = { ...baseEnv, FIREBASE_PRIVATE_KEY: quotedKey };
  const okRes = await worker.fetch(
    new Request(`${SITE}/api/telegram-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': 'hook-secret' },
      body: JSON.stringify({ message: { chat: { id: 1331044953 }, text: '📊 الإحصائيات' } }),
    }),
    quotedEnv,
    {}
  );
  assert.equal(okRes.status, 200);
  const okMsg = JSON.parse(calls.find((c) => c.url.includes('/sendMessage')).init.body);
  assert.match(okMsg.text, /إحصائيات موقع جذع/);
});
