# 技术选型与架构

定义系统的技术选型、项目整体目录结构及运行与部署架构，说明系统如何选型、组织项目目录及部署连接；不定义交付操作流程，也不作为功能已实现的证明。

## 1. 技术选型

后端采用 Go，前端及 CLI 采用 TypeScript + ESM，React 组件使用 TSX，前后端框架分别为 Next.js 和 net/http、chi、Huma。

以下为目标选型，不代表依赖或服务已全部安装，也不代表必需全部启用。Web 基线采用静态前端、Go 后端及 PostgreSQL；CLI、MCP、WebSocket、缓存、文档数据、向量、图、搜索及任务调度等按需要启用。PostgreSQL 扩展实施前核验数据库主版本、扩展之间及部署镜像的兼容性。

### 前端

| 功能/模块 | 选型 | 补充说明 |
| --- | --- | --- |
| 前端 | Next.js App Router 静态导出、Tailwind CSS、shadcn/ui | 页面、样式与组件 |
| 表单 | React Hook Form、Zod | 表单状态与声明式校验 |
| 服务端数据管理 | TanStack Query，按需引入 | 缓存、刷新、乐观更新 |
| 本地状态 | React 状态、Context、URL；复杂共享状态再引入 Zustand | 按状态归属选择 |
| 行为埋点采集 | 自建轻量 tracking 组件，按需启用 | 基于浏览器能力采集并批量上报，暂不引入专用埋点 SDK |

### 后端服务与通信

| 功能/模块 | 选型 | 补充说明 |
| --- | --- | --- |
| API | net/http、chi、Huma、RESTful API | RESTful 后端基线 |
| API 参数 | Go struct、Huma JSON Schema | 入参、出参 Schema 与参数校验 |
| API 文档 | OpenAPI、Huma、Swagger UI | 从 Schema 与路由注册信息生成文档 |
| API 限频 | golang.org/x/time/rate、共享计数存储适配 | API 请求限频 |
| MCP | MCP 官方 Go SDK | 实现 MCP 协议及工具、资源等入口处理 |
| CLI | Commander | 定义命令、选项及帮助信息，提供 CLI 入口处理 |
| WebSocket | coder/websocket | 标准 WebSocket |
| 认证 | golang-jwt/jwt | Access JWT 与 Refresh JWT 的签发、验证 |
| 外部 HTTP 调用 | net/http、Resty | 底层使用 net/http 发起请求，Resty 提供统一客户端、JSON 处理、超时、错误处理、钩子与重试策略 |
| 行为埋点接收 | 复用 chi、Huma、slog，按需启用 | 接收并校验批量事件，写入独立埋点日志文件，暂不引入专用分析平台 |

### 数据与存储

| 功能/模块 | 选型 | 补充说明 |
| --- | --- | --- |
| 关系数据库 | PostgreSQL | 关系型数据存储 |
| 数据访问 | GORM、pgx stdlib、database/sql（sql.DB） | GORM 提供 ORM 与查询构建，pgx stdlib 提供 PostgreSQL 驱动，sql.DB 提供共享连接池，同时支持参数化 SQL |
| 文档数据库 | PostgreSQL 原生 JSONB | 存储和查询嵌套、半结构化文档，按查询需要配置 JSONB 索引；用于文档数据场景 |
| 向量数据库 | PostgreSQL + pgvector（vector 扩展） | 向量存储、相似度检索及索引；向量生成由应用接入模型完成 |
| 图数据库 | PostgreSQL + Apache AGE（age 扩展） | 属性图存储与 openCypher 查询 |
| 缓存 | PostgreSQL 或 Redis | PostgreSQL 适合轻量负载减少设施，Redis 适合高频访问和原生 TTL |
| 搜索引擎 | PostgreSQL + ParadeDB（pg_search 扩展） | 全文检索、BM25 排序；分词及中文检索效果按业务语料验证 |

### 其他基础设施

| 功能/模块 | 选型 | 补充说明 |
| --- | --- | --- |
| 日志 | log/slog、自建按天滚动 Writer | 请求、任务、埋点、应用、错误日志 |
| 链路追踪 | OpenTelemetry Go SDK、OTLP 导出 | 采集与传播链路上下文，关联日志；Collector 按需部署，追踪存储与查询后端在接入时选定 |
| 简单定时任务 | robfig/cron | 适合单进程、可接受停机漏执行的调度 |
| 分布式定时任务 | Asynq、Redis | 需要持久化调度、积压、延迟或多 Worker 执行时引入 |
| 配置管理 | goccy/go-yaml、Go struct、go-playground/validator | 解析分环境 YAML 配置，统一校验组件做启动时类型、范围及条件校验 |

### 工程工具与部署

| 功能/模块 | 选型 | 补充说明 |
| --- | --- | --- |
| 依赖管理 | 前端及工具使用 npm，后端使用 Go Modules | package-lock.json 锁定 Node.js 依赖；go.mod 声明 Go 依赖版本，go.sum 校验模块内容 |
| 代码工具 | 前端及 CLI 使用 TypeScript、ESLint、Prettier；后端使用 Go 编译器、go vet、gofmt | 类型检查、静态检查与格式化；ESLint、Prettier 待实施时配置 |
| 测试 | 前端 Vitest、后端 testing + httptest、UI Playwright + Chromium | 单元测试、集成测试及 UI 测试；性能测试与 AI 数据集测评仅预留，框架待定 |
| 部署 | Docker Compose、Nginx | 测试及生产部署 |

## 2. 应用目录结构

```text
app/
├── README.md                 # 项目介绍、环境准备、运行、部署与分发入口
├── AGENTS.md                 # 应用变更与版本发布流程、版本管理、交付要求及专项规范入口
├── RELEASES.md               # 应用版本记录及关联 change
├── package.json              # 前端、CLI 及工程工具的 Node.js 依赖与脚本
├── package-lock.json         # Node.js 依赖版本锁定
├── tsconfig.json             # TypeScript 类型检查入口
├── tsconfig.base.json        # 公共类型检查规则（待创建）
├── eslint.config.mjs         # ESLint 静态检查规则、适用范围及忽略项（待创建）
├── .prettierrc.json          # Prettier 代码格式规则（待创建）
├── .prettierignore           # Prettier 忽略范围（待创建）
├── vitest.config.ts          # 前端及 CLI 的 Vitest 单元测试与集成测试配置
├── playwright.config.ts      # Playwright UI 测试配置
├── .env.example              # 环境变量名称及占位值模板（待创建）
├── openspec/                 # OpenSpec 配置、有效规格及变更记录
├── docs/                     # 应用文档
│   └── engineering/          # 架构、编码、测试专项规范及 VERSION
├── config/                   # 分环境 YAML 配置（待创建）
├── db/                       # 数据库迁移资源
│   └── migrations/           # 按数据源及版本组织迁移文件
├── deploy/                   # Dockerfile、Compose 文件及 Nginx 配置
├── dist/                     # 最终交付产物，构建时生成
│   ├── frontend/             # 前端静态导出文件
│   ├── backend/              # Go 二进制 server、jobs，Windows 添加 .exe
│   └── cli/                  # CLI 可分发产物
├── scripts/                  # 工程辅助脚本
├── src/                      # 业务代码
│   ├── frontend/             # Next.js 项目根目录
│   ├── backend/              # Go Module，以下内容待创建
│   │   ├── go.mod            # Go 模块、依赖版本及工具链要求
│   │   ├── go.sum            # Go 依赖内容校验记录
│   │   ├── cmd/              # 程序入口
│   │   │   ├── server/       # 常驻服务入口 main.go
│   │   │   ├── migrate/      # 迁移命令入口 main.go
│   │   │   └── jobs/         # 按需：定时任务及 Worker 入口 main.go
│   │   ├── internal/         # 后端内部实现
│   │   └── test/
│   │       ├── unit/         # Go 后端单元测试
│   │       ├── integration/  # Go 后端集成测试
│   │       └── support/      # 按需：Go 测试辅助代码
│   └── cli/                  # TypeScript CLI 客户端（按需创建）
├── test/                     # 自动化测试
│   ├── config.yaml           # 自动化测试配置（按需创建）
│   ├── unit/                 # 前端及 CLI 单元测试
│   ├── integration/          # 前端及 CLI 集成测试
│   ├── e2e/                  # UI 测试
│   ├── performance/          # 性能测试
│   ├── evaluation/           # AI 数据集测评
│   ├── fixtures/             # 测试样本资源与专用页面
│   └── support/              # 测试辅助代码（按需创建）
└── test-result/              # 测试运行结果，执行测试时生成
```

## 3. 运行与部署架构

### 运行方式

当前采用 Next.js 静态导出（`output: 'export'`），由前端容器中的 Nginx 托管，不运行 Next.js 服务进程。暂不使用 SSR、Server Actions 或运行时 Route Handlers，后续需要时另行评估架构变更。

后端采用 net/http、chi、Huma 提供业务 API，按需接入 MCP HTTP 及 WebSocket，共用后端服务进程；定时任务按需作为独立服务运行，可复用后端镜像。

### 部署拓扑与访问关系

以下为测试、生产环境的目标部署拓扑，展示服务边界、客户端访问路径及后台任务的数据访问关系；本地开发不要求采用此部署方式。

```text
浏览器 / CLI / MCP 客户端
  └─ HTTPS / WSS → Nginx（frontend 容器）
                    ├─ 页面及资源请求 → 容器内的 Next.js 静态导出文件
                    └─ 业务 API、API 文档、MCP HTTP、WebSocket → backend 容器
                                                                ├─ PostgreSQL（独立部署）
                                                                └─ Redis（按需）

定时任务（按需部署，独立 Compose 服务）
  ├─ PostgreSQL（与后端共用）
  └─ Redis（Asynq 必需，其他用途按需）
```

- 浏览器通过同源路径访问页面及 API，CLI 在客户端运行，通过 HTTPS 调用 REST API，MCP 客户端通过 HTTPS 访问 MCP 端点；客户端不直接连接数据库。WebSocket 使用 WSS。
- 外部客户端访问系统的入站流量统一经 Nginx，启用的后端路径均配置对应转发及访问控制；后端及任务服务不直接暴露公网。PostgreSQL 独立部署，应用通过配置的地址连接；Redis 按需接入，不限定数据服务与应用位于同一主机或 Compose 网络。数据及观测服务通过受控网络访问，限制来源和权限，跨主机通信明确认证与加密方式。
- 后端及任务服务的日志目录挂载到宿主机；迁移 SQL 随应用交付，可只读挂载。
- 接入链路导出时，应用通过 OTLP 发送到 Collector 或兼容后端；Collector 用于接收、处理和转发，不充当追踪存储或查询界面。
