import { liveContract } from '../../contracts/api/health.js';
import type { Route } from './router.js';

export const routes: readonly Route[] = [
  {
    method: 'get',
    path: liveContract.path,
    anonymous: true,
    output: liveContract.dataSchema,
    handle: () => ({ status: 'live' }),
  },
];
