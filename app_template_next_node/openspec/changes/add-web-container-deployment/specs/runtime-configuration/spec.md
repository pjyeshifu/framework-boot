# Spec Delta

## ADDED Requirements

### Requirement: 显式声明应用限制并拒绝隐含驱动配置

应用配置 SHALL 显式提供 api.bodyMaxSizeBytes 及 PostgreSQL migration.statementTimeoutMs，缺失或非法时失败，不在消费处回填。项目未支持的驱动环境入口 MUST 在驱动首次读取前拒绝，不泄露变量值。

#### Scenario: 配置传递至实际使用处

- **WHEN** 配置有效并启动服务或迁移
- **THEN** JSON body 使用声明的字节上限，迁移使用专用语句期限，服务保留业务查询期限

#### Scenario: 未声明环境变量影响驱动

- **WHEN** 进程环境或环境文件含 PGSSLMODE、PGSSLNEGOTIATION、PGAPPNAME、PGREPLICATION、PGBINARY、PGCLIENT_ENCODING 或 NODE_PG_FORCE_NATIVE
- **THEN** 相关入口明确失败，仅指出变量名，不允许这些值改变连接或驱动选择
