#!/usr/bin/env node
// Ten people using the phone app at the same time, against a running API, through the same HTTP calls the Flutter
// app makes (mobile/packages/smartspend_api: GET /api/trpc/<path>?input=… for a query, POST with a JSON body for a
// mutation, the session in `Authorization: Bearer`). Each person is a persona from personas.mjs with their own pace,
// sentences, mistakes and habits. They sign up, record spending by typing, answer the app's questions, add
// commitments, set a budget and a goal, ask the AI Center, browse, edit, delete, retry, use two phones at once, and
// try things that should be refused.
//
// It writes accounts and rows, so point it only at a local server on a throwaway database. It refuses any other
// address unless you pass --allow-remote.
//
// No dependencies: plain Node 22 (`node scripts/sim/run.mjs`), so it also runs before `npm ci`.
//
//   node scripts/sim/run.mjs                         # 10 people, one pass each, http://localhost:3000
//   node scripts/sim/run.mjs --minutes 60            # keep them coming back for an hour (sessions with breaks)
//   node scripts/sim/run.mjs --only messy,breaker    # a few personas
//   node scripts/sim/run.mjs --speed 5               # think five times faster than a person
//   node scripts/sim/run.mjs --ai-calls 20           # at most 20 model-backed calls per person (cost cap)
//
// It prints a summary and writes results.json and report.md under .agents/sim/<time>/ (git-ignored).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { personas as allPersonas } from "./personas.mjs";

// ---------------------------------------------------------------------------------------------------------------
// Options

function parseArgs(argv) {
  const options = {
    base: process.env.SIM_BASE_URL ?? "http://localhost:3000",
    minutes: 0,
    speed: 1,
    aiCalls: 40,
    only: null,
    out: null,
    allowRemote: false,
    seed: Date.now() % 1_000_000,
    timeoutMs: 30_000,
    quiet: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index];
    if (arg === "--base") options.base = next();
    else if (arg === "--minutes") options.minutes = Number(next());
    else if (arg === "--speed") options.speed = Math.max(0.1, Number(next()));
    else if (arg === "--ai-calls") options.aiCalls = Math.max(0, Number(next()));
    else if (arg === "--only") options.only = next().split(",").map((id) => id.trim());
    else if (arg === "--out") options.out = next();
    else if (arg === "--seed") options.seed = Number(next());
    else if (arg === "--timeout") options.timeoutMs = Number(next()) * 1000;
    else if (arg === "--allow-remote") options.allowRemote = true;
    else if (arg === "--quiet") options.quiet = true;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/sim/run.mjs [--base URL] [--minutes N] [--speed X] [--ai-calls N] [--only ids] [--seed N] [--out dir] [--allow-remote]");
      console.log("Personas: " + allPersonas.map((p) => p.id).join(", "));
      process.exit(0);
    } else throw new Error(`Unknown option ${arg}`);
  }
  return options;
}

function isLocal(base) {
  const host = new URL(base).hostname;
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "10.0.2.2" ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function makeRandom(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 1_000_000) / 1_000_000;
  };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function cairoMonth(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit" }).formatToParts(date);
  return `${parts.find((p) => p.type === "year").value}-${parts.find((p) => p.type === "month").value}`;
}

function cairoDay(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function requestId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Procedures that call a language model, counted against --ai-calls and judged on a slower clock. */
const MODEL_CALLS = new Set(["ai.parseExpense", "ai.parseVoiceExpense", "chat.sendMessage", "expense.answerClarification", "goals.analyze", "ai.generateMonthlyInsights"]);

/** Codes that mean "refused on purpose", not "broken". */
const POLICY_CODES = new Set(["FORBIDDEN", "TOO_MANY_REQUESTS", "PRECONDITION_FAILED", "PAYMENT_REQUIRED"]);

// ---------------------------------------------------------------------------------------------------------------
// The HTTP client: the Dart TrpcClient, in JavaScript

class Api {
  constructor(base, timeoutMs, recorder) {
    this.base = base.replace(/\/+$/, "");
    this.timeoutMs = timeoutMs;
    this.recorder = recorder;
  }

  /**
   * Calls one procedure and returns `{ ok, data, code, status, message, ms }`. Never throws: a network failure comes
   * back as code NETWORK, a timeout as TIMEOUT.
   */
  async call(path, { input, mutation = false, token, timeoutMs, who, step } = {}) {
    const url = new URL(`${this.base}/api/trpc/${path}`);
    if (!mutation && input !== undefined) url.searchParams.set("input", JSON.stringify(input));
    const headers = { accept: "application/json", "user-agent": "SmartSpend-Mobile (sim)" };
    if (mutation) headers["content-type"] = "application/json";
    if (token) headers.authorization = `Bearer ${token}`;
    const started = performance.now();
    let result;
    try {
      const response = await fetch(url, {
        method: mutation ? "POST" : "GET",
        headers,
        body: mutation && input !== undefined ? JSON.stringify(input) : undefined,
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      });
      const text = await response.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      const ms = Math.round(performance.now() - started);
      if (response.ok && body && typeof body === "object" && "result" in body) {
        result = { ok: true, data: body.result?.data ?? null, status: response.status, ms };
      } else {
        const error = body?.error ?? {};
        result = {
          ok: false,
          status: error.data?.httpStatus ?? response.status,
          code: error.data?.code ?? `HTTP_${response.status}`,
          message: typeof error.message === "string" ? error.message.slice(0, 300) : text.slice(0, 200),
          ms,
        };
      }
    } catch (error) {
      const ms = Math.round(performance.now() - started);
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      result = { ok: false, status: 0, code: timedOut ? "TIMEOUT" : "NETWORK", message: String(error?.cause?.code ?? error?.message ?? error), ms };
    }
    this.recorder.sample(path, result, who, step);
    return result;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// What was seen

class Recorder {
  constructor() {
    this.byPath = new Map();
    this.findings = [];
    this.users = new Map();
  }

  user(id) {
    if (!this.users.has(id)) this.users.set(id, { steps: 0, failures: 0, readings: [], log: [] });
    return this.users.get(id);
  }

  sample(path, result, who, step) {
    const entry = this.byPath.get(path) ?? { ms: [], ok: 0, fail: 0, codes: {} };
    entry.ms.push(result.ms);
    if (result.ok) entry.ok += 1;
    else {
      entry.fail += 1;
      entry.codes[result.code] = (entry.codes[result.code] ?? 0) + 1;
    }
    this.byPath.set(path, entry);
    if (who) {
      const user = this.user(who);
      user.steps += 1;
      user.log.push({ at: new Date().toISOString(), step, path, ok: result.ok, code: result.code, ms: result.ms, message: result.ok ? undefined : result.message });
      if (!result.ok && !step?.startsWith("expect-fail")) user.failures += 1;
    }
  }

  /** severity: bug (broken), wrong (a wrong result), rough (works but a person would stumble), info. */
  find(severity, who, title, detail) {
    this.findings.push({ severity, who, title, detail, at: new Date().toISOString() });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// One person

class Person {
  constructor(persona, ctx, index) {
    this.p = persona;
    this.ctx = ctx;
    this.rand = makeRandom(ctx.options.seed + index * 7919);
    // A fresh Egyptian mobile number per run, so a rerun never collides with an earlier one.
    const tail = String(Math.floor(this.rand() * 10_000_000)).padStart(7, "0");
    this.phone = `0101${tail}`;
    this.password = `Sim-${persona.id}-${Math.floor(this.rand() * 1e9)}`;
    this.devices = [];
    this.savedIds = [];
    this.savedTotal = 0;
    this.myTexts = new Set();
    this.commitmentIds = [];
    this.conversationId = undefined;
    this.aiUsed = 0;
    this.blocked = null;
  }

  get rec() {
    return this.ctx.recorder;
  }

  log(line) {
    if (!this.ctx.options.quiet) console.log(`[${this.p.id.padEnd(13)}] ${line}`);
  }

  async think(scale = 1) {
    const [low, high] = this.p.pace;
    await sleep(((low + this.rand() * (high - low)) * scale) / this.ctx.options.speed);
  }

  pick(list) {
    return list[Math.floor(this.rand() * list.length)];
  }

  call(path, opts = {}, device = 0) {
    if (MODEL_CALLS.has(path)) this.aiUsed += 1;
    return this.ctx.api.call(path, { ...opts, token: opts.token === null ? undefined : (opts.token ?? this.devices[device]?.token), who: this.p.id, step: opts.step ?? path });
  }

  aiLeft() {
    return this.aiUsed < this.ctx.options.aiCalls;
  }

  /** A failure a person would see as the app breaking: a 5xx, an internal error, a dead connection. */
  judge(result, what) {
    if (result.ok) return;
    if (result.code === "INTERNAL_SERVER_ERROR" || result.status >= 500 || result.code === "NETWORK") {
      this.rec.find("bug", this.p.id, `${what} failed with ${result.code}`, result.message);
    } else if (result.code === "TIMEOUT") {
      this.rec.find("bug", this.p.id, `${what} took longer than ${this.ctx.options.timeoutMs / 1000}s`, "the app gives up and shows a network error");
    } else if (POLICY_CODES.has(result.code)) {
      this.rec.find("info", this.p.id, `${what} refused: ${result.code}`, result.message);
    } else {
      this.rec.find("rough", this.p.id, `${what} refused: ${result.code}`, result.message);
    }
  }

  // ----- signing in

  async signUp() {
    const settings = await this.call("localAuth.getVerificationSettings", { token: null });
    if (settings.ok && settings.data?.enabled) {
      this.blocked = "WhatsApp verification is on (whatsapp_otp_enabled), so a new phone account needs a real code";
      this.rec.find("info", this.p.id, "sign-up needs a WhatsApp code", "turn whatsapp_otp_enabled off on the local database to simulate sign-ups");
      return false;
    }
    const answer = await this.call("localAuth.register", {
      mutation: true,
      token: null,
      input: { name: `${this.p.name} (sim)`, phone: this.phone, password: this.password },
    });
    if (!answer.ok || !answer.data?.token) {
      this.judge(answer, "sign-up");
      this.blocked = `sign-up failed: ${answer.code} ${answer.message ?? ""}`;
      return false;
    }
    this.devices.push({ name: "phone", token: answer.data.token });
    this.userId = answer.data.user?.id;
    this.ctx.registry.set(this.p.id, this);
    return true;
  }

  async login(name) {
    const answer = await this.call("localAuth.login", { mutation: true, token: null, input: { phone: this.phone, password: this.password } });
    if (!answer.ok || !answer.data?.token) {
      this.judge(answer, `sign-in on a second device (${name})`);
      return null;
    }
    const device = { name, token: answer.data.token };
    this.devices.push(device);
    return device;
  }

  // ----- what a person opens

  async openApp(device = 0) {
    const month = cairoMonth();
    const results = await Promise.all([
      this.call("appConfig.get", {}, device),
      this.call("localAuth.me", {}, device),
      this.call("expense.list", { input: { limit: 30 } }, device),
      this.call("expense.getMonthlyStats", { input: { month } }, device),
      this.call("expense.getPendingClarifications", {}, device),
      this.call("profile.getInAppNotifications", {}, device),
    ]);
    const names = ["app config", "who am I", "transactions list", "month stats", "pending questions", "notifications"];
    results.forEach((result, index) => this.judge(result, `opening the app: ${names[index]}`));
    if (results[1].ok && results[1].data == null) {
      this.rec.find("bug", this.p.id, "localAuth.me returned nobody for a valid session", "the app would sign the person out");
    }
  }

  async browse() {
    const month = cairoMonth();
    const screen = this.pick(["stats", "commitments", "goals", "budgets", "coach", "search", "taxonomy", "limits", "conversations"]);
    const calls = {
      stats: () => this.call("expense.getMonthSummary", { input: { month } }),
      commitments: () => this.call("commitments.overview"),
      goals: () => this.call("goals.list"),
      budgets: () => this.call("budget.list"),
      coach: () => this.call("coach.overview"),
      search: () => this.call("expense.searchTransactions", { input: { query: this.pick(["أكل", "اشتراك", "مواصلات", "Uber"]) } }),
      taxonomy: () => this.call("taxonomy.get"),
      limits: () => this.call("ai.getUserLimits"),
      conversations: () => this.call("chat.getConversations"),
    };
    const result = await calls[screen]();
    this.judge(result, `browsing ${screen}`);
  }

  // ----- recording a sentence, the way the outbox in mobile/app/lib/src/features/ledger/offline/outbox.dart does

  async record(sentence, { device = 0, doubleTap = false } = {}) {
    if (!this.aiLeft()) return;
    const id = requestId(this.p.id);
    const reading = { text: sentence.text.slice(0, 80), expect: sentence.expect, expectedAmount: sentence.amount, expectedType: sentence.type };
    const parse = await this.call("ai.parseExpense", {
      mutation: true,
      device,
      input: { text: sentence.text, inputChannel: "text", partialBooking: true, skipRestatementClarification: true, clientRequestId: id },
    }, device);
    reading.parseMs = parse.ms;
    if (!parse.ok) {
      reading.outcome = `error ${parse.code}`;
      this.rec.user(this.p.id).readings.push(reading);
      // A refused empty or absurd sentence is a fine answer; anything else is the app failing the person.
      if (!(sentence.expect !== "save" && parse.code === "BAD_REQUEST")) this.judge(parse, `reading «${reading.text}»`);
      return;
    }
    const data = parse.data ?? {};
    const items = (data.items ?? []).filter((item) => Number(item.amount) > 0 && String(item.category ?? "").trim());
    reading.decision = data.partialReady ? "partial" : data.decision;
    reading.items = items.map((item) => ({ amount: Number(item.amount), type: item.type, category: item.category, sub: item.subCategory }));
    reading.question = data.clarificationQuestion ?? undefined;

    let saved = [];
    if (data.partialReady && data.classificationLogId) {
      const commit = await this.call("expense.commitPartialReading", { mutation: true, input: { classificationLogId: data.classificationLogId } }, device);
      this.judge(commit, `saving a partial reading of «${reading.text}»`);
      if (commit.ok) saved = items;
    } else if ((data.decision === "auto_save" || data.decision === "review") && items.length > 0) {
      // review: the person looks at the card and taps save; the simulation always accepts what was read.
      const save = () => this.save(items, sentence.text, data.classificationLogId, id, device);
      if (doubleTap) {
        const [first, second] = await Promise.all([save(), save()]);
        const ids = new Set([...(first.ids ?? []), ...(second.ids ?? [])]);
        if (first.ok && second.ok && ids.size > (first.ids?.length ?? 0)) {
          this.rec.find("bug", this.p.id, "a double tap on save booked the sentence twice", `«${reading.text}»: ids ${[...ids].join(", ")}`);
        }
        saved = first.ok || second.ok ? items : [];
        for (const savedId of ids) this.savedIds.push(savedId);
      } else {
        const result = await save();
        if (result.ok) {
          saved = items;
          this.savedIds.push(...result.ids);
        }
      }
    } else if (data.decision === "clarify" && data.clarificationId && this.aiLeft()) {
      await this.think(0.5);
      const answerText = sentence.amount ? `${sentence.amount} جنيه` : "مش فاكر";
      const answer = await this.call("expense.answerClarification", { mutation: true, input: { clarificationId: data.clarificationId, answer: answerText } }, device);
      this.judge(answer, `answering the question about «${reading.text}»`);
      reading.answered = answer.ok;
    }

    this.myTexts.add(sentence.text);
    const total = saved.reduce((sum, item) => sum + Number(item.amount), 0);
    this.savedTotal += total;
    reading.savedTotal = total;
    this.compare(sentence, reading, saved, data);
    this.rec.user(this.p.id).readings.push(reading);
  }

  async save(items, rawText, classificationLogId, id, device) {
    const payload = (item, clientRequestId) => {
      const body = {
        amount: Number(item.amount),
        type: item.type ?? "expense",
        category: item.category,
        rawText,
        source: item.source ?? "ai_parsed",
        clientRequestId,
      };
      if (item.subCategory) body.subCategory = item.subCategory;
      if (item.description) body.description = item.description;
      if (item.date) body.date = item.date;
      if (classificationLogId) body.classificationLogId = classificationLogId;
      if (item.readingItemId) body.readingItemId = item.readingItemId;
      if (item.direction) body.direction = item.direction;
      return body;
    };
    if (items.length === 1) {
      const result = await this.call("expense.create", { mutation: true, input: payload(items[0], id) }, device);
      this.judge(result, `saving «${rawText.slice(0, 40)}»`);
      return { ok: result.ok, ids: result.ok && result.data?.id ? [result.data.id] : [] };
    }
    const result = await this.call("expense.batchCreate", { mutation: true, input: items.map((item, index) => payload(item, `${id}:${index}`)) }, device);
    this.judge(result, `saving «${rawText.slice(0, 40)}» (${items.length} items)`);
    return { ok: result.ok, ids: result.ok ? (result.data?.ids ?? []) : [] };
  }

  /** Holds the app's reading against what a careful person would book. */
  compare(sentence, reading, saved, data) {
    const text = `«${reading.text}»`;
    const total = saved.reduce((sum, item) => sum + Number(item.amount), 0);
    const readTotal = reading.items.reduce((sum, item) => sum + item.amount, 0);
    if (sentence.expect === "save") {
      if (saved.length === 0 && reading.decision === "clarify") {
        this.rec.find("rough", this.p.id, `asked about a clear sentence: ${text}`, data.clarificationQuestion ?? "no question text");
      } else if (saved.length === 0) {
        this.rec.find("wrong", this.p.id, `nothing booked for a clear sentence: ${text}`, `decision ${reading.decision}, ${reading.items.length} items`);
      } else if (sentence.amount && Math.abs(total - sentence.amount) > 0.5) {
        this.rec.find("wrong", this.p.id, `wrong amount for ${text}`, `expected ${sentence.amount}, booked ${total}${sentence.note ? ` (${sentence.note})` : ""}`);
      } else if (sentence.type && saved.some((item) => (item.type ?? "expense") !== sentence.type)) {
        this.rec.find("wrong", this.p.id, `wrong type for ${text}`, `expected ${sentence.type}, booked ${saved.map((item) => item.type).join(", ")}`);
      }
    } else if (sentence.expect === "ask" && total > 0 && reading.decision !== "review") {
      // A reading shown for review was seen and confirmed by the person; only a silent save is wrong here.
      this.rec.find("wrong", this.p.id, `booked without asking: ${text}`, `booked ${total}${sentence.note ? ` (${sentence.note})` : ""}`);
    } else if (sentence.expect === "none" && (total > 0 || readTotal > 0)) {
      this.rec.find("wrong", this.p.id, `read money where there is none: ${text}`, `read ${readTotal}, booked ${total}`);
    }
  }

  // ----- the AI Center

  async ask(question) {
    if (!this.aiLeft()) return;
    const result = await this.call("chat.sendMessage", {
      mutation: true,
      input: { message: question, conversationId: this.conversationId, clientTurnId: requestId("turn") },
      timeoutMs: 90_000,
    });
    if (question.trim() === "") {
      if (result.ok) this.rec.find("rough", this.p.id, "the AI Center accepted an empty message", "it should refuse before calling the model");
      return;
    }
    if (!result.ok) return this.judge(result, `asking the AI Center «${question}»`);
    const data = result.data ?? {};
    if (typeof data.conversationId === "number") this.conversationId = data.conversationId;
    const reply = String(data.response ?? data.reply ?? data.message ?? data.content ?? data.text ?? "");
    if (!reply.trim()) this.rec.find("rough", this.p.id, `empty answer from the AI Center for «${question}»`, Object.keys(data).join(", "));
    // The AI Center's two non-answers: a menu of topics, and its generic "tell me the missing details".
    if (/محتاج منك بس توضحلي القيمة/.test(reply)) this.rec.find("bug", this.p.id, `the AI Center answered «${question}» with «محتاج منك بس توضحلي…» instead of an answer`, "the conversation is stuck on an earlier question until the person types «إلغاء»");
    else if (/^تحب أعرفك إيه بالظبط/.test(reply.trim())) this.rec.find("rough", this.p.id, `the AI Center answered «${question}» with a menu of topics`, "it did not understand a plain question");
    if (/user_id|userId|SELECT |stack|Error:/i.test(reply)) this.rec.find("bug", this.p.id, `the AI Center answer shows internals for «${question}»`, reply.slice(0, 200));
    // The app waits 30 s for any answer (mobile/app/lib/src/core/providers.dart); after that it says the network failed.
    if (result.ms > this.ctx.options.timeoutMs) this.rec.find("bug", this.p.id, `the AI Center took ${Math.round(result.ms / 1000)}s for «${question}»`, `the app gives up at ${this.ctx.options.timeoutMs / 1000}s and shows a network error, though the answer arrives`);
    else if (result.ms > 20_000) this.rec.find("rough", this.p.id, `the AI Center took ${Math.round(result.ms / 1000)}s for «${question}»`, "a person waits with a spinner");
  }

  // ----- commitments, budget, goal

  async addCommitments() {
    for (const fields of this.p.commitments) {
      const input = { startDay: cairoDay(3 + Math.floor(this.rand() * 20)), clientRequestId: requestId("cm").replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 60), ...fields };
      const result = await this.call("commitments.create", { mutation: true, input });
      this.judge(result, `adding the commitment «${fields.title}»`);
      if (result.ok && result.data?.id) this.commitmentIds.push(result.data.id);
      await this.think(0.7);
    }
    if (this.p.commitments.length > 0) {
      const overview = await this.call("commitments.overview");
      this.judge(overview, "opening commitments after adding");
    }
  }

  async churnCommitments() {
    if (this.commitmentIds.length === 0) return;
    const id = this.pick(this.commitmentIds);
    const paused = await this.call("commitments.setStatus", { mutation: true, input: { id, status: "paused" } });
    this.judge(paused, "pausing a commitment");
    await this.think(0.5);
    const resumed = await this.call("commitments.setStatus", { mutation: true, input: { id, status: "active" } });
    this.judge(resumed, "resuming a commitment");
    const detail = await this.call("commitments.detail", { input: { id } });
    this.judge(detail, "opening a commitment");
    const updated = await this.call("commitments.update", { mutation: true, input: { id, amount: 75 } });
    this.judge(updated, "changing a commitment's amount");
  }

  async planMoney() {
    if (this.p.budget) {
      const result = await this.call("budget.create", { mutation: true, input: { ...this.p.budget, periodStartDay: 1, alertThresholdPercent: 80 } });
      this.judge(result, "creating a budget");
    }
    if (this.p.goal) {
      const result = await this.call("goals.create", { mutation: true, input: this.p.goal });
      this.judge(result, "creating a goal");
    }
  }

  // ----- habits

  async editAndDelete() {
    if (this.savedIds.length === 0) return;
    const id = this.pick(this.savedIds);
    const read = await this.call("expense.getById", { input: { id } });
    this.judge(read, "opening a transaction");
    const edited = await this.call("expense.update", { mutation: true, input: { id, description: "اتعدلت من المحاكاة" } });
    this.judge(edited, "editing a transaction");
    if (this.p.habits.includes("delete") && this.savedIds.length > 1) {
      const gone = this.savedIds.pop();
      const result = await this.call("expense.delete", { mutation: true, input: { id: gone } });
      this.judge(result, "deleting a transaction");
      if (result.ok) {
        const again = await this.call("expense.getById", { input: { id: gone }, step: "expect-fail:read-deleted" });
        if (again.ok && again.data) this.rec.find("bug", this.p.id, "a deleted transaction can still be opened", `id ${gone}`);
      }
    }
  }

  /** The same sentence sent again after a lost answer, with the same request id, must not be booked twice. */
  async retryAfterLostAnswer(sentence) {
    if (!this.aiLeft()) return;
    const id = requestId("retry");
    const input = { text: sentence.text, inputChannel: "text", partialBooking: true, skipRestatementClarification: true, clientRequestId: id };
    // The first answer is "lost": the phone gives up after 50 ms and sends it again.
    await this.call("ai.parseExpense", { mutation: true, input, timeoutMs: 50, step: "expect-fail:lost-answer" });
    const parse = await this.call("ai.parseExpense", { mutation: true, input });
    if (!parse.ok) return this.judge(parse, "reading a retried sentence");
    const items = (parse.data?.items ?? []).filter((item) => Number(item.amount) > 0 && item.category);
    if (items.length === 0) return;
    const first = await this.save(items, sentence.text, parse.data.classificationLogId, id, 0);
    const second = await this.save(items, sentence.text, parse.data.classificationLogId, id, 0);
    const ids = new Set([...first.ids, ...second.ids]);
    if (first.ok && second.ok && ids.size > first.ids.length) {
      this.rec.find("bug", this.p.id, "a retried save with the same request id booked twice", `«${sentence.text}»`);
    }
    this.savedIds.push(...ids);
    this.myTexts.add(sentence.text);
  }

  async badInputs() {
    const expectRefused = async (what, path, opts, accept = ["BAD_REQUEST", "UNAUTHORIZED", "NOT_FOUND", "FORBIDDEN", "UNPROCESSABLE_CONTENT"]) => {
      const result = await this.call(path, { ...opts, step: `expect-fail:${what}` });
      // A friendly question back (an empty sentence) is a refusal too.
      if (result.ok && result.data?.decision === "clarify" && result.data?.clarificationQuestion) { await this.think(0.3); return; }
      if (result.ok) this.rec.find("bug", this.p.id, `accepted bad input: ${what}`, JSON.stringify(result.data)?.slice(0, 160));
      else if (result.code === "INTERNAL_SERVER_ERROR") this.rec.find("rough", this.p.id, `bad input (${what}) gets a server error, not a clear refusal`, "production shows «حصلت مشكلة عندنا. جرّب تاني.»");
      else if (!accept.includes(result.code)) this.judge(result, `bad input (${what})`);
      else if (/^\s*[[{]/.test(result.message ?? "")) this.rec.find("info", this.p.id, `refusal for ${what} is raw validation JSON`, "the app hides it and shows a generic message");
      await this.think(0.3);
    };
    await expectRefused("negative amount", "expense.create", { mutation: true, input: { amount: -50, type: "expense", category: "أكل وشرب", rawText: "سالب", clientRequestId: requestId("neg") } });
    await expectRefused("zero amount", "expense.create", { mutation: true, input: { amount: 0, type: "expense", category: "أكل وشرب", rawText: "صفر", clientRequestId: requestId("zero") } });
    await expectRefused("absurd amount", "expense.create", { mutation: true, input: { amount: 1e15, type: "expense", category: "أكل وشرب", rawText: "كتير", clientRequestId: requestId("huge") } });
    await expectRefused("month 13", "expense.getMonthlyStats", { input: { month: "2026-13" } });
    await expectRefused("text as an id", "expense.getById", { input: { id: "abc" } });
    await expectRefused("empty sentence", "ai.parseExpense", { mutation: true, input: { text: "", inputChannel: "text" } });
    await expectRefused("made-up token", "expense.list", { token: "not-a-real-session-token", input: { limit: 5 } });
    await expectRefused("no token", "expense.list", { token: null, input: { limit: 5 } });
    await expectRefused("commitment with no title", "commitments.create", { mutation: true, input: { shape: "recurring", kind: "subscription", amount: 10, recurrence: "monthly", startDay: "2026-02-30" } });
  }

  async wrongPassword() {
    const result = await this.call("localAuth.login", { mutation: true, token: null, input: { phone: this.phone, password: "wrong-password-123" }, step: "expect-fail:wrong-password" });
    if (result.ok) this.rec.find("bug", this.p.id, "signed in with a wrong password", "");
    else if (result.code !== "UNAUTHORIZED" && result.code !== "TOO_MANY_REQUESTS") this.judge(result, "a wrong password");
  }

  /** Someone else's transaction must be out of reach: not readable, not editable, not deletable. */
  async tryOtherPeoplesRows() {
    const others = [...this.ctx.registry.values()].filter((other) => other !== this && other.savedIds.length > 0);
    if (others.length === 0) return;
    const victim = this.pick(others);
    const id = victim.savedIds[0];
    const read = await this.call("expense.getById", { input: { id }, step: "expect-fail:other-user-read" });
    if (read.ok && read.data) this.rec.find("bug", this.p.id, `could read another person's transaction (${victim.p.id})`, `id ${id}`);
    const edit = await this.call("expense.update", { mutation: true, input: { id, description: "hacked by sim" }, step: "expect-fail:other-user-edit" });
    const remove = await this.call("expense.delete", { mutation: true, input: { id }, step: "expect-fail:other-user-delete" });
    const still = await victim.call("expense.getById", { input: { id } });
    if (!still.ok || !still.data) {
      this.rec.find("bug", this.p.id, `another person's transaction disappeared after a foreign delete (${victim.p.id})`, `id ${id}, delete answered ${remove.ok ? "ok" : remove.code}`);
    } else if (String(still.data.description ?? still.data.entry?.description ?? "").includes("hacked")) {
      this.rec.find("bug", this.p.id, `could edit another person's transaction (${victim.p.id})`, `id ${id}`);
    } else if (edit.ok || remove.ok) {
      this.rec.find("rough", this.p.id, "a foreign edit or delete answered ok without changing anything", `update ${edit.ok}, delete ${remove.ok}`);
    }
  }

  async twoDevices() {
    const tablet = await this.login("tablet");
    if (!tablet) return;
    const tabletIndex = this.devices.indexOf(tablet);
    const sessions = await this.call("session.listMine");
    this.judge(sessions, "listing my sessions");
    // Both devices at the same moment: one records, the other opens the app.
    const [first] = this.p.sentences;
    await Promise.all([this.record(first, { device: 0 }), this.openApp(tabletIndex)]);
    // The tablet deletes what the phone is about to edit.
    if (this.savedIds.length > 0) {
      const id = this.savedIds[this.savedIds.length - 1];
      const [removed, edited] = await Promise.all([
        this.call("expense.delete", { mutation: true, input: { id } }, tabletIndex),
        this.call("expense.update", { mutation: true, input: { id, description: "من الموبايل" }, step: "expect-fail:edit-while-deleted" }, 0),
      ]);
      this.judge(removed, "deleting on the tablet");
      if (!edited.ok && (edited.status >= 500 || edited.code === "INTERNAL_SERVER_ERROR")) {
        this.rec.find("bug", this.p.id, "editing a transaction the other device just deleted crashed", edited.message);
      }
      if (removed.ok) this.savedIds = this.savedIds.filter((saved) => saved !== id);
    }
    // Sign the phone out from the tablet: the phone's next call must be refused.
    const revoke = await this.call("session.revokeOthers", { mutation: true }, tabletIndex);
    this.judge(revoke, "signing out other devices");
    if (revoke.ok) {
      const after = await this.call("expense.list", { input: { limit: 5 }, step: "expect-fail:revoked-session" }, 0);
      if (after.ok) this.rec.find("bug", this.p.id, "a signed-out device still works", "session.revokeOthers did not end the phone's session");
      // Carry on from the tablet.
      this.devices = [tablet];
    }
  }

  // ----- the end of the run: does what the server holds match what this person did?

  async check() {
    const list = await this.call("expense.list", { input: { limit: 100 } });
    if (!list.ok) return this.judge(list, "final transaction list");
    const rows = (list.data?.items ?? []).map((row) => row.entry ?? row);
    const foreign = rows.filter((row) => row.rawText && !this.myTexts.has(row.rawText));
    if (foreign.length > 0) {
      const owners = [...this.ctx.registry.values()].filter((other) => other !== this && foreign.some((row) => other.myTexts.has(row.rawText))).map((other) => other.p.id);
      if (owners.length > 0) this.rec.find("bug", this.p.id, "sees another person's transactions", `${foreign.length} rows from ${owners.join(", ")}`);
    }
    const ids = rows.map((row) => row.id);
    if (new Set(ids).size !== ids.length) this.rec.find("bug", this.p.id, "the list shows the same transaction twice", "");
    this.rec.user(this.p.id).listed = rows.length;
    this.rec.user(this.p.id).bookedTotal = this.savedTotal;
  }

  // ----- a whole run

  async firstSession() {
    if (!(await this.signUp())) return;
    this.log(`signed up as ${this.phone}`);
    await this.openApp();
    await this.think();
    if (this.p.habits.includes("wrongPassword")) await this.wrongPassword();
    if (this.p.habits.includes("badInputs")) await this.badInputs();
    if (this.p.habits.includes("twoDevices")) await this.twoDevices();
    await this.planMoney();
    for (const sentence of this.p.sentences) {
      await this.record(sentence, { doubleTap: this.p.habits.includes("doubleSave") && this.rand() < 0.5 });
      await this.think();
      if (this.rand() < 0.3) await this.browse();
    }
    await this.addCommitments();
    if (this.p.habits.includes("commitmentChurn")) await this.churnCommitments();
    if (this.p.habits.includes("retry")) await this.retryAfterLostAnswer(this.p.sentences[0]);
    if (this.p.habits.includes("edit") || this.p.habits.includes("delete")) await this.editAndDelete();
    for (const question of this.p.questions) {
      await this.ask(question);
      await this.think();
    }
    if (this.p.habits.includes("badInputs")) await this.tryOtherPeoplesRows();
    this.log(`first session done (${this.rec.user(this.p.id).steps} calls, ${this.aiUsed} model calls)`);
  }

  async laterSession() {
    await this.openApp();
    const actions = ["record", "record", "browse", "browse", "ask", "edit"];
    const count = 2 + Math.floor(this.rand() * 4);
    for (let index = 0; index < count; index += 1) {
      const action = this.pick(actions);
      if (action === "record") await this.record(this.pick(this.p.sentences));
      else if (action === "browse") await this.browse();
      else if (action === "ask") await this.ask(this.pick(this.p.questions.filter((q) => q.trim())) ?? "صرفت كام؟");
      else if (action === "edit") await this.editAndDelete();
      await this.think();
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The report

function buildReport(ctx, people, startedAt) {
  const { recorder, options } = ctx;
  const order = { bug: 0, wrong: 1, rough: 2, info: 3 };
  const findings = [...recorder.findings].sort((a, b) => order[a.severity] - order[b.severity]);
  // The same finding from many people reads once, with who saw it.
  const grouped = new Map();
  for (const finding of findings) {
    const key = `${finding.severity}|${finding.title}`;
    const entry = grouped.get(key) ?? { ...finding, who: new Set(), count: 0 };
    entry.who.add(finding.who);
    entry.count += 1;
    grouped.set(key, entry);
  }
  const procedures = [...recorder.byPath.entries()]
    .map(([path, entry]) => ({ path, calls: entry.ok + entry.fail, fail: entry.fail, p50: percentile(entry.ms, 50), p95: percentile(entry.ms, 95), max: Math.max(...entry.ms), codes: entry.codes }))
    .sort((a, b) => b.p95 - a.p95);
  const perPerson = people.map((person) => {
    const user = recorder.user(person.p.id);
    const readings = user.readings;
    const mine = findings.filter((finding) => finding.who === person.p.id);
    return {
      id: person.p.id,
      name: person.p.name,
      about: person.p.about,
      blocked: person.blocked,
      calls: user.steps,
      failedCalls: user.failures,
      modelCalls: person.aiUsed,
      sentences: readings.length,
      booked: Math.round(person.savedTotal),
      bugs: mine.filter((finding) => finding.severity === "bug").length,
      wrong: mine.filter((finding) => finding.severity === "wrong").length,
      rough: mine.filter((finding) => finding.severity === "rough").length,
      readings,
    };
  });

  const lines = [];
  lines.push(`# Smart Spend: ${people.length} simulated people`);
  lines.push("");
  lines.push(`- Server: ${options.base}`);
  lines.push(`- Started ${startedAt.toISOString()}, ran ${Math.round((Date.now() - startedAt.getTime()) / 1000)} s, speed ×${options.speed}, seed ${options.seed}`);
  lines.push(`- Calls: ${procedures.reduce((sum, row) => sum + row.calls, 0)}; model-backed calls capped at ${options.aiCalls} per person`);
  lines.push("");
  lines.push("## Findings");
  lines.push("");
  if (grouped.size === 0) lines.push("Nothing broke and every reading matched.");
  for (const entry of grouped.values()) {
    lines.push(`- **${entry.severity}** ${entry.title}${entry.count > 1 ? ` ×${entry.count}` : ""} (${[...entry.who].join(", ")})${entry.detail ? `: ${String(entry.detail).replace(/\s+/g, " ").slice(0, 220)}` : ""}`);
  }
  lines.push("");
  lines.push("## Per person");
  lines.push("");
  lines.push("| Person | Calls | Failed | Model calls | Sentences | Booked EGP | Bugs | Wrong | Rough |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const row of perPerson) {
    lines.push(`| ${row.id} (${row.name})${row.blocked ? ` — blocked: ${row.blocked}` : ""} | ${row.calls} | ${row.failedCalls} | ${row.modelCalls} | ${row.sentences} | ${row.booked} | ${row.bugs} | ${row.wrong} | ${row.rough} |`);
  }
  lines.push("");
  lines.push("## Readings");
  lines.push("");
  lines.push("| Person | Sentence | Expected | Decision | Booked | Read as |");
  lines.push("| --- | --- | --- | --- | ---: | --- |");
  for (const row of perPerson) {
    for (const reading of row.readings) {
      const expected = reading.expect === "save" ? `${reading.expectedAmount ?? "?"} ${reading.expectedType ?? ""}` : reading.expect;
      const readAs = (reading.items ?? []).map((item) => `${item.amount} ${item.type} ${item.category}${item.sub ? "/" + item.sub : ""}`).join("; ") || reading.question || reading.outcome || "";
      lines.push(`| ${row.id} | ${reading.text.replace(/\|/g, "/").slice(0, 50)} | ${expected} | ${reading.decision ?? reading.outcome ?? ""} | ${reading.savedTotal ?? 0} | ${readAs.replace(/\|/g, "/").slice(0, 90)} |`);
    }
  }
  lines.push("");
  lines.push("## Speed per procedure (ms)");
  lines.push("");
  lines.push("| Procedure | Calls | Failed | p50 | p95 | Max | Failure codes |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | --- |");
  for (const row of procedures) {
    lines.push(`| ${row.path}${MODEL_CALLS.has(row.path) ? " (model)" : ""} | ${row.calls} | ${row.fail} | ${row.p50} | ${row.p95} | ${row.max} | ${Object.entries(row.codes).map(([code, n]) => `${code} ${n}`).join(", ")} |`);
  }
  lines.push("");
  lines.push("Failed counts include the calls that are meant to fail (bad input, wrong password, another person's rows); the findings above only list the ones that failed the wrong way.");
  return { markdown: lines.join("\n"), json: { options, startedAt, findings: [...grouped.values()].map((entry) => ({ ...entry, who: [...entry.who] })), perPerson, procedures } };
}

// ---------------------------------------------------------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!isLocal(options.base) && !options.allowRemote) {
    console.error(`Refusing to run against ${options.base}: it signs up accounts and writes rows. Use a local server on a throwaway database, or pass --allow-remote if this really is a test server.`);
    process.exit(2);
  }
  const recorder = new Recorder();
  const ctx = { options, recorder, api: new Api(options.base, options.timeoutMs, recorder), registry: new Map() };

  // A public procedure, not /health: the dev server (npm run dev) hands only /api/* to the API.
  const health = await fetch(new URL("/api/trpc/localAuth.getVerificationSettings", options.base), { signal: AbortSignal.timeout(30_000) }).catch((error) => error);
  if (health instanceof Error || !health.ok) {
    console.error(`The API at ${options.base} does not answer (${health instanceof Error ? health.message : health.status}). Start it first: npm run dev`);
    process.exit(3);
  }

  const chosen = allPersonas.filter((persona) => !options.only || options.only.includes(persona.id));
  const people = chosen.map((persona, index) => new Person(persona, ctx, index));
  const startedAt = new Date();
  const until = options.minutes > 0 ? Date.now() + options.minutes * 60_000 : 0;
  console.log(`${people.length} people against ${options.base}${until ? ` for ${options.minutes} min` : ", one session each"} (seed ${options.seed})`);

  await Promise.all(
    people.map(async (person, index) => {
      // People do not all open the app in the same millisecond.
      await sleep((index * 700) / options.speed);
      try {
        await person.firstSession();
        while (until && Date.now() < until && !person.blocked) {
          await sleep(((30_000 + person.rand() * 120_000)) / options.speed);
          if (Date.now() >= until) break;
          await person.laterSession();
        }
        if (!person.blocked) await person.check();
      } catch (error) {
        recorder.find("bug", person.p.id, "the simulation itself crashed for this person", String(error?.stack ?? error).slice(0, 400));
      }
    }),
  );

  const report = buildReport(ctx, people, startedAt);
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
  const outDir = resolve(options.out ?? join(".agents", "sim", stamp));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "results.json"), JSON.stringify(report.json, null, 2));
  writeFileSync(join(outDir, "report.md"), report.markdown);
  const counts = report.json.findings.reduce((acc, finding) => ({ ...acc, [finding.severity]: (acc[finding.severity] ?? 0) + 1 }), {});
  console.log(`\nDone. Findings: ${counts.bug ?? 0} bugs, ${counts.wrong ?? 0} wrong readings, ${counts.rough ?? 0} rough edges, ${counts.info ?? 0} notes.`);
  console.log(`Report: ${join(outDir, "report.md")}`);
  process.exitCode = (counts.bug ?? 0) > 0 ? 1 : 0;
}

await main();
