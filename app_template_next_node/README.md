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

### 本地开发

1. 参考 `.env.example`，在应用根 `.env` 中准备 `config/development.yaml` 引用的变量。
2. 启动后端：`npm run dev:backend -- --env development`。
3. 在另一个终端启动前端：`npm run dev:frontend`。
4. 访问[本地页面](http://127.0.0.1:3000)或[API 文档](http://127.0.0.1:3100/api/docs)。源码变化自动更新，按 Ctrl+C 停止。

### 构建与运行产物

1. 执行 `npm run build` 构建前后端。
2. 执行 `npm run start:server -- --env development` 启动后端产物。
3. 使用静态服务器托管 `dist/frontend/`，将 `/api/` 转发到后端。

仅构建一端时，使用 `npm run build:backend` 或 `npm run build:frontend`。指定其他配置目录时，在后端启动命令后追加 `--config ./local-config`。

### 检查与测试

1. 执行 `npm run check` 检查类型、代码规则、格式和规格。
2. 准备 `test/config.yaml` 引用的测试变量及 PostgreSQL，首次执行 UI 测试前运行 `npm run test:e2e:install`。
3. 执行 `npm run test:all` 运行全部测试，执行 `npm run test:e2e:report` 查看 UI 测试报告。

单独运行 Vitest 使用 `npm test`，运行 UI 测试使用 `npm run test:e2e`，生成覆盖率使用 `npm test -- --coverage`。

`start:jobs` 和 `cli` 尚未实现，暂不可用。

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
