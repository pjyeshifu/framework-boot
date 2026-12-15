import type { ErrorRequestHandler, Response } from 'express';
import { validationDetails } from '../../contracts/api/response.js';

/**
 * 当前 API 请求与响应速查，成功分支见 router.ts，未匹配路由见 server/app.ts。
 * HTTP 状态语义参考 RFC 9110 第 15 节：
 * https://www.rfc-editor.org/rfc/rfc9110.html#section-15
 * OpenAPI 3.0.3 Responses Object 描述各状态对应的响应，不定义状态码语义：
 * https://spec.openapis.org/oas/v3.0.3.html#responses-object
 * 应用 code、JSON 包装、校验统一使用 400 及创建必须携带 Location 均为项目约定。
 *
 * | 请求或处理情况 | HTTP 状态 | 应用 code | 响应内容 |
 * | --- | --- | --- | --- |
 * | 健康检查或普通查询、操作成功 | 200 | OK | 符合出参契约的数据 |
 * | 创建成功，路由声明 201 | 201 | OK | 数据及 Location 响应头 |
 * | 已接受但未完成，路由声明 202 | 202 | OK | 契约数据，不保证最终成功，当前仅支持声明 |
 * | 无响应体成功，路由声明 204 | 204 | 无 | 不发送响应体 |
 * | 声明的 body、params、query 校验失败 | 400 | VALIDATION_ERROR | data.details 中的字段路径与公开说明 |
 * | 声明 JSON 请求体，JSON 语法错误 | 400 | VALIDATION_ERROR | data.details 定位到 ["body"] |
 * | 未匹配路径或请求方法 | 404 | NOT_FOUND | data: null，当前未单独处理 405 |
 * | 声明 JSON 请求体，媒体类型、字符集或编码不支持 | 415 | UNSUPPORTED_MEDIA_TYPE | data: null |
 * | 声明 JSON 请求体，解析时超过 api.bodyMaxSizeBytes | 413 | PAYLOAD_TOO_LARGE | data: null |
 * | 处理器出现未知同步或异步异常 | 500 | INTERNAL_ERROR | 通用消息及 data: null，原始异常仅记录日志 |
 * | 返回数据不符合出参契约 | 500 | INTERNAL_ERROR | 通用消息及 data: null，不暴露非法数据或校验细节 |
 * | 响应头发送后出现异常 | 保留已发送状态 | 无法重新发送 | 记录异常，交后续错误处理终止连接 |
 * | 客户端断连、网络失败或客户端超时 | 不保证收到响应 | 不保证存在 | 不能据此认定服务返回 408 或 500 |
 *
 * 普通 JSON 响应为 { code, message, data, trace_id }，成功消息为“成功”，
 * trace_id 当前为 null。已知 BusinessError 按注册表映射，校验详情非法时使用空 details。
 * 解析及校验失败发生在处理器之前。未声明 body 的路由不执行本表的 JSON 解析限制。
 * OpenAPI 文档、Swagger 页面不使用业务包装，HEAD 及条件请求 304 等框架行为不列入本表。
 * 401、403、409、429 对应能力尚未接入，不属于当前错误码注册表。
 */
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
