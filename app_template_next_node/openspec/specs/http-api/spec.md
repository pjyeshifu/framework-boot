# http-api Specification

## Purpose

使新增业务路由能复用同一套契约、请求校验、响应和文档生成机制，让浏览器和其他调用方都能依赖一致的接口行为与错误语义。

## Requirements

### Requirement: 按共享契约处理 JSON 接口

服务 SHALL 以共享契约为依据校验已声明的输入和公开输出。JSON 响应 MUST 包含 `code`、`message`、`data`、`trace_id`，且 HTTP 状态与响应语义一致。未建立链路时 `trace_id` 为 null。匿名路由 MUST 显式声明。

#### Scenario: 返回合法输出

- **WHEN** 调用可访问的接口且处理器返回符合契约的数据
- **THEN** 服务返回声明的成功状态、`OK` 和契约定义的数据

#### Scenario: 输入不符合契约

- **WHEN** 调用方发送不符合契约的参数或 JSON 请求体
- **THEN** 服务返回 HTTP 400 和 `VALIDATION_ERROR`
- **AND** 字段详情由参数来源、字段路径和公开说明组成，处理器不执行

### Requirement: 集中处理未匹配路由及服务异常

API SHALL 集中将已知错误映射为注册的 HTTP 状态和业务码，将未知及输出校验异常映射为通用内部错误。

#### Scenario: 找不到 API 路由

- **WHEN** 请求未匹配任何 API 路由
- **THEN** 服务返回 HTTP 404 和注册的错误码，沿用统一 JSON 结构

#### Scenario: 处理器抛出未知异常或返回非法输出

- **WHEN** 路由处理过程中出现未注册的异常，或者出参不符合已声明的契约
- **THEN** 服务返回 HTTP 500、`INTERNAL_ERROR` 和通用说明
- **AND** 响应不包含原始异常消息、堆栈和非法输出

### Requirement: 从接口契约提供 API 文档

服务 SHALL 从实际注册路由和共享契约生成 OpenAPI。开发与测试环境 SHALL 提供 `/api/openapi.json` 和 `/api/docs`，生产环境默认关闭两个入口。

#### Scenario: 查看已注册接口的文档

- **WHEN** 开发或测试环境启用文档并读取 OpenAPI
- **THEN** 文档内的路径、状态和公开结构与注册路由一致
- **AND** 文档界面加载同一份 OpenAPI 描述

#### Scenario: 访问关闭的文档入口

- **WHEN** 生产环境采用默认文档配置
- **THEN** 请求两个文档入口均返回 HTTP 404
