# Proposal

## Why

需要固定时间或周期触发的业务工作应有独立进程、执行记录与补跑入口，使一次运行的结果可追溯。

## What Changes

- 提供单实例 node-cron 调度、任务定义与启停、时区、重叠策略及退出清理。
- 交付 `job_runs` 迁移、运行日志、手动补跑和默认禁用的示例任务，并在 Compose 中提供可选任务服务。

## Capabilities

### New Capabilities

- `scheduled-jobs` 单实例调度、执行记录、任务日志及显式补跑。

### Modified Capabilities

## Impact

- 依赖 `add-postgres-persistence` 与 `add-web-container-deployment`。调度和持久化验证使用可控时钟和隔离 PostgreSQL，Compose 验证独立进程装配。
- 通过标准为按时区触发、重叠按策略跳过、结果正确落库、任务日志可关联、关闭可清理、失败后可手动补跑。单实例停机时段可按业务范围补跑。
- 后端镜像复用，新增 `dist/backend/jobs/main.js` 与 SQL 迁移。增量进度记录和分布式调度随需要这些能力的任务建设。
