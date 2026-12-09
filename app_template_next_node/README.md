# Next.js + Node.js 应用

Next.js 前端与 Express 后端的应用工程。

## 1. 环境准备与配置

以下命令在本目录执行。

1. 安装 Node.js >= 22.12.0 和 npm。
2. 执行 `npm ci` 安装锁定依赖、`npm run typecheck` 检查类型、`npm run openspec -- list` 确认 OpenSpec CLI 可读取变更目录。
3. 需要运行 UI 测试时，执行 `npm run test:e2e:install` 安装 Playwright 配套 Chromium。
4. 按下述运行配置说明选择应用环境和配置目录，环境变量可参考 `.env.example`。

### 运行配置

配置目录默认为当前工作目录下的 `config/`，可通过 `--config` 指定其他相对或绝对目录。运行环境按 `--env`、`APP_ENV` 的顺序选择，仅允许 `development`、`test`、`production`；两者均未提供或最终值非法时启动失败。每次只加载选定环境的 `<环境名>.yaml`，显式参数无效或文件缺失时不会回退到其他目录或环境。

配置目录和日志目录的相对路径从启动命令的工作目录解析。`${变量名}` 引用环境变量。需要允许挂载密钥时，声明 `{ env: SERVICE_VALUE, fileEnv: SERVICE_VALUE_FILE }` 并提供其中一个来源。文件来源的变量值为文件路径。

`NODE_ENV` 仅表示框架运行模式；测试与生产部署均可使用 `NODE_ENV=production`，应用环境分别选择 `test`、`production`。

### OpenSpec 命令行工具

OpenSpec CLI 锁定为 `2.0.0`，采用 `spec-driven` 工作流。升级时同步更新这里的版本说明，并核对命令和工作流，更新受影响的文档。

| 操作 | 命令 |
| --- | --- |
| 查看变更 | `npm run openspec -- list` |
| 校验规格 | `npm run spec:validate` |
| 升级工具 | `npm install --save-dev --save-exact @fission-ai/openspec@latest` |

## 2. 本地构建与运行

### 前端

后端启动后，在另一个终端执行 `npm run dev:frontend`，访问 [本地状态页](http://127.0.0.1:3000)。开发服务默认将同源 `/api/` 请求转发到 `http://127.0.0.1:3100`，可通过 `BACKEND_ORIGIN` 指定后端地址。

执行 `npm run build:frontend` 将静态产物整理到 `dist/frontend/`。

### 后端服务

在 PowerShell 中执行下列命令。

```powershell
npm run build:backend
npm run start:server -- --env development
```

此命令读取 `config/development.yaml`。指定其他目录可执行 `npm run start:server -- --env development --config D:\configs\my-app`。也可设置 `$env:APP_ENV = 'development'` 后执行 `npm run start:server`。

后端默认监听 `127.0.0.1:3100`。存活探测为 `GET /api/health/live`。开发和测试环境默认可从 `/api/docs` 查看接口文档，OpenAPI JSON 路径为 `/api/openapi.json`。生产环境默认关闭文档。

`npm run build` 同时构建两端。后端入口位于 `dist/backend/server/main.js`。构建从 Git 注入 commit，也可在构建环境显式提供 `BUILD_COMMIT`。单独运行后端产物时，按产物中的包清单提供运行依赖，并在工作目录下准备 `config/` 或通过 `--config` 指定其他配置目录。

### 测试

`npm run typecheck` 检查 TypeScript 类型，`npm test` 运行全部 Vitest 测试，`npm run test:e2e` 运行 Chromium UI 测试，`npm run test:e2e:report` 查看 HTML 报告。

`npm run lint` 和 `npm run format:check` 分别检查静态规则和格式，`npm test -- --coverage` 生成覆盖率报告。

UI 测试命令会构建后端并启动开发服务。验证静态产物时先执行 `npm run build`，再设置 `TEST_WEB_MODE=static` 后运行同一测试命令。测试占用本地端口 3101 和 3310。

### 定时任务

启动命令为 `npm run start:jobs`，执行 `dist/backend/jobs/main.js`。

TODO：补充任务实现、构建命令、调度配置及执行记录查看和停止方式。

### CLI 客户端

启动命令为 `npm run cli -- <命令> [参数]`，执行 `dist/cli/main.js`。

TODO：补充客户端实现、构建命令、使用示例和连接配置。

## 3. 部署与分发

### 测试环境

TODO：补充 Compose 文件、配置、证书、数据服务连接、日志目录及部署、检查和停止命令。

### 生产环境

TODO：补充生产配置、证书及部署、检查、停止和回退命令。

### CLI 客户端分发

TODO：补充分发地址、安装与升级命令、版本查询及支持的 API 版本。

## 4. 开发入口

开发与版本发布流程、版本管理、交付要求及专项规范入口见 [应用开发指引](AGENTS.md)。

变更与应用版本发布的流程图见 [应用流程图](docs/engineering/workflows.md)。
