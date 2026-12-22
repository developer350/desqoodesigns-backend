import { z } from 'zod';
import { MAX_CAD_FILE_BYTES } from '../utils/step-validator.js';
import { positiveFiniteNumber, uuidSchema } from './common.schema.js';

export const scaleModeSchema = z.enum(['uniform', 'non_uniform']);

export const versionIdParamSchema = z
  .object({
    projectId: uuidSchema,
    versionId: uuidSchema,
  })
  .strict();

export const allocateVersionSchema = z
  .object({
    filename: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((val) => /\.(step|stp)$/i.test(val), {
        message: 'Only .step and .stp files are supported',
      })
      .optional(),
  })
  .strict();

export const confirmVersionSchema = z
  .object({
    versionNumber: z.number().int().min(1),
    storagePath: z.string().trim().min(1).max(512),
    sizeBytes: z
      .number()
      .int()
      .min(1, 'Exported STEP file cannot be empty')
      .max(MAX_CAD_FILE_BYTES, `File size cannot exceed ${MAX_CAD_FILE_BYTES} bytes`),
    label: z.string().trim().min(1).max(120).nullable().optional(),
    scaleMode: scaleModeSchema,
    scaleX: positiveFiniteNumber,
    scaleY: positiveFiniteNumber,
    scaleZ: positiveFiniteNumber,
    targetXMm: positiveFiniteNumber,
    targetYMm: positiveFiniteNumber,
    targetZMm: positiveFiniteNumber,
    brepValid: z.literal(true, {
      errorMap: () => ({
        message: 'B-Rep geometry validation must pass (brepValid: true) before committing a version',
      }),
    }),
    checksumSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/, 'checksumSha256 must be a lowercase 64-char hex SHA-256')
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.scaleMode === 'uniform') {
      const eps = 1e-6;
      if (
        Math.abs(data.scaleX - data.scaleY) > eps ||
        Math.abs(data.scaleY - data.scaleZ) > eps
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['scaleMode'],
          message: 'Uniform scaleMode requires scaleX, scaleY, and scaleZ to be equal',
        });
      }
    }
  });

export type AllocateVersionInput = z.infer<typeof allocateVersionSchema>;
export type ConfirmVersionInput = z.infer<typeof confirmVersionSchema>;
export type VersionIdParam = z.infer<typeof versionIdParamSchema>;
