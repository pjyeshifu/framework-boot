import type { ErrorRequestHandler, Response } from 'express';
import { validationDetails } from '../../contracts/api/response.js';

const errors = {
  VALIDATION_ERROR: { status: 400, message: '请求参数无效' },
  NOT_FOUND: { status: 404, message: '未找到接口' },
  PAYLOAD_TOO_LARGE: { status: 413, message: '请求体过大' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, message: '不支持的媒体类型' },
  INTERNAL_ERROR: { status: 500, message: '服务暂时不可用' },
};

export class BusinessError extends Error {
  constructor(
    readonly code: keyof typeof errors,
    readonly data: unknown = null,
  ) {
    super(errors[code].message);
  }
}

export function reply(
  response: Response,
  status: number,
  code: string,
  message: string,
  data: unknown,
) {
  response.locals.businessCode = code;
  response.status(status).json({ code, message, data, trace_id: null });
}

export function errorBoundary(
  logError: (error: unknown) => void,
): ErrorRequestHandler {
  return (error: unknown, _request, response, next) => {
    if (response.headersSent) {
      logError(error);
      next(error);
      return;
    }
    if (error instanceof BusinessError) {
      const { status, message } = errors[error.code];
      const details =
        error.code === 'VALIDATION_ERROR'
          ? validationDetails.safeParse(error.data)
          : undefined;
      reply(
        response,
        status,
        error.code,
        message,
        details ? (details.success ? details.data : { details: [] }) : null,
      );
      return;
    }
    logError(error);
    const { status, message } = errors.INTERNAL_ERROR;
    reply(response, status, 'INTERNAL_ERROR', message, null);
  };
}
