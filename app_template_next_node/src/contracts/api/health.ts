import { z } from 'zod';
import { envelope } from './response';

const dataSchema = z.object({ status: z.literal('live') });

export const liveContract = {
  path: '/api/health/live',
  dataSchema,
  responseSchema: envelope(dataSchema).extend({ code: z.literal('OK') }),
} as const;
