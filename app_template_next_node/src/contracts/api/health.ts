import { z } from 'zod';
import { envelope } from './response';

export const livePath = '/api/health/live';
export const liveData = z.object({ status: z.literal('live') });
export const liveResponse = envelope(liveData).extend({
  code: z.literal('OK'),
});
