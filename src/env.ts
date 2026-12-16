import "server-only";

import { z } from "zod";
import {
  assertExpectedSupabaseProject,
  resolvePropLinkEnvironment,
} from "@/lib/supabase/project-guard";

const optionalString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);
const optionalUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().url().optional(),
);
const optionalSecret = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(32).optional(),
);
const optionalEnum = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), z.enum(values).optional());

const optionalPositiveInt = z.preprocess(
  (value) => (value === "" || value === undefined ? undefined : Number(value)),
  z.number().int().positive().optional(),
);

const booleanEnv = z.preprocess((value) => {
  if (value === undefined || value === "") return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}, z.boolean().optional());

/**
 * A production build that is not the hosted demo (ADR-076). Mock providers,
 * the dev mail inbox and demo prices are refused when this is true.
 */
function isStrictProduction(
  nodeEnv: string | undefined,
  propLinkEnv: string | undefined,
) {
  return nodeEnv === "production" && propLinkEnv !== "demo";
}

/**
 * ADR-109: the legally gated v3.0 features. Each is on outside production
 * and off in production until explicitly switched on after sign-off.
 */
export function resolveLegalGates(
  given: {
    LEAD_COMPETITION_ENABLED?: boolean;
    SOLICITOR_COMPETITION_ENABLED?: boolean;
    CO_INVESTOR_OFFERS_ENABLED?: boolean;
  },
  strictProduction: boolean,
) {
  return {
    LEAD_COMPETITION_ENABLED: given.LEAD_COMPETITION_ENABLED ?? !strictProduction,
    SOLICITOR_COMPETITION_ENABLED:
      given.SOLICITOR_COMPETITION_ENABLED ?? !strictProduction,
    CO_INVESTOR_OFFERS_ENABLED: given.CO_INVESTOR_OFFERS_ENABLED ?? !strictProduction,
  };
}

const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PROPLINK_ENV: optionalEnum(["development", "staging", "production", "demo"]),
    PROPLINK_LOCAL_SUPABASE_PROJECT_REF: optionalString,
    DATABASE_URL: optionalString,
    DIRECT_URL: optionalString,
    AUTH_SECURITY_SECRET: optionalSecret,
    APP_ORIGIN: optionalUrl,
    NEXT_PUBLIC_SUPABASE_URL: optionalUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: optionalString,
    SUPABASE_SERVICE_ROLE_KEY: optionalSecret,
    EMAIL_FROM: optionalString,
    RATE_LIMIT_PROVIDER: optionalEnum(["memory", "upstash"]),
    UPSTASH_REDIS_REST_URL: optionalUrl,
    UPSTASH_REDIS_REST_TOKEN: optionalString,
    EMAIL_PROVIDER: optionalEnum(["mock", "resend"]),
    RESEND_API_KEY: optionalString,
    TURNSTILE_PROVIDER: optionalEnum(["mock", "cloudflare"]),
    TURNSTILE_ENABLED: booleanEnv,
    TURNSTILE_SECRET_KEY: optionalString,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalString,
    STORAGE_PROVIDER: optionalEnum(["mock", "s3"]),
    UPLOADS_ENABLED: booleanEnv,
    S3_BUCKET: optionalString,
    S3_QUARANTINE_BUCKET: optionalString,
    S3_PRIVATE_BUCKET: optionalString,
    MALWARE_SCANNER_PROVIDER: optionalEnum(["mock", "clamav"]),
    MALWARE_SCANNER_URL: optionalUrl,
    MALWARE_SCANNER_TOKEN: optionalString,
    COMPANIES_HOUSE_PROVIDER: optionalEnum(["mock", "companies_house"]),
    COMPANIES_HOUSE_API_KEY: optionalString,
    KYC_PROVIDER: optionalEnum(["mock", "sumsub"]),
    SUMSUB_APP_TOKEN: optionalString,
    SUMSUB_SECRET_KEY: optionalString,
    SUMSUB_WEBHOOK_SECRET: optionalString,
    SUMSUB_LEVEL_NAME: optionalString,
    STRIPE_PROVIDER: optionalEnum(["mock", "stripe"]),
    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: optionalString,
    AI_PROVIDER: optionalEnum(["mock", "anthropic", "disabled"]),
    // V3-6 (ADR-105): booked calls. No live provider is chosen yet (OD-62),
    // so production keeps calls off.
    CALLS_PROVIDER: optionalEnum(["mock", "disabled"]),
    // V3-6 (ADR-107): web push. The live sender needs VAPID keys (BLOCKERS),
    // so production keeps push off.
    PUSH_PROVIDER: optionalEnum(["mock", "disabled"]),
    // Phase 4 Task 6 (ADR-048): e-signature. Default Dropbox Sign [OWNER confirms].
    ESIGN_PROVIDER: optionalEnum(["mock", "dropbox_sign"]),
    ESIGN_API_KEY: optionalString,
    ESIGN_CLIENT_ID: optionalString,
    ESIGN_WEBHOOK_SECRET: optionalString,
    ESIGN_TEST_MODE: booleanEnv,
    // Phase 5 Task 3 (ADR-056): maps. Mock until the Google keys exist (H2.2).
    MAPS_PROVIDER: optionalEnum(["mock", "google"]),
    // ADR-083: postcode → area lookup. postcodes.io is keyless; tests use the mock.
    POSTCODE_LOOKUP_PROVIDER: optionalEnum(["mock", "postcodes_io"]),
    GOOGLE_MAPS_SERVER_KEY: optionalString,
    GOOGLE_MAPS_BROWSER_KEY: optionalString,
    GOOGLE_MAPS_API_KEY: optionalString,
    // Phase 5 Task 3: Vercel Cron sends it as a Bearer token to /api/jobs/* (H5.5).
    CRON_SECRET: optionalSecret,
    ANTHROPIC_API_KEY: optionalString,
    AI_MODEL: optionalString,
    AI_DAILY_TOKEN_BUDGET_PER_USER: optionalPositiveInt,
    AI_GLOBAL_DAILY_BUDGET: optionalPositiveInt,
    SENTRY_DSN: optionalUrl,
    NEXT_PUBLIC_SENTRY_DSN: optionalUrl,
    FINANCIAL_PROMOTIONS_REVIEWED: booleanEnv,
    FLIPPER_FLOWS_ENABLED: booleanEnv,
    SYNDICATE_PAYMENTS_ENABLED: booleanEnv,
    // ADR-087 (OD-44): card payments of solicitor invoices, off until the owner
    // and compliance sign-off (H-task in docs/HUMAN_TASKS.md).
    SOLICITOR_FEE_PAYMENTS_ENABLED: booleanEnv,
    // ADR-098 (Brief §8, §14): the 1% platform fee on net profit, taken by
    // the Solicitor at settlement. Off until legal sign-off (SRA referral fees).
    PLATFORM_FEE_ENABLED: booleanEnv,
    // ADR-109 (Brief §14, OD-66): features waiting for a lawyer's written
    // sign-off. On in development, tests and the demo; OFF in production
    // unless set to true once the sign-off is recorded in
    // docs/compliance/V3-LEGAL-GATES.md.
    LEAD_COMPETITION_ENABLED: booleanEnv,
    SOLICITOR_COMPETITION_ENABLED: booleanEnv,
    CO_INVESTOR_OFFERS_ENABLED: booleanEnv,
  })
  .superRefine((env, ctx) => {
    // ADR-076: the hosted demo is a production build that may use mock
    // providers. Every other production build refuses them.
    const strictProduction = isStrictProduction(env.NODE_ENV, env.PROPLINK_ENV);
    const rateLimitProvider =
      env.RATE_LIMIT_PROVIDER ?? (strictProduction ? "upstash" : "memory");
    const emailProvider = env.EMAIL_PROVIDER ?? (strictProduction ? "resend" : "mock");
    const storageProvider = env.STORAGE_PROVIDER ?? (strictProduction ? "s3" : "mock");
    const turnstileEnabled = env.TURNSTILE_ENABLED ?? strictProduction;
    const turnstileProvider =
      env.TURNSTILE_PROVIDER ?? (strictProduction ? "cloudflare" : "mock");
    const companiesHouseProvider =
      env.COMPANIES_HOUSE_PROVIDER ?? (strictProduction ? "companies_house" : "mock");

    const kycProvider = env.KYC_PROVIDER ?? (strictProduction ? "sumsub" : "mock");
    if (kycProvider === "sumsub") {
      for (const key of [
        "SUMSUB_APP_TOKEN",
        "SUMSUB_SECRET_KEY",
        "SUMSUB_WEBHOOK_SECRET",
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "Required when the Sumsub KYC provider is enabled",
          });
        }
      }
    }
    if (strictProduction && kycProvider === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["KYC_PROVIDER"],
        message: "Production requires a real KYC provider",
      });
    }

    // Phase 3 Task 1 (ADR-042): subscriptions only; never live keys outside production.
    const stripeProvider = env.STRIPE_PROVIDER ?? (strictProduction ? "stripe" : "mock");
    if (stripeProvider === "stripe") {
      for (const key of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "Required when the Stripe provider is enabled",
          });
        }
      }
    }
    const productionDeployment =
      strictProduction && (env.PROPLINK_ENV ?? "production") === "production";
    const liveKey = [env.STRIPE_SECRET_KEY, env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY].some(
      (key) => key !== undefined && /^(sk|rk|pk)_live_/.test(key),
    );
    if (liveKey && !productionDeployment) {
      ctx.addIssue({
        code: "custom",
        path: ["STRIPE_SECRET_KEY"],
        message: "Live Stripe keys are refused outside production; use test-mode keys",
      });
    }
    // Phase 5 Task 3 (ADR-056): the Google provider needs both restricted keys.
    if (env.MAPS_PROVIDER === "google") {
      if (!env.GOOGLE_MAPS_SERVER_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["GOOGLE_MAPS_SERVER_KEY"],
          message: "Required when MAPS_PROVIDER=google",
        });
      }
      if (!env.GOOGLE_MAPS_BROWSER_KEY && !env.GOOGLE_MAPS_API_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["GOOGLE_MAPS_BROWSER_KEY"],
          message: "Required when MAPS_PROVIDER=google",
        });
      }
    }
    // Phase 4 Task 6 (ADR-048): mock signatures have no legal effect.
    const esignProvider =
      env.ESIGN_PROVIDER ?? (strictProduction ? "dropbox_sign" : "mock");
    if (esignProvider === "dropbox_sign") {
      for (const key of ["ESIGN_API_KEY", "ESIGN_CLIENT_ID"] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "Required when the Dropbox Sign provider is enabled",
          });
        }
      }
    }
    if (strictProduction && esignProvider === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["ESIGN_PROVIDER"],
        message: "Production cannot use the mock e-signature provider",
      });
    }
    if (productionDeployment && env.ESIGN_TEST_MODE === true) {
      ctx.addIssue({
        code: "custom",
        path: ["ESIGN_TEST_MODE"],
        message: "Production signatures must not be test-mode signatures",
      });
    }
    if (strictProduction && stripeProvider === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["STRIPE_PROVIDER"],
        message: "Production cannot use the mock billing provider",
      });
    }

    if (strictProduction && env.POSTCODE_LOOKUP_PROVIDER === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["POSTCODE_LOOKUP_PROVIDER"],
        message: "Production cannot use the mock postcode lookup",
      });
    }

    const aiProvider = env.AI_PROVIDER ?? (strictProduction ? "anthropic" : "mock");
    if (aiProvider === "anthropic" && !env.ANTHROPIC_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["ANTHROPIC_API_KEY"],
        message: "Required when the Anthropic AI provider is enabled",
      });
    }
    if (strictProduction && aiProvider === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["AI_PROVIDER"],
        message: "Production cannot use the mock AI provider (use anthropic or disabled)",
      });
    }

    if (strictProduction && env.PUSH_PROVIDER === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["PUSH_PROVIDER"],
        message: "Production cannot use the mock push provider (use disabled)",
      });
    }

    if (strictProduction && env.CALLS_PROVIDER === "mock") {
      ctx.addIssue({
        code: "custom",
        path: ["CALLS_PROVIDER"],
        message: "Production cannot use the mock call provider (use disabled)",
      });
    }

    if (companiesHouseProvider === "companies_house" && !env.COMPANIES_HOUSE_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["COMPANIES_HOUSE_API_KEY"],
        message: "Required when the Companies House provider is enabled",
      });
    }

    if (env.SYNDICATE_PAYMENTS_ENABLED === true) {
      ctx.addIssue({
        code: "custom",
        path: ["SYNDICATE_PAYMENTS_ENABLED"],
        message: "Investment payments must remain disabled",
      });
    }

    if (
      env.FLIPPER_FLOWS_ENABLED === true &&
      env.FINANCIAL_PROMOTIONS_REVIEWED !== true
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["FLIPPER_FLOWS_ENABLED"],
        message: "Flipper flows require a completed financial promotions review",
      });
    }

    if (env.APP_ORIGIN) {
      const origin = new URL(env.APP_ORIGIN);
      if (origin.pathname !== "/" || origin.search || origin.hash) {
        ctx.addIssue({
          code: "custom",
          path: ["APP_ORIGIN"],
          message: "APP_ORIGIN must be an origin without a path, query, or fragment",
        });
      }
    }

    if (rateLimitProvider === "upstash") {
      if (!env.UPSTASH_REDIS_REST_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["UPSTASH_REDIS_REST_URL"],
          message: "Required when the Upstash rate-limit provider is enabled",
        });
      }
      if (!env.UPSTASH_REDIS_REST_TOKEN) {
        ctx.addIssue({
          code: "custom",
          path: ["UPSTASH_REDIS_REST_TOKEN"],
          message: "Required when the Upstash rate-limit provider is enabled",
        });
      }
    }

    if (emailProvider === "resend" && !env.RESEND_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["RESEND_API_KEY"],
        message: "Required when the Resend email provider is enabled",
      });
    }

    if (turnstileEnabled && turnstileProvider === "cloudflare") {
      if (!env.TURNSTILE_SECRET_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["TURNSTILE_SECRET_KEY"],
          message: "Required when Turnstile is enabled",
        });
      }
      if (!env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["NEXT_PUBLIC_TURNSTILE_SITE_KEY"],
          message: "Required when Turnstile is enabled",
        });
      }
    }

    if (env.UPLOADS_ENABLED === true) {
      if (storageProvider !== "s3") {
        ctx.addIssue({
          code: "custom",
          path: ["STORAGE_PROVIDER"],
          message: "Enabled uploads require the private S3 provider",
        });
      }
      if (!env.S3_QUARANTINE_BUCKET || !env.S3_PRIVATE_BUCKET) {
        ctx.addIssue({
          code: "custom",
          path: ["S3_QUARANTINE_BUCKET"],
          message: "Enabled uploads require separate quarantine and private buckets",
        });
      }
      if (env.MALWARE_SCANNER_PROVIDER !== "clamav" || !env.MALWARE_SCANNER_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["MALWARE_SCANNER_PROVIDER"],
          message: "Enabled uploads require a configured malware scanner",
        });
      }
    }

    if (env.NODE_ENV === "production") {
      const required: Array<[keyof typeof env, string]> = [
        ["DATABASE_URL", "DATABASE_URL"],
        ["AUTH_SECURITY_SECRET", "AUTH_SECURITY_SECRET"],
        ["APP_ORIGIN", "APP_ORIGIN"],
        ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"],
        ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"],
      ];
      for (const [key, name] of required) {
        if (!env[key]) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: `${name} is required in production`,
          });
        }
      }
    }

    // ADR-076: the demo never produces legally binding signatures.
    if (
      !strictProduction &&
      env.NODE_ENV === "production" &&
      env.ESIGN_TEST_MODE === false
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["ESIGN_TEST_MODE"],
        message: "The demo deployment must keep e-signatures in test mode",
      });
    }

    if (strictProduction) {
      if (rateLimitProvider !== "upstash") {
        ctx.addIssue({
          code: "custom",
          path: ["RATE_LIMIT_PROVIDER"],
          message: "Production requires the distributed Upstash rate-limit provider",
        });
      }
      if (emailProvider !== "resend") {
        ctx.addIssue({
          code: "custom",
          path: ["EMAIL_PROVIDER"],
          message: "Production requires an explicit transactional email provider",
        });
      }
      if (!turnstileEnabled) {
        ctx.addIssue({
          code: "custom",
          path: ["TURNSTILE_ENABLED"],
          message: "Production requires Turnstile bot protection",
        });
      }
      if (turnstileProvider !== "cloudflare") {
        ctx.addIssue({
          code: "custom",
          path: ["TURNSTILE_PROVIDER"],
          message: "Production requires the Cloudflare Turnstile provider",
        });
      }
      if (companiesHouseProvider !== "companies_house") {
        ctx.addIssue({
          code: "custom",
          path: ["COMPANIES_HOUSE_PROVIDER"],
          message: "Production requires the Companies House provider",
        });
      }
      if (storageProvider === "mock" && env.UPLOADS_ENABLED === true) {
        ctx.addIssue({
          code: "custom",
          path: ["STORAGE_PROVIDER"],
          message: "The mock storage provider cannot be used for production uploads",
        });
      }
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function parseServerEnv(source: NodeJS.ProcessEnv) {
  const parsed = serverEnvSchema.parse(source);
  const strictProduction = isStrictProduction(parsed.NODE_ENV, parsed.PROPLINK_ENV);
  return {
    ...parsed,
    /** The hosted demo (ADR-076): a production build that allows mock providers. */
    DEMO_MODE: parsed.NODE_ENV === "production" && parsed.PROPLINK_ENV === "demo",
    /**
     * Mock providers, demo prices and the dev mail inbox may run: always
     * outside production builds, and in the hosted demo.
     */
    ALLOW_MOCKS: !strictProduction,
    POSTCODE_LOOKUP_PROVIDER:
      parsed.POSTCODE_LOOKUP_PROVIDER ??
      (parsed.NODE_ENV === "test" ? "mock" : "postcodes_io"),
    RATE_LIMIT_PROVIDER:
      parsed.RATE_LIMIT_PROVIDER ?? (strictProduction ? "upstash" : "memory"),
    EMAIL_PROVIDER: parsed.EMAIL_PROVIDER ?? (strictProduction ? "resend" : "mock"),
    TURNSTILE_PROVIDER:
      parsed.TURNSTILE_PROVIDER ?? (strictProduction ? "cloudflare" : "mock"),
    STORAGE_PROVIDER: parsed.STORAGE_PROVIDER ?? (strictProduction ? "s3" : "mock"),
    COMPANIES_HOUSE_PROVIDER:
      parsed.COMPANIES_HOUSE_PROVIDER ?? (strictProduction ? "companies_house" : "mock"),
    KYC_PROVIDER: parsed.KYC_PROVIDER ?? (strictProduction ? "sumsub" : "mock"),
    SUMSUB_LEVEL_NAME: parsed.SUMSUB_LEVEL_NAME ?? "basic-kyc-level",
    STRIPE_PROVIDER: parsed.STRIPE_PROVIDER ?? (strictProduction ? "stripe" : "mock"),
    AI_PROVIDER: parsed.AI_PROVIDER ?? (strictProduction ? "anthropic" : "mock"),
    AI_MODEL: parsed.AI_MODEL ?? "claude-opus-5-5",
    CALLS_PROVIDER: parsed.CALLS_PROVIDER ?? (strictProduction ? "disabled" : "mock"),
    PUSH_PROVIDER: parsed.PUSH_PROVIDER ?? (strictProduction ? "disabled" : "mock"),
    ESIGN_PROVIDER: parsed.ESIGN_PROVIDER ?? (strictProduction ? "dropbox_sign" : "mock"),
    // Test mode unless explicitly turned off (only production deployments may).
    ESIGN_TEST_MODE: parsed.ESIGN_TEST_MODE ?? !strictProduction,
    AI_DAILY_TOKEN_BUDGET_PER_USER: parsed.AI_DAILY_TOKEN_BUDGET_PER_USER ?? 40_000,
    AI_GLOBAL_DAILY_BUDGET: parsed.AI_GLOBAL_DAILY_BUDGET ?? 1_000_000,
    TURNSTILE_ENABLED: parsed.TURNSTILE_ENABLED ?? strictProduction,
    UPLOADS_ENABLED: parsed.UPLOADS_ENABLED ?? false,
    FINANCIAL_PROMOTIONS_REVIEWED: parsed.FINANCIAL_PROMOTIONS_REVIEWED ?? false,
    FLIPPER_FLOWS_ENABLED: parsed.FLIPPER_FLOWS_ENABLED ?? false,
    SYNDICATE_PAYMENTS_ENABLED: parsed.SYNDICATE_PAYMENTS_ENABLED ?? false,
    SOLICITOR_FEE_PAYMENTS_ENABLED: parsed.SOLICITOR_FEE_PAYMENTS_ENABLED ?? false,
    PLATFORM_FEE_ENABLED: parsed.PLATFORM_FEE_ENABLED ?? false,
    ...resolveLegalGates(parsed, strictProduction),
  };
}

export function getServerEnv() {
  return parseServerEnv(process.env);
}

export function validateRuntimeEnv() {
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.NEXT_PUBLIC_SUPABASE_URL) {
    assertExpectedSupabaseProject({
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      environment: resolvePropLinkEnvironment(
        process.env.NODE_ENV,
        process.env.PROPLINK_ENV,
      ),
      localProjectRef: process.env.PROPLINK_LOCAL_SUPABASE_PROJECT_REF,
      databaseUrls: [
        ["DATABASE_URL", process.env.DATABASE_URL],
        ["DIRECT_URL", process.env.DIRECT_URL],
      ],
    });
  }
  getServerEnv();
}

export function isFinancialPromotionsReviewed(): boolean {
  return getServerEnv().FINANCIAL_PROMOTIONS_REVIEWED === true;
}

export function areFlipperFlowsEnabled(): boolean {
  const env = getServerEnv();
  return env.FLIPPER_FLOWS_ENABLED === true && env.FINANCIAL_PROMOTIONS_REVIEWED === true;
}

/** ADR-087: the Lead Investor may pay solicitor invoices by card. */
export function areSolicitorFeePaymentsEnabled(): boolean {
  return getServerEnv().SOLICITOR_FEE_PAYMENTS_ENABLED === true;
}

/** ADR-098: settlement deducts the 1% platform fee from net profit. */
export function isPlatformFeeEnabled(): boolean {
  return getServerEnv().PLATFORM_FEE_ENABLED === true;
}

/** What a member is told when a legally gated feature is off (ADR-109). */
export const NOT_YET_AVAILABLE =
  "This is not available yet. PropLink will open it once its legal checks are complete.";

/** ADR-109: automatic Lead Investor winners (UK data protection check). */
export function isLeadCompetitionEnabled(): boolean {
  return getServerEnv().LEAD_COMPETITION_ENABLED === true;
}

/** ADR-109: one competing Solicitor acting for all parties (conflict check). */
export function isSolicitorCompetitionEnabled(): boolean {
  return getServerEnv().SOLICITOR_COMPETITION_ENABLED === true;
}

/** ADR-109: Co-Investor offers, from any country (FCA and overseas checks). */
export function areCoInvestorOffersEnabled(): boolean {
  return getServerEnv().CO_INVESTOR_OFFERS_ENABLED === true;
}

/** The hosted demo deployment (ADR-076): shows the demo banner and noindex. */
export function isDemoMode(): boolean {
  return getServerEnv().DEMO_MODE;
}
