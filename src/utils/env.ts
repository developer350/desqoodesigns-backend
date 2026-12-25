import 'dotenv/config';
import { z } from 'zod';

const optionalNonEmptyString = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  z.string().url().optional(),
);

const optionalSecretString = z.preprocess(
  (val) => (typeof val === 'string' && val.trim() === '' ? undefined : val),
  z.string().optional(),
);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    HOST: z.string().min(1).default('0.0.0.0'),
    CORS_ORIGIN: z.string().min(1).default('http://localhost:5173'),
    TRUST_PROXY: z
      .union([z.boolean(), z.string()])
      .optional()
      .default('false')
      .transform((val, ctx) => {
        if (typeof val === 'boolean') return val;
        const normalized = val.trim().toLowerCase();
        if (normalized === '' || normalized === 'false' || normalized === '0') return false;
        if (normalized === 'true') return true;
        const num = Number.parseInt(normalized, 10);
        if (/^\d+$/.test(normalized) && Number.isInteger(num) && num >= 1) {
          return num;
        }
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'TRUST_PROXY must be "false", "true", or a positive integer hop count',
        });
        return z.NEVER;
      }),

    SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL'),
    SUPABASE_ANON_KEY: z.string().min(1, 'SUPABASE_ANON_KEY is required'),
    SUPABASE_STORAGE_BUCKET: z.string().min(1).default('cad-files'),

    JWT_VERIFY_MODE: z.enum(['jwks', 'hs256']).default('jwks'),
    SUPABASE_JWKS_URL: optionalNonEmptyString,
    SUPABASE_JWT_ISSUER: optionalNonEmptyString,
    SUPABASE_JWT_AUDIENCE: z.string().min(1).default('authenticated'),
    SUPABASE_JWT_SECRET: optionalSecretString,

    MAX_CAD_FILE_BYTES: z.coerce.number().int().positive().default(52428800),
    SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),

    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60000),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (data.CORS_ORIGIN === '*') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGIN'],
          message: 'CORS_ORIGIN cannot be "*" in production',
        });
      }
      if (data.JWT_VERIFY_MODE === 'hs256') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_VERIFY_MODE'],
          message: 'JWT_VERIFY_MODE cannot be "hs256" in production; use "jwks"',
        });
      }
    }

    if (data.JWT_VERIFY_MODE === 'hs256') {
      if (!data.SUPABASE_JWT_SECRET || data.SUPABASE_JWT_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SUPABASE_JWT_SECRET'],
          message:
            'SUPABASE_JWT_SECRET must be at least 32 characters when JWT_VERIFY_MODE is "hs256"',
        });
      }
    }
  })
  .transform((data) => {
    const baseUrl = data.SUPABASE_URL.replace(/\/+$/, '');
    return {
      ...data,
      SUPABASE_URL: baseUrl,
      SUPABASE_JWKS_URL: data.SUPABASE_JWKS_URL ?? `${baseUrl}/auth/v1/.well-known/jwks.json`,
      SUPABASE_JWT_ISSUER: data.SUPABASE_JWT_ISSUER ?? `${baseUrl}/auth/v1`,
    };
  });

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  return parsed.data;
}

export function getEnv(): Env {
  if (!cachedEnv) {
    cachedEnv = loadEnv();
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
