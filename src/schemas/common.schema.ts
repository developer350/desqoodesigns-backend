import { z } from 'zod';

export const uuidSchema = z.string().uuid('Must be a valid UUID');

export const unitSchema = z.enum(['mm', 'cm', 'm', 'in']);

export const positiveFiniteNumber = z
  .number()
  .finite('Value must be finite')
  .positive('Value must be greater than 0');

export const paginationSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export type PaginationInput = z.infer<typeof paginationSchema>;
