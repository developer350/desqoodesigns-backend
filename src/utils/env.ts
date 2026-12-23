import 'dotenv/config';
import { z } from 'zod';

const DEV_DEFAULT_JWT_SECRET = 'dev-local-jwt-secret-change-in-production-32chars';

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

    DB_CONNECTION: z.enum(['mysql']).default('mysql'),
    DB_HOST: z.string().min(1).default('127.0.0.1'),
    DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
    DB_DATABASE: z
      .string()
      .min(1)
      .regex(/^[A-Za-z0-9_]+$/, 'DB_DATABASE must contain only alphanumeric characters and underscores')
      .default('desqoo_cad_studio_lite'),
    DB_USERNAME: z.string().min(1).default('root'),
    DB_PASSWORD: z.string().default(''),

    JWT_SECRET: z
      .string()
      .min(32, 'JWT_SECRET must be at least 32 characters')
      .default(DEV_DEFAULT_JWT_SECRET),
    JWT_EXPIRES_IN: z.string().min(1).default('7d'),
    STORAGE_DIR: z
      .string()
      .min(1)
      .default(process.env.VERCEL === '1' ? '/tmp/cad-files' : './storage/cad-files'),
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
      if (data.JWT_SECRET === DEV_DEFAULT_JWT_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message: 'JWT_SECRET must be explicitly set to a strong secret in production',
        });
      }
      if (data.CORS_ORIGIN === '*') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['CORS_ORIGIN'],
          message: 'CORS_ORIGIN cannot be "*" in production',
        });
      }
      if (data.DB_USERNAME === 'root') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DB_USERNAME'],
          message: 'DB_USERNAME cannot be "root" in production',
        });
      }
      if (data.DB_PASSWORD === '') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DB_PASSWORD'],
          message: 'DB_PASSWORD must be non-empty in production',
        });
      }
    }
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
