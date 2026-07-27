import { z } from "zod";

/**
 * Environment configuration.
 *
 * Parsed once, validated eagerly, and exported as a frozen object. Invalid
 * configuration fails fast at boot with an actionable message rather than
 * surfacing as a mystery 500 on the first request.
 */

const PLACEHOLDER_TOKENS = new Set([
  "dev-token-change-me",
  "changeme",
  "change-me",
  "password",
  "admin",
  "secret",
  "token",
]);

const booleanish = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .refine((v) => ["true", "false", "1", "0", "yes", "no"].includes(v), {
    message: "expected a boolean-like value (true/false)",
  })
  .transform((v) => v === "true" || v === "1" || v === "yes");

const positiveInt = (max: number) =>
  z
    .string()
    .regex(/^\d+$/, "expected a positive integer")
    .transform(Number)
    .refine((n) => n > 0 && n <= max, `expected a value between 1 and ${max}`);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  ADMIN_TOKEN: z.string().min(1, "ADMIN_TOKEN must not be empty").default("dev-token-change-me"),
  SESSION_SECRET: z.string().min(16).optional(),
  HOOKWELL_DB_PATH: z.string().min(1).default("./data/hookwell.db"),
  MAX_REQUESTS_PER_ENDPOINT: positiveInt(1_000_000).default("500"),
  MAX_BODY_BYTES: positiveInt(64 * 1024 * 1024).default(String(1024 * 1024)),
  CAPTURE_RATE_LIMIT: positiveInt(1_000_000).default("120"),
  FORWARD_ALLOW_PRIVATE: booleanish.default("true"),

  /* ── Multi-tenant settings (Hookwell 2.0) ─────────────────────────────── */

  /** The account ADMIN_TOKEN signs in as, for self-hosted installs. */
  BOOTSTRAP_EMAIL: z.string().trim().min(3).default("admin@localhost"),

  /** Public origin, used to build links in invitation and reset emails. */
  APP_URL: z.string().trim().url().optional(),

  /** Open registration. Off by default so a self-hosted instance is not a signup form. */
  ALLOW_SIGNUP: booleanish.default("false"),

  /* SMTP — optional. Without it, email notifications are disabled and links are
     surfaced in the UI and logs instead of silently going nowhere. */
  SMTP_HOST: z.string().trim().min(1).optional(),
  SMTP_PORT: positiveInt(65535).default("587"),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: z.string().trim().min(3).default("hookwell@localhost"),
  SMTP_SECURE: booleanish.default("false"),
});

function parseEnv() {
  const parsed = schema.safeParse(process.env);

  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${detail}\n\nSee .env.example.`);
  }

  return Object.freeze(parsed.data);
}

export type Env = z.infer<typeof schema>;

export const env: Env = parseEnv();

export const isProduction = env.NODE_ENV === "production";
export const isTest = env.NODE_ENV === "test";

/** True while `next build` is collecting page data, as opposed to serving traffic. */
export const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";

export function isWeakAdminToken(token: string): boolean {
  return token.length < 16 || PLACEHOLDER_TOKENS.has(token.toLowerCase());
}

/**
 * Refuse to serve production traffic with a default or trivially guessable
 * admin token (FR-A4).
 *
 * Deliberately *not* run at module load: `next build` evaluates every route
 * module with NODE_ENV=production to collect page data, and a secret that only
 * exists at runtime must not be required to compile an image. This runs from
 * `instrumentation.ts` at server start instead, so a misconfigured deployment
 * fails immediately and loudly — before it can accept a single request.
 */
export function assertProductionSecrets(): void {
  if (!isProduction || isBuildPhase) return;

  if (isWeakAdminToken(env.ADMIN_TOKEN)) {
    throw new Error(
      "Refusing to start: ADMIN_TOKEN must be a strong, non-default value of at least " +
        "16 characters in production. Generate one with `openssl rand -hex 24`.",
    );
  }
}
