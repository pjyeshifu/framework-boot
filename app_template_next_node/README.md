# Next.js + Node.js 应用

Next.js 前端与 Express 后端的应用工程。

## 1. 环境准备与配置

以下命令在本目录执行。

1. 安装 Node.js >= 22.12.0 和 npm。
2. 执行 `npm ci` 安装依赖，执行 `npm run typecheck` 检查类型。
3. 需要运行 UI 测试时，执行 `npm run test:e2e:install` 安装 Chromium。
4. 参考 `.env.example` 配置环境变量和数据服务。

后端运行环境通过 `--env` 或 `APP_ENV` 选择，配置目录默认为 `config/`，可通过 `--config` 指定。每次只加载对应的 `<环境名>.yaml`。

### OpenSpec 命令行工具

OpenSpec CLI 锁定为 `2.0.0`，采用 `spec-driven` 工作流。

| 操作 | 命令 |
| --- | --- |
| 查看变更 | `npm run openspec -- list` |
| 校验规格 | `npm run spec:validate` |
| 升级工具 | `npm install --save-dev --save-exact @fission-ai/openspec@latest` |

## 2. 本地构建与运行

### 本地开发

```bash
npm run dev:backend -- --env development
npm run dev:frontend
```

页面地址为 `http://127.0.0.1:3000`，API 文档地址为 `http://127.0.0.1:3100/api/docs`。

### 构建与运行产物

```bash
npm run build
npm run start:server -- --env development
```

静态服务器托管 `dist/frontend/`，并将 `/api/` 转发到后端。单独构建前端或后端时，使用 `npm run build:frontend` 或 `npm run build:backend`。

### 检查与测试

```bash
npm run check
npm run test:all
npm run test:e2e:report
```

单独运行 Vitest 使用 `npm test`，UI 测试使用 `npm run test:e2e`，覆盖率使用 `npm test -- --coverage`。

定时任务和 CLI 入口已预留，待对应能力实现后补充运行命令。

## 3. 部署与分发

### 测试环境

使用 Docker、Docker Compose 和隔离 PostgreSQL。先配置 `.env`、证书及镜像仓库，再执行：

```bash
sh scripts/deliver.sh build --env test --commit <完整commit>
sh scripts/deliver.sh deploy --env test --release <release.json路径>
sh scripts/deliver.sh status --env test
sh scripts/deliver.sh stop --env test
```

### 生产环境

生产部署复用测试环境验证通过的镜像和 `release.json`，使用蓝绿策略：

```bash
sh scripts/deliver.sh deploy --env production --strategy blue-green \
  --release <测试通过的release.json路径> --url https://app.example.com
sh scripts/deliver.sh rollback --env production --strategy blue-green
```

### CLI 客户端分发

TODO：补充分发地址、安装与升级命令、版本查询及支持的 API 版本。

## 4. 开发入口

开发与版本发布流程、版本管理、交付要求及专项规范入口见 [应用开发指引](AGENTS.md)。

变更与应用版本发布的流程图见 [应用流程图](docs/engineering/workflows.md)。
