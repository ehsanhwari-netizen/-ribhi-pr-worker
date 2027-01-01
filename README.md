# RIBHI PR WORKER

مستودع لتشغيل وربط بوت ربحي مع PR.SOCIAL لأتمتة مهام إنستغرام.

```js
const API_BASE = "https://api.pr.social/api/v1";

async function checkServices() {
  const token = process.env.PR_SOCIAL_API_TOKEN;

  if (!token) {
    throw new Error("مفتاح API غير موجود");
  }

  const url = new URL(`${API_BASE}/services`);
  url.searchParams.set("api_token", token);

  const response = await fetch(url);
  const data = await response.json();

  if (data.error) {
    throw new Error(data.error);
  }

  console.log("تم الاتصال بنجاح");
  console.log("الخدمات المتاحة:", data.services);
}

checkServices().catch(console.error);
```

---

## نظرة عامة

- `worker.js` وسير `PR Social Connection Check` (`check.yml`) وسير `Build RIBHI PR WORKER APK` (`build-android.yml`) بقيت كما هي دون تغيير.
- أُضيف **خادم وسيط آمن** (`server/`) يحتفظ بمفتاح PR.SOCIAL على الخادم فقط (متغير البيئة `PR_SOCIAL_API_TOKEN`) ولا يرجعه أبداً في أي استجابة أو سجل.
- أُضيف **لوحة ويب عربية** (`public/`) و**تطبيق Android عربي باسم RIBHI** (`android/`) يتصلان بالخادم الوسيط فقط عبر مفتاح وصول خاص (`RIBHI_ACCESS_KEY`).
- كل التفاعل مع PR.SOCIAL يتم حصراً عبر عمليات Public Worker API v1 الرسمية: `health`, `services`, `accounts`, `accounts/add`, `accounts/unlink`, `getOrders`, `getOrder`, `report`, `check`, `ignore`, `cancel`. لا يوجد أي بوت أو سكربت يتفاعل مباشرة مع موقع PR.SOCIAL أو إنستغرام.
- الخدمات المستخدمة مجانية بالكامل (AppJet Hosting المجاني + GitHub Actions + Node.js مفتوح المصدر)، ولا تحتاج أي بطاقة بنكية.

## متغيرات البيئة

أضفها من **Settings → Environment variables** في AppJet (أو من إعدادات الاستضافة التي تستخدمها):

| المتغير | إلزامي | الشرح |
| --- | --- | --- |
| `PR_SOCIAL_API_TOKEN` | نعم | مفتاح PR.SOCIAL Worker API — يبقى على الخادم فقط |
| `RIBHI_ACCESS_KEY` | نعم | مفتاح وصول خاص من اختيارك (12+ حرفاً) يستخدمه تطبيق RIBHI ولوحة الويب |
| `RIBHI_POLL_INTERVAL_MS` | لا | فترة الجلب التلقائي بالمللي ثانية (افتراضي 60000) |
| `RIBHI_DEFAULT_SERVICE_IDS` | لا | معرفات خدمات مصرح بها افتراضياً مثل `2,5` |
| `RIBHI_ORDER_BATCH_SIZE` | لا | عدد المهام المطلوبة لكل خدمة في `getOrders` (افتراضي 200، والحد الأقصى 200 وفق واجهة PR.SOCIAL) |
| `RIBHI_UPSTREAM_TIMEOUT_MS` | لا | مهلة الاتصال بـ PR.SOCIAL (افتراضي 20000) |
| `PORT` / `HOST` | لا | يوفرهما تشغيل الاستضافة عادةً |

> لا تضع أي مفتاح داخل كود التطبيق أو داخل المستودع. التطبيق يسأل المستخدم عن رابط الخادم ومفتاح وصول RIBHI فقط، ويحفظها محلياً على الجهاز.

## تشغيل الخادم محلياً

```bash
PR_SOCIAL_API_TOKEN=... RIBHI_ACCESS_KEY=... PORT=8080 npm start
```

- لوحة الويب: `http://localhost:8080/`
- فحص الصحة: `GET /api/health` (عام، بدون مفاتيح)

## واجهة الخادم الوسيط

كل مسارات `/api/*` (ما عدا `/api/health`) تتطلب ترويسة `x-ribhi-key` أو `Authorization: Bearer <ACCESS_KEY>`.

| الطريقة | المسار | الوظيفة | عملية PR.SOCIAL الرسمية |
| --- | --- | --- | --- |
| GET | `/api/status` | حالة الاتصال والخدمات والحسابات والمهام والإحصائيات | `health`, `services`, `accounts` |
| POST | `/api/refresh` | تحديث فوري لكل البيانات | `health`, `services`, `accounts` |
| GET | `/api/services` | الخدمات المتاحة رسمياً (تُستخدم كقائمة الخدمات المصرح بها) | `services` |
| GET | `/api/accounts` | الحسابات المرتبطة | `accounts` |
| POST | `/api/accounts/add` | ربط حسابات (`platform`, `usernames[]`) | `accounts/add` |
| POST | `/api/worker/start` | تشغيل جلب المهام لخدمات مسموحة (`service_ids[]`) — يُرفض أي معرف غير موجود في `services` | — |
| POST | `/api/worker/stop` | إيقاف الجلب بأمان | — |
| POST | `/api/worker/poll` | دورة جلب مباشرة | `getOrders` |
| POST | `/api/worker/reset` | تصفير حالة الجلب (لا يلمس المهام المفتوحة) | — |
| GET | `/api/tasks` | قائمة المهام النشطة والمنتهية | — |
| POST | `/api/tasks/{orderId}/{account}/report` | تأكيد الإنجاز | `report` |
| POST | `/api/tasks/{orderId}/{account}/check` | متابعة حالة المهمة | `check` |
| POST | `/api/tasks/{orderId}/{account}/ignore` | تجاهل المهمة | `ignore` |
| GET | `/api/events` | سجل الأحداث |

خصائص الأمان:
- المفتاح لا يظهر في أي رسالة خطأ أو حدث؛ الأخطاء تُعاد كرموز فقط (`order_not_taken`, `completion_not_registered`, `api_token_invalid`, ...).
- أي `service_id` غير موجود في قائمة `services` الرسمية يُرفض بـ `unauthorized_service` قبل إرسال أي طلب لـ PR.SOCIAL.
- مطابقة الأسرار تتم بمقارنة زمنية ثابتة، والاستجابة تحتوي ترويسات `nosniff` و`no-store`.

## تطبيق Android (RIBHI)

المصدر في `android/` (Java 17، AGP 8.7.3، Gradle 8.9، `compileSdk 35`، `minSdk 26`):

- واجهة عربية RTL داكنة باسم **RIBHI** تعرض: حالة الاتصال بـ PR.SOCIAL، سجل الأحداث، الخدمات المصرح بها مع مكافآتها، أدوات التشغيل/الإيقاف/الجلب، الإحصائيات والأرباح، المهام النشطة مع مؤقت متبقٍ وأزرار «تأكيد الإنجاز / فحص الحالة / تجاهل»، آخر المهام، الحسابات (ملخص + قائمة + إضافة حسابات).
- لا يتصل التطبيق بـ PR.SOCIAL مباشرة أبداً؛ يتصل بخادم RIBHI فقط عبر HTTPS مع ترويسة `x-ribhi-key`.
- لا يُسجّل أي مفتاح في السجلات، و`allowBackup=false`.

### بناء APK عبر GitHub Actions (مجاناً)

1. من تبويب **Actions** في GitHub شغّل سير **Build RIBHI Android APK (android/)** (يعمل تلقائياً عند أي تعديل في `android/` أيضاً).
2. حمّل الـ artifact باسم **RIBHI-Android-APK** — الملف `app-debug.apk` قابل للتثبيت على Android (يُسمح بتثبيت تطبيقات من مصادر غير معروفة).
3. سيبقى سير **Build RIBHI PR WORKER APK** القديم يعمل كما هو لبناء الأرشيف المرفق سابقاً.

### تشغيل التطبيق

1. افتح التطبيق، أدخل **رابط الخادم** (رابط نشر AppJet، يبدأ بـ `https://`) و**مفتاح وصول RIBHI** (`RIBHI_ACCESS_KEY`)، ثم اضغط «حفظ والاتصال».
2. اختر الخدمات المصرح بها من القائمة ثم اضغط «تشغيل جلب المهام».
3. استخدم «جلب الآن» لدورة فورية، وأزرار المهمة للتأكيد أو الفحص أو التجاهل.

## الفحوصات

```bash
npm test
```

اختبارات `node:test` بمزود PR.SOCIAL وهمي تغطي: المصادقة، حالة الاتصال، منع تسريب المفتاح، رفض الخدمات غير المصرح بها، دورة حياة المهمة كاملة (جلب/تأكيد/فحص/تجاهل/إيقاف/إحصائيات)، وأكواد أخطاء `report`، وانتظار PR.SOCIAL بين الدورات (`retry_after`).
