import { z } from 'zod';
import { defineApiContract } from './contract';

export const liveApi = defineApiContract({
  path: '/api/health/live',
  output: z.object({ status: z.literal('live') }),
});
