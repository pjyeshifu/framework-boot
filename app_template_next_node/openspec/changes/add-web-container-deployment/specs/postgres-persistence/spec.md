# Spec Delta

## ADDED Requirements

### Requirement: 分离业务查询与迁移语句期限

迁移 SHALL 使用所选源的 migration.statementTimeoutMs，服务连接 SHALL 使用 statementTimeoutMs。默认搜索路径 SHALL 保持 defaultSchema 后追加 public，不作为权限隔离边界。

#### Scenario: 迁移和服务使用不同语句期限

- **WHEN** 同一源的业务及迁移期限配置不同并分别运行
- **THEN** 各连接使用对应期限，超时按现有失败协议处理，显式限定 Schema 的查询保持原行为
