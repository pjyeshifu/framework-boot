# 应用流程图

供人工查阅，流程规则以 [应用开发指引](../../AGENTS.md) 为准。

实线表示步骤顺序，虚线表示资料流转。变更产物中的文件名以 `openspec/changes/<change>/` 为基准。

## 1. 变更流程

```mermaid
flowchart TD
    needs[/"用户指定的需求资料与约束"/]
    baseline[/"现有应用代码、配置与测试<br/>有效规格与进行中的 change 产物<br/>适用工程规范"/]
    execution[/"工程与测试的执行命令、配置<br/>所需环境"/]
    prepare["3.1 准备"]
    scope[/"目标 · 范围 · 约束<br/>可复用能力 · 实际缺口 · 阻塞项"/]
    existing[/"已有 change 产物与已确认结论（修订时）"/]
    propose["3.2 提案"]
    plan[/"提案（proposal.md）<br/>规格增量（specs/，适用时）<br/>实现设计（design.md，适用时）<br/>任务清单（tasks.md）"/]
    implement["3.3 实施（TDD）"]
    changes[/"代码 · 测试 · 配置 · 文档<br/>更新的 change 产物<br/>任务清单状态（tasks.md）"/]
    verify["3.4 验收"]
    evidence[/"验收记录（verification.md）"/]
    commit["commit 与 push"]
    accepted[/"已验收 commit<br/>分支 push 结果"/]
    archive["3.5 归档<br/>有规格增量先同步并核验"]
    archived[/"有效规格（openspec/specs/）<br/>归档 change（openspec/changes/archive/）<br/>Git commit 与分支 push 结果"/]

    needs -.-> prepare
    baseline -.-> prepare
    execution -.-> prepare
    prepare -.-> scope
    scope -.-> propose
    existing -.-> propose
    prepare -->|影响提案的关键歧义及阻塞问题已解决| propose
    propose -.-> plan
    plan -.-> implement
    plan -.-> verify
    propose -->|方案已确认且已获实施授权| implement
    implement -.-> changes
    changes -.-> verify
    implement -->|实施任务完成、相关测试及适用检查通过，产物一致| verify
    implement -->|方案变化或跨模块、大范围重构，暂停受影响的实施| propose
    verify -.-> evidence
    verify -->|需修复实现| implement
    verify -->|方案或规格需调整| propose
    verify -->|验收通过| commit
    changes -.-> commit
    evidence -.-> commit
    commit -.-> accepted
    accepted -.-> archive
    commit -->|用户授权归档| archive
    archive -.-> archived
```

## 2. 应用版本发布流程

```mermaid
flowchart TD
    history[/"上次发布 tag 与目标 commit"/]
    evidence[/"change 产物及其验收记录"/]
    scope["1. 核对范围与条件"]
    releaseScope[/"本次发布范围"/]
    rules[/"应用版本规则<br/>用户指定版本（如有）"/]
    version["2. 确定版本"]
    confirmed[/"已明确的应用版本号"/]
    release["3. 执行发布"]
    metadata[/"应用版本（package.json）<br/>依赖锁文件（package-lock.json）<br/>应用版本记录（RELEASES.md）"/]
    published[/"发布 commit 与 tag<br/>分支与 tag 的 push 结果"/]
    report["4. 反馈结果"]
    result[/"版本 · 所含 change · 记录路径<br/>Git、分发与部署状态"/]
    blocked["报告阻塞"]

    history -.-> scope
    evidence -.-> scope
    scope -.-> releaseScope
    releaseScope -.-> version
    releaseScope -.-> release
    rules -.-> version
    scope -->|发布条件满足| version
    scope -->|发布条件不满足| blocked
    version -.-> confirmed
    confirmed -.-> release
    version -->|版本号已明确| release
    release -.-> metadata
    release -.-> published
    metadata -.-> report
    published -.-> report
    release -->|检查及分支与 tag 的 push 均成功| report
    release -->|检查或 Git 操作无法完成| blocked
    report -.-> result
```
