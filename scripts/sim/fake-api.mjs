#!/usr/bin/env node
// A stand-in for the API, only to check the simulation itself: it answers the procedures run.mjs calls with
// plausible shapes, keeps each account's rows apart, and reads an amount from a sentence with a regular expression.
// It says nothing about the real server. Run the real one (npm run dev) for that.
//
//   node scripts/sim/fake-api.mjs [port=3999]
//   node scripts/sim/run.mjs --base http://localhost:3999 --speed 20
//
// With FAKE_BUGS=1 it plants three faults the simulation must catch: the list leaks other accounts' rows, a repeated
// request id books again, and a foreign delete goes through.

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const port = Number(process.argv[2] ?? 3999);
const planted = process.env.FAKE_BUGS === "1";
const users = new Map(); // phone -> { id, password, name }
const sessions = new Map(); // token -> userId
const rows = new Map(); // id -> row
const commitments = new Map();
const requests = new Map(); // `${userId}|${clientRequestId}` -> id
let nextId = 1;

const arabicDigits = (text) => text.replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));

function readAmounts(text) {
  return (arabicDigits(text).match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => n > 0 && n < 1e8);
}

const fail = (code, httpStatus, message) => ({ error: { message, code: -1, data: { code, httpStatus } }, status: httpStatus });
const ok = (data) => ({ result: { data }, status: 200 });

const procedures = {
  "appConfig.get": () => ok({ features: {} }),
  "localAuth.getVerificationSettings": () => ok({ enabled: false }),
  "localAuth.register": (_, input) => {
    if (!/^01\d{9}$/.test(input?.phone ?? "")) return fail("BAD_REQUEST", 400, "رقم غلط");
    if (users.has(input.phone)) return fail("CONFLICT", 409, "الرقم متسجل");
    const user = { id: nextId++, password: input.password, name: input.name };
    users.set(input.phone, user);
    const token = randomUUID();
    sessions.set(token, user.id);
    return ok({ token, user: { id: user.id, name: user.name } });
  },
  "localAuth.login": (_, input) => {
    const user = users.get(input?.phone);
    if (!user || user.password !== input.password) return fail("UNAUTHORIZED", 401, "الرقم أو الباسورد غلط");
    const token = randomUUID();
    sessions.set(token, user.id);
    return ok({ token, user: { id: user.id, name: user.name } });
  },
  "localAuth.me": (me) => ok(me ? { id: me } : null),
  "ai.parseExpense": (me, input) => {
    if (!me) return fail("UNAUTHORIZED", 401, "سجل دخول");
    if (!input?.text?.trim()) return fail("BAD_REQUEST", 400, '[{"message":"text"}]');
    const amounts = readAmounts(input.text);
    if (amounts.length === 0) return ok({ decision: "clarify", items: [], clarificationQuestion: "بكام؟", noticeOnly: true });
    const income = /مرتب|قبضت|ادتني|payment|جالي/.test(input.text);
    return ok({
      decision: "auto_save",
      classificationLogId: nextId++,
      items: amounts.map((amount) => ({ amount, type: income ? "income" : "expense", category: income ? "دخل" : "مصاريف" })),
    });
  },
  "expense.create": (me, input) => save(me, [input])?.single,
  "expense.batchCreate": (me, input) => save(me, input)?.many,
  "expense.commitPartialReading": () => ok({ savedIds: [] }),
  "expense.answerClarification": () => ok({ saved: false }),
  "expense.list": (me) => ok({ items: [...rows.values()].filter((row) => planted || row.userId === me).reverse() }),
  "expense.getById": (me, input) => {
    if (typeof input?.id !== "number") return fail("BAD_REQUEST", 400, "id");
    const row = rows.get(input.id);
    return row && row.userId === me ? ok(row) : fail("NOT_FOUND", 404, "مش موجودة");
  },
  "expense.update": (me, input) => {
    const row = rows.get(input?.id);
    if (!row || row.userId !== me) return fail("NOT_FOUND", 404, "مش موجودة");
    Object.assign(row, input);
    return ok({ success: true });
  },
  "expense.delete": (me, input) => {
    const row = rows.get(input?.id);
    if (!row || (!planted && row.userId !== me)) return fail("NOT_FOUND", 404, "مش موجودة");
    rows.delete(input.id);
    return ok({ success: true });
  },
  "expense.getMonthlyStats": (_, input) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(input?.month ?? "") ? ok({ total: 0 }) : fail("BAD_REQUEST", 400, "الشهر")),
  "chat.sendMessage": (_, input) => (input?.message?.trim() ? ok({ conversationId: 1, reply: "تمام" }) : fail("BAD_REQUEST", 400, "فاضية")),
  "commitments.create": (me, input) => {
    if (!input?.title) return fail("BAD_REQUEST", 400, "الاسم");
    const id = nextId++;
    commitments.set(id, { ...input, userId: me });
    return ok({ id });
  },
  "session.revokeOthers": (me, _input, token) => {
    for (const [other, owner] of sessions) if (owner === me && other !== token) sessions.delete(other);
    return ok({ revoked: true });
  },
};

function save(me, list) {
  if (!me) return { single: fail("UNAUTHORIZED", 401, "سجل دخول"), many: fail("UNAUTHORIZED", 401, "سجل دخول") };
  const ids = [];
  for (const input of list) {
    if (!(input.amount > 0) || input.amount > 1e9) return { single: fail("BAD_REQUEST", 400, "المبلغ"), many: fail("BAD_REQUEST", 400, "المبلغ") };
    const key = `${me}|${input.clientRequestId}`;
    if (!planted && input.clientRequestId && requests.has(key)) {
      ids.push(requests.get(key));
      continue;
    }
    const id = nextId++;
    rows.set(id, { id, userId: me, ...input });
    if (input.clientRequestId) requests.set(key, id);
    ids.push(id);
  }
  return { single: ok({ id: ids[0] }), many: ok({ ids }) };
}

createServer(async (request, response) => {
  const url = new URL(request.url, `http://localhost:${port}`);
  if (url.pathname === "/health") return response.end("ok");
  const path = url.pathname.replace(/^\/api\/trpc\//, "");
  let body = "";
  for await (const chunk of request) body += chunk;
  const input = request.method === "GET" ? (url.searchParams.has("input") ? JSON.parse(url.searchParams.get("input")) : undefined) : body ? JSON.parse(body) : undefined;
  const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
  const me = sessions.get(token) ?? null;
  const publicPaths = new Set(["appConfig.get", "localAuth.getVerificationSettings", "localAuth.register", "localAuth.login", "localAuth.me"]);
  await new Promise((done) => setTimeout(done, 5 + Math.random() * 40));
  let answer;
  if (!publicPaths.has(path) && !me) answer = fail("UNAUTHORIZED", 401, "سجل دخول");
  else answer = (procedures[path] ?? (() => ok(null)))(me, input, token);
  response.writeHead(answer.status, { "content-type": "application/json" });
  const json = { ...answer };
  delete json.status;
  response.end(JSON.stringify(json));
}).listen(port, () => console.log(`fake API on http://localhost:${port}`));
