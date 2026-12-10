# Design

## Context

交付范围见[提案](proposal.md)，行为要求见[规格](specs/postgres-persistence/spec.md)。本设计沿用既有配置、日志、Express 服务和四文件迁移约定，数据库基础能力不要求新增业务 API 或页面。

## Goals / Non-Goals

- 连接、事务、迁移和配置解析各有单一实现，供应用与测试复用。
- 连接预算按数据源控制，迁移一致性按目标 database 管理。
- 首期只执行事务型 PostgreSQL SQL；其他数据库驱动、业务迁移版本及非事务 DDL 流程随后续需求交付。

## Decisions

### 1. 模块职责

| 模块 | 职责 |
| --- | --- |
| `src/backend/db/postgres.ts` | 单源连接池、原生事务、断连错误及释放 |
| `src/backend/db/sources.ts` | 按名称创建、取得和关闭 PostgreSQL 数据源 |
| `src/backend/db/relation/client.ts` | 将池或事务连接适配为 Drizzle 访问对象 |
| `src/backend/db/migrations/runner.ts` | 读取迁移文件、核对历史、持锁和执行事务 |
| `src/backend/db/migrations/main.ts` | 命令参数、配置、目标选择、进度输出及退出 |
| `src/backend/config/` | 环境快照、YAML 外部引用、字段校验及只读结果 |
| `src/backend/server/main.ts` | 装配资源、记录启动步骤、监听及退出清理 |

迁移入口直接调用执行器，不增加 scripts 包装或额外执行层。服务只装配数据库资源，不执行迁移；业务模块通过显式注入选择目标源。

### 2. 数据源与事务

`databases` 为非空具名集合，源名使用小写字母开头的字母、数字、连字符。每源必需 `type`；`postgres` 严格校验连接字段，其他类型保留独立配置，接入时再增加专属校验和客户端。

PostgreSQL 使用 `host`、`port`、`database`、`user`、`password`、`defaultSchema` 及连接预算、超时字段，直接传给驱动，避免 URL 编解码影响特殊字符密码。一个进程同源共用一池，不同源独立预算；池按需连接，创建池不证明数据库可达。

事务在同一借用连接上执行 BEGIN、业务操作和 COMMIT；失败回滚并保留原异常，回滚失败报告错误并弃用连接。COMMIT 实际返回 ROLLBACK 时不得报告提交成功。Drizzle 事务复用该原生事务，不增加另一套边界；不提供跨源事务。

回滚错误报告器同步失败时，原事务错误仍以同一对象传播，失效连接弃用；标准错误以结构化备用记录包含回滚和报告故障的完整摘要，备用输出同步失败也不得覆盖主异常。公共异常摘要保持原cause输出格式，按cause优先、聚合成员声明顺序深度遍历AggregateError.errors及嵌套cause，跨共享和循环引用去重，保留各项消息和堆栈；服务关池汇总错误因此可定位每个底层失败。

池和借出连接均监听错误，同一异常只报告一次。关闭操作可重复调用，统一关闭全部池；初始化部分失败时清理已创建资源。服务退出等待 HTTP 连接处理结束后关池，关池失败仍关闭日志并以失败状态退出。

`search_path` 为默认 Schema 加 public；未限定对象名按 PostgreSQL 路径查找，显式限定名按 SQL 访问具备权限的 Schema，不将默认 Schema 当作访问限制。

### 3. 迁移目录、版本与执行

SQL 位于 `db/migrations/<数据源>/<14位版本>/`，每版包含：

| 文件 | 用途 |
| --- | --- |
| `upgrade.sql` | 结构升级 |
| `data.sql` | 数据变更 |
| `snapshot.sql` | 快照交付及完整性校验，不在升级时执行 |
| `rollback.sql` | 显式回退 |

四文件分别计算 SHA-256，版本按升序排列，已应用历史必须是本地版本序列的完整前缀。使用锁定的 PostgreSQL 17 SQL 解析器预检，拒绝顶层事务控制和会话设置，避免字符串、注释或函数体引发关键词误判。

命令必需 `--source`；`up` 应用待执行版本，`down --version <14位版本>` 只回退最近已应用版本。仅加载所选数据源；缺源、未知源或非 PostgreSQL 类型在读取 SQL、创建连接前失败。`--directory` 指定 SQL 根目录，执行器追加源名；未指定时读取随包 SQL。

同一连接取得锁、核对历史，然后逐版本执行事务：upgrade、data 和登记共同提交；提交前失败回滚当前版本，COMMIT通信失败保留结果未知，已确认提交的早期版本保持。回退 SQL 与删除登记共同提交，多版本回退须逐版逆序执行；不可逆版本的回退脚本应主动报错。

### 4. Database 统一迁移边界

源名只用于选择连接及目录。每个目标 database 共用一套历史、校验和固定命名空间的 advisory lock；锁不包含源名、默认 Schema、账号或地址，避免同库不同连接入口并行维护冲突版本。

PostgreSQL 数据源必须通过 migration.schema/table 显式配置登记位置，Schema、执行器均不提供默认值；部署及test/config.yaml逐源声明。标识符限制为小写字母开头的小写字母、数字、下划线，最多63字符，禁止系统Schema；SQL始终引用并限定标识符。登记包含 identity 主键、唯一版本、四文件校验值、插入及更新时间，触发器只挂在配置的表上。同库不同源须选择相同位置，database级锁不随配置改变。migrate的第三参数必需传入登记配置，回退与报告为后续可选参数。

一个版本可以修改多个业务 Schema，跨 Schema SQL 显式限定对象名，并在该版本内统一提交、失败回滚和回退。`defaultSchema` 不参与迁移管理边界，也不是执行器参数。

同库不同源目录须提供一致的完整历史，缺失已应用版本或校验冲突明确失败，不自动合并目录。通过登记表固定注释标记及旧表名识别其他登记位置，不仅凭字段形状猜测业务表；发现非当前位置的历史时在创建新登记或执行业务SQL前停止，要求人工核对，不自动移动或复制历史。首次使用自定义位置可直接创建，修改已使用的位置须先由运维显式迁移历史并保留标记。

持有database锁后，在任何元数据写入前检查配置目标；已存在对象必须是带固定迁移注释标记的普通表或分区表，否则以history失败拒绝，即使字段形状相似也不接管。目标不存在时使用CREATE TABLE，不以IF NOT EXISTS跳过身份确认后出现的同名对象；正常带标记历史允许重跑。无标记旧对象须人工确认处理，不提供猜测或自动收编。标记用于组件身份识别，不作为防止管理员篡改的安全机制。

### 5. 运行配置与环境优先级

复用正式 YAML 解析、外部值解析和 Schema 校验，不另建测试配置解析器。应用加载完整配置；迁移及组件测试可先选择所需配置组、数据源，再解析其外部引用，未使用项不要求凭据。

Schema 在单文件内按公共字段规则、独立配置组、完整配置组合组织。主机、端口、整数和布尔转换统一复用；数据库类型到 Schema 的对应关系集中维护，已知类型严格校验，其他类型保留独立字段。新增字段修改所属组，新增配置组后组合到 configSchema，模块明显变大时再拆文件。此次为等价重构，保持配置格式、校验范围、错误路径、推导类型和公开导出不变。

环境加载顺序由 `config/index.ts` 的 loadConfigFile 注释集中维护：

1. 应用读取工作目录下可选 `.env`，测试读取应用根 `.env`；不按环境追加文件。文件仅补缺失变量，已有进程值优先，包括空字符串。
2. 返回环境快照，不修改全局环境；测试运行器将快照补入进程环境，使子进程继承。仅忽略文件不存在，其他读取错误失败。
3. 应用以 `--env` 覆盖 APP_ENV，以 `--config` 或默认 config 目录选择环境 YAML；测试直接使用 `test/config.yaml`。
4. YAML 解析后先选择配置组和源，再解析显式外部引用，最后转换、校验并冻结。未引用变量不覆盖 YAML，环境文件自身不展开变量。
5. 敏感字段的环境值与密钥文件来源同时存在时报冲突，密钥文件仅移除末尾一个换行。

变量按 `<类型>_<源名>_<字段>` 命名，测试增加 `TEST_`，如 `POSTGRES_PRIMARY_USER`、`TEST_POSTGRES_PRIMARY_USER`。各源主机、端口和凭据独立引用，端口缺失不回退默认值；根 `.env.example` 只提供占位模板，实际凭据不入库。

### 6. 两种执行过程日志

服务启动记录 arguments_parsed、environment_loaded、configuration_loaded、logger_initialized、database_pools_created、application_created、http_listening、shutdown_handlers_registered，最后记录 server_started。步骤为 info 事件，遵循普通应用日志级别，包含实际完成时间及步骤耗时；日志初始化前已完成步骤暂存后按顺序补写。最终启动事件沿用必要日志保留规则，包含构建版本、commit、监听地址和总耗时。池事件仅表示池已创建；失败不记录未完成步骤，logger 建立后写 error，建立前由 stderr 报告。

迁移作为独立部署命令，不创建本地 application/error 日志、不要求 HTTP 或日志配置。stdout 逐行输出 JSON 进度，stderr 输出异常，失败以非零状态退出：

- 阶段包括开始、文件预检、取得锁、历史校验、版本开始、版本提交及结束；重复执行不伪造版本应用事件。
- 公共字段为时间、级别、事件、累计耗时及已解析的 command/source/database；构建版本用 app_version，迁移版本用 version。最终成功/失败事件均包含result，记录起始版本、计划目标、计划/成功/失败/未执行/不确定版本及最终版本确认状态；未确定计划时以null区别于空计划，回退目标为撤销版本的前一版本。
- 版本成功事件在确认 COMMIT 后输出，报告回调失败不得进入已提交事务的回滚分支。最终完成在资源关闭成功后输出。
- 执行器区分文件预检、连接、锁、历史、BEGIN、upgrade.sql、data.sql、登记、rollback.sql及COMMIT等准确步骤；失败携带累计结果并保留原异常。回滚、解锁及关池失败均独立报告并进入最终清理异常列表，不覆盖主异常；仅清理失败也非零退出。
- COMMIT抛错时保守标记当前版本不确定，to_version为null且final_version_confirmed=false，即使随后ROLLBACK成功也不声称撤销已经可能提交的事务；保留last_confirmed_version。提交确认后进度输出失败不触发回滚，成功版本仍计入结果。无自动重连重试或无锁读取来猜测最终状态，恢复后以历史核对。
- result字段为from_version、target_version、planned_versions、succeeded_versions、failed_version、failed_step、not_executed_versions、uncertain_versions、to_version、last_confirmed_version、final_version_confirmed及cleanup_errors。版本null配合确认标志区分空历史与未知；未执行列表不含已经开始的失败/不确定版本。准确步骤通过migration_step_started输出，回滚/解锁/关池通过migration_cleanup_failed独立报告。输出通道永久不可写或进程被强杀时无法保证最终记录交付。
- 不主动输出完整配置、密码、完整 SQL 或 PG detail/query 字段；输出仅用于诊断，迁移状态以数据库历史为准。

### 7. 自动化测试与资源隔离

`test/config.yaml` 供本地及 CI 共用，与部署用 `config/test.yaml` 独立。`test/support/config.ts` 指定该文件并复用正式加载能力。HTTP、启动和命令参数测试按职责使用可控参数；数据库行为通过真实 PostgreSQL 集成测试验证。

测试仅通过公共loadTestConfig按需读取真实配置，不保留完整应用配置工厂或默认占位数据库连接。服务入口就近配置随机端口和临时日志，浏览器读取完整配置；迁移入口仅加载所需数据库组/源，非法配置和连接失败输入在用例中显式构造。test/support/backend/http.ts提供后端HTTP启停，logging.ts统一读取普通及滚动日志。postgres.ts集中提供postgresTestConfig、postgresSchemaTest、postgresDatabaseTest，分别承担配置读取、随机Schema和随机database隔离；连接数至少为2仅在跨连接可见性、同池并发迁移和同池断连恢复用例准备处校验。准备失败且清理成功保留同一原异常，清理也失败则AggregateError以cause和首项保留原异常，其余项保留全部清理错误；正常清理也尝试后续步骤并汇总多重失败。

涉及表和 Schema 的普通 PG 测试逐例创建随机 Schema；仅验证连接生命周期的用例只创建所需池。迁移测试每例创建随机 database，准备业务对象和临时 SQL，关闭连接后删除本次库。测试配置中的 test/public 是管理员连接和普通查询基础配置，不由用例删除。管理员需 CREATEDB，权限测试还需创建和管理临时角色的权限；仅清理本次创建资源。正式服务和迁移入口均不自动建库。

浏览器服务使用临时完整配置和日志目录，固定工作目录以共用根环境文件；globalTeardown 负责清理，避免 Windows 强停子进程跳过 finally。

Vitest 和 Playwright 配置分别位于 `test/vitest.config.ts`、`test/playwright.config.ts`。Vitest统一按单元、集成目录收集，共用超时和覆盖率配置；不按是否连接 PG 拆项目或维护文件名单。`npm test` 运行全部 Vitest，`test:all` 再运行浏览器；所需依赖缺失明确失败。

## Validation

非迁移数据库测试保持三文件：单元postgres验证配置映射、原生事务及连接错误协议，sources验证源查找/类型筛选与关闭/初始化失败，真实postgres验证Drizzle提交及普通db查询、约束回滚、Schema、池等待/语句超时及断连恢复。不同准备条件分开用例，表相关组逐例使用随机Schema；无业务对象的连接生命周期组只创建实际使用的池，不额外创建Schema或闲置池。COMMIT抛错由可控单元覆盖，保留原异常及回滚成功/失败的释放策略；不据此宣称提交结果已确认回滚。

迁移命令集成测试统一维护在main.test.ts，对应源码main.ts；按参数/配置/路径、真实驱动连接失败与真实执行分组，临时文件每例独立准备，真实数据库只在需要的分组创建。连接拒绝使用本机随机端口停止监听后连接，握手超时使用接受TCP但不响应PG协议的受控服务，验证connect失败、原异常、非零退出、无成功事件及未知最终版本，不修改.env连接。执行器单元测试按读取、历史、执行和清理分组，独立输入具名参数化；真实PG覆盖同次多版本中途失败及恢复、回退SQL失败、历史中间插入、自定义登记与切换拒绝；单元覆盖连接/锁/BEGIN/COMMIT故障及提交未知，核对四文件内容与哈希、snapshot不执行和注释一致。保留既有跨Schema、权限和锁验证。

公共异常序列化由 test/unit/backend/logging/error.test.ts 直接验证 summarizeError 的字段、cause 顺序、循环终止、缺失堆栈及非 Error 输入，保持普通cause输出兼容并补充聚合异常成员摘要；日志落盘格式和迁移输出接线继续由集成测试验证。

配置单元测试按源码对应维护三个文件：environment.test.ts 验证环境文件和优先级；schema.test.ts 验证各配置组字段约束、转换及数据库类型；index.test.ts 验证文件选择、范围筛选、外部值解析和错误定位。字段规则不在加载测试中重复穷举；薄测试配置入口不单独测试，由实际使用它的入口及数据库测试验证接入。服务和迁移集成测试继续验证命令参数与启动接线。

文件内按能力使用 describe，独立输入采用具名参数化用例，避免一次失败遮蔽其余场景。完整配置准备仅作用于按环境加载分组，公共生命周期只管理临时目录；不为简单准备逻辑增加辅助框架。同次操作的返回值、转换和冻结断言保留在一起，删除不增加覆盖的重复断言。

按组件验证配置选择/优先级、池/事务与关闭分支、迁移文件及命令参数；真实 PG 验证连接、约束、超时、断连、权限、锁、跨 Schema 原子性和同库共享历史。服务入口验证启动日志、退出资源清理和日志排空，浏览器回归原页面。规格到用例的对应、实际执行结果和覆盖限制集中记录于[验收记录](verification.md)。

## Migration Plan

1. 构建时清理 `dist/backend/db/` 后重建迁移入口，将 SQL 复制到 `dist/backend/db/migrations/sql/<源名>/`，避免残留旧入口或已删除版本。
2. 准备目标数据库及 Schema、运行账号和迁移账号；迁移账号需目标库 CREATE 和业务 Schema 所需权限，运行账号只授所需 DML，不授迁移登记写权限。
3. 部署前使用迁移账号配置显式选择源执行升级，再启动应用；不在服务启动中自动迁移。配置使用独立字段和 type，无旧字段兼容入口。
4. 回退应用前评估数据影响，按已应用版本逆序显式回退；旧位置登记必须先人工核对，不自动搬迁或删除。

## Risks / Trade-offs

- 当前coding.md的数据迁移段仍规定固定登记位置，与用户本轮授权的必填配置行为不一致。按AGENTS限制，本change不修改工程指引；建议后续独立将该段更新为必填配置、标识符及同库唯一历史要求。
- 多副本会放大连接预算：按实例数量核算总连接数，等待及语句执行均设置超时。
- 逐版本事务不等于整批原子提交：后续失败时先前成功版本保持，重试依据历史继续。
- 回退和非事务 DDL 存在数据风险：业务 change 定义兼容发布、备份恢复及专门执行方案。
- 网络中断或强制终止可能妨碍测试清理：使用独立测试资源及随机标识，结束核查残留，不以正常清理结果保证所有故障下零残留。
