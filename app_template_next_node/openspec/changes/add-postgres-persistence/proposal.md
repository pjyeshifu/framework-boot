# Proposal

## Why

业务项目需要统一的 PostgreSQL 访问与结构迁移能力，避免分别实现连接池、事务和迁移保护。本 change 在既有配置、日志及服务底座上交付这些能力，并通过真实数据库测试完成验证。

## What Changes

- 封装 PostgreSQL 连接池、单源事务及 Drizzle 访问入口，支持具名多数据源、资源预算、超时、错误报告和退出释放。
- 使用 `databases.<名称>` 配置数据源，以 `type` 区分类型；当前实现 PostgreSQL，其他类型保留独立配置但不创建 PG 客户端或执行 PG 迁移。
- 提供独立迁移命令，按数据源选择连接和 SQL 目录，支持四文件协议、校验值、并发锁、逐版本事务及显式逆序回退。目标 database 共用历史和锁，登记 Schema/表必须显式配置，无运行时默认值，`defaultSchema` 仅影响默认查询路径。
- 扩展统一配置组件，支持可选 `.env` 和按配置组、数据源选择加载；自动化测试独立读取 `test/config.yaml`，与部署配置分离。
- 服务启动各步骤记录 application 日志；迁移命令向 stdout/stderr 输出结构化过程及最终汇总，明确起止/计划版本、成功/失败/未执行项、准确步骤、原异常和清理异常，提交结果不确定时不伪报最终版本。
- Vitest、Playwright 配置集中在 `test/`，统一收集单元与集成测试，完整测试包含真实 PostgreSQL 和浏览器验证。

## Capabilities

### New Capabilities

- `postgres-persistence`：具名 PostgreSQL 连接、事务和显式版本迁移，以及配套配置、测试入口和执行过程日志。

### Modified Capabilities

无。

## Impact

- 前置能力：已交付的 `bootstrap-next-node-foundation`。影响后端数据库、配置、服务启动、公共异常序列化、构建和测试；不新增 HTTP 契约、数据库就绪接口或前端展示。
- 依赖：锁定版本的 `pg`、`@types/pg`、`drizzle-orm`、`libpg-query`，分别用于连接、类型、关系访问和 PostgreSQL SQL 预检，版本随依赖锁文件维护。
- 运行边界：仅交付 PostgreSQL 基础能力；不引入业务表、其他数据库驱动、跨库事务、自动读写分离、批量跨源迁移或非事务 DDL 执行流程。
- 配置兼容：数据库使用独立连接字段和必需 `type`，不保留 URL 连接串及旧字段兼容入口；已有旧位置迁移历史须先人工核对。具体边界见[设计](design.md)。
- 验证：使用隔离 PostgreSQL 17 环境，已在 17.12 完成真实连接、事务、迁移、权限和清理验证；测试配置与业务部署配置独立，真实凭据不入库。
- 交付和验证结果分别见[任务](tasks.md)及[验收记录](verification.md)。验收、提交、规格同步与归档分别处理。
