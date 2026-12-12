#!/usr/bin/env node
// A stand-in AI model for the simulation, so the 10 people can record and chat without a real provider key.
//
// It speaks the OpenAI-compatible protocol (POST /v1/chat/completions) that the API already uses for any provider an
// admin adds, and answers after a delay like a real hosted model's. It is not smart: it reads amounts with a few
// patterns and picks a category from keywords. So it tests everything AROUND the model (the reading guard, saving,
// clarifying, the AI Center's plumbing, timeouts, many people at once), not the model's understanding. Wrong readings
// in a run with this model say nothing about the real model.
//
//   node scripts/sim/fake-model.mjs [port]            (default 3998)
//   FAKE_MODEL_READ_MS=700-1800 FAKE_MODEL_CHAT_MS=1500-4500 node scripts/sim/fake-model.mjs
//   FAKE_MODEL_SLOW=0.05  one call in twenty takes 25-40 s, like a provider having a bad minute
//
// Point the API at it with: node --import tsx scripts/sim/use-fake-model.ts (adds it in the local database).
import { createServer } from "node:http";

const port = Number(process.argv[2] || process.env.FAKE_MODEL_PORT || 3998);
const range = (spec, fallback) => {
  const [lo, hi] = String(spec || fallback).split("-").map(Number);
  return [lo, Number.isFinite(hi) ? hi : lo];
};
const READ_MS = range(process.env.FAKE_MODEL_READ_MS, "700-1800");
const CHAT_MS = range(process.env.FAKE_MODEL_CHAT_MS, "1500-4500");
const SLOW_SHARE = Number(process.env.FAKE_MODEL_SLOW || 0);
// Hosted models cache a long instruction they saw a moment ago and bill it at a fraction (Gemini's implicit caching,
// OpenAI's prompt caching). On by default; FAKE_MODEL_CACHE=0 shows the cost when every call misses.
const CACHE = process.env.FAKE_MODEL_CACHE !== "0";
const CACHE_MS = 5 * 60_000;
const seenPrompts = new Map();
const between = ([lo, hi]) => lo + Math.random() * (hi - lo);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stats = { reading: 0, chat: 0, other: 0, slow: 0, promptTokens: { reading: 0, chat: 0, other: 0 } };

/** About how many tokens a text costs: Latin text runs near 4 characters a token, Arabic nearer 2.5. */
function tokensOf(text) {
  const nonLatin = (text.match(/[^\x00-\x7F]/g) || []).length;
  return Math.ceil((text.length - nonLatin) / 4 + nonLatin / 2.5);
}

const ARABIC_DIGITS = /[٠-٩]/g;
const ascii = (text) => text.replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x660));
const WORD_NUMBERS = {
  الفين: 2000, الف: 1000, ألف: 1000, خمسمية: 500, ميتين: 200, ميه: 100, مية: 100, تلاتمية: 300, ربعمية: 400,
  خمسين: 50, عشرين: 20, تلاتين: 30, اربعين: 40, ستين: 60, سبعين: 70, تمانين: 80, تسعين: 90, عشرة: 10, خمسة: 5,
};
const THOUSANDS = "(?:الاف|آلاف|ألاف|الف|ألف)";

/** Amounts in a sentence, as a person means them: «3 الاف و 200» is 3200, «150 الف» is 150000, «الفين وخمسمية» 2500. */
function amountsOf(sentence) {
  const plain = ascii(sentence);
  const withRest = plain.match(new RegExp(`(\\d+)\\s*${THOUSANDS}\\s*و\\s*(\\d+)`));
  if (withRest) return [Number(withRest[1]) * 1000 + Number(withRest[2])];
  const digits = [...plain.matchAll(new RegExp(`-?\\d+(?:\\.\\d+)?(\\s*${THOUSANDS})?`, "g"))]
    .map((m) => Math.abs(parseFloat(m[0])) * (m[1] ? 1000 : 1));
  if (digits.length) return digits;
  const words = plain.split(/\s+|(?<=\S)و/).map((word) => word.replace(/^و/, ""));
  const total = words.reduce((sum, word) => sum + (WORD_NUMBERS[word] ?? 0), 0);
  return total ? [total] : [];
}

const INCOME = [
  [/مرتب|راتب|salary/i, "salary", "income"],
  [/upwork|client|فريلانس|payment|قبضت/i, "business_income", "income"],
  [/ادتني|اديتني|مصروف|عيدية/, "gifts_received", "income"],
  [/مرتجع|رجعلي|refund/i, "shopping", "refund"],
];
const SPEND = [
  [/netflix|شاهد|spotify|اسبوتيفاي|chatgpt|figma|اشتراك/i, "subscriptions"],
  [/كهربا|مياه|غاز|فاتورة|نت|we|رصيد|شحن/i, "bills"],
  [/ايجار|إيجار/, "housing"],
  [/مواصلات|ميكروباص|توك توك|اوبر|أوبر|uber|كريم/i, "transport"],
  [/بنزين|عربية/, "car"],
  [/غدا|فطار|عشا|اكل|أكل|ساندوتش|قهوة|kfc|طلبات|شاي/i, "dining"],
  [/سوبرماركت|كرفور|خضار|لحمة|عيش|بقالة/, "groceries"],
  [/صيدلية|دكتور|علاج|كشف/, "health"],
  [/مدرسة|ملازم|جامعة|كورس/, "education"],
  [/جيم|كوافير|حلاق/, "personal_care"],
  [/هدية|عيد ميلاد/, "gifts_occasions"],
  [/سجاير|سجائر|sagayer/i, "smoking"],
  [/قسط|فاليو|عمولة|بنك/, "financial_fees"],
  [/جمعية|الجمعية/, "gam3eya"],
  [/توفير/, "own_money"],
  [/حولت|انستاباي|اديت/, "people_transfer"],
];

function readSentence(sentence) {
  const amounts = amountsOf(sentence);
  const income = INCOME.find(([pattern]) => pattern.test(sentence));
  const spend = SPEND.find(([pattern]) => pattern.test(sentence));
  const event = (quote, amount) => {
    const kind = income ? income[2] : spend?.[1] === "gam3eya" ? "gam3eya" : spend?.[1] === "own_money" ? "own_transfer" : spend?.[1] === "people_transfer" ? "personal_transfer" : "spending";
    return {
      q: quote,
      a: amount,
      k: kind,
      f: income ? "in" : "out",
      c: income ? income[1] : spend?.[1] || "misc",
      s: "other",
      w: quote.replace(/[\d٠-٩.,-]+/g, "").replace(/\s+/g, " ").trim().slice(0, 40),
      p: "",
      pr: "none",
      pl: "",
      db: amount > 0 ? (spend || income ? "none" : "category") : "amount",
    };
  };
  if (!amounts.length) return { e: [event(sentence, 0)], ask: "دفعت كام؟", about: "amount" };
  // Several items, each with its own amount after «ب»: one event each.
  const clauses = sentence.split(/\sو(?=\S)|[،,]/).filter((part) => /\d|[٠-٩]/.test(part));
  if (clauses.length > 1 && clauses.length === amounts.length && !/لتر|VIP/i.test(sentence)) {
    return { e: clauses.map((part, i) => event(part.trim(), amounts[i])) };
  }
  // One event: the largest amount; the other numbers are labelled, as the prompt asks a model to.
  const amount = Math.max(...amounts);
  const others = [...ascii(sentence).matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]).filter((t) => Number(t) !== amount);
  const numbers = others.map((t) => ({ t, r: new RegExp(`${t}\\s*(?:لتر|كيلو|كيلو جرام|علبة)`).test(ascii(sentence)) ? "quantity" : "label" }));
  return { e: [event(sentence, amount)], ...(numbers.length ? { n: numbers } : {}) };
}

/** Any other structured request: the smallest value its schema accepts. */
function fromSchema(schema) {
  if (!schema || typeof schema !== "object") return null;
  if (schema.enum) return schema.enum[0];
  switch (schema.type) {
    case "object": {
      const out = {};
      for (const key of schema.required || Object.keys(schema.properties || {})) out[key] = fromSchema(schema.properties?.[key]);
      return out;
    }
    case "array": return [];
    case "number": case "integer": return 0;
    case "boolean": return false;
    default: return "";
  }
}

function answer(body) {
  const messages = body.messages || [];
  const user = [...messages].reverse().find((m) => m.role === "user");
  const userText = typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "");
  const schema = body.response_format?.json_schema?.schema;
  const sentence = userText.match(/SENTENCE: «([\s\S]*)»/)?.[1];
  if (sentence !== undefined) {
    stats.reading++;
    return { kind: "reading", content: JSON.stringify(readSentence(sentence)) };
  }
  if (body.response_format) {
    stats.other++;
    return { kind: "other", content: JSON.stringify(schema ? fromSchema(schema) : {}) };
  }
  stats.chat++;
  const question = userText.slice(0, 80);
  return { kind: "chat", content: `ده رد تجريبي من موديل المحاكاة على سؤالك: «${question}». الموديل الحقيقي هيرد هنا من بياناتك.` };
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url?.endsWith("/models")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "sim-model", object: "model" }] }));
    return;
  }
  if (req.method === "GET" && req.url === "/stats") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(stats));
    return;
  }
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let body;
  try { body = JSON.parse(raw); } catch { res.writeHead(400).end("{}"); return; }
  const reply = answer(body);
  const slow = SLOW_SHARE > 0 && Math.random() < SLOW_SHARE;
  if (slow) stats.slow++;
  await sleep(slow ? 25_000 + Math.random() * 15_000 : between(reply.kind === "chat" ? CHAT_MS : READ_MS));
  // Counted from what the model reads (the messages and any tool list), as a provider would, not from the JSON around it.
  const promptTokens = tokensOf((body.messages || []).map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n"))
    + (body.tools ? tokensOf(JSON.stringify(body.tools)) : 0);
  const completionTokens = tokensOf(reply.content);
  stats.promptTokens[reply.kind] += promptTokens;
  const system = (body.messages || []).find((m) => m.role === "system");
  const systemText = typeof system?.content === "string" ? system.content : JSON.stringify(system?.content ?? "");
  const systemTokens = tokensOf(systemText);
  const lastSeen = seenPrompts.get(systemText);
  seenPrompts.set(systemText, Date.now());
  const cachedTokens = CACHE && systemTokens >= 1024 && lastSeen && Date.now() - lastSeen < CACHE_MS ? systemTokens : 0;
  stats.cachedTokens = (stats.cachedTokens || 0) + cachedTokens;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({
    id: `sim-${Date.now()}`,
    object: "chat.completion",
    model: body.model || "sim-model",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: reply.content } }],
    usage: {
      prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: cachedTokens },
    },
  }));
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Stand-in model on http://127.0.0.1:${port}/v1 (reading ${READ_MS.join("-")} ms, chat ${CHAT_MS.join("-")} ms, slow share ${SLOW_SHARE}, caching ${CACHE ? "on" : "off"})`);
});
