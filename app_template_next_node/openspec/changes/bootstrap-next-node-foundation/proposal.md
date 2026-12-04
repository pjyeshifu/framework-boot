# Proposal

## Why

模板已准备 TypeScript、OpenSpec、Vitest 和 Playwright，应用源码仍为空。首期先建立可在本机启动、构建和验证的前后端链路，让后续能力可以复用同一入口。

## What Changes

- 搭建 Next.js App Router 静态前端、Tailwind CSS、shadcn/ui 基础组件、默认语言资源及统一 API 客户端。状态页通过同源路径读取 Express 存活检查。
- 建立 Express 服务、共享 Zod 契约、统一路由、校验、响应和错误边界，以及按环境提供的 OpenAPI。
- 提供分环境配置、请求及异常日志、锁定依赖、类型检查、静态检查、格式检查和本地构建命令。构建生成静态站点和可启动的 Node.js 服务。

## Capabilities

### New Capabilities

- `runtime-configuration` 环境选择、外部值注入和启动校验。
- `http-api` 共享契约、错误响应及 API 文档。
- `service-logging` 请求关联、日志格式与滚动存储。
- `web-runtime` 本地同源访问、存活探测及可独立运行的产物。

### Modified Capabilities

## Impact

- 前置条件为 Node.js、npm 和 Playwright Chromium。最低 Node.js 版本沿用 `22.12.0`，工程规范版本为 `0.1.0`。
- 验收通过标准为干净安装、类型和静态检查、测试与构建通过。浏览器经同源路径访问 `GET /api/health/live`，可见服务状态及失败恢复，并可从 `dist/` 独立运行产物。
- 首期六个 change 按以下顺序落地。独立验收后，按应用版本流程纳入同一版本，在测试部署中执行全部能力启用后的联合冒烟。当前环境具备 Node.js，尚未发现 Docker、PostgreSQL 或 Redis 命令。

| 建议顺序 | Change | 前置 change | 拆分收益 |
| --- | --- | --- | --- |
| 1 | `bootstrap-next-node-foundation` | 无 | 在数据与部署环境就绪前验证本地全链路 |
| 2 | `add-postgres-persistence` | 本地 Web 底座 | 使用真实数据库单独验证事务、迁移和就绪 |
| 3 | `add-web-container-deployment` | PostgreSQL 与迁移 | 隔离容器、HTTPS、代理及运维验证 |
| 4 | `add-redis-cache` | PostgreSQL 与迁移 | 单独验证缓存可用性、回源和数据一致性边界 |
| 5 | `add-scheduled-jobs` | PostgreSQL 与迁移、容器部署 | 独立验证调度进程、执行记录和补跑 |
| 6 | `add-behavior-tracking` | 本地 Web 底座 | 从浏览器操作到独立日志一次验收 |

满足前置依赖后，Redis 缓存和行为埋点可与其他 change 并行实施和验收。业务身份、CLI、MCP、WebSocket、分布式调度及链路导出随具体需求接入。
