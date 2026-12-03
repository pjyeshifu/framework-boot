# 应用开发指引

规定 Coding Agent 推进应用变更及版本发布的流程、确认关口和产物要求，以及版本管理、构建、部署与分发规则。

## 1. 适用规范与执行约定

本指引适用于业务功能及工程基础能力，采用 SDD（规格驱动开发）+ TDD（测试驱动开发）：通过 OpenSpec change 明确规格、设计与任务，行为变更在实施过程中测试先行，最终按规格验收。执行前读取 `docs/engineering/VERSION`，并按影响范围读取以下专项规范：

| 规范 | 范围 |
| --- | --- |
| [技术选型与架构](docs/engineering/architecture.md) | 技术选型、应用目录、运行与部署架构 |
| [编码规范](docs/engineering/coding.md) | 分层、代码组织、契约和实现 |
| [测试规范](docs/engineering/testing.md) | TDD、测试覆盖、环境和诊断 |

工程命令在目标应用根目录执行；未另行说明的路径以该目录为基准。OpenSpec Skill 中的 `openspec …` 命令统一通过 `npm run openspec -- …` 调用项目锁定的 CLI。

change 验收、change 归档、应用版本发布、分发和部署分别记录状态，不相互代替；change 验收或归档不自动触发版本发布，版本发布不自动触发构建和部署、分发。

必要条件无法满足，或检查、操作失败无法自行解决时，暂停相关步骤并报告阻塞。

## 2. 版本管理

### 2.1 Git 版本

- 暂存内容须完整包含本次变更关联的代码、测试、配置、文档及已有验收记录，不混入他人或无关修改。
- commit message 的标题采用 `<类型>(<范围>): <变更摘要>`，类型如 `feat`、`fix`、`refactor`、`docs`、`test`、`chore`；正文简述修改原因及验证结果，有 change 时注明其标识，不兼容变更说明影响。
- push 的远程仓库或目标分支不明确时，先请用户确认。
- 不要求每次 commit 升应用版本。

### 2.2 应用版本

- 应用采用 `主版本.次版本.修订版本`：不兼容变更升主版本，兼容的功能新增升次版本，兼容的缺陷修复升修订版本。以应用根目录 `package.json` 的 `version` 为唯一维护入口，同步 `package-lock.json`。
- 应用版本标识一次可独立交付的应用整体，覆盖前端、后端及配套 CLI；CLI 默认与应用使用相同版本号。一次版本发布可包含多个 change。
- 应用版本的 Git tag 使用 `v<版本>`，指向版本、锁文件及应用版本记录一致的发布 commit。
- 应用根目录的 `RELEASE.md` 按版本倒序记录版本号、日期、本次变更摘要、关联 change 的标识与链接及 Git tag；不以依赖清单版本推断已发布状态。
- Docker 镜像、构建产物及 CLI 包的版本标识从统一版本来源生成，不分别手工维护；已发布的版本及 Git tag、已分发的产物不可覆盖。
- API 契约主版本及数据库迁移版本各自独立，不随应用版本同步递增。

### 2.3 工程规范版本

- `docs/engineering/VERSION` 记录本应用采用的工程规范版本，覆盖本指引及三份专项规范，独立于应用版本。
- 升级时比较原规范版本、当前应用及目标规范版本，合并适用调整并保留定制；完成相关验证后更新 `docs/engineering/VERSION`，涉及实现改造时纳入 change。

## 3. 变更流程

`openspec/specs/` 按能力维护业务功能及工程基础能力的有效行为规格。

按以下步骤推进变更（图中 change 内文件名以 `openspec/changes/<change>/` 为基准）：

```mermaid
flowchart TD
    needs[/"用户指定的需求资料与约束"/]
    baseline[/"现有应用代码、配置与测试<br/>有效规格与进行中的 change 产物<br/>适用工程规范"/]
    execution[/"工程与测试的执行命令、配置<br/>所需环境"/]
    prepare["3.1 准备"]
    scope[/"目标 · 范围 · 约束<br/>可复用能力 · 实际缺口 · 阻塞项"/]
    existing[/"已有 change 产物与已确认结论（修订时）"/]
    propose["3.2 提案"]
    plan[/"提案（proposal.md）<br/>规格增量（specs/）<br/>实现设计（design.md）<br/>任务清单（tasks.md）"/]
    implement["3.3 实施（TDD）"]
    changes[/"代码 · 测试 · 配置 · 文档<br/>更新的 change 产物<br/>任务清单状态（tasks.md）"/]
    verify["3.4 验收"]
    evidence[/"验收记录（verification.md）"/]
    commit["commit 与 push"]
    accepted[/"已验收 commit<br/>分支 push 结果"/]
    archive["3.5 归档"]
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

### 3.1 准备

- 按任务范围核对用户指定的需求资料与约束、现有应用代码、配置与测试、有效规格（`openspec/specs/`）、进行中的 change（`openspec/changes/` 中未归档的变更）及其产物，以及适用工程规范；核对工程与测试的执行命令、配置及所需环境。
- 目标应用不明确、需接续但无法确定已有 change，或需求歧义、资料冲突影响范围、业务行为、兼容性或验收标准时，先向用户澄清。按需使用 `openspec-explore`。
- 汇总目标、范围、约束、可复用能力、实际缺口及阻塞项，作为提案输入；影响提案的关键歧义及阻塞问题解决后进入提案。准备结果纳入提案，不单独创建文档。

### 3.2 提案

- 承接准备结果编写方案；修订已有 change 时，先读取其现有产物及已确认结论。
- 默认以一个完整目标组织一个 change，以任务清单拆分内部步骤；存在多个可分阶段交付的目标、重大前置不确定性，或范围及任务过多难以有效审查和验收时，拆分多个 change，说明范围、依赖及理由。
- 使用 `openspec-propose` 新建变更，使用 `openspec-update-change` 修订已有变更，在 `openspec/changes/<change>/` 维护提案（`proposal.md`）、规格增量（`specs/`）、实现设计（`design.md`）及任务清单（`tasks.md`）。实现设计按复杂度说明关键模块职责、主要调用关系、必要机制及重要技术取舍的依据。测试任务纳入任务清单；涉及复杂验证机制或重要取舍时，在实现设计中说明。
- 遵循已确定的选型和架构，优先复用已有实现；新增依赖核验兼容性并说明用途。涉及已有接口、数据结构或运行环境的兼容性变化时，按实际影响说明支持版本、兼容期限、迁移方案及旧接口或结构的移除条件。
- 重要技术选型或架构方案尚未确定，或新增基础设施、架构调整涉及兼容性、安全、数据一致性、性能目标及运维成本的重要取舍时，推荐方案并说明理由与影响，请用户确认。规范内的低风险局部实现由 Coding Agent 决定。
- 报告 change 标识、产物路径、实现思路、重要取舍和待确认事项，简述测试方式、关键覆盖范围及必要环境，集中请用户确认方案；确认结论更新到当前 change 对应的提案、规格增量、实现设计或任务清单，未确认假设明确标注。

### 3.3 实施

- 读取当前 change 的提案、规格增量、实现设计及任务清单；方案已确认且已获实施授权后，使用 `openspec-apply-change`，以任务清单为唯一任务来源，遵循 [测试规范](docs/engineering/testing.md) 执行 TDD，及时更新任务状态。
- 仅修改当前任务范围，不覆盖他人修改；依赖变更锁定版本并同步清单与锁文件；敏感信息和生成产物不得 commit。
- 修改代码时及阶段实现完成后，主动对照 [编码规范的结构设计要求](docs/engineering/coding.md#结构设计) 检查受影响代码，及时将必要的局部重构纳入当前任务，保持行为与契约不变，确保有测试覆盖。
- 需改变已确认的范围、行为、完成标准或重要技术决策，或开展跨模块、大范围重构时，暂停受影响的实施，说明必要性、影响及验证范围；经用户确认后更新对应 change 产物，再继续实施。独立且超出范围的重构另建 change。
- 变更同步受影响的文档、配置及入口；设计决策变化更新当前 change 的实现设计，行为或契约变化更新其规格增量；有效规格按需使用 `openspec-sync-specs` 单独同步。
- 需要协作或保存阶段成果时，可按 Git 版本中的 commit 与 push 约定提前 commit 和 push。
- 实施任务完成、相关测试及适用检查通过，且代码、配置、文档与 change 产物一致后进入验收。

### 3.4 验收

- 使用 `openspec-verify-change`，依据适用的有效规格及当前 change 的规格增量核对实现，检查实现设计的一致性及任务清单的完成情况。
- 默认委派独立子 Agent 按适用工程规范审查代码，提供比较基准、完整变更范围（含未 commit 的修改）及当前 change 产物。
- 按适用工程规范和变更影响确定检查范围，包含 `npm run spec:validate`；复用与当前实现、所需环境及验证范围一致的有效结果，补齐缺失检查。
- 需修复实现时返回实施；需调整方案或规格时返回提案；修正后重新验证受影响范围。
- 完成标准满足、适用检查通过且无未解决的阻塞问题时，方可标记为“已验收”；不适用项注明原因，单独记录。
- 在 `openspec/changes/<change>/verification.md` 保存与最终实现一致的验收记录，包含：
    - 验收日期、验证依据的 Git commit 哈希、未 commit 的修改范围、审查比较基准、规格路径、技术栈及工程规范版本。
    - 实际验证范围、命令、结果、代码审查方式及结论、规格核验结论；未执行、不适用、跳过或中断项及其原因。
    - 审查发现区分明确违规或缺陷与判断性改进建议，注明位置、影响、处理建议及结果；遗留问题说明暂缓原因及后续安排。
    - 必要证据链接及最终结论（通过或未通过）。
- 记录保留可复核的摘要，必要证据不得仅依赖会被清理的本地产物。验收后有实现变更时，须重新验证受影响范围并更新记录。
- 验收通过后按 Git 版本中的 commit 与 push 约定 commit 和 push，报告实现内容、验收结论、记录路径、commit 哈希及分支 push 结果。

### 3.5 归档

- 已验收且用户授权归档时，使用 `openspec-archive-change`；有规格增量时，必须先同步并核验通过，不允许跳过同步直接归档。
- 修正已有文档中因归档失效的 change 链接，执行 `npm run spec:validate` 并检查受影响的链接。
- 检查通过后，按 Git 版本中的 commit 与 push 约定 commit 和 push；补充报告 commit 哈希及分支 push 结果。

## 4. 应用版本发布流程

版本发布以版本号、版本记录及 Git tag 标记已验收的应用状态。

按以下步骤执行：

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
    metadata[/"应用版本（package.json）<br/>依赖锁文件（package-lock.json）<br/>应用版本记录（RELEASE.md）"/]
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

1. **核对范围与条件**：结合 Git 历史及 change 产物汇总上次发布 tag 至目标 commit 的全部应用变更；首次发布包含截至目标 commit 的全部应用变更。历史版本所含 change 的单纯归档和链接调整不重复计为功能变更。当前应用所有 change 均须已验收，全部应用变更已纳入 Git，待发布代码须已通过验收。
2. **确定版本**：沿用用户指定的版本号；未指定时按版本规则建议，取得用户确认后推进。
3. **执行发布**：更新应用版本、锁文件及 `RELEASE.md`，执行适用检查后依次 commit、push，再按应用版本规则在该 commit 上创建 tag 并 push；分支和 tag 均已 push 到远程后才算发布完成。
4. **反馈结果**：报告应用版本、所含 change、`RELEASE.md` 路径、commit 哈希、Git tag 及分支和 tag 各自的 push 结果；分发、部署按实际状态分别说明。

## 5. 构建、部署与分发

构建生成可运行或可分发的产物；分发将产物提供到制品仓库或下载渠道供安装使用；部署将应用配置并运行于目标环境。交付表示约定成果满足验收目标。

### 5.1 检查与构建产物

- 构建时注入应用版本和 Git commit 哈希，运行时不依赖 Git 仓库；后端服务及定时任务启动时通过公共 logger 记录，CLI 提供 `--version`，独立版本查询入口按需提供。
- CI 在应用根目录通过 `npm ci` 安装 Node.js 锁定依赖，并执行适用检查。
- Go 依赖通过 `go -C src/backend mod download`、`go -C src/backend mod verify` 准备并校验。
- 执行 `npm run typecheck` 独立检查 TypeScript 源码、测试及工具配置；测试运行器的 TypeScript 转译不替代类型检查。当前由 Vitest 和 Playwright 转译测试入口；应用引入时配置各自构建及运行入口，不默认由 Node.js 直接执行 TypeScript。
- Go 后端执行 `go -C src/backend vet ./...`、`go -C src/backend test -race ./...` 及 `go -C src/backend build ./...`；执行 `go -C src/backend fmt ./...` 后不得产生格式修改，不以运行 Go 源码作为交付方式。
- 应用源码统一放在 src/。交付产物按 frontend、backend、cli 分别放入应用根目录的 dist/，不纳入 Git commit。构建输出与启动脚本及部署配置保持一致。工具构建缓存按工具配置管理。
- 前端构建完成后，将 Next.js 静态导出文件整理至 dist/frontend/，由 Nginx 托管；不交付 .next/ 等构建过程目录。
- 后端通过 `go -C src/backend build -o ../../dist/backend/server ./cmd/server` 构建，任务入口按需以相同方式从 ./cmd/jobs 输出至 dist/backend/jobs（Windows 添加 .exe）；输出路径相对于模块根目录，运行时执行目标平台的 Go 二进制。按包构建并覆盖运行依赖，不仅编译单个 main.go；普通构建自动排除 *_test.go，其他测试辅助代码不得被生产入口依赖。
- 启用 CLI 时构建至 dist/cli/，入口为 main.js，从 src/cli/package.template.json 生成包内 package.json，填入应用版本；运行依赖打包或在该文件中显式声明，不依赖包外源码；交付不包含后端实现、私密配置或凭据。
- CLI 包内 package.json 的 `name` 使用 `<项目标识>-cli`，`bin` 中的命令名使用 `<项目标识>`。
- 生产产物仅包含运行必需内容，不复制测试代码、样本资源、报告或测试专用依赖。

### 5.2 部署、分发与回退

- 测试与生产各自使用独立的 PostgreSQL 实例，隔离配置、网络、凭据和数据。
- Docker 镜像名使用 `<项目标识>-<组件>`。Compose 项目名使用 `<项目标识>-<部署实例>`，部署实例名由部署配置指定，如 `test`、`production`。服务名按职责命名，如 `frontend`、`backend`、`jobs`，容器名由 Compose 按项目名、服务名和副本编号生成。
- 宿主机日志目录使用 `<日志根目录>/<项目标识>/<部署实例>`。日志根目录、目录权限及外部数据服务连接由部署环境配置。生产服务的重启和监控单独配置，不能把健康检查视为自动恢复。
- CD 明确备份、迁移、部署、就绪和冒烟验证顺序。
- 同一构建产物在测试、生产环境间晋级，部署记录保留实际产物标识及配置版本，不记录密钥值。
- 数据库迁移遵循 [编码规范的数据迁移约定](docs/engineering/coding.md#数据迁移)；迁移前评估存量数据规模、锁等待及长事务对线上读写的影响，按需分批回填或安排维护窗口，执行后核验数据完整性及转换结果。
- 部署计划明确结构扩展、数据回填、应用切换及旧结构移除的顺序；兼容期结束且相关读写路径已切换后才移除旧结构，部署前明确备份及应用与数据的回退或恢复方式。
- CLI 从构建产物目录执行 npm pack，通过公共或私有 npm 仓库或 .tgz 文件分发；声明支持的 API 版本。分发前检查包内容，在干净环境安装打包产物，验证命令映射、帮助、版本显示、退出码及目标 API 的基本调用。
