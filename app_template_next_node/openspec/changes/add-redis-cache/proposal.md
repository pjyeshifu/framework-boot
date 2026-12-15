# Proposal

## Why

常见业务项目需要可复用的 Redis 加速缓存。用独立 change 可以验证缓存故障和数据库回源，且无需等待容器部署。

## What Changes

- 提供可配置启停的 Redis 连接、键空间、序列化、校验、TTL、读穿及提交后失效。
- 缓存不可用、超时或数据失效时继续访问数据源，并保留数据源原始失败。补齐 Redis 部署接入参数。

## Capabilities

### New Capabilities

- `redis-cache` 缓存键、TTL、回源、降级及事务提交后的失效。

### Modified Capabilities

## Impact

- 依赖 `add-postgres-persistence`，继承本地 Web 底座。验收使用隔离 Redis 与 PostgreSQL，前者验证实际 TTL 和失效，后者验证事务和回源。
- 通过标准为缓存命中与过期生效、提交后关联失效、回滚保留原缓存、断开可回源且恢复后能重新缓存。Redis 故障不改变数据库就绪判定。
