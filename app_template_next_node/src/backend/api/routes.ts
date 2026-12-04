import { liveData, livePath } from '../../contracts/api/health.js';
import type { Route } from './router.js';

export const routes: readonly Route[] = [
  {
    method: 'get',
    path: livePath,
    anonymous: true,
    output: liveData,
    handle: () => ({ status: 'live' }),
  },
];
