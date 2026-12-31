# دليل تشغيل الواتساب للمالك (خطوة بخطوة)

الدليل ده بيشرح بالترتيب الخطوات اللي محتاج تعملها بره الكود عشان تشغّل المساعد على واتساب وتقارير نهاية الشهر على
[WhatsApp Cloud API](../decisions/0038-whatsapp-cloud-api.md) و[المساعد على واتساب](../decisions/0078-the-assistant-on-whatsapp.md).
الكود كله جاهز وبيشتغل فور إضافة بيانات Meta.

> **ملاحظة مهمّة:** كمبرمج فرد بدون شركة مسجّلة، Meta بتتيح إنشاء **Business Portfolio** بدون توثيق شركة، وده بيبدأ
> بسقف **250 مستخدم فريد كل 24 ساعة** للرسايل اللي التطبيق يبدأها (التقارير والتذكيرات)، وبيترقّى تلقائيًا مع الجودة
> والاستخدام.

---

## 1. تجهيز حساب Meta وخط الواتساب

1. **خط موبايل مستقل للخدمة:** هات شريحة مصرية جديدة (أو رقم مخصص غير مستخدم على واتساب الشخصي أو WhatsApp Business App).
   لو الرقم عليه واتساب حاليًا، امسح الحساب من التطبيق الأول عشان Meta تقبله على Cloud API.
2. **إنشاء Business Portfolio:** ادخل على [business.facebook.com](https://business.facebook.com) واعمل Business Portfolio
   باسم `SmartSpend AI`.
3. **إنشاء تطبيق في Meta Developers:**
   - ادخل على [developers.facebook.com](https://developers.facebook.com) › **Create App** › اختار نوع **Business** واربطه بالـ Portfolio.
   - من لوحة التطبيق، ضيف منتج **WhatsApp**.
4. **ربط الرقم الرسمي:**
   - من **WhatsApp › API Setup**، ضيف رقم الموبايل المخصص وأكّده بكود SMS.
   - انسخ **Phone Number ID** و **WhatsApp Business Account ID (WABA ID)**.
5. **إنشاء System User Token دائم:**
   - من **Business Settings › Users › System Users**، اعمل System User (دور Admin).
   - اربطه بتطبيق SmartSpend وبحساب WhatsApp Business.
   - اعمل **Generate Token** بصلاحيات `whatsapp_business_messaging` و `whatsapp_business_management` (بدون انتهاء صلاحية).
   - احفظ التوكن في مكان آمن — مش هيظهر تاني.
6. **طريقة الدفع في Meta:**
   - من **WhatsApp Manager › Billing** ضيف كارت دفع دولي عشان رسايل القوالب (التحقق OTP والتقارير والتذكيرات) ما تقفش.
   - لا تفترض أن ردود المساعد داخل نافذة الـ 24 ساعة (`Service`) مجانية بالكامل: سياسة Meta تحاسب عليها خارج الحد المجاني الشهري أو حسب التسعير الساري وقت التشغيل (اعتباراً من أكتوبر 2026 يجب مراجعة جدول أسعار Meta الرسمي ومراقبة حقل `pricing.billable` في جدول `whatsapp_messages` يومياً).

---

## 2. متغيرات البيئة على السيرفر

ضيف المتغيرات دي في ملف `.env` الإنتاجي (بدون مسافات إضافية، ولا ترفعها على Git أبدًا):

```env
WHATSAPP_CLOUD_ACCESS_TOKEN=<System User Token الدائم>
WHATSAPP_CLOUD_PHONE_NUMBER_ID=<Phone Number ID>
WHATSAPP_CLOUD_WABA_ID=<WABA ID>
WHATSAPP_CLOUD_VERIFY_TOKEN=<كلمة سر عشوائية طويلة من 32 حرف مثلًا>
WHATSAPP_CLOUD_APP_SECRET=<App Secret من Settings › Basic في Meta Developers>
WHATSAPP_CLOUD_API_VERSION=v23.0
TURNSTILE_SECRET_KEY=<Secret Key من Cloudflare Turnstile لحماية طلبات كود التحقق>
```

وضيف كمان مفتاح الموقع العام **`TURNSTILE_SITE_KEY`** في GitHub Actions Variables علشان بناء الأندرويد والآيفون (`.github/workflows/android-release.yml` و`.github/workflows/ios-release.yml`) يمرّره للتطبيق. في الإنتاج، أي طلب كود تحقق بيترفض لو `TURNSTILE_SECRET_KEY` فاضي (`api/services/turnstile-service.ts`).

تأكّد كمان إن `ENABLE_CRONS=true` شغّال على نسخة واحدة بس من السيرفر عشان مهام سحب الرسايل الواردة (`whatsapp-inbound`)
وتقارير الشهر والسنة (`monthly-report-generation` و `yearly-report`) تشتغل بانتظام.

---

## 3. ربط الـ Webhook في Meta

1. من **Meta Developers › WhatsApp › Configuration › Webhook**:
   - **Callback URL:** `https://<دومين-الـ-API>/api/webhooks/whatsapp`
   - **Verify Token:** نفس القيمة اللي حطّيتها في `WHATSAPP_CLOUD_VERIFY_TOKEN`.
2. دوس **Verify and Save** — السيرفر هيرد بالتحدي تلقائيًا.
3. تحت **Webhook fields** فعّل الاشتراك في حقل **`messages`** (ده بيشمل الرسايل الواردة + حالات التسليم `statuses` + حقل `pricing.billable`).

---

## 4. إعداد لوحة الأدمن وإرسال القوالب

1. **غيّر باسورد الأدمن فورًا** لو لسه على القيمة الافتراضية قبل ما تفتح المنصة.
2. افتح لوحة الأدمن › **الواتساب** وتأكّد إن بيانات الرقم ظهرت (الاسم، جودة الرقم `GREEN`، وسقف الرسايل).
3. من نفس الصفحة قدّم القوالب الأربعة لمراجعة Meta:
   - `smartspend_verification` (فئة `AUTHENTICATION`) — أكواد التحقق.
   - `smartspend_monthly_report` (فئة `UTILITY`) — التقرير الشهري بعد قفل شهر المستخدم المالي.
   - `smartspend_payment_reminder` (فئة `UTILITY`) — تذكير الالتزامات والأقساط.
   - `smartspend_yearly_report` (فئة `UTILITY`) — التقرير السنوي لمشتركي Pro عند إتمام سنة.
4. افتح **الباقات والحدود › المساعد والواتساب**:
   - اكتب رقم الواتساب بصيغة دولية بدون `+` في `whatsapp_business_number` (مثلًا `201012345678`) — ده اللي بيولّد لينك `wa.me` جوه التطبيق.
   - راجع الحدود الافتراضية (الرسايل اليومية، سقف التكلفة الشهري 35 ج.م/شهر لـ Pro، فويس وصور الإيصالات لـ Free، طريقة التأكيد، السقف العالمي اليومي) وعدّلها زي ما تحب في أي وقت.
   - تأكّد إن `whatsapp_agent_enabled` شغّال (`true`).
5. افتح **لوحة الأدمن › حالة السيرفر** (`/status`) وتأكّد من عدم وجود تحذيرات عن متغيرات `WHATSAPP_*` أو `TURNSTILE_SECRET_KEY` الناقصة.
6. **تفعيل التحقق من رقم الموبايل (`whatsapp_otp_enabled`):** الإعداد ده بيكون مقفول افتراضياً (`false` في `api/lib/system-settings-registry.ts`). بعد ما تتأكد إن القالب `smartspend_verification` اتوافق عليه ومفاتيح WhatsApp وTurnstile مضبوطة، فعّله (`true`) من **لوحة الأدمن › التواصل والإعلانات › واتساب** («كود التحقق على واتساب»)؛ من غيره التسجيل بالموبايل مابيطلبش إثبات ملكية الرقم.

---

## 5. اختبار ما بعد التشغيل (Smoke Test)

بعد إضافة المتغيرات وتشغيل السيرفر، شغّل السكربت ده من جذر المشروع للتحقق من الاتصال وحالة القوالب:

```bash
npx tsx scripts/ops/whatsapp-smoke-test.ts
```

ولاختبار إرسال رسالة حقيقية وريأكشن `✅` لرقمك الشخصي (بعد ما تبعت رسالة الأول لرقم الخدمة عشان تفتح نافذة الـ 24 ساعة):

```bash
npx tsx scripts/ops/whatsapp-smoke-test.ts --to 2010XXXXXXXX --react-to <wamid-رسالتك>
```

بعدها راقب جدول `whatsapp_messages` (أو إحصائيات **المساعد والواتساب** في لوحة الأدمن) للتأكد من:
1. هل Meta حسبت ريأكشن `✅` كـ `billable = false` (مجاني) — لو حسبتها مدفوعة، حوّل `whatsapp_ack_mode` من لوحة الأدمن لـ `text` (أو اترك الإشعار) بضغطة واحدة.
2. الربط من التطبيق: افتح **المزيد › المساعد على واتساب** في تطبيق Flutter، دوس ربط، ابعت رسالة الكود الجاهزة، وجرّب تسجيل مصروف (`قهوة 50`) وفويس وصورة فاتورة وسؤال عن مصاريف الشهر.
3. التحقق من الرقم وكلمة المرور (إلزامي قبل فتح الإطلاق): على سيرفر نظيف أو بحساب اختباري، جرّب:
   - إنشاء حساب جديد وتأكيد وصول كود `smartspend_verification` عبر واتساب (واشتراط Turnstile).
   - طلب إعادة تعيين كلمة المرور («نسيت كلمة السر») والتأكد من وصول الكود وتغيير كلمة المرور بنجاح.
