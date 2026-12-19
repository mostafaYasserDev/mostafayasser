/**
 * Cloudflare Worker for Mostafa Yasser (Jidhe) Portfolio
 * Handles dynamic image rendering from Firestore Base64 data and social crawler Open Graph fallbacks
 */

const FIRESTORE_BASE =
  'https://firestore.googleapis.com/v1/projects/jidhe-trunk/databases/(default)/documents';

// Only these collections may be resolved through the public /img/* route.
// Without an allowlist, any Firestore collection could be exposed as an image.
const ALLOWED_IMAGE_COLLECTIONS = new Set(['articles', 'projects', 'services']);

// Raster formats only: never serve image/svg+xml from the main origin (it can run script).
const ALLOWED_IMAGE_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

// Firestore documents are capped at 1MiB; base64 grows by ~33%.
const MAX_BASE64_LENGTH = 1_400_000;

// Cloudflare Workers Free has a 10ms CPU budget. Abort slow Firestore calls so a
// hanging backend cannot pin a request until the platform timeout.
const FIRESTORE_TIMEOUT_MS = 4000;

// ---------------------------------------------------------------------------
// Public form API
// ---------------------------------------------------------------------------
// Public forms never write to Firestore from the browser: the security rules
// close create access, and this Worker verifies Turnstile, validates the body,
// then writes with a service account (which bypasses the rules).
const FORM_COLLECTIONS = {
  messages: 'messages',
  reviews: 'reviews',
  'donation-suggestions': 'donation_suggestions',
  feedback: 'feedback',
};

const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const MAX_BODY_BYTES = 16 * 1024;

// Very small per-isolate rate limit. Cloudflare may run several isolates, so
// this is a speed bump, not a hard quota; Turnstile is the real gate.
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;
const rateBuckets = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [key, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(key);
    }
  }
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_MAX;
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function pemToArrayBuffer(pem) {
  let normalized = String(pem || '').trim();
  if ((normalized.startsWith('"') && normalized.endsWith('"')) || (normalized.startsWith("'") && normalized.endsWith("'"))) {
    normalized = normalized.slice(1, -1);
  }
  normalized = normalized.replace(/\\n/g, '\n');
  const match = normalized.match(/-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----/);
  const rawBody = match ? match[1] : normalized;
  const body = rawBody.replace(/\s+/g, '');
  if (!body) {
    throw new Error('FIREBASE_PRIVATE_KEY فارغ أو غير صالح.');
  }
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function base64Url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

let cachedAccessToken = null;

async function getFirestoreAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedAccessToken && cachedAccessToken.expiresAt > now + 60) {
    return cachedAccessToken.token;
  }

  let clientEmail = env.FIREBASE_CLIENT_EMAIL;
  let privateKey = env.FIREBASE_PRIVATE_KEY;
  if ((!clientEmail || !privateKey) && env.FIREBASE_SERVICE_ACCOUNT) {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    clientEmail = sa.client_email;
    privateKey = sa.private_key;
  }
  if (!clientEmail || !privateKey) {
    throw new Error('مفاتيح Firebase (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY) غير مضبوطة في Cloudflare Worker.');
  }

  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  );
  const unsigned = `${header}.${payload}`;

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned)
  );

  const assertion = `${unsigned}.${base64Url(signature)}`;
  const res = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  });

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Service account token exchange failed: ${res.status} ${detail.slice(0, 200)}`);
  }

  const data = await res.json();
  cachedAccessToken = {
    token: data.access_token,
    expiresAt: now + (Number(data.expires_in) || 3600),
  };
  return cachedAccessToken.token;
}

async function verifyTurnstile(env, token, ip) {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    return { ok: false, status: 503, message: 'النماذج غير مفعّلة على الخادم بعد.' };
  }
  if (!token || typeof token !== 'string' || token.length > 2048) {
    return { ok: false, status: 400, message: 'تحقق الأمان مطلوب. حدّث الصفحة وحاول مرة أخرى.' };
  }

  const body = new URLSearchParams({ secret, response: token });
  if (ip) body.set('remoteip', ip);

  const res = await fetchWithTimeout(TURNSTILE_VERIFY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!res.ok) {
    return { ok: false, status: 502, message: 'تعذر التحقق من الطلب. حاول لاحقاً.' };
  }

  const result = await res.json();
  if (!result.success) {
    return { ok: false, status: 400, message: 'فشل التحقق من أنك لست روبوتاً. أعد المحاولة.' };
  }
  return { ok: true };
}

function asString(value, { min = 0, max = 1000 } = {}) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) return null;
  return trimmed;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateMessage(body) {
  const name = asString(body.name, { min: 2, max: 100 });
  const email = asString(body.email, { min: 5, max: 200 });
  const message = asString(body.message, { min: 5, max: 5000 });
  if (!name || !email || !EMAIL_RE.test(email) || !message) {
    return { error: 'يرجى إدخال اسم صحيح وبريد إلكتروني ورسالة بين 5 و5000 حرف.' };
  }
  return { data: { name, email, message, read: false } };
}

function validateReview(body) {
  const clientName = asString(body.clientName, { min: 2, max: 100 });
  const serviceName = asString(body.serviceName, { min: 0, max: 150 }) || '';
  const reviewText = asString(body.reviewText, { min: 10, max: 3000 });
  if (!clientName || !reviewText) {
    return { error: 'يرجى إدخال اسم صحيح ورأي بين 10 و3000 حرف.' };
  }
  return { data: { clientName, serviceName, reviewText, visible: false } };
}

function validateDonationSuggestion(body) {
  const name = asString(body.name, { min: 0, max: 100 }) || 'فاعل خير';
  const message = asString(body.message, { min: 5, max: 2000 });
  if (!message) {
    return { error: 'يرجى كتابة اقتراح بين 5 و2000 حرف.' };
  }
  return { data: { name, message } };
}

function validateFeedback(body) {
  const rawType = asString(body.type, { min: 1, max: 30 }) || 'suggestion';
  const type = ['complaint', 'suggestion', 'other'].includes(rawType) ? rawType : 'other';
  const projectName = asString(body.projectName, { min: 1, max: 160 }) || 'عام (كل المشاريع)';
  const projectSlug = asString(body.projectSlug, { min: 0, max: 160 }) || '';
  const name = asString(body.name, { min: 0, max: 100 }) || 'مستخدم';
  const contact = asString(body.contact, { min: 0, max: 160 }) || '';
  const message = asString(body.message, { min: 10, max: 4000 });
  if (!message) {
    return { error: 'يرجى كتابة تفاصيل واضحة بين 10 و4000 حرف.' };
  }
  return {
    data: {
      type,
      projectName,
      projectSlug,
      name,
      contact,
      message,
      status: 'open',
    },
  };
}

const VALIDATORS = {
  messages: validateMessage,
  reviews: validateReview,
  'donation-suggestions': validateDonationSuggestion,
  feedback: validateFeedback,
};

function toFirestoreFields(data) {
  const now = new Date().toISOString();
  const fields = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'boolean') {
      fields[key] = { booleanValue: value };
    } else {
      fields[key] = { stringValue: String(value) };
    }
  }
  fields.createdAt = { timestampValue: now };
  fields.updatedAt = { timestampValue: now };
  return fields;
}

async function notifyTelegramOnFormSubmission(env, formName, data, docId) {
  if (!env?.TELEGRAM_BOT_TOKEN || !env?.TELEGRAM_ADMIN_CHAT_ID) return;
  if (formName !== 'messages' && formName !== 'feedback') return;

  const chatId = String(env.TELEGRAM_ADMIN_CHAT_ID);
  let text;
  let inline_keyboard;

  if (formName === 'messages') {
    text = [
      `📩 <b>رسالة تواصل جديدة من الموقع</b>`,
      `<b>المرسل:</b> ${escapeTelegramHtml(data.name)}`,
      `<b>البريد:</b> ${escapeTelegramHtml(data.email)}`,
      ``,
      escapeTelegramHtml(String(data.message || '').slice(0, 1000)),
    ].join('\n');
    inline_keyboard = docId
      ? [[
          { text: '✅ تمييز كمقروء', callback_data: `read_msg:${docId}` },
          { text: '🗑️ حذف', callback_data: `del_msg:${docId}` },
        ]]
      : undefined;
  } else {
    const typeLabel =
      data.type === 'complaint'
        ? '🐛 شكوى / بلاغ عن مشكلة'
        : data.type === 'suggestion'
          ? '💡 اقتراح ميزة أو تحسين'
          : '💬 ملاحظة عامة';
    text = [
      `🔔 <b>${typeLabel}</b>`,
      `<b>التطبيق / المشروع:</b> ${escapeTelegramHtml(data.projectName)}`,
      `<b>المرسل:</b> ${escapeTelegramHtml(data.name)}${data.contact ? ` (${escapeTelegramHtml(data.contact)})` : ''}`,
      ``,
      escapeTelegramHtml(String(data.message || '').slice(0, 1000)),
    ].join('\n');
    inline_keyboard = docId
      ? [[
          { text: '✅ تم الحل', callback_data: `resolve_fb:${docId}` },
          { text: '🗑️ حذف', callback_data: `del_fb:${docId}` },
        ]]
      : undefined;
  }

  await callTelegramApi(env, 'sendMessage', {
    chat_id: chatId,
    parse_mode: 'HTML',
    text,
    ...(inline_keyboard ? { reply_markup: { inline_keyboard } } : {}),
  });
}

async function handleFormRequest(request, env, ctx) {
  const url = new URL(request.url);
  const formName = url.pathname.replace(/^\/api\/forms\//, '').replace(/\/$/, '');

  const validator = VALIDATORS[formName];
  if (!validator) {
    return jsonResponse(404, { error: 'المسار غير موجود.' });
  }

  const origin = request.headers.get('Origin');
  const allowedOrigin = env.SITE_URL || url.origin;
  if (origin && origin !== allowedOrigin && origin !== url.origin) {
    return jsonResponse(403, { error: 'طلب غير مسموح.' });
  }

  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'طريقة غير مسموحة.' });
  }

  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.includes('application/json')) {
    return jsonResponse(415, { error: 'نوع المحتوى غير مدعوم.' });
  }

  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonResponse(413, { error: 'الطلب كبير جداً.' });
  }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  if (ip && isRateLimited(ip)) {
    return jsonResponse(429, { error: 'محاولات كثيرة. انتظر بضع دقائق ثم حاول مجدداً.' });
  }

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: 'الطلب كبير جداً.' });
    }
    body = JSON.parse(raw);
  } catch {
    return jsonResponse(400, { error: 'صيغة الطلب غير صحيحة.' });
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse(400, { error: 'صيغة الطلب غير صحيحة.' });
  }

  // Honeypot: silently accept so bots do not learn they were blocked.
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    return jsonResponse(200, { ok: true });
  }

  const turnstile = await verifyTurnstile(env, body.turnstileToken, ip);
  if (!turnstile.ok) {
    return jsonResponse(turnstile.status, { error: turnstile.message });
  }

  const validated = validator(body);
  if (validated.error) {
    return jsonResponse(400, { error: validated.error });
  }

  if (!env.FIREBASE_CLIENT_EMAIL || !env.FIREBASE_PRIVATE_KEY) {
    return jsonResponse(503, { error: 'النماذج غير مفعّلة على الخادم بعد.' });
  }

  try {
    const token = await getFirestoreAccessToken(env);
    const projectId = env.FIREBASE_PROJECT_ID || 'jidhe-trunk';
    const collectionId = FORM_COLLECTIONS[formName];
    const res = await fetchWithTimeout(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields: toFirestoreFields(validated.data) }),
      }
    );

    if (!res.ok) {
      const detail = await res.text();
      console.error('Firestore form write failed:', res.status, detail.slice(0, 300));
      return jsonResponse(500, { error: 'تعذر حفظ الطلب. حاول لاحقاً.' });
    }

    const createdDoc = await res.json().catch(() => ({}));
    const docId = createdDoc?.name ? String(createdDoc.name).split('/').pop() : '';
    const notifyPromise = notifyTelegramOnFormSubmission(env, formName, validated.data, docId).catch((err) => {
      console.error('Telegram form notification failed:', err);
    });
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(notifyPromise);
    } else {
      await notifyPromise;
    }

    return jsonResponse(200, { ok: true });
  } catch (err) {
    console.error('Form API error:', err);
    return jsonResponse(500, { error: 'تعذر حفظ الطلب. حاول لاحقاً.' });
  }
}


async function fetchWithTimeout(input, init = {}, timeoutMs = FIRESTORE_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}


function robustDecode(str) {
  let cur = str || '';
  for (let i = 0; i < 3; i++) {
    try {
      const dec = decodeURIComponent(cur);
      if (dec === cur) break;
      cur = dec;
    } catch {
      break;
    }
  }
  return cur;
}

async function handleImageRequest(request) {
  const url = new URL(request.url);
  const siteUrl = `${url.protocol}//${url.hostname}`;
  const defaultBanner = `${siteUrl}/assets/og-banner.jpg`;

  // Path format: /img/articles/docId.jpg or /img/projects/slug.jpg
  const segments = url.pathname.replace(/^\/img\//, '').split('/').filter(Boolean);
  if (segments.length < 2) {
    return Response.redirect(defaultBanner, 302);
  }

  const collection = segments[0];
  if (!ALLOWED_IMAGE_COLLECTIONS.has(collection)) {
    return Response.redirect(defaultBanner, 302);
  }

  const fileWithExt = segments.slice(1).join('/');
  const rawId = fileWithExt.replace(/\.[^/.]+$/, '');
  const decodedId = robustDecode(rawId);

  const slugsToTry = Array.from(new Set([decodedId, rawId])).filter(Boolean);

  try {
    let docFields = null;

    // 1. Try slug query
    for (const s of slugsToTry) {
      try {
        const queryRes = await fetchWithTimeout(`${FIRESTORE_BASE}:runQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: collection }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'slug' },
                  op: 'EQUAL',
                  value: { stringValue: s },
                },
              },
              limit: 1,
            },
          }),
        });

        if (queryRes.ok) {
          const queryData = await queryRes.json();
          if (Array.isArray(queryData) && queryData[0] && queryData[0].document) {
            docFields = queryData[0].document.fields;
            break;
          }
        }
      } catch {}
    }

    // 2. Try direct doc ID
    if (!docFields) {
      for (const id of slugsToTry) {
        try {
          const directRes = await fetchWithTimeout(`${FIRESTORE_BASE}/${collection}/${encodeURIComponent(id)}`);
          if (directRes.ok) {
            const data = await directRes.json();
            if (data.fields) {
              docFields = data.fields;
              break;
            }
          }
        } catch {}
      }
    }

    if (!docFields) {
      return Response.redirect(defaultBanner, 302);
    }

    // Never expose images belonging to drafts/archived documents.
    const statusValue = docFields.status?.stringValue;
    if (statusValue && statusValue !== 'published') {
      return Response.redirect(defaultBanner, 302);
    }

    const rawImage =
      docFields.coverImage?.stringValue ||
      docFields.mainImage?.stringValue ||
      docFields.image?.stringValue ||
      docFields.thumbnail?.stringValue;

    if (!rawImage) {
      return Response.redirect(defaultBanner, 302);
    }

    const cleanStr = rawImage.trim();
    if (cleanStr.startsWith('http://') || cleanStr.startsWith('https://')) {
      return Response.redirect(cleanStr, 302);
    }

    let mimeType = 'image/jpeg';
    let base64Body = cleanStr;

    if (cleanStr.startsWith('data:')) {
      const commaIdx = cleanStr.indexOf(',');
      if (commaIdx !== -1) {
        const header = cleanStr.slice(0, commaIdx);
        const match = header.match(/data:([^;]+)/);
        if (match) mimeType = match[1].split(';')[0].trim().toLowerCase();
        base64Body = cleanStr.slice(commaIdx + 1);
      }
    }

    if (!ALLOWED_IMAGE_MIME.has(mimeType)) {
      return Response.redirect(defaultBanner, 302);
    }

    base64Body = base64Body.replace(/\s+/g, '');
    if (base64Body.length > MAX_BASE64_LENGTH) {
      return Response.redirect(defaultBanner, 302);
    }
    const binaryStr = atob(base64Body);
    const bytes = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }

    return new Response(bytes.buffer, {
      headers: {
        'Content-Type': mimeType,
        'Content-Length': bytes.length.toString(),
        'Cache-Control': 'public, max-age=86400, s-maxage=31536000, immutable',
      },
    });
  } catch (err) {
    console.error('Worker image error:', err);
    return Response.redirect(defaultBanner, 302);
  }
}

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

// Report-Only first: Next.js static export emits inline bootstrap scripts, so a
// blocking policy needs a nonce/hash pipeline before it can be enforced. Watch
// the reports, tighten, then switch to Content-Security-Policy.
const CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline' https://www.gstatic.com https://apis.google.com https://www.googletagmanager.com https://cdnjs.cloudflare.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
  "font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' https:",
  "connect-src 'self' https://*.googleapis.com https://*.google-analytics.com https://*.firebaseio.com wss://*.firebaseio.com https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://challenges.cloudflare.com",
  "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://challenges.cloudflare.com https://*.firebaseapp.com",
  'upgrade-insecure-requests',
].join('; ');

function withSecurityHeaders(response) {
  if (!response) return response;
  // If it's a redirect, return as is
  if (response.status >= 300 && response.status < 400) {
    return response;
  }
  const newHeaders = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    newHeaders.set(key, value);
  }
  const contentType = newHeaders.get('Content-Type') || '';
  if (contentType.includes('text/html')) {
    newHeaders.set('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}

function build404Html(requestUrl) {
  const url = new URL(requestUrl);
  const homeUrl = `${url.origin}/`;
  const articlesUrl = `${url.origin}/articles/`;
  const projectsUrl = `${url.origin}/projects/`;
  const servicesUrl = `${url.origin}/services/`;
  const contactUrl = `${url.origin}/contact/`;

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>404 — الصفحة غير موجودة | جذع</title>
  <meta name="description" content="الصفحة التي تبحث عنها غير موجودة أو تم نقلها.">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;500;700;900&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" crossorigin="anonymous">
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg: #FAEDCD;
      --card-bg: #FEFAE0;
      --glass-bg: rgba(254, 250, 224, 0.85);
      --glass-border: rgba(212, 163, 115, 0.35);
      --primary: #8C5A35;
      --primary-hover: #6c4222;
      --text-main: #3E2723;
      --text-secondary: #6D4C41;
      --glow: rgba(140, 90, 53, 0.22);
      --particle: rgba(140, 90, 53, 0.12);
    }

    html.dark-mode, body.dark-mode {
      --bg: #1A120E;
      --card-bg: #2A1F1A;
      --glass-bg: rgba(42, 31, 26, 0.85);
      --glass-border: rgba(74, 53, 37, 0.6);
      --primary: #C58A5C;
      --primary-hover: #D4A373;
      --text-main: #FAEDCD;
      --text-secondary: #D4C3A3;
      --glow: rgba(197, 138, 92, 0.25);
      --particle: rgba(197, 138, 92, 0.1);
    }

    @media (prefers-color-scheme: dark) {
      :root:not(.light-mode) {
        --bg: #1A120E;
        --card-bg: #2A1F1A;
        --glass-bg: rgba(42, 31, 26, 0.85);
        --glass-border: rgba(74, 53, 37, 0.6);
        --primary: #C58A5C;
        --primary-hover: #D4A373;
        --text-main: #FAEDCD;
        --text-secondary: #D4C3A3;
        --glow: rgba(197, 138, 92, 0.25);
        --particle: rgba(197, 138, 92, 0.1);
      }
    }

    body {
      font-family: 'Tajawal', 'Thmanyah', system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text-main);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      position: relative;
      overflow-x: hidden;
      padding: 2rem 1rem;
      transition: background-color 0.3s ease, color 0.3s ease;
    }

    /* Ambient background glow */
    .ambient-glow {
      position: fixed;
      top: 20%;
      left: 50%;
      transform: translateX(-50%);
      width: min(650px, 90vw);
      height: min(650px, 90vw);
      background: radial-gradient(circle, var(--primary) 0%, transparent 70%);
      opacity: 0.12;
      filter: blur(80px);
      pointer-events: none;
      z-index: 0;
    }

    /* Floating particles */
    .particles-layer {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 0;
      overflow: hidden;
    }
    .leaf-particle {
      position: absolute;
      border-radius: 50% 0 50% 0;
      background: var(--particle);
      animation: floatUp linear infinite;
    }
    @keyframes floatUp {
      0% { transform: translateY(105vh) rotate(0deg) scale(0.6); opacity: 0; }
      15% { opacity: 0.8; }
      85% { opacity: 0.8; }
      100% { transform: translateY(-30px) rotate(360deg) scale(1); opacity: 0; }
    }

    /* Glass card container */
    .error-card {
      position: relative;
      z-index: 1;
      max-width: 680px;
      width: 100%;
      background: var(--glass-bg);
      border: 1px solid var(--glass-border);
      border-radius: 28px;
      padding: clamp(2rem, 5vw, 3.5rem) clamp(1.5rem, 5vw, 3rem);
      text-align: center;
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.14), 0 2px 8px rgba(0, 0, 0, 0.04);
      animation: slideUpFade 0.65s cubic-bezier(0.16, 1, 0.3, 1) both;
    }
    @keyframes slideUpFade {
      from { opacity: 0; transform: translateY(30px) scale(0.97); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }

    /* Animated Seedling Icon */
    .icon-wrapper {
      position: relative;
      width: 110px;
      height: 110px;
      margin: 0 auto 1.25rem;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .orbit-ring {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      border: 2px dashed var(--primary);
      opacity: 0.3;
      animation: spinOrbit 22s linear infinite;
    }
    @keyframes spinOrbit { to { transform: rotate(360deg); } }

    .icon-badge {
      width: 84px;
      height: 84px;
      border-radius: 22px;
      background: linear-gradient(135deg, var(--primary) 0%, var(--primary-hover) 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-size: 2.2rem;
      box-shadow: 0 10px 28px var(--glow);
    }

    .error-number {
      font-size: clamp(4.5rem, 12vw, 6.5rem);
      font-weight: 900;
      line-height: 1;
      color: var(--primary);
      letter-spacing: -2px;
      margin-bottom: 0.25rem;
      text-shadow: 0 8px 30px var(--glow);
    }

    h1 {
      font-size: clamp(1.4rem, 4vw, 1.95rem);
      font-weight: 800;
      color: var(--text-main);
      margin: 0.5rem 0 1rem;
      line-height: 1.35;
    }

    p.subtitle {
      font-size: clamp(1rem, 2.5vw, 1.12rem);
      color: var(--text-secondary);
      line-height: 1.75;
      max-width: 520px;
      margin: 0 auto 2rem;
    }

    /* Buttons */
    .buttons-group {
      display: flex;
      gap: 12px;
      justify-content: center;
      flex-wrap: wrap;
      margin-bottom: 2.2rem;
    }
    .btn-main {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 13px 28px;
      font-size: 1.05rem;
      font-weight: 700;
      border-radius: 14px;
      background: var(--primary);
      color: #fff;
      text-decoration: none;
      box-shadow: 0 8px 24px var(--glow);
      transition: all 0.25s ease;
      border: none;
      cursor: pointer;
    }
    .btn-main:hover {
      background: var(--primary-hover);
      transform: translateY(-2px);
      box-shadow: 0 12px 28px var(--glow);
    }
    .btn-outline {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 13px 24px;
      font-size: 1.05rem;
      font-weight: 600;
      border-radius: 14px;
      background: transparent;
      border: 1.5px solid var(--glass-border);
      color: var(--text-main);
      text-decoration: none;
      transition: all 0.25s ease;
      cursor: pointer;
    }
    .btn-outline:hover {
      background: var(--card-bg);
      transform: translateY(-2px);
      border-color: var(--primary);
    }

    /* Section links */
    .sections-box {
      border-top: 1px solid var(--glass-border);
      padding-top: 1.8rem;
    }
    .sections-title {
      font-size: 0.92rem;
      font-weight: 700;
      color: var(--text-secondary);
      margin-bottom: 1rem;
      opacity: 0.85;
    }
    .sections-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
      gap: 10px;
    }
    .section-pill {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--card-bg);
      border: 1px solid var(--glass-border);
      color: var(--text-main);
      font-size: 0.92rem;
      font-weight: 600;
      text-decoration: none;
      transition: all 0.2s ease;
    }
    .section-pill i {
      color: var(--primary);
    }
    .section-pill:hover {
      transform: translateY(-2px);
      border-color: var(--primary);
      box-shadow: 0 6px 16px var(--glow);
    }
  </style>
</head>
<body>
  <div class="ambient-glow"></div>
  <div class="particles-layer" id="particlesLayer"></div>

  <main class="error-card">
    <div class="icon-wrapper">
      <div class="orbit-ring"></div>
      <div class="icon-badge">
        <i class="fas fa-seedling"></i>
      </div>
    </div>

    <div class="error-number">404</div>
    <h1>يبدو أن هذا الغصن لم ينمُ بعد!</h1>
    <p class="subtitle">
      الصفحة التي تبحث عنها غير موجودة، أو ربما تم تغيير مسارها، أو سقطت ورقتها في بستان آخر من حكاية جذع.
    </p>

    <div class="buttons-group">
      <a href="${homeUrl}" class="btn-main">
        <i class="fas fa-home"></i>
        العودة للرئيسية
      </a>
      <button type="button" onclick="if (window.history.length > 1) { window.history.back(); } else { window.location.href = '${homeUrl}'; }" class="btn-outline">
        <i class="fas fa-arrow-right"></i>
        الصفحة السابقة
      </button>
    </div>

    <div class="sections-box">
      <div class="sections-title">أو يمكنك استكشاف أحد أقسام الموقع:</div>
      <div class="sections-grid">
        <a href="${articlesUrl}" class="section-pill">
          <i class="fas fa-newspaper"></i>
          المقالات
        </a>
        <a href="${projectsUrl}" class="section-pill">
          <i class="fas fa-laptop-code"></i>
          المشاريع
        </a>
        <a href="${servicesUrl}" class="section-pill">
          <i class="fas fa-layer-group"></i>
          الخدمات
        </a>
        <a href="${contactUrl}" class="section-pill">
          <i class="fas fa-paper-plane"></i>
          تواصل معي
        </a>
      </div>
    </div>
  </main>

  <script>
    // Theme synchronization
    try {
      var savedTheme = localStorage.getItem('theme');
      if (savedTheme === 'dark') {
        document.documentElement.classList.add('dark-mode');
        document.body.classList.add('dark-mode');
      } else if (savedTheme === 'light') {
        document.documentElement.classList.add('light-mode');
        document.body.classList.add('light-mode');
      }
    } catch (e) {}

    // Generate gentle leaf particles
    try {
      var layer = document.getElementById('particlesLayer');
      for (var i = 0; i < 15; i++) {
        var p = document.createElement('div');
        p.className = 'leaf-particle';
        var w = Math.floor(Math.random() * 26) + 14;
        var h = Math.floor(w * 1.3);
        p.style.width = w + 'px';
        p.style.height = h + 'px';
        p.style.left = (Math.random() * 96 + 2) + '%';
        p.style.animationDuration = (Math.random() * 14 + 10) + 's';
        p.style.animationDelay = (Math.random() * 10) + 's';
        layer.appendChild(p);
      }
    } catch (e) {}
  </script>
</body>
</html>`;
}

async function serveNotFound(env, request) {
  // 1. First attempt: fetch /404/ with trailing slash from env.ASSETS
  if (env && env.ASSETS) {
    try {
      const url = new URL(request.url);
      const notFoundReq = new Request(`${url.origin}/404/`, {
        headers: request.headers,
      });
      const notFoundRes = await env.ASSETS.fetch(notFoundReq);
      if (notFoundRes && notFoundRes.status === 200) {
        const notFoundHeaders = new Headers(notFoundRes.headers);
        notFoundHeaders.set('Content-Type', 'text/html; charset=utf-8');
        return withSecurityHeaders(
          new Response(notFoundRes.body, {
            status: 404,
            statusText: 'Not Found',
            headers: notFoundHeaders,
          })
        );
      }
    } catch (e) {
      console.error('Error fetching /404/ from ASSETS:', e);
    }
  }

  // 2. Standalone bulletproof fallback: serve the embedded branded HTML
  return withSecurityHeaders(
    new Response(build404Html(request.url), {
      status: 404,
      statusText: 'Not Found',
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    })
  );
}

const BOT_TIMEOUT_MS = 18000;
const MAX_VOICE_BYTES = 4 * 1024 * 1024;
const MAX_PHOTO_BYTES = 650 * 1024;
const GITHUB_USERNAME = 'mostafaYasserDev';

const BASEET_BOTTOM_KEYBOARD = {
  keyboard: [
    [{ text: '🌳 المشاريع' }, { text: '📜 المقالات' }],
    [{ text: '🌿 الخدمات' }, { text: '📬 الرسائل والآراء' }],
    [{ text: '💖 طرق الدعم' }, { text: '⚙️ الإعدادات والبناء' }],
    [{ text: '🔍 فحص GitHub' }, { text: '📊 الإحصائيات' }],
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: 'اختر قسماً أو ابعت نص / Voice / صورة...',
};

const SERVICE_STYLE_PROMPT = `أنت "بسيط"، مساعد شخصي للمطور مصطفى ياسر (جذع).
مهمتك تحويل كلام مصطفى (نص أو تفريغ رسالة صوتية) إلى بيانات خدمة برمجية/استشارية جاهزة للنشر في موقعه، بأسلوبه الصادق والواضح.

أعد JSON فقط (بدون Markdown أو \`\`\`) بالبنية التالية:
{
  "title": "عنوان واضح للخدمة",
  "slug": "english-kebab-case-slug",
  "description": "<p>وصف واضح للخدمة وما يحصل عليه العميل في فقرة أو فقرتين.</p>"
}`;

function escapeTelegramHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const ARTICLE_STYLE_PROMPT = `أنت "بسيط"، مساعد شخصي للمطور مصطفى ياسر (جذع).
مهمتك تحويل كلام مصطفى (نص، منشور، أو تفريغ رسالة صوتية) إلى مسودة مقال جاهزة للنشر في مدونة موقعه، مع الحفاظ التام على أسلوبه الشخصي الصادق والدافئ.

أعد JSON فقط (بدون Markdown أو \`\`\`) بالبنية التالية:
{
  "title": "عنوان جذاب وواضح للمقال",
  "slug": "english-kebab-case-slug",
  "shortDescription": "ملخص قصير من جملة أو جملتين بدون وسوم HTML",
  "content": "<p>محتوى المقال منسقاً بفقرات وعناوين فرعية مناسبة بأسلوب مصطفى.</p>"
}`;

const PROJECT_STYLE_PROMPT = `أنت "بسيط"، مساعد شخصي للمطور مصطفى ياسر (جذع).
مهمتك تحويل كلام مصطفى (نص، منشور من قناته @mostafaYasserDev، أو تفريغ رسالة صوتية) إلى بيانات مشروع جاهزة للنشر في موقعه الشخصي، مع الحفاظ التام على أسلوبه الشخصي وطابعه الدافئ الصادق بدون مبالغة تسويقية أو كليشيهات.

قواعد الصياغة:
1. حافظ على نبرة مصطفى الطبيعية (فصحى بسيطة دافئة أو لمسة مصرية قريبة كما وردت في كلامه) ولا تحول الكلام لإعلان شركات جاف.
2. أعد JSON فقط (بدون Markdown أو \`\`\`) بالبنية التالية:
{
  "title": "عنوان واضح وجذاب للمشروع (5-9 كلمات)",
  "slug": "english-kebab-case-slug",
  "technologies": "Tech1, Tech2, Tech3",
  "shortDescription": "ملخص قصير من جملة أو جملتين لبطاقة المشروع بدون أي وسوم HTML",
  "fullDescription": "<p>فقرة أو فقرتان تحكي قصة المشروع وفكرته وما يقدمه بأسلوب مصطفى.</p>",
  "demoLink": "رابط المعاينة إن وُجد أو نص فارغ",
  "githubLink": "رابط GitHub إن وُجد أو نص فارغ"
}`;

function sanitizeBotSlug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function firestoreFieldsToPlain(fields = {}) {
  const out = {};
  for (const [key, val] of Object.entries(fields)) {
    if (!val || typeof val !== 'object') continue;
    if ('stringValue' in val) out[key] = val.stringValue;
    else if ('booleanValue' in val) out[key] = val.booleanValue;
    else if ('integerValue' in val) out[key] = Number(val.integerValue);
    else if ('doubleValue' in val) out[key] = Number(val.doubleValue);
    else if ('timestampValue' in val) out[key] = val.timestampValue;
  }
  return out;
}

function plainToFirestoreFields(data, { includeCreatedAt = false } = {}) {
  const now = new Date().toISOString();
  const fields = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'boolean') {
      fields[key] = { booleanValue: value };
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      fields[key] = Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    } else {
      fields[key] = { stringValue: String(value) };
    }
  }
  if (includeCreatedAt) fields.createdAt = { timestampValue: now };
  fields.updatedAt = { timestampValue: now };
  return fields;
}

function getProjectId(env) {
  return env?.FIREBASE_PROJECT_ID || 'jidhe-trunk';
}

async function firestoreListDocs(env, collectionId, pageSize = 200) {
  const token = await getFirestoreAccessToken(env);
  const projectId = getProjectId(env);
  const res = await fetchWithTimeout(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}?pageSize=${pageSize}`,
    { headers: { Authorization: `Bearer ${token}` } },
    BOT_TIMEOUT_MS
  );
  if (!res.ok) {
    throw new Error(`Firestore list ${collectionId} failed: ${res.status}`);
  }
  const data = await res.json();
  return (data.documents || []).map((doc) => ({
    id: doc.name.split('/').pop(),
    ...firestoreFieldsToPlain(doc.fields),
  }));
}

async function firestoreGetDoc(env, collectionId, docId) {
  const token = await getFirestoreAccessToken(env);
  const projectId = getProjectId(env);
  const res = await fetchWithTimeout(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}/${encodeURIComponent(docId)}`,
    { headers: { Authorization: `Bearer ${token}` } },
    BOT_TIMEOUT_MS
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore get ${collectionId}/${docId} failed: ${res.status}`);
  const doc = await res.json();
  return { id: doc.name.split('/').pop(), ...firestoreFieldsToPlain(doc.fields) };
}

async function firestoreCreateDoc(env, collectionId, data) {
  const token = await getFirestoreAccessToken(env);
  const projectId = getProjectId(env);
  const res = await fetchWithTimeout(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields: plainToFirestoreFields(data, { includeCreatedAt: true }) }),
    },
    BOT_TIMEOUT_MS
  );
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Firestore create ${collectionId} failed: ${res.status} ${detail.slice(0, 200)}`);
  }
  const created = await res.json();
  return created.name.split('/').pop();
}

async function firestorePatchDoc(env, collectionId, docId, data) {
  const token = await getFirestoreAccessToken(env);
  const projectId = getProjectId(env);
  const fields = plainToFirestoreFields(data, { includeCreatedAt: false });
  const mask = Object.keys(fields)
    .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
    .join('&');
  const res = await fetchWithTimeout(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}/${encodeURIComponent(docId)}?${mask}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    },
    BOT_TIMEOUT_MS
  );
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Firestore patch ${collectionId}/${docId} failed: ${res.status} ${detail.slice(0, 200)}`);
  }
  return docId;
}

async function upsertProjectInFirestore(env, projectData) {
  const slug = sanitizeBotSlug(projectData.slug || projectData.title);
  if (!slug) throw new Error('Missing valid project slug.');

  const payload = {
    title: String(projectData.title || '').trim(),
    slug,
    technologies: String(projectData.technologies || '').trim(),
    shortDescription: String(projectData.shortDescription || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    fullDescription: String(projectData.fullDescription || '').trim(),
    demoLink: String(projectData.demoLink || '').trim(),
    githubLink: String(projectData.githubLink || '').trim(),
    featured: Boolean(projectData.featured),
    status: 'published',
  };
  if (projectData.mainImage) {
    payload.mainImage = String(projectData.mainImage);
  }

  const existing = await firestoreListDocs(env, 'projects', 200);
  const match = existing.find((item) => item.slug === slug || (projectData.id && item.id === projectData.id));
  if (match) {
    await firestorePatchDoc(env, 'projects', match.id, payload);
    return { id: match.id, slug, action: 'updated' };
  }

  const id = await firestoreCreateDoc(env, 'projects', payload);
  return { id, slug, action: 'created' };
}

async function upsertArticleInFirestore(env, articleData) {
  const slug = sanitizeBotSlug(articleData.slug || articleData.title);
  if (!slug) throw new Error('Missing valid article slug.');

  const today = new Date().toISOString().slice(0, 10);
  const payload = {
    title: String(articleData.title || '').trim(),
    slug,
    shortDescription: String(articleData.shortDescription || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    content: String(articleData.content || '').trim(),
    publishDate: String(articleData.publishDate || today),
    author: 'مصطفى ياسر',
    status: 'published',
  };
  if (articleData.coverImage) {
    payload.coverImage = String(articleData.coverImage);
  }

  const existing = await firestoreListDocs(env, 'articles', 200);
  const match = existing.find((item) => item.slug === slug || (articleData.id && item.id === articleData.id));
  if (match) {
    await firestorePatchDoc(env, 'articles', match.id, payload);
    return { id: match.id, slug, action: 'updated' };
  }

  const id = await firestoreCreateDoc(env, 'articles', payload);
  return { id, slug, action: 'created' };
}

async function upsertServiceInFirestore(env, serviceData) {
  const slug = sanitizeBotSlug(serviceData.slug || serviceData.title);
  if (!slug) throw new Error('Missing valid service slug.');

  const payload = {
    title: String(serviceData.title || '').trim(),
    slug,
    description: String(serviceData.description || '').trim(),
    featured: Boolean(serviceData.featured),
    status: 'published',
  };

  const existing = await firestoreListDocs(env, 'services', 200);
  const match = existing.find((item) => item.slug === slug || (serviceData.id && item.id === serviceData.id));
  if (match) {
    await firestorePatchDoc(env, 'services', match.id, payload);
    return { id: match.id, slug, action: 'updated' };
  }

  const id = await firestoreCreateDoc(env, 'services', payload);
  return { id, slug, action: 'created' };
}

async function firestoreSetDoc(env, collectionId, docId, data) {
  const token = await getFirestoreAccessToken(env);
  const projectId = getProjectId(env);
  const res = await fetchWithTimeout(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}/${encodeURIComponent(docId)}`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields: plainToFirestoreFields(data, { includeCreatedAt: true }) }),
    },
    BOT_TIMEOUT_MS
  );
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Firestore set ${collectionId}/${docId} failed: ${res.status} ${detail.slice(0, 200)}`);
  }
  return docId;
}

async function firestoreDeleteDoc(env, collectionId, docId) {
  const token = await getFirestoreAccessToken(env);
  const projectId = getProjectId(env);
  const res = await fetchWithTimeout(
    `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionId}/${encodeURIComponent(docId)}`,
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    },
    BOT_TIMEOUT_MS
  );
  if (!res.ok && res.status !== 404) {
    throw new Error(`Firestore delete ${collectionId}/${docId} failed: ${res.status}`);
  }
}

async function triggerDeployHook(env) {
  if (!env?.CLOUDFLARE_DEPLOY_HOOK_URL) return { triggered: false };
  try {
    const res = await fetchWithTimeout(env.CLOUDFLARE_DEPLOY_HOOK_URL, { method: 'POST' }, 8000);
    return { triggered: res.ok, status: res.status };
  } catch (err) {
    console.error('Deploy hook failed:', err);
    return { triggered: false };
  }
}

async function callTelegramApi(env, method, body) {
  const token = env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured.');
  const res = await fetchWithTimeout(
    `https://api.telegram.org/bot${token}/${method}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    BOT_TIMEOUT_MS
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram ${method} failed: ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
  }
  return data.result;
}

async function downloadTelegramVoice(env, fileId) {
  const fileInfo = await callTelegramApi(env, 'getFile', { file_id: fileId });
  if (!fileInfo?.file_path) throw new Error('Telegram did not return a voice file path.');
  if (fileInfo.file_size && fileInfo.file_size > MAX_VOICE_BYTES) {
    throw new Error('حجم الرسالة الصوتية كبير جداً (الحد الأقصى 4MB).');
  }
  const fileRes = await fetchWithTimeout(
    `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fileInfo.file_path}`,
    {},
    BOT_TIMEOUT_MS
  );
  if (!fileRes.ok) throw new Error(`Failed to download voice file: ${fileRes.status}`);
  const buffer = await fileRes.arrayBuffer();
  if (buffer.byteLength > MAX_VOICE_BYTES) {
    throw new Error('حجم الرسالة الصوتية كبير جداً (الحد الأقصى 4MB).');
  }
  return {
    base64: arrayBufferToBase64(buffer),
    mimeType: fileInfo.file_path.endsWith('.oga') || fileInfo.file_path.endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg',
  };
}

async function downloadTelegramPhoto(env, photos) {
  if (!Array.isArray(photos) || photos.length === 0) return null;
  // Pick the largest photo that fits under MAX_PHOTO_BYTES
  const sorted = [...photos].sort((a, b) => (b.file_size || 0) - (a.file_size || 0));
  const candidate = sorted.find((p) => !p.file_size || p.file_size <= MAX_PHOTO_BYTES) || sorted[sorted.length - 1];
  if (!candidate?.file_id) return null;

  const fileInfo = await callTelegramApi(env, 'getFile', { file_id: candidate.file_id });
  if (!fileInfo?.file_path) return null;
  const fileRes = await fetchWithTimeout(
    `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${fileInfo.file_path}`,
    {},
    BOT_TIMEOUT_MS
  );
  if (!fileRes.ok) return null;
  const buffer = await fileRes.arrayBuffer();
  if (buffer.byteLength > MAX_PHOTO_BYTES) return null;
  return `data:image/jpeg;base64,${arrayBufferToBase64(buffer)}`;
}

async function formatArticleWithGemini(env, { text, voice, previousDraft } = {}) {
  if (!env?.GEMINI_API_KEY) {
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const title = lines[0]?.slice(0, 80) || 'مقال جديد';
    const body = lines.slice(1).join(' ') || title;
    return {
      title,
      slug: sanitizeBotSlug(title) || `article-${Date.now()}`,
      shortDescription: body.slice(0, 160),
      content: `<p>${body}</p>`,
    };
  }

  const parts = [{ text: ARTICLE_STYLE_PROMPT }];
  if (previousDraft) {
    parts.push({
      text: `هذه المسودة السابقة للمقال. عدّلها بناءً على ملاحظة مصطفى:\n${JSON.stringify(previousDraft)}`,
    });
  }
  if (text) parts.push({ text: `نص مصطفى:\n${text}` });
  if (voice) {
    parts.push({ inline_data: { mime_type: voice.mimeType, data: voice.base64 } });
    parts.push({ text: 'فرّغ الرسالة الصوتية وحوّلها إلى مسودة مقال باللغة العربية بأسلوب مصطفى.' });
  }

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.45, responseMimeType: 'application/json' },
      }),
    },
    BOT_TIMEOUT_MS
  );
  if (!res.ok) throw new Error(`Gemini API failed: ${res.status}`);
  const result = await res.json();
  const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleaned);
  return {
    title: String(parsed.title || '').trim(),
    slug: sanitizeBotSlug(parsed.slug || parsed.title),
    shortDescription: String(parsed.shortDescription || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    content: String(parsed.content || '').trim(),
  };
}

function formatArticlePreviewMessage(draft) {
  const plain = String(draft.content || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return [
    `📰 <b>معاينة المقال من بسيط</b>`,
    ``,
    `<b>العنوان:</b> ${escapeTelegramHtml(draft.title)}`,
    `<b>الرابط (Slug):</b> <code>${escapeTelegramHtml(draft.slug)}</code>`,
    draft.coverImage ? `🖼️ <b>صورة الغلاف:</b> مرفقة` : null,
    ``,
    `<b>الوصف المختصر:</b>\n${escapeTelegramHtml(draft.shortDescription)}`,
    ``,
    `<b>المحتوى:</b>\n${escapeTelegramHtml(plain.slice(0, 700))}${plain.length > 700 ? '...' : ''}`,
    ``,
    `<i>لو حابب تعدّل أو ترفق صورة، اعمل Reply على الرسالة دي.</i>`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}

function extractJsonFromGemini(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object' || !parsed.title) {
    throw new Error('Gemini response missing required project fields.');
  }
  return {
    title: String(parsed.title || '').trim(),
    slug: sanitizeBotSlug(parsed.slug || parsed.title),
    technologies: String(parsed.technologies || '').trim(),
    shortDescription: String(parsed.shortDescription || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
    fullDescription: String(parsed.fullDescription || '').trim(),
    demoLink: String(parsed.demoLink || '').trim(),
    githubLink: String(parsed.githubLink || '').trim(),
  };
}

async function formatProjectWithGemini(env, { text, voice, previousDraft } = {}) {
  if (!env?.GEMINI_API_KEY) {
    // Graceful fallback when Gemini key is not yet configured
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const title = lines[0]?.slice(0, 80) || 'مشروع جديد';
    const body = lines.slice(1).join(' ') || title;
    return {
      title,
      slug: sanitizeBotSlug(title) || `project-${Date.now()}`,
      technologies: '',
      shortDescription: body.slice(0, 160),
      fullDescription: `<p>${body}</p>`,
      demoLink: '',
      githubLink: '',
    };
  }

  const parts = [{ text: PROJECT_STYLE_PROMPT }];
  if (previousDraft) {
    parts.push({
      text: `هذه المسودة السابقة للمشروع. عدّلها بناءً على ملاحظة مصطفى الجديدة:\n${JSON.stringify(previousDraft)}`,
    });
  }
  if (text) {
    parts.push({ text: `نص مصطفى:\n${text}` });
  }
  if (voice) {
    parts.push({
      inline_data: {
        mime_type: voice.mimeType,
        data: voice.base64,
      },
    });
    parts.push({ text: 'فرّغ هذه الرسالة الصوتية وحوّلها إلى بيانات المشروع المطلوبة باللغة العربية بأسلوب مصطفى.' });
  }

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.4,
          responseMimeType: 'application/json',
        },
      }),
    },
    BOT_TIMEOUT_MS
  );

  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Gemini API failed: ${res.status} ${detail.slice(0, 200)}`);
  }

  const result = await res.json();
  const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return extractJsonFromGemini(rawText);
}

function formatDraftPreviewMessage(draft) {
  const plainStory = String(draft.fullDescription || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const lines = [
    `🌸 <b>معاينة المشروع من بسيط</b>`,
    ``,
    `<b>العنوان:</b> ${escapeTelegramHtml(draft.title)}`,
    `<b>الرابط (Slug):</b> <code>${escapeTelegramHtml(draft.slug)}</code>`,
    draft.technologies ? `<b>التقنيات:</b> ${escapeTelegramHtml(draft.technologies)}` : null,
    ``,
    `<b>وصف البطاقة:</b>\n${escapeTelegramHtml(draft.shortDescription)}`,
    ``,
    `<b>القصة / التفاصيل:</b>\n${escapeTelegramHtml(plainStory.slice(0, 800))}${plainStory.length > 800 ? '...' : ''}`,
    draft.mainImage ? `🖼️ <b>صورة الغلاف:</b> مرفقة` : null,
    draft.demoLink ? `\n<b>المعاينة:</b> ${escapeTelegramHtml(draft.demoLink)}` : null,
    draft.githubLink ? `<b>GitHub:</b> ${escapeTelegramHtml(draft.githubLink)}` : null,
    ``,
    `<i>لو حابب تعدّل أو تضيف صورة، اعمل Reply على الرسالة دي.</i>`,
  ];
  return lines.filter((l) => l !== null).join('\n');
}

async function sendProjectsPage(env, chatId, offset = 0, editMessageId = null) {
  const all = await firestoreListDocs(env, 'projects', 200);
  const published = all
    .filter((p) => !p.status || p.status === 'published')
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));

  if (published.length === 0) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '📂 لا توجد مشاريع منشورة حالياً.',
      reply_markup: BASEET_BOTTOM_KEYBOARD,
    });
    return;
  }

  const pageSize = 4;
  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, published.length - 1)));
  const slice = published.slice(safeOffset, safeOffset + pageSize);

  const lines = [
    `📂 <b>مشاريعك المنشورة (${published.length})</b> — صفحة ${Math.floor(safeOffset / pageSize) + 1}:`,
    ``,
    ...slice.map(
      (p, i) =>
        `${safeOffset + i + 1}. ${p.featured ? '⭐ ' : ''}<b>${escapeTelegramHtml(p.title)}</b>\n   <code>/${escapeTelegramHtml(p.slug || p.id)}</code>`
    ),
  ];

  const keyboard = slice.map((p) => [
    {
      text: p.featured ? `☆ إلغاء تمييز: ${String(p.title).slice(0, 14)}` : `⭐ تمييز: ${String(p.title).slice(0, 16)}`,
      callback_data: `toggle_featured:${p.id}`,
    },
    { text: '✏️ تعديل', callback_data: `edit_proj:${p.id}` },
    { text: '🙈 أرشفة', callback_data: `archive_proj:${p.id}` },
  ]);

  const navRow = [];
  if (safeOffset > 0) {
    navRow.push({ text: '⬅️ السابق', callback_data: `proj_page:${Math.max(0, safeOffset - pageSize)}` });
  }
  if (safeOffset + pageSize < published.length) {
    navRow.push({ text: 'التالي ➡️', callback_data: `proj_page:${safeOffset + pageSize}` });
  }
  if (navRow.length > 0) keyboard.push(navRow);

  const payload = {
    chat_id: chatId,
    parse_mode: 'HTML',
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  };

  if (editMessageId) {
    await callTelegramApi(env, 'editMessageText', { ...payload, message_id: editMessageId });
  } else {
    await callTelegramApi(env, 'sendMessage', payload);
  }
}

async function sendSiteStats(env, chatId) {
  const [projects, articles, services, messages, reviews, feedback] = await Promise.all([
    firestoreListDocs(env, 'projects', 200),
    firestoreListDocs(env, 'articles', 200),
    firestoreListDocs(env, 'services', 200),
    firestoreListDocs(env, 'messages', 200),
    firestoreListDocs(env, 'reviews', 200),
    firestoreListDocs(env, 'feedback', 200).catch(() => []),
  ]);

  const pubProjects = projects.filter((p) => !p.status || p.status === 'published');
  const pubArticles = articles.filter((a) => !a.status || a.status === 'published');
  const pubServices = services.filter((s) => !s.status || s.status === 'published');
  const unreadMessages = messages.filter((m) => m.read === false);
  const pendingReviews = reviews.filter((r) => r.visible === false);
  const openFeedback = feedback.filter((f) => f.status !== 'resolved');

  const text = [
    `📊 <b>إحصائيات موقع جذع</b>`,
    ``,
    `🌳 <b>المشاريع المنشورة:</b> ${pubProjects.length} (مميز: ${pubProjects.filter((p) => p.featured).length})`,
    `📜 <b>المقالات المنشورة:</b> ${pubArticles.length}`,
    `🌿 <b>الخدمات المنشورة:</b> ${pubServices.length}`,
    `📬 <b>رسائل غير مقروءة:</b> ${unreadMessages.length}`,
    `🐛 <b>شكاوى واقتراحات مفتوحة:</b> ${openFeedback.length}`,
    `💬 <b>آراء بانتظار الموافقة:</b> ${pendingReviews.length}`,
  ].join('\n');

  const inline_keyboard = [];
  if (pendingReviews.length > 0) {
    inline_keyboard.push([{ text: `💬 مراجعة الآراء المعلقة (${pendingReviews.length})`, callback_data: 'review_pending:0' }]);
  }
  if (openFeedback.length > 0) {
    inline_keyboard.push([{ text: `🐛 عرض الشكاوى والاقتراحات (${openFeedback.length})`, callback_data: 'list_fb:open' }]);
  }

  await callTelegramApi(env, 'sendMessage', {
    chat_id: chatId,
    parse_mode: 'HTML',
    text,
    ...(inline_keyboard.length > 0 ? { reply_markup: { inline_keyboard } } : {}),
  });
}

async function sendPendingReviews(env, chatId) {
  const reviews = await firestoreListDocs(env, 'reviews', 200);
  const pending = reviews.filter((r) => r.visible === false).slice(0, 5);
  if (pending.length === 0) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '✅ لا توجد آراء عملاء بانتظار المراجعة حالياً.',
    });
    return;
  }

  for (const r of pending) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: [
        `💬 <b>رأي عميل جديد</b>`,
        `<b>العميل:</b> ${escapeTelegramHtml(r.clientName || 'عميل')}`,
        r.serviceName ? `<b>الخدمة:</b> ${escapeTelegramHtml(r.serviceName)}` : null,
        ``,
        `«${escapeTelegramHtml(r.reviewText || '')}»`,
      ]
        .filter(Boolean)
        .join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ نشر الرأي', callback_data: `approve_review:${r.id}` },
            { text: '🗑️ حذف', callback_data: `delete_review:${r.id}` },
          ],
        ],
      },
    });
  }
}

async function formatServiceWithGemini(env, { text, voice, previousDraft } = {}) {
  if (!env?.GEMINI_API_KEY) {
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const title = lines[0]?.slice(0, 80) || 'خدمة جديدة';
    const body = lines.slice(1).join(' ') || title;
    return {
      title,
      slug: sanitizeBotSlug(title) || `service-${Date.now()}`,
      description: `<p>${body}</p>`,
    };
  }

  const parts = [{ text: SERVICE_STYLE_PROMPT }];
  if (previousDraft) {
    parts.push({ text: `هذه المسودة السابقة للخدمة:\n${JSON.stringify(previousDraft)}` });
  }
  if (text) parts.push({ text: `نص مصطفى:\n${text}` });
  if (voice) {
    parts.push({ inline_data: { mime_type: voice.mimeType, data: voice.base64 } });
    parts.push({ text: 'فرّغ الرسالة الصوتية وحوّلها إلى بيانات الخدمة المطلوبة باللغة العربية بأسلوب مصطفى.' });
  }

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.4, responseMimeType: 'application/json' },
      }),
    },
    BOT_TIMEOUT_MS
  );
  if (!res.ok) throw new Error(`Gemini API failed: ${res.status}`);
  const result = await res.json();
  const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleaned);
  return {
    title: String(parsed.title || '').trim(),
    slug: sanitizeBotSlug(parsed.slug || parsed.title),
    description: String(parsed.description || '').trim(),
  };
}

function formatServicePreviewMessage(draft) {
  const plain = String(draft.description || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return [
    `🌿 <b>معاينة الخدمة من بسيط</b>`,
    ``,
    `<b>العنوان:</b> ${escapeTelegramHtml(draft.title)}`,
    `<b>الرابط (Slug):</b> <code>${escapeTelegramHtml(draft.slug)}</code>`,
    ``,
    `<b>الوصف:</b>\n${escapeTelegramHtml(plain.slice(0, 800))}${plain.length > 800 ? '...' : ''}`,
    ``,
    `<i>لو حابب تعدّل أي حاجة، اعمل Reply على الرسالة دي.</i>`,
  ].join('\n');
}

async function sendArticlesPage(env, chatId, offset = 0, editMessageId = null) {
  const all = await firestoreListDocs(env, 'articles', 200);
  const published = all
    .filter((a) => !a.status || a.status === 'published')
    .sort((a, b) => String(b.publishDate || b.updatedAt || b.createdAt || '').localeCompare(String(a.publishDate || a.updatedAt || a.createdAt || '')));

  if (published.length === 0) {
    await callTelegramApi(env, 'sendMessage', { chat_id: chatId, text: '📜 لا توجد مقالات منشورة حالياً.' });
    return;
  }

  const pageSize = 4;
  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, published.length - 1)));
  const slice = published.slice(safeOffset, safeOffset + pageSize);
  const lines = [
    `📜 <b>المقالات المنشورة (${published.length})</b> — صفحة ${Math.floor(safeOffset / pageSize) + 1}:`,
    ``,
    ...slice.map((a, i) => `${safeOffset + i + 1}. <b>${escapeTelegramHtml(a.title)}</b>\n   <code>/${escapeTelegramHtml(a.slug || a.id)}</code>`),
  ];
  const keyboard = slice.map((a) => [
    { text: `✏️ تعديل: ${String(a.title).slice(0, 16)}`, callback_data: `edit_art:${a.id}` },
    { text: '🙈 أرشفة', callback_data: `archive_art:${a.id}` },
    { text: '🗑️ حذف', callback_data: `delete_art:${a.id}` },
  ]);
  const nav = [];
  if (safeOffset > 0) nav.push({ text: '⬅️ السابق', callback_data: `art_page:${Math.max(0, safeOffset - pageSize)}` });
  if (safeOffset + pageSize < published.length) nav.push({ text: 'التالي ➡️', callback_data: `art_page:${safeOffset + pageSize}` });
  if (nav.length > 0) keyboard.push(nav);

  const payload = { chat_id: chatId, parse_mode: 'HTML', text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
  if (editMessageId) await callTelegramApi(env, 'editMessageText', { ...payload, message_id: editMessageId });
  else await callTelegramApi(env, 'sendMessage', payload);
}

async function sendServicesPage(env, chatId, offset = 0, editMessageId = null) {
  const all = await firestoreListDocs(env, 'services', 200);
  const published = all
    .filter((s) => !s.status || s.status === 'published')
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));

  if (published.length === 0) {
    await callTelegramApi(env, 'sendMessage', { chat_id: chatId, text: '🌿 لا توجد خدمات منشورة حالياً.' });
    return;
  }

  const pageSize = 4;
  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, published.length - 1)));
  const slice = published.slice(safeOffset, safeOffset + pageSize);
  const lines = [
    `🌿 <b>الخدمات المنشورة (${published.length})</b> — صفحة ${Math.floor(safeOffset / pageSize) + 1}:`,
    ``,
    ...slice.map((s, i) => `${safeOffset + i + 1}. ${s.featured ? '⭐ ' : ''}<b>${escapeTelegramHtml(s.title)}</b>\n   <code>/${escapeTelegramHtml(s.slug || s.id)}</code>`),
  ];
  const keyboard = slice.map((s) => [
    {
      text: s.featured ? `☆ إلغاء تمييز: ${String(s.title).slice(0, 14)}` : `⭐ تمييز: ${String(s.title).slice(0, 16)}`,
      callback_data: `toggle_srv_featured:${s.id}`,
    },
    { text: '✏️ تعديل', callback_data: `edit_srv:${s.id}` },
    { text: '🙈 أرشفة', callback_data: `archive_srv:${s.id}` },
  ]);
  const nav = [];
  if (safeOffset > 0) nav.push({ text: '⬅️ السابق', callback_data: `srv_page:${Math.max(0, safeOffset - pageSize)}` });
  if (safeOffset + pageSize < published.length) nav.push({ text: 'التالي ➡️', callback_data: `srv_page:${safeOffset + pageSize}` });
  if (nav.length > 0) keyboard.push(nav);

  const payload = { chat_id: chatId, parse_mode: 'HTML', text: lines.join('\n'), reply_markup: { inline_keyboard: keyboard } };
  if (editMessageId) await callTelegramApi(env, 'editMessageText', { ...payload, message_id: editMessageId });
  else await callTelegramApi(env, 'sendMessage', payload);
}

async function sendMessagesPage(env, chatId, onlyUnread = true) {
  const all = await firestoreListDocs(env, 'messages', 200);
  const filtered = all
    .filter((m) => (onlyUnread ? m.read === false : true))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 5);

  if (filtered.length === 0) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: onlyUnread ? '📬 لا توجد رسائل غير مقروءة حالياً.' : '📬 صندوق الوارد فارغ.',
    });
    return;
  }

  for (const m of filtered) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: [
        `📬 <b>رسالة ${m.read === false ? 'جديدة' : 'مقروءة'}</b>`,
        `<b>من:</b> ${escapeTelegramHtml(m.name || 'زائر')} (${escapeTelegramHtml(m.email || '-')})`,
        ``,
        escapeTelegramHtml(String(m.message || '').slice(0, 800)),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            ...(m.read === false ? [{ text: '✅ تمييز كمقروء', callback_data: `read_msg:${m.id}` }] : []),
            { text: '🗑️ حذف', callback_data: `del_msg:${m.id}` },
          ],
        ],
      },
    });
  }
}

async function sendFeedbackPage(env, chatId, onlyOpen = true) {
  const all = await firestoreListDocs(env, 'feedback', 200);
  const filtered = all
    .filter((f) => (onlyOpen ? f.status !== 'resolved' : true))
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 5);

  if (filtered.length === 0) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: onlyOpen ? '🐛 لا توجد شكاوى أو اقتراحات مفتوحة حالياً.' : '🐛 سجل الشكاوى والاقتراحات فارغ.',
    });
    return;
  }

  for (const f of filtered) {
    const typeLabel =
      f.type === 'complaint' ? '🐛 شكوى / بلاغ' : f.type === 'suggestion' ? '💡 اقتراح' : '💬 ملاحظة';
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: [
        `${typeLabel} ${f.status === 'resolved' ? '(✅ تم الحل)' : ''}`,
        `<b>المشروع:</b> ${escapeTelegramHtml(f.projectName || 'عام')}`,
        `<b>المرسل:</b> ${escapeTelegramHtml(f.name || 'مستخدم')}${f.contact ? ` (${escapeTelegramHtml(f.contact)})` : ''}`,
        ``,
        escapeTelegramHtml(String(f.message || '').slice(0, 800)),
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            ...(f.status !== 'resolved' ? [{ text: '✅ تم الحل', callback_data: `resolve_fb:${f.id}` }] : []),
            { text: '🗑️ حذف', callback_data: `del_fb:${f.id}` },
          ],
        ],
      },
    });
  }
}

async function sendDonationsList(env, chatId) {
  const all = await firestoreListDocs(env, 'donations', 100);
  if (all.length === 0) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '💖 لا توجد وسائل دعم مضافة حالياً.',
      reply_markup: {
        inline_keyboard: [
          [{ text: '➕ إضافة وسيلة دعم', callback_data: 'new_don_prompt:0' }],
          [{ text: '💡 اقتراحات الزوار', callback_data: 'list_sugg:0' }],
        ],
      },
    });
    return;
  }

  const lines = [
    `💖 <b>وسائل الدعم (${all.length})</b>:`,
    ``,
    ...all.map((d, i) => `${i + 1}. ${d.active ? '✅' : '⏸️'} <b>${escapeTelegramHtml(d.title)}</b> — ${escapeTelegramHtml(d.url || '')}`),
  ];
  const keyboard = all.slice(0, 6).map((d) => [
    { text: d.active ? `⏸️ تعطيل: ${String(d.title).slice(0, 14)}` : `▶️ تفعيل: ${String(d.title).slice(0, 14)}`, callback_data: `toggle_don:${d.id}` },
    { text: '🗑️ حذف', callback_data: `del_don:${d.id}` },
  ]);
  keyboard.push([
    { text: '➕ إضافة وسيلة دعم', callback_data: 'new_don_prompt:0' },
    { text: '💡 اقتراحات الزوار', callback_data: 'list_sugg:0' },
  ]);

  await callTelegramApi(env, 'sendMessage', {
    chat_id: chatId,
    parse_mode: 'HTML',
    text: lines.join('\n'),
    reply_markup: { inline_keyboard: keyboard },
  });
}

async function sendDonationSuggestions(env, chatId) {
  const all = await firestoreListDocs(env, 'donation_suggestions', 50);
  if (all.length === 0) {
    await callTelegramApi(env, 'sendMessage', { chat_id: chatId, text: '💡 لا توجد اقتراحات دعم من الزوار حالياً.' });
    return;
  }
  for (const s of all.slice(0, 5)) {
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: `💡 <b>اقتراح دعم من ${escapeTelegramHtml(s.name || 'فاعل خير')}</b>\n\n${escapeTelegramHtml(s.message || '')}`,
      reply_markup: {
        inline_keyboard: [[{ text: '🗑️ حذف الاقتراح', callback_data: `del_sugg:${s.id}` }]],
      },
    });
  }
}

async function sendSettingsHub(env, chatId) {
  const general = await firestoreGetDoc(env, 'settings', 'general').catch(() => null);
  const bio = general?.aboutText || general?.bio || 'غير مضبوطة في settings/general';
  await callTelegramApi(env, 'sendMessage', {
    chat_id: chatId,
    parse_mode: 'HTML',
    text: [
      `⚙️ <b>الإعدادات وإعادة البناء</b>`,
      ``,
      `<b>النبذة الحالية:</b>\n${escapeTelegramHtml(String(bio).slice(0, 300))}${String(bio).length > 300 ? '...' : ''}`,
    ].join('\n'),
    reply_markup: {
      inline_keyboard: [
        [{ text: '🚀 إعادة بناء الموقع الآن', callback_data: 'trigger_rebuild:0' }],
        [{ text: '✏️ تعديل النبذة التعريفية', callback_data: 'edit_bio:0' }],
      ],
    },
  });
}

async function runGitHubRepoCheck(env, chatId, { manual = false } = {}) {
  const headers = {
    'User-Agent': 'Baseet-Jidhe-Portfolio-Bot',
    Accept: 'application/vnd.github+json',
  };
  if (env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }

  const ghRes = await fetchWithTimeout(
    `https://api.github.com/users/${GITHUB_USERNAME}/repos?sort=pushed&per_page=30`,
    { headers },
    BOT_TIMEOUT_MS
  );
  if (!ghRes.ok) {
    throw new Error(`GitHub API failed: ${ghRes.status}`);
  }
  const repos = await ghRes.json();

  const [projects, ignored] = await Promise.all([
    firestoreListDocs(env, 'projects', 200),
    firestoreListDocs(env, 'ignored_repos', 200).catch(() => []),
  ]);

  const knownGithubUrls = new Set(
    projects.map((p) => String(p.githubLink || '').toLowerCase().replace(/\/$/, '')).filter(Boolean)
  );
  const knownSlugs = new Set(projects.map((p) => String(p.slug || '').toLowerCase()).filter(Boolean));
  const ignoredNames = new Set(ignored.map((i) => String(i.name || '').toLowerCase()));

  const candidates = repos
    .filter((repo) => !repo.archived && !ignoredNames.has(repo.name.toLowerCase()))
    .filter((repo) => {
      const url = String(repo.html_url || '').toLowerCase().replace(/\/$/, '');
      const slug = sanitizeBotSlug(repo.name);
      return !knownGithubUrls.has(url) && !knownSlugs.has(slug);
    })
    .slice(0, 5);

  if (candidates.length === 0) {
    if (manual && chatId) {
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '🌸 كل مشاريعك الحديثة على GitHub متزامنة بالفعل! لا توجد مستودعات جديدة معلقة.',
      });
    }
    return { checked: repos.length, pending: 0 };
  }

  for (const repo of candidates) {
    const msg = [
      `🔔 <b>تذكير من بسيط: مستودع على GitHub غير مضاف للموقع</b>`,
      ``,
      `📦 <b>${escapeTelegramHtml(repo.name)}</b>${repo.language ? ` (${escapeTelegramHtml(repo.language)})` : ''}`,
      repo.description ? `📝 ${escapeTelegramHtml(repo.description)}` : null,
      `🔗 ${escapeTelegramHtml(repo.html_url)}`,
      repo.homepage ? `🌐 ${escapeTelegramHtml(repo.homepage)}` : null,
      ``,
      `تحب تضيفه؟ ابعتلي Voice أو سطرين عنه وهرتبه فوراً!`,
    ]
      .filter(Boolean)
      .join('\n');

    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: msg,
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✍️ أضفه الآن', callback_data: `prompt_repo:${repo.name.slice(0, 48)}` },
            { text: '🙈 تجاهل', callback_data: `ignore_repo:${repo.name.slice(0, 48)}` },
          ],
        ],
      },
    });
  }

  return { checked: repos.length, pending: candidates.length };
}

async function handleTelegramCallback(env, callbackQuery) {
  const data = String(callbackQuery.data || '');
  const chatId = callbackQuery.message?.chat?.id;
  const messageId = callbackQuery.message?.message_id;

  const [action, target] = data.split(':');
  if (!action || !target) {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    return;
  }

  if (action === 'publish' || action === 'publish_featured' || action === 'publish_article' || action === 'publish_service' || action === 'publish_service_featured') {
    const draft = await firestoreGetDoc(env, 'bot_drafts', target);
    if (!draft || !draft.draftJson) {
      await callTelegramApi(env, 'answerCallbackQuery', {
        callback_query_id: callbackQuery.id,
        text: 'المسودة غير موجودة أو منتهية.',
        show_alert: true,
      });
      return;
    }

    const parsed = JSON.parse(draft.draftJson);
    const isArticle = action === 'publish_article' || draft.draftType === 'article';
    const isService = action === 'publish_service' || action === 'publish_service_featured' || draft.draftType === 'service';
    let result;
    if (isArticle) {
      result = await upsertArticleInFirestore(env, parsed);
    } else if (isService) {
      parsed.featured = action === 'publish_service_featured';
      result = await upsertServiceInFirestore(env, parsed);
    } else {
      parsed.featured = action === 'publish_featured';
      result = await upsertProjectInFirestore(env, parsed);
    }

    await firestorePatchDoc(env, 'bot_drafts', target, { status: 'published' });
    const deploy = await triggerDeployHook(env);

    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: 'تم النشر بنجاح! 🎉',
    });

    const siteUrl = env.SITE_URL || 'https://mostafayasser.online';
    const pathSegment = isArticle ? 'article' : isService ? 'service' : 'project';
    const label = isArticle ? 'المقال' : isService ? 'الخدمة' : 'المشروع';
    await callTelegramApi(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      parse_mode: 'HTML',
      text: [
        `✅ <b>تم ${result.action === 'updated' ? 'تحديث' : 'نشر'} ${label} بنجاح!</b>`,
        ``,
        `<b>${escapeTelegramHtml(parsed.title)}</b>`,
        `🔗 ${siteUrl}/${pathSegment}/${result.slug}/`,
        deploy.triggered ? `🚀 تم إطلاق إعادة بناء الموقع تلقائياً.` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    });
    return;
  }

  if (action === 'cancel') {
    await firestorePatchDoc(env, 'bot_drafts', target, { status: 'cancelled' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: 'تم إلغاء المسودة.',
    });
    await callTelegramApi(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: '❌ تم إلغاء المسودة.',
    });
    return;
  }

  if (action === 'proj_page') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendProjectsPage(env, chatId, Number(target) || 0, messageId);
    return;
  }

  if (action === 'toggle_featured') {
    const proj = await firestoreGetDoc(env, 'projects', target);
    if (!proj) {
      await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: 'المشروع غير موجود.' });
      return;
    }
    await firestorePatchDoc(env, 'projects', target, { featured: !proj.featured });
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: !proj.featured ? '⭐ تم تمييز المشروع' : 'تم إلغاء التمييز',
    });
    await sendProjectsPage(env, chatId, 0, messageId);
    return;
  }

  if (action === 'archive_proj') {
    await firestorePatchDoc(env, 'projects', target, { status: 'archived', featured: false });
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: '🙈 تمت أرشفة المشروع',
    });
    await sendProjectsPage(env, chatId, 0, messageId);
    return;
  }

  if (action === 'edit_proj') {
    const proj = await firestoreGetDoc(env, 'projects', target);
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, {
      mode: `edit_project:${target}`,
      status: 'mode',
    });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: `✏️ أرسل الآن التعديل المطلوب (نص، Voice، أو صورة غلاف جديدة) لمشروع <b>${proj?.title || target}</b>.`,
    });
    return;
  }

  if (action === 'review_pending') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendPendingReviews(env, chatId);
    return;
  }

  if (action === 'approve_review') {
    await firestorePatchDoc(env, 'reviews', target, { visible: true });
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: '✅ تم نشر الرأي على الموقع!',
    });
    await callTelegramApi(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: '✅ تم نشر رأي العميل على الموقع.',
    });
    return;
  }

  if (action === 'delete_review') {
    await firestoreDeleteDoc(env, 'reviews', target);
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: '🗑️ تم حذف الرأي.',
    });
    await callTelegramApi(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: '🗑️ تم حذف الرأي.',
    });
    return;
  }

  if (action === 'new_proj_prompt') {
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'project', status: 'mode' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '🎙️ جاهز! ابعتلي نص أو Voice أو صورة مع وصف للمشروع الجديد (أو حوّل منشور من قناتك).',
    });
    return;
  }

  if (action === 'list_projs') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendProjectsPage(env, chatId, 0);
    return;
  }

  if (action === 'check_gh') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await runGitHubRepoCheck(env, chatId, { manual: true });
    return;
  }

  if (action === 'new_art_prompt') {
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'article', status: 'mode' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '📝 جاهز! ابعتلي فكرة المقال أو Voice أو صورة غلاف مع النص، وهجهزلك مسودة مقال بأسلوبك.',
    });
    return;
  }

  if (action === 'list_arts' || action === 'art_page') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendArticlesPage(env, chatId, action === 'art_page' ? Number(target) || 0 : 0, action === 'art_page' ? messageId : null);
    return;
  }

  if (action === 'edit_art') {
    const art = await firestoreGetDoc(env, 'articles', target);
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: `edit_article:${target}`, status: 'mode' });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: `✏️ أرسل الآن التعديل المطلوب (نص، Voice، أو صورة غلاف جديدة) لمقال <b>${escapeTelegramHtml(art?.title || target)}</b>.`,
    });
    return;
  }

  if (action === 'archive_art') {
    await firestorePatchDoc(env, 'articles', target, { status: 'archived' });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🙈 تمت أرشفة المقال' });
    await sendArticlesPage(env, chatId, 0, messageId);
    return;
  }

  if (action === 'delete_art') {
    await firestoreDeleteDoc(env, 'articles', target);
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🗑️ تم حذف المقال' });
    await sendArticlesPage(env, chatId, 0, messageId);
    return;
  }

  if (action === 'new_srv_prompt') {
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'service', status: 'mode' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '🌿 جاهز! ابعتلي اسم ووصف الخدمة أو رسالة Voice وهنسقها فوراً.',
    });
    return;
  }

  if (action === 'list_srvs' || action === 'srv_page') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendServicesPage(env, chatId, action === 'srv_page' ? Number(target) || 0 : 0, action === 'srv_page' ? messageId : null);
    return;
  }

  if (action === 'toggle_srv_featured') {
    const srv = await firestoreGetDoc(env, 'services', target);
    if (!srv) {
      await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: 'الخدمة غير موجودة.' });
      return;
    }
    await firestorePatchDoc(env, 'services', target, { featured: !srv.featured });
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: !srv.featured ? '⭐ تم تمييز الخدمة' : 'تم إلغاء التمييز',
    });
    await sendServicesPage(env, chatId, 0, messageId);
    return;
  }

  if (action === 'edit_srv') {
    const srv = await firestoreGetDoc(env, 'services', target);
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: `edit_service:${target}`, status: 'mode' });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: `✏️ أرسل الآن التعديل المطلوب (نص أو Voice) لخدمة <b>${escapeTelegramHtml(srv?.title || target)}</b>.`,
    });
    return;
  }

  if (action === 'archive_srv') {
    await firestorePatchDoc(env, 'services', target, { status: 'archived', featured: false });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🙈 تمت أرشفة الخدمة' });
    await sendServicesPage(env, chatId, 0, messageId);
    return;
  }

  if (action === 'list_msgs') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendMessagesPage(env, chatId, target === 'unread');
    return;
  }

  if (action === 'read_msg') {
    await firestorePatchDoc(env, 'messages', target, { read: true });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '✅ تم التمييز كمقروء' });
    await callTelegramApi(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: '✅ تم تمييز الرسالة كمقروءة.' });
    return;
  }

  if (action === 'del_msg') {
    await firestoreDeleteDoc(env, 'messages', target);
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🗑️ تم حذف الرسالة' });
    await callTelegramApi(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: '🗑️ تم حذف الرسالة.' });
    return;
  }

  if (action === 'list_fb') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendFeedbackPage(env, chatId, target === 'open');
    return;
  }

  if (action === 'resolve_fb') {
    await firestorePatchDoc(env, 'feedback', target, { status: 'resolved' });
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '✅ تم التحديد كمحلولة' });
    await callTelegramApi(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: '✅ تم تمييز الشكوى/الاقتراح كمحلولة.' });
    return;
  }

  if (action === 'del_fb') {
    await firestoreDeleteDoc(env, 'feedback', target);
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🗑️ تم الحذف' });
    await callTelegramApi(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: '🗑️ تم حذف الشكوى/الاقتراح.' });
    return;
  }

  if (action === 'toggle_don') {
    const don = await firestoreGetDoc(env, 'donations', target);
    if (!don) {
      await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: 'وسيلة الدعم غير موجودة.' });
      return;
    }
    await firestorePatchDoc(env, 'donations', target, { active: !don.active });
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: !don.active ? '▶️ تم تفعيل وسيلة الدعم' : '⏸️ تم تعطيل وسيلة الدعم',
    });
    await sendDonationsList(env, chatId);
    return;
  }

  if (action === 'del_don') {
    await firestoreDeleteDoc(env, 'donations', target);
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🗑️ تم الحذف' });
    await sendDonationsList(env, chatId);
    return;
  }

  if (action === 'new_don_prompt') {
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'new_donation', status: 'mode' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '💖 أرسل وسيلة الدعم الجديدة بهذا الشكل:\nالاسم | الرابط | وصف قصير (اختياري)\nمثال: PayPal | https://paypal.me/mostafa | دعم سريع',
    });
    return;
  }

  if (action === 'list_sugg') {
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await sendDonationSuggestions(env, chatId);
    return;
  }

  if (action === 'del_sugg') {
    await firestoreDeleteDoc(env, 'donation_suggestions', target);
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id, text: '🗑️ تم حذف الاقتراح' });
    await callTelegramApi(env, 'editMessageText', { chat_id: chatId, message_id: messageId, text: '🗑️ تم حذف الاقتراح.' });
    return;
  }

  if (action === 'trigger_rebuild') {
    const deploy = await triggerDeployHook(env);
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: deploy.triggered ? '🚀 تم إطلاق إعادة البناء!' : '⚠️ تعذر إطلاق إعادة البناء',
    });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: deploy.triggered
        ? '🚀 تم إطلاق إعادة بناء الموقع على Cloudflare Workers Builds! سيظهر التحديث خلال دقيقة تقريباً.'
        : '⚠️ تعذر إطلاق إعادة البناء. تأكد من ضبط CLOUDFLARE_DEPLOY_HOOK_URL.',
      reply_markup: BASEET_BOTTOM_KEYBOARD,
    });
    return;
  }

  if (action === 'edit_bio') {
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'edit_bio', status: 'mode' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: '✏️ أرسل الآن النص الجديد للنبذة التعريفية للموقع.',
    });
    return;
  }

  if (action === 'ignore_repo') {
    await firestoreCreateDoc(env, 'ignored_repos', { name: target });
    await callTelegramApi(env, 'answerCallbackQuery', {
      callback_query_id: callbackQuery.id,
      text: `تم تجاهل ${target}`,
    });
    await callTelegramApi(env, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: `🙈 تم تجاهل المستودع <b>${target}</b> ولن أذكّرك به مجدداً.`,
      parse_mode: 'HTML',
    });
    return;
  }

  if (action === 'prompt_repo') {
    await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: `add_repo:${target}`, status: 'mode' }).catch(() => {});
    await callTelegramApi(env, 'answerCallbackQuery', { callback_query_id: callbackQuery.id });
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: `🎙️ تمام! ابعتلي Voice أو سطرين تحكي فيهم عن مشروع <b>${escapeTelegramHtml(target)}</b> بأسلوبك، وأنا هضيف رابط GitHub بتاعه تلقائياً وأبعتلك المعاينة.`,
      parse_mode: 'HTML',
    });
  }
}

async function handleTelegramWebhook(request, env) {
  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  if (env.TELEGRAM_WEBHOOK_SECRET) {
    const headerSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (headerSecret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return jsonResponse(401, { error: 'Unauthorized' });
    }
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON' });
  }

  const adminChatId = String(env.TELEGRAM_ADMIN_CHAT_ID || '');
  const chatId = String(
    update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id ?? ''
  );

  // Ignore updates from any chat other than the owner
  if (!adminChatId || !chatId || chatId !== adminChatId) {
    return jsonResponse(200, { ok: true });
  }

  try {
    if (update.callback_query) {
      await handleTelegramCallback(env, update.callback_query);
      return jsonResponse(200, { ok: true });
    }

    const message = update.message;
    if (!message) return jsonResponse(200, { ok: true });

    const text = String(message.text || message.caption || '').trim();

    if (text === '/start' || text === '/help' || text === '/menu') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        parse_mode: 'HTML',
        text: [
          `🌸 أهلاً يا مصطفى! أنا <b>بسيط</b> — لوحة التحكم الكاملة لموقع <b>جذع</b> من تليجرام.`,
          ``,
          `استخدم القائمة أسفل حقل الإدخال لإدارة:`,
          `🌳 المشاريع • 📜 المقالات • 🌿 الخدمات`,
          `📬 الرسائل والآراء • 💖 طرق الدعم • ⚙️ الإعدادات والبناء`,
          ``,
          `أو ابعتلي مباشرةً نص / Voice / صورة / منشور من <b>@mostafaYasserDev</b> لإضافته كمشروع فوراً.`,
        ].join('\n'),
        reply_markup: BASEET_BOTTOM_KEYBOARD,
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '🌳 المشاريع') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '🌳 إدارة المشاريع — اختر ما تريد:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '➕ مشروع جديد', callback_data: 'new_proj_prompt:0' },
              { text: '📂 قائمة المشاريع', callback_data: 'list_projs:0' },
            ],
            [{ text: '🔍 فحص مستودعات GitHub', callback_data: 'check_gh:0' }],
          ],
        },
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '📜 المقالات' || text === '/articles') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '📜 إدارة المقالات — اختر ما تريد:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '➕ مقال جديد', callback_data: 'new_art_prompt:0' },
              { text: '📋 قائمة المقالات', callback_data: 'list_arts:0' },
            ],
          ],
        },
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '🌿 الخدمات' || text === '/services') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '🌿 إدارة الخدمات — اختر ما تريد:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '➕ خدمة جديدة', callback_data: 'new_srv_prompt:0' },
              { text: '📋 قائمة الخدمات', callback_data: 'list_srvs:0' },
            ],
          ],
        },
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '📬 الرسائل والآراء') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '📬 صندوق الوارد وآراء العملاء — اختر ما تريد:',
        reply_markup: {
          inline_keyboard: [
            [
              { text: '📩 رسائل غير مقروءة', callback_data: 'list_msgs:unread' },
              { text: '📬 كل الرسائل', callback_data: 'list_msgs:all' },
            ],
            [
              { text: '🐛 الشكاوى والاقتراحات', callback_data: 'list_fb:open' },
              { text: '💬 آراء بانتظار الموافقة', callback_data: 'review_pending:0' },
            ],
          ],
        },
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '💖 طرق الدعم') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await sendDonationsList(env, chatId);
      return jsonResponse(200, { ok: true });
    }

    if (text === '⚙️ الإعدادات والبناء') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await sendSettingsHub(env, chatId);
      return jsonResponse(200, { ok: true });
    }

    if (text === '➕ مشروع جديد') {
      await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'project', status: 'mode' }).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '🎙️ جاهز! ابعتلي نص أو Voice أو صورة مع وصف للمشروع الجديد (أو حوّل منشور من قناتك).',
        reply_markup: BASEET_BOTTOM_KEYBOARD,
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '📰 مقال جديد') {
      await firestoreSetDoc(env, 'bot_drafts', `mode_${chatId}`, { mode: 'article', status: 'mode' }).catch(() => {});
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: '📝 جاهز! ابعتلي فكرة المقال أو Voice أو صورة غلاف مع النص، وهجهزلك مسودة مقال بأسلوبك.',
        reply_markup: BASEET_BOTTOM_KEYBOARD,
      });
      return jsonResponse(200, { ok: true });
    }

    if (text === '/check_github' || text === '🔍 فحص GitHub') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await runGitHubRepoCheck(env, chatId, { manual: true });
      return jsonResponse(200, { ok: true });
    }

    if (text === '/projects' || text === '📂 مشاريعي') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await sendProjectsPage(env, chatId, 0);
      return jsonResponse(200, { ok: true });
    }

    if (text === '/stats' || text === '📊 إحصائيات الموقع' || text === '📊 الإحصائيات') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      await sendSiteStats(env, chatId);
      return jsonResponse(200, { ok: true });
    }

    if (text === '/rebuild' || text === '🚀 إعادة بناء الموقع') {
      await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      const deploy = await triggerDeployHook(env);
      await callTelegramApi(env, 'sendMessage', {
        chat_id: chatId,
        text: deploy.triggered
          ? '🚀 تم إطلاق إعادة بناء الموقع على Cloudflare Workers Builds! سيظهر التحديث خلال دقيقة تقريباً.'
          : '⚠️ تعذر إطلاق إعادة البناء. تأكد من ضبط CLOUDFLARE_DEPLOY_HOOK_URL.',
        reply_markup: BASEET_BOTTOM_KEYBOARD,
      });
      return jsonResponse(200, { ok: true });
    }

    let previousDraft = null;
    let draftType = 'project';
    if (message.reply_to_message?.message_id) {
      const drafts = await firestoreListDocs(env, 'bot_drafts', 50).catch(() => []);
      const found = drafts.find(
        (d) => Number(d.previewMessageId) === Number(message.reply_to_message.message_id) && d.status === 'pending'
      );
      if (found?.draftJson) {
        previousDraft = JSON.parse(found.draftJson);
        draftType = found.draftType || 'project';
      }
    }

    if (!previousDraft) {
      const modeDoc = await firestoreGetDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => null);
      const activeMode = String(modeDoc?.mode || '');
      if (activeMode === 'new_donation' && text) {
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
        const [dTitle = '', dUrl = '', dDesc = ''] = text.split('|').map((s) => s.trim());
        if (!dTitle || !dUrl) {
          await callTelegramApi(env, 'sendMessage', {
            chat_id: chatId,
            text: '⚠️ يرجى إرسالها بالصيغة: الاسم | الرابط | وصف اختياري',
          });
          return jsonResponse(200, { ok: true });
        }
        await firestoreCreateDoc(env, 'donations', { title: dTitle, url: dUrl, description: dDesc, icon: '💖', active: true });
        await callTelegramApi(env, 'sendMessage', { chat_id: chatId, text: `✅ تمت إضافة وسيلة الدعم "${dTitle}" وتفعيلها.` });
        return jsonResponse(200, { ok: true });
      }
      if (activeMode === 'edit_bio' && text) {
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
        const existingGeneral = await firestoreGetDoc(env, 'settings', 'general').catch(() => null);
        if (existingGeneral) {
          await firestorePatchDoc(env, 'settings', 'general', { aboutText: text });
        } else {
          await firestoreSetDoc(env, 'settings', 'general', { aboutText: text });
        }
        await callTelegramApi(env, 'sendMessage', {
          chat_id: chatId,
          text: '✅ تم تحديث النبذة التعريفية في الإعدادات.',
          reply_markup: BASEET_BOTTOM_KEYBOARD,
        });
        return jsonResponse(200, { ok: true });
      }
      if (activeMode === 'article') {
        draftType = 'article';
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      } else if (activeMode === 'service') {
        draftType = 'service';
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      } else if (activeMode.startsWith('add_repo:')) {
        const repoName = activeMode.split(':')[1];
        previousDraft = {
          slug: sanitizeBotSlug(repoName),
          githubLink: `https://github.com/${GITHUB_USERNAME}/${repoName}`,
        };
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      } else if (activeMode.startsWith('edit_project:')) {
        const projId = activeMode.split(':')[1];
        const existingProj = await firestoreGetDoc(env, 'projects', projId).catch(() => null);
        if (existingProj) previousDraft = existingProj;
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      } else if (activeMode.startsWith('edit_article:')) {
        draftType = 'article';
        const artId = activeMode.split(':')[1];
        const existingArt = await firestoreGetDoc(env, 'articles', artId).catch(() => null);
        if (existingArt) previousDraft = existingArt;
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      } else if (activeMode.startsWith('edit_service:')) {
        draftType = 'service';
        const srvId = activeMode.split(':')[1];
        const existingSrv = await firestoreGetDoc(env, 'services', srvId).catch(() => null);
        if (existingSrv) previousDraft = existingSrv;
        await firestoreDeleteDoc(env, 'bot_drafts', `mode_${chatId}`).catch(() => {});
      }
    }

    const [voice, photoDataUri] = await Promise.all([
      message.voice?.file_id ? downloadTelegramVoice(env, message.voice.file_id) : null,
      message.photo ? downloadTelegramPhoto(env, message.photo) : null,
    ]);

    if (!text && !voice && !photoDataUri) {
      return jsonResponse(200, { ok: true });
    }

    let draft;
    if (draftType === 'article') {
      if (photoDataUri && !text && !voice && previousDraft) {
        draft = { ...previousDraft, coverImage: photoDataUri };
      } else {
        draft = await formatArticleWithGemini(env, { text, voice, previousDraft });
        if (previousDraft?.id) draft.id = previousDraft.id;
        if (photoDataUri) draft.coverImage = photoDataUri;
        else if (previousDraft?.coverImage) draft.coverImage = previousDraft.coverImage;
      }
    } else if (draftType === 'service') {
      draft = await formatServiceWithGemini(env, { text, voice, previousDraft });
      if (previousDraft?.id) draft.id = previousDraft.id;
    } else {
      if (photoDataUri && !text && !voice && previousDraft) {
        draft = { ...previousDraft, mainImage: photoDataUri };
      } else {
        draft = await formatProjectWithGemini(env, { text, voice, previousDraft });
        if (previousDraft?.id) draft.id = previousDraft.id;
        if (photoDataUri) draft.mainImage = photoDataUri;
        else if (previousDraft?.mainImage) draft.mainImage = previousDraft.mainImage;
      }
    }

    const draftId = await firestoreCreateDoc(env, 'bot_drafts', {
      status: 'pending',
      draftType,
      chatId,
      draftJson: JSON.stringify(draft),
      previewMessageId: 0,
    });

    const previewText =
      draftType === 'article'
        ? formatArticlePreviewMessage(draft)
        : draftType === 'service'
          ? formatServicePreviewMessage(draft)
          : formatDraftPreviewMessage(draft);
    const inline_keyboard =
      draftType === 'article'
        ? [
            [{ text: '✅ نشر المقال الآن', callback_data: `publish_article:${draftId}` }],
            [{ text: '❌ إلغاء', callback_data: `cancel:${draftId}` }],
          ]
        : draftType === 'service'
          ? [
              [
                { text: '✅ نشر الخدمة', callback_data: `publish_service:${draftId}` },
                { text: '⭐ نشر كمميزة', callback_data: `publish_service_featured:${draftId}` },
              ],
              [{ text: '❌ إلغاء', callback_data: `cancel:${draftId}` }],
            ]
          : [
              [
                { text: '✅ نشر الآن', callback_data: `publish:${draftId}` },
                { text: '⭐ نشر كمميز', callback_data: `publish_featured:${draftId}` },
              ],
              [{ text: '❌ إلغاء', callback_data: `cancel:${draftId}` }],
            ];

    const sent = await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      parse_mode: 'HTML',
      text: previewText,
      reply_markup: { inline_keyboard },
    });

    if (sent?.message_id) {
      await firestorePatchDoc(env, 'bot_drafts', draftId, {
        previewMessageId: sent.message_id,
      }).catch(() => {});
    }

    return jsonResponse(200, { ok: true });
  } catch (err) {
    console.error('Telegram webhook error:', err);
    if (update?.callback_query?.id) {
      await callTelegramApi(env, 'answerCallbackQuery', {
        callback_query_id: update.callback_query.id,
        text: 'حدث خطأ أثناء التنفيذ',
      }).catch(() => {});
    }
    await callTelegramApi(env, 'sendMessage', {
      chat_id: chatId,
      text: `⚠️ حصل خطأ أثناء المعالجة: ${err.message || 'خطأ غير متوقع'}`,
    }).catch(() => {});
    return jsonResponse(200, { ok: true });
  }
}

async function handleBotProjectsApi(request, env) {
  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }

  if (!env.BOT_API_SECRET) {
    return jsonResponse(503, { error: 'Bot API is not configured.' });
  }

  const authHeader = request.headers.get('Authorization') || '';
  if (authHeader !== `Bearer ${env.BOT_API_SECRET}`) {
    return jsonResponse(401, { error: 'Unauthorized' });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: 'Invalid JSON body' });
  }

  if (!body || typeof body !== 'object') {
    return jsonResponse(400, { error: 'Invalid payload' });
  }

  try {
    let projectData = body;
    if (body.rawText && !body.title) {
      projectData = await formatProjectWithGemini(env, { text: String(body.rawText) });
      if (typeof body.featured === 'boolean') projectData.featured = body.featured;
    }

    if (!projectData.title) {
      return jsonResponse(400, { error: 'Project title is required.' });
    }

    const result = await upsertProjectInFirestore(env, projectData);
    const deploy = body.skipDeploy ? { triggered: false } : await triggerDeployHook(env);

    return jsonResponse(200, {
      ok: true,
      ...result,
      deployTriggered: deploy.triggered,
    });
  } catch (err) {
    console.error('Bot projects API error:', err);
    return jsonResponse(500, { error: err.message || 'Failed to save project' });
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Baseet Telegram webhook and unified bot projects API
    if (url.pathname === '/api/telegram-webhook') {
      return withSecurityHeaders(await handleTelegramWebhook(request, env, ctx));
    }
    if (url.pathname === '/api/bot/projects') {
      return withSecurityHeaders(await handleBotProjectsApi(request, env, ctx));
    }

    // Public form API (Turnstile + Firestore service account).
    // Must run before the trailing-slash redirect so POSTs are not 308'd.
    if (url.pathname.startsWith('/api/forms')) {
      return withSecurityHeaders(await handleFormRequest(request, env, ctx));
    }

    // Auto-redirect missing trailing slash for directory routes
    if (!url.pathname.includes('.') && !url.pathname.endsWith('/')) {
      return Response.redirect(`${url.origin}${url.pathname}/${url.search}`, 308);
    }

    // Dynamic image conversion route
    if (url.pathname.startsWith('/img/')) {
      // First check if the static asset exists in env.ASSETS
      if (env.ASSETS) {
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status === 200) {
          return withSecurityHeaders(assetRes);
        }
      }
      const imgRes = await handleImageRequest(request);
      return withSecurityHeaders(imgRes);
    }

    // Default static assets handler.
    // Missing /article/*, /project/*, /service/* now return the real 404 instead of
    // being rewritten from an unrelated pre-rendered template (wrong title/canonical).
    if (env.ASSETS) {
      const res = await env.ASSETS.fetch(request);
      if (res.status === 200) {
        return withSecurityHeaders(res);
      }

      // If an HTML page route was not found, serve the custom branded 404 page
      if (res.status === 404 && !url.pathname.includes('.')) {
        return serveNotFound(env, request);
      }

      return withSecurityHeaders(res);
    }

    return serveNotFound(env, request);
  },

  async scheduled(event, env, ctx) {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_CHAT_ID) {
      return;
    }
    ctx.waitUntil(
      runGitHubRepoCheck(env, String(env.TELEGRAM_ADMIN_CHAT_ID), { manual: false }).catch((err) => {
        console.error('Scheduled GitHub check failed:', err);
      })
    );
  },
};
