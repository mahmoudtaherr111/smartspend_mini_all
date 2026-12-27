/**
 * The pages anyone can open without the app: what the product keeps and who reads it (`/privacy`), the terms
 * (`/terms`) and deleting an account (`/delete-account`). The stores ask for the first and the last by address, and the
 * app opens them from sign-up, sign-in and the settings (docs/decisions/0096-ai-reads-only-after-a-yes.md).
 *
 * Plain HTML with no script, so the production content policy needs nothing for them. Arabic unless `?lang=en`. The
 * deletion goes through the app's own procedures: the sign-in's protection against guessing, then `profile.deleteMyAccount`.
 */
import type { Context as HonoContext, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { html, raw } from "hono/html";
import { TRPCError } from "@trpc/server";
import { ACCOUNT_DELETION_PHRASE, ACCOUNT_DELETION_PHRASE_EN, isAccountDeletionConfirmed } from "../contracts/account-deletion";
import type { AppLanguage } from "../contracts/app-language";
import { createContext, type Context, type UnifiedUser } from "./context";
import { aiCompanies } from "./lib/ai-consent";
import { env } from "./lib/env";
import { createLogger } from "./lib/log";
import { translateText } from "./lib/messages/translate";

const log = createLogger("public-pages");

/** When the policy or the terms last changed. */
export const POLICY_DATE = "2026-12-25";
export const DELETE_ACCOUNT_PATH = "/delete-account";

type Section = { heading: string; points: string[] };

const STYLE = `:root{color-scheme:light dark}body{margin:0;background:Canvas;color:CanvasText;font:17px/1.75 system-ui,"Segoe UI",Tahoma,sans-serif}
main{max-width:42rem;margin:0 auto;padding:1.5rem 1.25rem 4rem}h1{font-size:1.6rem;line-height:1.3}h2{font-size:1.15rem;margin-top:2rem}
nav{display:flex;flex-wrap:wrap;gap:1rem;font-size:.95rem}li{margin:.35rem 0}label{display:block;margin:1rem 0 .25rem}
input{box-sizing:border-box;width:100%;padding:.7rem;font:inherit;border:1px solid GrayText;border-radius:.6rem}
button,.button{display:inline-block;margin-top:1.25rem;padding:.7rem 1.25rem;font:inherit;border:0;border-radius:.6rem;background:#b42318;color:#fff;text-decoration:none;cursor:pointer}
.note{padding:.75rem 1rem;border:1px solid GrayText;border-radius:.6rem}`;

function languageOf(c: HonoContext): AppLanguage {
  return c.req.query("lang") === "en" ? "en" : "ar";
}

function page(c: HonoContext, language: AppLanguage, title: string, body: unknown, status: 200 | 400 | 403 | 429 | 503 = 200) {
  const ar = language === "ar";
  const query = ar ? "" : "?lang=en";
  c.header("Cache-Control", "no-store");
  return c.html(
    html`<!doctype html><html lang="${language}" dir="${ar ? "rtl" : "ltr"}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · SmartSpend</title><style>${raw(STYLE)}</style></head>
<body><main><nav><a href="/privacy${query}">${ar ? "الخصوصية" : "Privacy"}</a><a href="/terms${query}">${ar ? "الشروط" : "Terms"}</a>
<a href="${DELETE_ACCOUNT_PATH}${query}">${ar ? "حذف الحساب" : "Delete account"}</a>
<a href="${c.req.path}${ar ? "?lang=en" : ""}" lang="${ar ? "en" : "ar"}">${ar ? "English" : "العربية"}</a></nav>
<h1>${title}</h1>${body}</main></body></html>`,
    status,
  );
}

const sectionsHtml = (sections: Section[]) =>
  sections.map((section) => html`<h2>${section.heading}</h2><ul>${section.points.map((point) => html`<li>${point}</li>`)}</ul>`);

const contactLine = (ar: boolean) => [
  ...(env.SUPPORT_EMAIL ? [ar ? `إيميل: ${env.SUPPORT_EMAIL}` : `Email: ${env.SUPPORT_EMAIL}`] : []),
  ...(env.SUPPORT_WHATSAPP ? [ar ? `واتساب: +${env.SUPPORT_WHATSAPP}` : `WhatsApp: +${env.SUPPORT_WHATSAPP}`] : []),
];

function privacySections(ar: boolean, companies: string[]): Section[] {
  const names = companies.join(ar ? "، " : ", ");
  return ar
    ? [
        { heading: "إيه اللي بنحفظه", points: [
          "حسابك: اسمك ورقم موبايلك، أو اسمك وإيميلك وصورتك لو دخلت بـ Google. الباسورد محفوظ بشكل مشفّر مانقدرش نقراه.",
          "فلوسك زي ما بتسجّلها: العمليات والمحافظ والميزانيات والأهداف والالتزامات، وأسماء الناس والمحلات اللي بتكتبها.",
          "كلامك مع المساعد، واللي بيفتكره عنك. تقدر تشوفه وتمسحه من التطبيق.",
          "عنوان الـ IP ونوع الجهاز مع كل دخول، عشان نحمي حسابك.",
          "لو التطبيق وقف فجأة: مكان المشكلة ونوع الموبايل ورقم حسابك عندنا، من غير كلامك.",
        ] },
        { heading: "الذكاء الاصطناعي", points: [
          `الجمل اللي بتكتبها، وتسجيلات صوتك، وصور الفواتير، وأسئلتك، والأرقام اللي محتاجها عشان يرد، بتتبعت لشركات ذكاء اصطناعي بره مصر عشان تقراها. الشركات دي دلوقتي: ${names}.`,
          "ده بيحصل بس بعد ما توافق في التطبيق، وتقدر توقفه في أي وقت من «البيانات والخصوصية». من غيره تقدر تسجّل بإيدك.",
          "مابنحفظش تسجيلات الصوت ولا صور الفواتير على السيرفر بعد ما تتقري. المكالمات مابنحفظش كلامها.",
          "كل شركة ليها قواعدها في اللي بيوصلها، وممكن بعضها يستخدمه في تحسين خدماته أو حد من فريقها يراجع جزء منه. ماتكتبش باسورد أو رقم كارت كامل.",
        ] },
        { heading: "رسايل البنوك", points: [
          "مقفولة لحد ما تشغّلها وتوافق عليها لوحدها.",
          "على أندرويد، التطبيق بيبص على الإشعارات والرسايل على الموبايل نفسه، ومابيبعتش غير رسايل البنوك والمحافظ اللي نعرفها والمرسلين اللي تختارهم.",
          "على الآيفون، الاختصار اللي عملته بيدّي التطبيق الرسالة، والتطبيق بيختار بنفس الطريقة. لو الاختصار ماقالش مين اللي باعت، الرسالة بتتبعت.",
          "قبل ما الذكاء الاصطناعي يقرا الرسالة بنخفي أرقام الموبايلات والكروت والحسابات اللي بنتعرّف عليها. أسماء الناس والمحلات بتفضل.",
          "نص الرسالة بعد الإخفاء بيتمسح بعد 30 يوم، واللي مستني بسبب حد الباقة بعد 60 يوم.",
        ] },
        { heading: "مين تاني بيوصله حاجة", points: [
          "Google وApple: الدخول بحساب Google، والدفع من المتجر، وتوصيل الإشعارات.",
          "Meta: لو بتكلم المساعد أو بتستلم رسايل على الواتساب.",
          "Cloudflare: التأكد إنك إنسان وإنت بتعمل حساب، وSentry: تقارير الأعطال، لو شغالين.",
          "مابنبيعش بياناتك.",
        ] },
        { heading: "بنحفظها قد إيه", points: [
          "عملياتك بتفضل لحد ما تمسحها أو تمسح حسابك.",
          "لما تمسح حسابك، بياناته بتتمسح من السيرفر على طول. النسخ الاحتياطية المشفّرة بتفضل حوالي 30 يوم وبعدها بتتمسح.",
        ] },
        { heading: "اللي في إيدك", points: [
          "تنزّل بياناتك أو تمسح حسابك من إعدادات التطبيق.",
          "تمسح حسابك من غير التطبيق من صفحة «حذف الحساب».",
          "توقف الذكاء الاصطناعي أو رسايل البنوك في أي وقت.",
          "تكلمنا من «الدعم» في التطبيق.",
          ...contactLine(true),
        ] },
      ]
    : [
        { heading: "What we keep", points: [
          "Your account: your name and phone number, or your name, email and picture if you sign in with Google. Your password is kept scrambled so that we cannot read it.",
          "Your money as you record it: transactions, wallets, budgets, goals and commitments, and the names of people and shops you write.",
          "Your conversations with the assistant and what it remembers about you. You can see and delete it in the app.",
          "The IP address and kind of device of each sign-in, to protect your account.",
          "If the app crashes: where it failed, the kind of phone and your account's number with us, without your words.",
        ] },
        { heading: "Artificial intelligence", points: [
          `The sentences you write, your voice recordings, receipt photos, your questions, and the figures needed to answer them are sent to AI companies outside Egypt, which read them. These companies now: ${names}.`,
          "This happens only after you agree in the app, and you can stop it at any time from “Data & Privacy”. Without it you can record by hand.",
          "We do not keep voice recordings or receipt photos on the server once they are read. The words of calls are not stored.",
          "Each company has its own rules for what it receives, and some may use it to improve their services or have their staff review part of it. Do not write a password or a full card number.",
        ] },
        { heading: "Bank messages", points: [
          "Off until you turn them on and agree to them separately.",
          "On Android, the app looks at notifications and messages on the phone itself, and sends only those of banks and wallets we know and of senders you choose.",
          "On iPhone, the shortcut you set up hands the app a message and the app chooses the same way. A message is also sent when the shortcut does not say who wrote it.",
          "Before AI reads a message we hide the phone, card and account numbers we recognise. People's and shops' names stay.",
          "The message's text, after hiding, is deleted after 30 days; one waiting because of the plan's limit, after 60.",
        ] },
        { heading: "Who else receives something", points: [
          "Google and Apple: signing in with Google, store payments, and delivering notifications.",
          "Meta: if you talk to the assistant or receive messages on WhatsApp.",
          "Cloudflare: checking you are a person when you sign up, and Sentry: crash reports, where they are in use.",
          "We do not sell your data.",
        ] },
        { heading: "For how long", points: [
          "Your transactions stay until you delete them or your account.",
          "When you delete your account, its data is deleted from the server at once. Encrypted backups stay for about 30 days and are then deleted.",
        ] },
        { heading: "What you can do", points: [
          "Download your data or delete your account from the app's settings.",
          "Delete your account without the app from the “Delete account” page.",
          "Stop AI reading or bank messages at any time.",
          "Reach us from “Support” in the app.",
          ...contactLine(false),
        ] },
      ];
}

function termsSections(ar: boolean): Section[] {
  return ar
    ? [
        { heading: "التطبيق بيعمل إيه", points: [
          "SmartSpend بيساعدك تسجّل مصاريفك ودخلك وتفهمهم. مش بنك، ومابيحركش فلوس، ومش بيقدّم نصيحة مالية أو قانونية.",
          "الذكاء الاصطناعي ممكن يغلط. راجع اللي بيتسجّل، وماتعتمدش عليه لوحده في قرار كبير.",
        ] },
        { heading: "عليك إيه", points: [
          "حافظ على الباسورد بتاعك، وسجّل بيانات تخصّك أو من حقك تسجّلها.",
          "ماتستخدمش التطبيق في حاجة مخالفة أو في تعطيله على غيرك.",
        ] },
        { heading: "الاشتراك والحساب", points: [
          "الباقات المدفوعة بتتجدد وتتلغي من المتجر اللي اشتركت منه. مسح الحساب مابيلغيش اشتراك المتجر.",
          "تقدر تمسح حسابك في أي وقت.",
        ] },
      ]
    : [
        { heading: "What the app does", points: [
          "SmartSpend helps you record and understand your spending and income. It is not a bank, does not move money, and does not give financial or legal advice.",
          "AI can be wrong. Check what is recorded, and do not rely on it alone for a big decision.",
        ] },
        { heading: "Your part", points: [
          "Keep your password safe, and record data that is yours or that you have the right to record.",
          "Do not use the app for anything unlawful or to disrupt it for others.",
        ] },
        { heading: "Subscription and account", points: [
          "Paid plans renew and are cancelled in the store you subscribed from. Deleting your account does not cancel a store subscription.",
          "You can delete your account at any time.",
        ] },
      ];
}

function deletionPage(c: HonoContext, language: AppLanguage, user: UnifiedUser | null, problem?: { message: string; status: 400 | 403 | 429 | 503 }) {
  const ar = language === "ar";
  const phrase = ar ? ACCOUNT_DELETION_PHRASE : ACCOUNT_DELETION_PHRASE_EN;
  const query = ar ? "" : "?lang=en";
  const google = user?.type === "oauth" ? user : null;
  const start = `/api/auth/google/start?next=${encodeURIComponent(DELETE_ACCOUNT_PATH + query)}`;
  const confirm = html`<label for="confirmation">${ar ? `عشان تأكد، اكتب «${phrase}»` : `To confirm, type “${phrase}”`}</label>
<input id="confirmation" name="confirmation" autocomplete="off" required>
<button type="submit">${ar ? "احذف حسابي نهائيًا" : "Delete my account for good"}</button>`;
  return page(c, language, ar ? "حذف حساب SmartSpend" : "Delete your SmartSpend account", html`
${problem ? html`<p class="note" role="alert">${problem.message}</p>` : ""}
<p>${ar
    ? "المسح بيشيل حسابك وعملياتك ومحافظك وأهدافك ومحادثاتك ورسايل البنك من السيرفر على طول، ومالوش رجوع. النسخ الاحتياطية المشفّرة بتتمسح بعد حوالي 30 يوم."
    : "Deleting removes your account, transactions, wallets, goals, conversations and bank messages from the server at once, and cannot be undone. Encrypted backups are deleted after about 30 days."}</p>
<p>${ar
    ? "لو عندك اشتراك من المتجر، الغيه من المتجر الأول: مسح الحساب مابيلغيهوش."
    : "If you have a store subscription, cancel it in the store first: deleting the account does not cancel it."}</p>
<h2>${ar ? "من التطبيق" : "In the app"}</h2>
<p>${ar ? "«المزيد» ثم «الإعدادات» ثم «حذف الحساب»." : "“More”, then “Settings”, then “Delete account”."}</p>
${google
    ? html`<h2>${ar ? "حساب Google" : "Google account"}</h2>
<p>${ar ? "إنت داخل بـ" : "You are signed in as"} <bdi>${google.email ?? google.name}</bdi></p>
<form method="post" action="${DELETE_ACCOUNT_PATH}${query}"><input type="hidden" name="kind" value="google">${confirm}</form>`
    : html`<h2>${ar ? "من هنا، برقم الموبايل" : "Here, with your phone number"}</h2>
<form method="post" action="${DELETE_ACCOUNT_PATH}${query}"><input type="hidden" name="kind" value="phone">
<label for="phone">${ar ? "رقم الموبايل" : "Phone number"}</label><input id="phone" name="phone" type="tel" dir="ltr" autocomplete="tel" required>
<label for="password">${ar ? "الباسورد" : "Password"}</label><input id="password" name="password" type="password" dir="ltr" autocomplete="current-password" required>
${confirm}</form>
<h2>${ar ? "حسابك بـ Google؟" : "Signed up with Google?"}</h2>
<p><a href="${start}">${ar ? "ادخل بـ Google، وهترجع هنا تكمّل المسح" : "Sign in with Google, and you will come back here to finish"}</a></p>`}
${env.SUPPORT_EMAIL
    ? html`<h2>${ar ? "مش قادر تدخل؟" : "Can't sign in?"}</h2><p>${ar ? "ابعتلنا على" : "Write to us at"} <a href="mailto:${env.SUPPORT_EMAIL}">${env.SUPPORT_EMAIL}</a></p>`
    : ""}`, problem?.status ?? 200);
}

const field = (form: Record<string, unknown>, name: string, max: number) =>
  typeof form[name] === "string" ? (form[name] as string).slice(0, max) : "";

/** Deletes the account the form proves: by its phone and password, or by the Google session the browser holds. */
async function deleteFromForm(ctx: Context, form: Record<string, unknown>): Promise<void> {
  const { appRouter } = await import("./router");
  const confirmation = field(form, "confirmation", 60);
  if (field(form, "kind", 10) === "google") {
    if (ctx.user?.type !== "oauth") throw new TRPCError({ code: "BAD_REQUEST", message: "سجّل دخولك الأول." });
    await appRouter.createCaller(ctx).profile.deleteMyAccount({ confirmation });
    return;
  }
  // Before anything is opened: without the phrase nothing was asked for.
  if (!isAccountDeletionConfirmed(confirmation)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "اكتب «احذف حسابي» عشان نتأكد إنك عايز تحذفه." });
  }
  const password = field(form, "password", 200);
  // Signing in first keeps its limits on guessing; the session it opens goes with the account.
  const signedIn = await appRouter
    .createCaller({ ...ctx, user: null })
    .localAuth.login({ phone: field(form, "phone", 64) || "-", password: password || "-" });
  const user: UnifiedUser = { id: signedIn.user.id, name: signedIn.user.name, role: signedIn.user.role as UnifiedUser["role"], plan: signedIn.user.plan as UnifiedUser["plan"], type: "local" };
  await appRouter.createCaller({ ...ctx, user }).profile.deleteMyAccount({ confirmation, password });
}

export function registerPublicPages(app: Hono, directIp: (c: HonoContext) => string | undefined): void {
  app.get("/privacy", async (c) => {
    const language = languageOf(c);
    const ar = language === "ar";
    const companies = await aiCompanies();
    return page(c, language, ar ? "سياسة الخصوصية" : "Privacy policy", html`<p>${ar ? "آخر تعديل" : "Last changed"}: ${POLICY_DATE}</p>
${sectionsHtml(privacySections(ar, companies))}`);
  });

  app.get("/terms", (c) => {
    const language = languageOf(c);
    const ar = language === "ar";
    return page(c, language, ar ? "شروط الاستخدام" : "Terms of use", html`<p>${ar ? "آخر تعديل" : "Last changed"}: ${POLICY_DATE}</p>
${sectionsHtml(termsSections(ar))}`);
  });

  app.get(DELETE_ACCOUNT_PATH, async (c) => {
    const ctx = await createContext({ req: c.req.raw, directIp: directIp(c) });
    return deletionPage(c, languageOf(c), ctx.user);
  });

  app.post(DELETE_ACCOUNT_PATH, bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    const language = languageOf(c);
    const ar = language === "ar";
    // Kept apart from the answer: a sign-in cookie for an account being deleted is not handed to the browser.
    const ctx = await createContext({ req: c.req.raw, directIp: directIp(c) });
    try {
      await deleteFromForm(ctx, await c.req.parseBody());
    } catch (error) {
      if (!(error instanceof TRPCError) || error.code === "INTERNAL_SERVER_ERROR") {
        log.error({ err: error, event: "account.web_deletion_failed" }, "Deleting an account from the web page failed");
      }
      const known = error instanceof TRPCError && error.code !== "INTERNAL_SERVER_ERROR";
      const status = !known || error.code === "SERVICE_UNAVAILABLE" ? 503 : error.code === "TOO_MANY_REQUESTS" ? 429 : error.code === "FORBIDDEN" ? 403 : 400;
      const message = translateText(known ? error.message : "ماقدرناش نمسح الحساب. جرّب تاني.", language);
      return deletionPage(c, language, ctx.user, { message, status });
    }
    c.header("Set-Cookie", "google_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax", { append: true });
    c.header("Set-Cookie", "smartspend_token=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax", { append: true });
    return page(c, language, ar ? "اتمسح حسابك" : "Your account is deleted", html`<p>${ar
      ? "حسابك وبياناته اتمسحوا من السيرفر. لو التطبيق لسه على موبايلك، هيطلب منك تسجّل دخولك."
      : "Your account and its data are gone from the server. If the app is still on your phone, it will ask you to sign in."}</p>`);
  });
}
