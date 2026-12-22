import { z } from 'zod';
import { MAX_CAD_FILE_BYTES, isValidStepFilename } from '../utils/step-validator.js';
import { positiveFiniteNumber, uuidSchema } from './common.schema.js';

export const bboxSchema = z
  .object({
    xMm: positiveFiniteNumber,
    yMm: positiveFiniteNumber,
    zMm: positiveFiniteNumber,
  })
  .strict();

export const projectIdParamSchema = z
  .object({
    projectId: uuidSchema,
  })
  .strict();

export const createProjectSchema = z
  .object({
    name: z.string().trim().min(1, 'Project name is required').max(120),
    description: z.string().trim().max(2000).nullable().optional(),
    originalFilename: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine((val) => /\.(step|stp)$/i.test(val) && isValidStepFilename(val), {
        message: 'Filename must be a valid .step or .stp file',
      }),
    originalSizeBytes: z
      .number()
      .int()
      .min(1, 'File cannot be empty')
      .max(MAX_CAD_FILE_BYTES, `File size cannot exceed ${MAX_CAD_FILE_BYTES} bytes`),
    bbox: bboxSchema.optional(),
  })
  .strict();

export const updateProjectSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    bbox: bboxSchema.optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.bbox !== undefined,
    { message: 'At least one project field must be provided' },
  );

export type CreateProjectInput = z.infer<typeof createProjectSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;
export type ProjectIdParam = z.infer<typeof projectIdParamSchema>;
