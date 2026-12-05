import { liveApi } from '../../contracts/api/health.js';
import type { Route } from './router.js';

export const routes: readonly Route[] = [
  {
    ...liveApi,
    method: 'get',
    anonymous: true,
    handle: () => ({ status: 'live' }),
  },
];
