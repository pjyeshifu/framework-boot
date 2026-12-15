import express from 'express';
import type { Express, RequestHandler } from 'express';
import {
  OpenAPIRegistry,
  OpenApiGeneratorV3,
} from '@asteasolutions/zod-to-openapi';
import swaggerUi from 'swagger-ui-express';
import { z } from 'zod';
import type { ApiInput } from '../../contracts/api/contract.js';
import { envelope, validationDetails } from '../../contracts/api/response.js';
import { BusinessError, reply } from './errors.js';

type InputSource = 'body' | 'params' | 'query';
type ParsedInput = Partial<Record<InputSource, unknown>>;

export type Route = {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  anonymous?: boolean;
  input?: ApiInput;
  output: z.ZodType;
  handle: (input: ParsedInput) => unknown;
} & (
  | { successStatus: 201; location: (data: unknown) => string }
  | { successStatus?: 200 | 202 | 204; location?: never }
);

const sources: InputSource[] = ['body', 'params', 'query'];

function parseJsonBody(limit: number): RequestHandler {
  const jsonParser = express.json({ limit });
  return (request, response, next) => {
    if (!request.is('application/json')) {
      next(new BusinessError('UNSUPPORTED_MEDIA_TYPE'));
      return;
    }
    jsonParser(request, response, (error?: unknown) => {
      if (error && typeof error === 'object' && 'type' in error) {
        if (error.type === 'entity.too.large') {
          next(new BusinessError('PAYLOAD_TOO_LARGE'));
          return;
        }
        if (
          error.type === 'charset.unsupported' ||
          error.type === 'encoding.unsupported'
        ) {
          next(new BusinessError('UNSUPPORTED_MEDIA_TYPE'));
          return;
        }
        if (error.type === 'entity.parse.failed') {
          next(
            new BusinessError('VALIDATION_ERROR', {
              details: [{ path: ['body'], message: 'JSON 格式无效' }],
            }),
          );
          return;
        }
      }
      next(error);
    });
  };
}

export function registerRoutes(
  app: Express,
  routes: readonly Route[],
  apiDocs: boolean,
  bodyMaxSizeBytes: number,
) {
  const parseJson = parseJsonBody(bodyMaxSizeBytes);
  const registry = new OpenAPIRegistry();
  for (const route of routes) {
    if (route.anonymous !== true)
      throw new Error(`Route ${route.path} must declare anonymous access`);
    const { body, params, query } = route.input ?? {};
    const status = route.successStatus ?? 200;
    if (apiDocs) {
      registry.registerPath({
        method: route.method,
        path: route.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}'),
        request: {
          body: body
            ? {
                required: true,
                content: { 'application/json': { schema: body } },
              }
            : undefined,
          params,
          query,
        },
        responses: {
          [status]:
            status === 204
              ? { description: '成功' }
              : {
                  description: '成功',
                  ...(status === 201 && {
                    headers: { Location: { schema: { type: 'string' } } },
                  }),
                  content: {
                    'application/json': { schema: envelope(route.output) },
                  },
                },
          ...(route.input && {
            400: {
              description: '请求参数无效',
              content: {
                'application/json': { schema: envelope(validationDetails) },
              },
            },
          }),
          ...(body && {
            413: {
              description: '请求体过大',
              content: { 'application/json': { schema: envelope(z.null()) } },
            },
            415: {
              description: '不支持的媒体类型',
              content: { 'application/json': { schema: envelope(z.null()) } },
            },
          }),
          500: {
            description: '服务暂时不可用',
            content: { 'application/json': { schema: envelope(z.null()) } },
          },
        },
      });
    }
    const handle: RequestHandler = async (request, response) => {
      const input: ParsedInput = {};
      for (const source of sources) {
        const schema = route.input?.[source];
        if (!schema) continue;
        const result = await schema.safeParseAsync(request[source]);
        if (!result.success) {
          throw new BusinessError('VALIDATION_ERROR', {
            details: result.error.issues.map(({ path, code }) => ({
              path: [
                source,
                ...path.map((segment) =>
                  typeof segment === 'symbol' ? segment.toString() : segment,
                ),
              ],
              message:
                code === 'invalid_type'
                  ? '字段类型不符或缺失'
                  : '字段值不符合要求',
            })),
          });
        }
        input[source] = result.data;
      }
      const data = await route.output.parseAsync(await route.handle(input));
      if (status === 204) {
        response.status(status).end();
        return;
      }
      if (route.successStatus === 201) response.location(route.location(data));
      reply(response, status, 'OK', '成功', data);
    };
    app[route.method](route.path, ...(body ? [parseJson, handle] : [handle]));
  }

  if (apiDocs) {
    const document = new OpenApiGeneratorV3(
      registry.definitions,
    ).generateDocument({
      openapi: '3.0.3',
      info: { title: 'Web API', version: '1.0.0' },
    });
    app.get('/api/openapi.json', (_request, response) =>
      response.json(document),
    );
    app.use(
      '/api/docs',
      swaggerUi.serve,
      swaggerUi.setup(null, { swaggerOptions: { url: '/api/openapi.json' } }),
    );
  }
}
