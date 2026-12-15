# Next.js + Go 应用

Next.js 前端与 Go 后端的应用工程。

## 1. 环境准备与配置

以下命令在本目录执行。

1. 安装 Node.js >= 22.12.0、npm 及与 `src/backend/go.mod` 匹配的 Go 工具链。TODO：补充 Go Module 及版本要求。
2. 执行 `npm ci` 安装 Node.js 依赖，执行 `npm run typecheck` 检查 TypeScript 类型。
3. 需要运行 UI 测试时，执行 `npm run test:e2e:install` 安装 Chromium。
4. Go Module 建立后，执行 `go -C src/backend mod download`、`go -C src/backend mod verify`。
5. 参考 `.env.example` 配置环境变量和数据服务。TODO：补充配置步骤。

Go 工程命令通过 `go -C src/backend <子命令>` 执行。

### OpenSpec 命令行工具

OpenSpec CLI 锁定为 `2.0.0`，采用 `spec-driven` 工作流。

| 操作 | 命令 |
| --- | --- |
| 查看变更 | `npm run openspec -- list` |
| 校验规格 | `npm run spec:validate` |
| 升级工具 | `npm install --save-dev --save-exact @fission-ai/openspec@latest` |

## 2. 本地构建与运行

### 本地开发

TODO：补充 Go 后端、前端的开发启动命令及访问地址。

### 构建与运行产物

TODO：补充前后端构建和启动命令。后端产物放在 `dist/backend/`，Windows 添加 `.exe`；静态服务器托管 `dist/frontend/`，并将 `/api/` 转发到后端。

### 检查与测试

```bash
npm run typecheck
npm run spec:validate
npm test
npm run test:e2e
```

TODO：补充 Go 后端检查、覆盖率和 UI 测试的应用启动方式。

Go 定时任务和 CLI 入口已预留，待对应能力实现后补充运行命令。

## 3. 部署与分发

### 测试环境

TODO：补充 Docker Compose、配置、证书、数据服务连接、日志目录及部署、检查和停止命令。

### 生产环境

TODO：补充生产配置、证书及部署、检查、停止和回退命令。

### CLI 客户端分发

TODO：补充分发地址、安装与升级命令、版本查询及支持的 API 版本。

## 4. 开发入口

开发与版本发布流程、版本管理、交付要求及专项规范入口见 [应用开发指引](AGENTS.md)。

变更与应用版本发布的流程图见 [应用流程图](docs/engineering/workflows.md)。
