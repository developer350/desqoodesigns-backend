import { z } from 'zod';
import { unitSchema } from './common.schema.js';

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(1).max(120).nullable().optional(),
    avatarUrl: z.string().url().max(2048).nullable().optional(),
    preferredUnit: unitSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.fullName !== undefined ||
      data.avatarUrl !== undefined ||
      data.preferredUnit !== undefined,
    { message: 'At least one profile field must be provided' },
  );

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
