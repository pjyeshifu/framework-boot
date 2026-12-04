# Design

## Context

工程规范 `0.1.0` 定义了静态前端、Express 与工程交付目录。模板现有 OpenSpec、Vitest 和 Playwright 作为本次工具基线，应用从空源码开始。见[提案](proposal.md)。

## Goals / Non-Goals

**Goals**

- 以锁定依赖启动和构建前后端。用一个可见状态页覆盖浏览器、共享契约和后端路由链路。

**Non-Goals**

- 数据库就绪、容器部署及后续公共能力各由提案中的对应 change 完成。

## Decisions

- Next.js 开发服务在开发模式下将 `/api/` 转发到本地 Express，构建模式启用静态导出。客户端始终用相对路径，通过共享响应契约处理加载、超时、主动取消和重试。页面卸载或请求被替换时清理旧请求。
- `server/main.ts` 管理配置、监听及退出，`server/app.ts` 装配可注入的依赖、中间件与路由。首期 `/api/health/live` 反映进程可服务，状态页调用该入口。公共路由层使用共享 Zod 契约校验输入输出，映射错误并按路由生成 OpenAPI。测试用专用路由覆盖入参和出参等通用失败场景。文档生产默认关闭。
- 统一入口从显式目录读取 `APP_ENV` 对应的一份 YAML，解析后按声明注入环境变量或挂载密钥，再用 Zod 校验并冻结。错误只包含文件或字段位置和原因。各环境配置及 `.env.example` 随应用交付。
- 使用 Winston 和按天滚动的文件传输。请求进入时注入 AsyncLocalStorage 上下文，完成或中断时只写一条结束日志。统一安全地序列化异常原因链，日志故障写标准错误。进程退出限时等待请求及日志。
- 前后端继承公共 TypeScript 配置，独立运行类型检查、ESLint 和 Prettier。使用 esbuild 输出后端 ESM，打包共享契约并保留外部 npm 依赖。构建脚本注入版本和 commit，将静态站点、后端分别整理至 `dist/frontend/`、`dist/backend/`。本地测试使用可控进程托管静态产物并转发 API。

## Risks / Trade-offs

- 模板的 Node.js 下限为 `22.12.0`。实现时核对工具和依赖的引擎要求及 peer 依赖，并在最低版本与目标运行版本上做干净安装验证。
- 开发代理与发布站点有不同承载方式。Playwright 验证开发链路，并从独立目录验证静态及编译产物可以启动。
