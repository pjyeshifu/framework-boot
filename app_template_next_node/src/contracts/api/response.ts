import { z } from 'zod';

export function envelope<T extends z.ZodType>(data: T) {
  return z.object({
    code: z.string(),
    message: z.string(),
    data,
    trace_id: z.string().nullable(),
  });
}

export const validationDetails = z.object({
  details: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});
