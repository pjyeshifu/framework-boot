# web-runtime Specification

## Purpose

为从模板衍生的业务项目提供统一的 Web 运行方式，使开发者能在本地验证整条访问链路，并生成可独立运行的前端与后端产物。

## Requirements

### Requirement: 生成可独立运行的前后端产物

构建 SHALL 将静态页面及资源输出到 `dist/frontend/`，将可运行的服务端 JavaScript 输出到 `dist/backend/`。后端产物 MUST 携带所需的共享契约与构建元数据。

#### Scenario: 在干净环境构建与运行

- **WHEN** 开发者从锁文件安装依赖并执行构建
- **THEN** 静态站点可用独立 Web 服务托管，后端可从 `dist/backend/server/main.js` 启动
- **AND** 服务启动日志包含应用版本和构建 commit，运行时无需访问源码或 Git 仓库

### Requirement: 通过同源访问验证服务状态

入口 SHALL 经同一来源提供静态资源和 API。状态页 MUST 通过公共客户端显示检查结果，并处理加载、超时及失败后的重新检查。

#### Scenario: 浏览器确认服务存活

- **WHEN** 用户打开状态页且 HTTP 服务可用
- **THEN** 页面通过同源路径读取 `GET /api/health/live`，收到 HTTP 200 后显示服务可访问

#### Scenario: 请求失败后恢复

- **WHEN** 状态检查收到不可用响应、网络失败或超时
- **THEN** 页面显示公开的失败提示并允许重试
- **AND** 用户重试成功后页面恢复为服务可访问状态
