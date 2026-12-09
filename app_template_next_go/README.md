# Next.js + Go 应用

Next.js 前端与 Go 后端的应用工程。

## 1. 环境准备与配置

以下命令在本目录执行。

1. 安装 Node.js >= 22.12.0 和 npm。
2. 执行 `npm ci` 安装锁定依赖、`npm run typecheck` 检查类型、`npm run openspec -- list` 确认 OpenSpec CLI 可读取变更目录。
3. 需要运行 UI 测试时，执行 `npm run test:e2e:install` 安装 Playwright 配套 Chromium。
4. 按下述运行配置说明选择应用环境和配置目录，环境变量可参考 `.env.example`。
5. Go Module 建立后，安装与 `src/backend/go.mod` 声明匹配的 Go 工具链，执行 `go -C src/backend mod download`、`go -C src/backend mod verify` 准备并校验后端依赖。TODO：补充 Go Module 及版本要求。

Go 工程命令通过 `go -C src/backend <子命令>` 定位后端模块，包路径以模块根为基准。

### 运行配置

TODO：按以下启动约定实现后端配置组件，补充配置文件和 `.env.example`。

配置目录默认为当前工作目录下的 `config/`，可通过 `--config` 指定其他相对或绝对目录。运行环境按 `--env`、`APP_ENV` 的顺序选择，仅允许 `development`、`test`、`production`；两者均未提供或最终值非法时启动失败。每次只加载选定环境的 `<环境名>.yaml`，显式参数无效或文件缺失时不会回退到其他目录或环境。

配置目录和日志目录的相对路径从启动命令的工作目录解析。`${变量名}` 引用环境变量。需要允许挂载密钥时，声明 `{ env: SERVICE_VALUE, fileEnv: SERVICE_VALUE_FILE }` 并提供其中一个来源。文件来源的变量值为文件路径。

`NODE_ENV` 仅表示框架运行模式；测试与生产部署均可使用 `NODE_ENV=production`，应用环境分别选择 `test`、`production`。

`NODE_ENV` 不控制 Go 后端。

### OpenSpec 命令行工具

OpenSpec CLI 锁定为 `2.0.0`，采用 `spec-driven` 工作流。升级时同步更新这里的版本说明，并核对命令和工作流，更新受影响的文档。

| 操作 | 命令 |
| --- | --- |
| 查看变更 | `npm run openspec -- list` |
| 校验规格 | `npm run spec:validate` |
| 升级工具 | `npm install --save-dev --save-exact @fission-ai/openspec@latest` |

## 2. 本地构建与运行

### 前端

TODO：补充前端应用、本地开发与静态导出命令、访问地址。

### 后端服务

运行产物为 `dist/backend/server`，Windows 添加 `.exe`。

后端实现并构建后，约定从应用根目录启动；以下为 PowerShell 示例，当前尚不可执行。

```powershell
.\dist\backend\server.exe --env development
```

此命令读取 `config/development.yaml`。指定其他目录可执行 `.\dist\backend\server.exe --env development --config D:\configs\my-app`。也可设置 `$env:APP_ENV = 'development'` 后执行 `.\dist\backend\server.exe`。

TODO：补充后端服务实现、构建命令、健康检查和 API 文档入口。

### 测试

`npm run typecheck` 检查 TypeScript 类型，`npm test` 运行全部 Vitest 测试，`npm run test:e2e` 运行 Chromium UI 测试，`npm run test:e2e:report` 查看 HTML 报告。

TODO：补充静态规则与格式检查、覆盖率、Go 后端测试命令及 UI 测试的应用启动方式。

### 定时任务

运行产物为 `dist/backend/jobs`，Windows 添加 `.exe`。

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
