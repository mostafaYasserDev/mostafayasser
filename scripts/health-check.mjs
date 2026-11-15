#!/usr/bin/env node
/**
 * Post-deploy smoke test. Verifies that the important public routes respond,
 * that SEO files are valid, and that security headers are present.
 *
 * Usage: node scripts/health-check.mjs [baseUrl]
 */
const baseUrl = (process.argv[2] || 'https://mostafayasser.online').replace(/\/+$/, '');

const routes = [
  { path: '/', type: 'text/html' },
  { path: '/articles/', type: 'text/html' },
  { path: '/projects/', type: 'text/html' },
  { path: '/services/', type: 'text/html' },
  { path: '/contact/', type: 'text/html' },
  { path: '/donation/', type: 'text/html' },
  { path: '/sitemap.xml', type: 'xml' },
  { path: '/robots.txt', type: 'text/plain' },
];

let failures = 0;

function ok(label, detail = '') {
  console.log(`✅ ${label}${detail ? ` — ${detail}` : ''}`);
}

function fail(label, detail = '') {
  failures += 1;
  console.error(`❌ ${label}${detail ? ` — ${detail}` : ''}`);
}

async function checkRoute({ path, type }) {
  const url = `${baseUrl}${path}`;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'mostafayasser-health-check/1.0' },
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      fail(path, `HTTP ${res.status}`);
      return;
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes(type.split(';')[0])) {
      fail(path, `unexpected content-type: ${contentType}`);
      return;
    }

    const body = await res.text();
    if (type === 'xml' && !body.includes('<urlset')) {
      fail(path, 'missing <urlset>');
      return;
    }
    if (type === 'text/plain' && !body.toLowerCase().includes('sitemap')) {
      fail(path, 'robots.txt does not reference the sitemap');
      return;
    }
    if (type === 'text/html' && !/<title>[^<]+<\/title>/i.test(body)) {
      fail(path, 'missing <title>');
      return;
    }

    if (type === 'text/html') {
      const hsts = res.headers.get('strict-transport-security');
      const csp = res.headers.get('content-security-policy-report-only');
      if (!hsts) fail(path, 'missing HSTS header');
      else if (!csp) fail(path, 'missing CSP report-only header');
      else ok(path, `${body.length} bytes, HSTS + CSP present`);
      return;
    }

    ok(path, `${body.length} bytes`);
  } catch (err) {
    fail(path, err.message || String(err));
  }
}

async function check404() {
  const url = `${baseUrl}/this-route-should-not-exist-${Date.now()}/`;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404) ok('custom 404', 'HTTP 404');
    else fail('custom 404', `expected 404, got ${res.status}`);
  } catch (err) {
    fail('custom 404', err.message || String(err));
  }
}

async function main() {
  console.log(`Health check for ${baseUrl}\n`);
  await Promise.all(routes.map(checkRoute));
  await check404();

  console.log('');
  if (failures > 0) {
    console.error(`${failures} check(s) failed.`);
    process.exit(1);
  }
  console.log('All health checks passed.');
}

main();
