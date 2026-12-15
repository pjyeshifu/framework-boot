# Design

## Context

数据库 change 提供业务数据源、事务和就绪检查。Redis 作为普通加速缓存接入该访问路径。

## Goals / Non-Goals

**Goals**

- 业务模块可以声明键、有效期和失效规则，并在 Redis 不可用时继续通过数据源完成读取。

**Non-Goals**

- 缓存契约仅用于可容忍短暂陈旧的数据。锁、共享限频、任务协调及以 PostgreSQL 作为缓存存储的方案按具体需求建设。

## Decisions

- `cache/redis.ts` 用 node-redis 统一连接、错误事件、重连与退出。连接和命令设置短超时，断线期间避免积压命令。启用时校验配置，服务运行期间允许 Redis 不可用。HTTP 就绪继续依赖 PostgreSQL。
- `cache/client.ts` 统一封装 JSON 校验、读穿和失效，`cache/keys.ts` 集中定义项目名前缀、业务维度、TTL 及关联键。回源失败传给调用方，缓存读写问题经有界等待后降级。业务调用方在数据库提交后触发失效。
- 验收使用隔离 Redis、PostgreSQL 和测试专用键，覆盖真实 TTL、失效、提交与回滚以及恢复。增加可选的 Redis 连接配置与部署说明，HTTP 镜像通过运行时配置连接部署方管理的 Redis。

## Risks / Trade-offs

- 失效失败和并发回填都可能带来短暂陈旧。为每个缓存类别声明可容忍的 TTL 窗口，并记录失效故障。强一致读取直接访问数据源。
