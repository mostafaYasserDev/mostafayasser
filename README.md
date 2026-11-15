# mostafayasser.online

موقع شخصي/بورتفوليو مبني بـ Next.js (Static Export) ويُستضاف على Cloudflare
Workers مع أصول ثابتة. قاعدة البيانات هي Firestore (Firebase Spark)، والصور
تُخزَّن كنصوص Base64 داخل مستندات Firestore وتُستخرج عند البناء إلى
`public/img` — بلا Firebase Storage وبلا R2 وبلا أي خطة مدفوعة.

## التشغيل المحلي

```bash
npm install
npm run dev        # http://localhost:3000
npm run build      # بناء ثابت في out/
npm run lint
npx tsc --noEmit
```

## المتغيرات والأسرار

انسخ `.env.example` إلى `.env.local` للعمل المحلي. القيم الحقيقية لا تُرفع إلى Git.

| المتغير | أين يُستخدم | ملاحظات |
| --- | --- | --- |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | بناء Next.js | مفتاح عام من Cloudflare Turnstile |
| `TURNSTILE_SECRET_KEY` | Worker | سر عبر `wrangler secret put` |
| `FIREBASE_CLIENT_EMAIL` | Worker | من Service Account |
| `FIREBASE_PRIVATE_KEY` | Worker | من Service Account (مع `\n`) |
| `FIREBASE_PROJECT_ID` | Worker | `jidhe-trunk` (مضبوط في `wrangler.jsonc`) |
| `SITE_URL` | Worker | أصل الموقع لرفض الطلبات خارج الموقع |
| `GOOGLE_APPLICATION_CREDENTIALS` | سكربتات محلية | مسار ملف Service Account |

### إعداد أسرار Worker

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
npx wrangler secret put FIREBASE_CLIENT_EMAIL
npx wrangler secret put FIREBASE_PRIVATE_KEY
npx wrangler deploy
```

> يجب بناء الموقع بمفتاح Turnstile موجود:
> `NEXT_PUBLIC_TURNSTILE_SITE_KEY=... npm run build` ثم نشر `out/`.
> إن لم يوجد المفتاح يظهر تنبيه «النماذج قيد التجهيز» بدل نموذج معطّل.

## نظام المسودات والنشر

- كل مستند في `articles` / `projects` / `services` يحمل `status`:
  `draft` أو `published` أو `archived`.
- الزوار لا يقرؤون إلا `published`، والقواعد تفرض ذلك على مستوى Firestore.
- كتابات الأدمن تستخدم `serverTimestamp()` للحقول `createdAt` / `updatedAt`.
- الطلبات العامة (`messages`, `reviews`, `donation_suggestions`) لا تُكتب من
  المتصفح؛ تمر عبر Worker `/api/forms/*` بعد التحقق من Turnstile.

### ترتيب النشر الآمن (مهم)

القواعد الجديدة ترفض المستندات القديمة التي لا تحمل `status`. لذلك:

1. انشر الموقع الحالي مع لوحة **صيانة المحتوى** `/admin/maintenance`.
2. ادخل بحساب الأدمن واضغط **ترحيل الكل**. هذا يضيف `status: "published"` و
   `slug` الناقص لكل المستندات القديمة.
3. فعّل Worker secrets وانشر Worker (حتى تعمل النماذج الجديدة).
4. انشر القواعد:
   ```bash
   firebase deploy --only firestore:rules,storage
   ```
5. امنح الـ custom claim ثم أزل fallback البريد لاحقاً:
   ```bash
   npm run claims:grant -- moustafa0yasser123@gmail.com
   # بعد التأكد من عمل الدخول:
   npm run claims:remove -- old-admin@example.com
   ```

> ملاحظة: `fetchPublishedDocs` يحتوي fallback انتقالياً يقرأ المستندات بلا
> `status` أثناء الترحيل، لكنه لا يعيد المسودات أبداً. لا تعتمد عليه دائماً:
> نفّذ الترحيل ثم انشر القواعد.

## صلاحيات الأدمن (Custom Claims)

القواعد تقبل `admin == true` في الـ token، مع بقاء بريد المالك كـ fallback
انتقالي. بعد منح الـ claim:

1. سجّل الخروج والدخول مرة أخرى (أو حدّث الـ ID token).
2. تأكد من فتح `/admin/dashboard`.
3. احذف شرط البريد من `isAdmin()` في `firestore.rules` عند الجاهزية.

## اختبارات

```bash
npm run test:worker   # 10 حالات لواجهة النماذج في Worker (بلا خدمة خارجية)
npm run test:rules    # 18 حالة لقواعد Firestore عبر المحاكي
npm test              # الاثنان معاً
npm run health -- https://mostafayasser.online   # فحص ما بعد النشر
```

## CI والنشر

- `.github/workflows/ci.yml`: تثبيت، `tsc`، lint، اختبارات القواعد، بناء ثابت، ورفع `out/`.
- `.github/workflows/deploy.yml`: تشغيل يدوي (workflow_dispatch) يبني الموقع ثم
  ينشره عبر `wrangler deploy` ثم يشغّل فحص الصحة.
- أسرار GitHub المطلوبة للنشر: `CLOUDFLARE_API_TOKEN` و`CLOUDFLARE_ACCOUNT_ID`.
- المتغير `NEXT_PUBLIC_TURNSTILE_SITE_KEY` يُضبط في Settings → Variables.

## اختبارات قواعد Firestore

```bash
npm run test:rules
```

يشغّل محاكي Firestore (يتطلب Java) ثم ينفّذ `tests/rules/*.test.mjs` عبر
`node --test`. التغطية الحالية: 18 حالة تشمل المسودات، الـ claims،
`serverTimestamp`، النماذج العامة المغلقة، الإعدادات، والوسائط.

## صور المحتوى

- الصور تُضغط في المتصفح إلى WebP وتُحفظ Base64 داخل حقول المستند
  (`coverImage` / `mainImage` / `thumbnail`).
- أثناء `prebuild` يستخرج `scripts/generate-static-images.mjs` الصور إلى
  `public/img/` لتصبح أصولاً ثابتة قابلة للتخزين المؤقت.
- مسار `/img/...` في Worker يبقى fallback للصور غير المستخرجة، ولا يخدم صور
  المسودات.

## الأمان

- HTML المقالات يمر عبر `HtmlContentRenderer` (DOMPurify + sandbox للـ iframe).
- CSP بوضع **Report-Only** في Worker حالياً؛ راقب التقارير ثم حوّلها إلى فرض
  كامل بعد التخلص من الحاجة إلى `unsafe-inline`.
- HSTS، `nosniff`، `X-Frame-Options`، و`Referrer-Policy` مفعّلة.
- CORS المفتوح أُزيل من مسار الصور.

## بنية مختصرة

```
src/app/            صفحات Next.js (App Router) + لوحة الإدارة
src/components/     مكوّنات الواجهة، ومنها TurnstileWidget
src/lib/            Firebase، المحتوى، الأدوات، الكاش
src/worker.js       Worker: صور، نماذج API، 404، رؤوس أمان
scripts/            استخراج الصور + منح claims
tests/rules/        اختبارات قواعد Firestore
```
