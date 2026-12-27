import { z } from "zod";
import { readProxyList } from "./proxy-list";

const envSchema = z.object({
  // Database
  DATABASE_URL: z.string().min(1),
  /** Optional separate connection fields (used by Compose so passwords with reserved URL characters need no encoding). */
  DB_HOST: z.string().optional(),
  DB_PORT: z.string().optional(),
  DB_USER: z.string().optional(),
  DB_PASSWORD: z.string().optional(),
  DB_NAME: z.string().optional(),
  /** How long one read may run in the database, in milliseconds; 0 is no limit (a process that only runs jobs). */
  DB_READ_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(10_000),
  /** How long a caller waits for a database connection, and for one statement, before it is answered; 0 is no limit. */
  DB_POOL_WAIT_MS: z.coerce.number().int().min(0).max(600_000).default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(0).max(600_000).default(20_000),

  // Google OAuth
  GOOGLE_CLIENT_ID: z.string().min(1),
  GOOGLE_CLIENT_SECRET: z.string().min(1),
  GOOGLE_REDIRECT_URI: z
    .string()
    .default("http://localhost:3000/api/auth/google/callback"),
  // The OAuth client ids of the mobile app (decision 0022), comma-separated (the store build and the dev build
  // have one each). `auth.signInWithGoogle` accepts only ID tokens issued to one of them; unset, it refuses all.
  GOOGLE_ANDROID_CLIENT_IDS: z.string().optional(),
  GOOGLE_IOS_CLIENT_IDS: z.string().optional(),

  // JWT
  JWT_SECRET: z.string().min(1),

  // The secret that seals the provider keys saved in the admin console (api/lib/provider-key-crypto.ts). Unset,
  // they are sealed with JWT_SECRET and rotating it loses them. During a rotation the old value goes in
  // AI_GATEWAY_SECRET_PREVIOUS until the console shows no key left on it.
  AI_GATEWAY_SECRET: z.string().optional(),
  AI_GATEWAY_SECRET_PREVIOUS: z.string().optional(),

  // AI
  GEMINI_API_KEY: z.string().min(1),
  GEMINI_MODEL_FREE: z.string().default("gemini-3.1-flash-lite"),
  GEMINI_MODEL_PRO: z.string().default("gemini-3.5-flash"),
  GEMINI_MODEL_REPORTS: z.string().default("gemini-3.8-flash"),
  GROQ_API_KEY: z.string().optional(),
  FIREWORKS_API_KEY: z.string().optional(),
  NVIDIA_API_KEY: z.string().optional(),

  // App
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.string().default("3000"),
  APP_URL: z.string().default("http://localhost:5173"),
  /** Business-calendar timezone; persistence remains UTC. */
  APP_TIMEZONE: z.string().default("Africa/Cairo"),
  // FRONTEND_URL: when frontend is deployed separately (e.g. https://app.smartspend.app)
  // If not set, falls back to APP_URL for backward-compat monorepo mode
  FRONTEND_URL: z.string().optional(),
  // Extra exact browser origins, comma-separated; never wildcard tunnel domains.
  ALLOWED_ORIGINS: z.string().optional(),

  // Owner
  OWNER_EMAIL: z.string().optional(),

  // Billing (Paymob) — optional until production wiring is complete
  PAYMOB_API_KEY: z.string().optional(),
  PAYMOB_INTEGRATION_ID: z.string().optional(),
  PAYMOB_IFRAME_ID: z.string().optional(),
  PAYMOB_HMAC_SECRET: z.string().optional(),
  /** When "true", allows demo transaction ids in `pro.upgrade` (never enable in production). */
  BILLING_SIMULATE: z.enum(["true", "false"]).optional(),
  // Store Billing
  /** Service account JSON with access to the Play Developer API. */
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z.string().optional(),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().default("com.smartspend.app"),
  /** The audience and the service account set on the Pub/Sub push subscription. */
  GOOGLE_PLAY_PUBSUB_AUDIENCE: z.string().optional(),
  GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT: z.string().optional(),
  APPLE_STORE_BILLING_ENABLED: z.enum(["true", "false"]).optional(),
  APPLE_BUNDLE_ID: z.string().default("com.smartspend.app"),
  /** App Store Connect's In-App Purchase key, with which the server asks Apple about a subscription. */
  APPLE_IAP_ISSUER_ID: z.string().optional(),
  APPLE_IAP_KEY_ID: z.string().optional(),
  /** The key's .p8 text; line breaks may be written as \n. */
  APPLE_IAP_PRIVATE_KEY: z.string().optional(),
  /** Comma-separated accounts (`local:id`, `oauth:id`, email, or phone) allowed to unlock Pro via store sandbox/test purchases. */
  STORE_TEST_ACCOUNTS: z.string().optional(),
  // Bot & Abuse Protection (Cloudflare Turnstile)
  TURNSTILE_SECRET_KEY: z.string().optional(),
  TRUST_PROXY: z.string().optional(),
  // Forwarded client IPs are accepted only from loopback or one of these peers: addresses or ranges ("172.16.0.0/12").
  TRUSTED_PROXY_IPS: z
    .string()
    .optional()
    .superRefine((value, ctx) => {
      const { unreadable } = readProxyList(value ?? "");
      if (unreadable.length) ctx.addIssue({ code: "custom", message: `not an address or a range: ${unreadable.join(", ")}` });
    }),
  TRUSTED_PROXY_HEADER: z
    .enum(["x-forwarded-for", "x-real-ip", "cf-connecting-ip"])
    .default("x-forwarded-for"),
  /** Optional comma-separated IP addresses or CIDRs allowed to reach `/admin` and staff procedures; unset allows any IP. */
  ADMIN_ALLOWED_IPS: z
    .string()
    .optional()
    .superRefine((value, ctx) => {
      const { unreadable } = readProxyList(value ?? "");
      if (unreadable.length) ctx.addIssue({ code: "custom", message: `not an address or a range: ${unreadable.join(", ")}` });
    }),
  /** How many hours a staff second-step verification stays open on one session before asking for a new code. */
  STAFF_SESSION_HOURS: z.coerce.number().int().min(1).max(24).default(8),
  // Prefer a dedicated secret. JWT_SECRET is a backwards-compatible fallback.
  RATE_LIMIT_KEY_SECRET: z.string().min(16).optional(),
  LOGIN_IP_MAX_FAILURES: z.coerce.number().int().min(10).max(1_000).default(50),
  LOGIN_IP_BURST_MAX_FAILURES: z.coerce
    .number()
    .int()
    .min(5)
    .max(100)
    .default(10),
  LOGIN_ACCOUNT_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_PAIR_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
  /**
   * The website (the PWA in `src/`, built to `dist/public`) is parked (decision 0050): the server serves the phone
   * apps' API and the admin console only. "true" serves a website build again.
   */
  SERVE_WEB_APP: z.enum(["true", "false"]).default("false"),
  /** Background jobs are opt-in in development and explicit in production. */
  ENABLE_CRONS: z.enum(["true", "false"]).optional(),
  REDIS_URL: z.string().optional(),
  AI_ALLOW_MEMORY_CACHE_IN_PRODUCTION: z.enum(["true", "false"]).optional(),
  SENTRY_DSN: z.string().optional(),
  /**
   * Where an alert to the admins also goes, so that it rings: a webhook that takes `{"text": "…"}` (Slack, Mattermost,
   * or Telegram's sendMessage with the chat in the address). Unset, alerts stay in the app.
   */
  ALERT_WEBHOOK_URL: z.string().url().optional().or(z.literal("").transform(() => undefined)),
  /** The address people without the app write to, shown on the public privacy and account-deletion pages. */
  SUPPORT_EMAIL: z.string().email().optional().or(z.literal("").transform(() => undefined)),
  /** The WhatsApp number people write to for help, international digits without "+" (2010...). */
  SUPPORT_WHATSAPP: z.string().regex(/^\d{8,15}$/).optional().or(z.literal("").transform(() => undefined)),
  /** Share of requests Sentry traces and profiles, 0 to 1. */
  SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0.1),

  // Web Push without Firebase. The public key is also built into the web app as VITE_VAPID_PUBLIC_KEY.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default("mailto:contact@smartspend.com"),

  // WhatsApp Business Platform, Meta's Cloud API (decision 0038). Without the token and the phone number id nothing is
  // sent; without the app secret and the verify token the webhook refuses everything.
  WHATSAPP_CLOUD_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_CLOUD_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_CLOUD_WABA_ID: z.string().optional(),
  WHATSAPP_CLOUD_APP_SECRET: z.string().optional(),
  WHATSAPP_CLOUD_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_CLOUD_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v23.0"),

  // Firebase FCM
  FIREBASE_PROJECT_ID: z.string().optional(),
  FIREBASE_CLIENT_EMAIL: z.string().optional(),
  FIREBASE_PRIVATE_KEY: z.string().optional(),

  // Storage & Observability
  LOG_SLOW_QUERIES: z.enum(["true", "false"]).default("true"),
  SLOW_QUERY_THRESHOLD_MS: z.coerce.number().default(100),
});

/** Shortest secret production accepts: JWT_SECRET signs every session, so a guessable one lets anyone sign in as anyone. */
export const MIN_PRODUCTION_SECRET_LENGTH = 32;

const PRODUCTION_SECRETS = ["JWT_SECRET", "AI_GATEWAY_SECRET", "RATE_LIMIT_KEY_SECRET"] as const;

export function parseServerEnv(source: NodeJS.ProcessEnv) {
  return envSchema
    .superRefine((value, ctx) => {
      if (value.NODE_ENV !== "production") return;
      if (value.BILLING_SIMULATE === "true") {
        ctx.addIssue({
          code: "custom",
          path: ["BILLING_SIMULATE"],
          message: "BILLING_SIMULATE grants paid plans without payment and cannot be on in production",
        });
      }
      for (const key of PRODUCTION_SECRETS) {
        const secret = value[key];
        if (secret !== undefined && secret.length < MIN_PRODUCTION_SECRET_LENGTH) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} must be at least ${MIN_PRODUCTION_SECRET_LENGTH} random characters in production`,
          });
        }
      }
    })
    .parse(source);
}

export const env = parseServerEnv(process.env);
