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
  const normalized = String(pem || '').replace(/\\n/g, '\n');
  const body = normalized
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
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

  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: env.FIREBASE_CLIENT_EMAIL,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  );
  const unsigned = `${header}.${payload}`;

  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(env.FIREBASE_PRIVATE_KEY),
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

const VALIDATORS = {
  messages: validateMessage,
  reviews: validateReview,
  'donation-suggestions': validateDonationSuggestion,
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

async function handleFormRequest(request, env) {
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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Public form API (Turnstile + Firestore service account).
    // Must run before the trailing-slash redirect so POSTs are not 308'd.
    if (url.pathname.startsWith('/api/forms')) {
      return withSecurityHeaders(await handleFormRequest(request, env));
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
};
