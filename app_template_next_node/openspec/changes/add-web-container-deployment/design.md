# Design

## Context

现有实现已提供 `dist/frontend/`、`dist/backend/server/main.js`、`dist/backend/db/migrations/main.js` 及随包 SQL。构建脚本不加载应用 YAML、不运行测试；服务启动不迁移、不验证数据库连接。已有健康接口仅为 `/api/health/live`。参见[提案](proposal.md)、[Web 运行规格](../../specs/web-runtime/spec.md)及[PostgreSQL 规格](../../specs/postgres-persistence/spec.md)。

用户已明确可提供安装 Docker/Compose 的 Linux 服务器，且已有 Registry 2 服务。采用 SSH 登录后在服务器执行交付脚本的方式，无需本机安装 Docker，也不要求建设 CI/CD。

## Goals / Non-Goals

**Goals**

- 用可核对来源和结果的交付流程，将同一组镜像部署到隔离实例，并完成 blue/green 槽位启动、验证、流量切换、旧槽位排空和回退。
- 在一台服务器上通过共享入口承载多个业务系统，每个业务独立维护内部 gateway 和蓝绿槽位。
- 配置沿用已有入口，镜像、凭据及部署记录各有明确保存位置。

**Non-Goals**

- 每个槽位运行一个 HTTP 后端进程，不引入 PM2、Node cluster 或进程内 worker 数量配置。不引入数据库健康接口、多副本共享日志或自动数据库回退。
- 不建设 CI/CD、Registry 服务或 SSH 管理平台，不强制离线归档。暂缓后端独立依赖清单/锁文件重构及通用 Playwright 远程目标模式。

## Decisions

### 1. 交付脚本串联流程，远程服务器构建镜像

工程辅助脚本放在 `scripts/`，Dockerfile、Compose 和 Nginx 模板放在 `deploy/`。部署操作说明集中维护在应用 `README.md` 已有“3. 部署与分发”章节，补齐“测试环境”和“生产环境”的 TODO，不新增独立部署说明文档。按用户明确要求，本 change 实施时更新应用 README。

说明沿用 README 现有的简短步骤、必要说明及命令示例，涵盖环境准备、参数来源、Docker 登录、测试构建与部署、检查/日志/停止及生产复用镜像和回退。具体参数及占位值引用 `.env.example`，不重复交付设计、规格或工程规则，不扩展为详细运维手册。脚本在 Linux 本地调用 Docker/Compose，SSH 连接复用操作者已有配置，不在脚本内再封装远程传输协议。

测试交付链路为：核对 commit 和输入 -> 干净工作目录及锁定依赖 -> 工程检查与现有测试 -> 构建 gateway、frontend、backend 镜像 -> 推送并核对 Registry digest -> 显式迁移 -> 启动目标槽位 -> 容器及 HTTPS 验证 -> 按策略完成单槽位部署或启动备用槽位并切换 gateway upstream -> 排空旧槽位 -> 保存结果。任一步失败即停止后续阶段并非零退出，蓝绿切换失败保留原活动槽位并回退候选槽位。已推送但验收失败的候选镜像不登记为可晋级产物。生产操作只部署已有且验证匹配的 digest。

Node、构建工具和浏览器在临时工具容器中运行，不要求服务器另装 Node。工具容器运行时接收专用测试变量及只读配置，应用镜像构建不接收测试凭据。复用根 `package-lock.json` 及现有构建命令，不增加第二套依赖版本来源。

构建前执行 `npm run check`、`npm test -- --coverage` 及现有 `npm run test:e2e`，测试使用 `test/config.yaml` 和专用资源。新增实际部署检查在镜像生成后由交付脚本触发，不让构建前回归循环依赖待构建镜像；普通 `npm run build` 和应用 Dockerfile 不负责运行测试。

### 2. Registry 保存镜像，按配对 digest 部署

项目标识和应用版本分别读取根 `package.json` 的 `name`、`version`，镜像仓库名称为：

```text
<registry>/<namespace>/<project-id>-frontend:<version>-sha-<commit>
<registry>/<namespace>/<project-id>-backend:<version>-sha-<commit>
<registry>/<namespace>/<project-id>-gateway:<version>-sha-<commit>
```

标签中的 commit 使用完整构建哈希，三个镜像从同一次源码构建；发布标签不覆盖。前后端注入版本和 commit，运行阶段脱离源码及 Git 仍可核对。gateway 不注入应用 revision，保持入口内容未变时可复用相同 digest。推送后记录三个仓库 digest 及配对关系，部署用 `repository@sha256:...` 固定引用，不仅依赖 tag 或本地 image ID。普通发布要求 gateway digest 与当前入口一致，入口变化需维护升级。

Registry 是主要保存和分发位置。执行用户预先 `docker login`，凭据由 Docker credential helper 或该用户的 Docker 配置管理，不写入项目 `.env`、交付脚本参数或镜像。使用已有服务，不自动变更其认证、TLS、持久卷或清理策略；验收前确认访问、持久化及旧镜像保留条件，通过重新拉取并运行验证镜像可取回，不停止共享 Registry。

镜像不保存到 Git，默认不生成 `docker save` 文件。将来确有离线需要时导出到仓库外运维备份目录，不作为本轮必需路径。交付记录为执行输出，不是额外手工维护的发布配置。

### 3. 配置复用现有入口

不增加 `delivery.env`、`instance.env` 或新的分环境参数文件；实施时只补充已有 `.env.example`。实际值由执行目录的 `.env` 或进程环境提供，进程环境优先。

宿主机目录参数统一使用 `_DIR` 后缀，分别为 `APP_CONFIG_DIR`、`LOG_DIR`、`DEPLOY_STATE_DIR`。`LOG_DIR` 下按项目、部署实例及 blue、green 槽位保存日志。HTTPS 证书由宿主机 Nginx 管理，不挂载到业务容器。

| 输入 | 提供方式 |
| --- | --- |
| 交付操作、目标环境、目标 commit 或发布记录路径 | 脚本入参；构建要求 commit，部署通过 `--release` 读取配对 digest |
| Registry 地址/命名空间、实例名、策略、配置/日志/状态目录、HTTPS 验证地址及可选 CA | 已有 `.env` 或进程环境；策略和回退目标槽位也可由脚本入参指定，缺少必需输入时在修改实例前失败 |
| 活动槽位及历史镜像 | 持久状态读取，与实际 gateway 路由核对；不依赖操作者手工填写 |
| 项目标识、应用版本 | 根 `package.json`，不新增重复参数 |
| 应用运行参数 | 既有 `config/development.yaml`、`config/test.yaml`、`config/production.yaml`，按目标环境只读挂载 |
| 数据库等敏感值 | 现有环境变量或 `fileEnv` 挂载密钥；迁移和服务分别注入所需凭据 |
| Registry 登录凭据 | 执行用户的 Docker 登录配置 |

脚本拒绝非法输入，不把 `.env` 当 Shell 脚本执行；Compose 使用已有环境插值能力，仅将服务必需变量显式传入容器。Compose 读取 `.env` 不等于将全部变量导出到容器，Registry 和交付控制变量不自动进入应用。共享主机上各实例使用各自执行环境和目录，每次显式指定目标环境。

development 沿用本地开发流程。test 和 production 共用 blue/green 拓扑及交付脚本。test 可使用 `--strategy single` 快速部署，也可使用 `--strategy blue-green` 验证切换。production 要求 `--strategy blue-green`，复用已验证镜像并执行迁移、切换和非破坏性冒烟。真实生产部署仍按应用指引核对发布 tag、测试记录、备份、迁移影响和用户授权。

### 4. 干净构建与产物边界

采用多阶段构建，实施时核验并固定基础镜像兼容版本及不可变引用。前端运行阶段仅包含 Nginx 与静态产物；后端包含服务、迁移入口、随包 SQL 和所需运行依赖，验证原生依赖在目标镜像可加载。沿用根锁文件安装，不展开后端独立依赖打包优化。

构建输出仍为 `dist/frontend/`、`dist/backend/`，迁移属于后端目录，不增加环境/版本子目录。各构建脚本清理自己负责的组件输出，防止已删除入口或 SQL 残留，不删除其他组件产物。镜像从干净阶段显式复制组件输出，不整体复制本地 `dist/`，旧顶层 `dist/db` 等目录不混入镜像。`dist/` 可删除重建，不保存唯一配置、凭据或业务数据。

应用构建上下文排除 `.env`、私密配置、证书私钥、本地依赖、`dist/`、框架缓存、Git、测试和报告；工具容器所需源码和测试另行挂载。运行镜像不包含测试、源码或凭据，配置及密钥仅运行时注入。

### 5. HTTPS、实例隔离与生命周期

宿主机 Nginx 负责 TLS 和按域名转发到各业务的本机回环端口。当前项目由外部 HTTPS `6802` 转发到 `127.0.0.1:8802`，再映射到 gateway 的 `8080`；其他项目或同机实例须在各自 Compose 分配不同回环端口。业务 gateway 将页面转发到当前 frontend，并保留 `/api/` 路径转发到当前 backend；散列静态资源由持久归档提供，保留旧页面延迟加载能力。未知静态路径返回 404，后端不可用时有界失败且恢复后可重试。gateway、frontend 和 backend 只加入 `<项目标识>-<部署实例>-internal` 网络，无外部共享网络依赖；前后端不发布宿主机端口。

移除 `EDGE_NETWORK`、`GATEWAY_ALIAS`、`PUBLIC_HOST`、`EDGE_CERT_DIR` 及容器化共享入口 Compose/模板。外部 HTTPS 探测容器加入项目自身网络，通过 `PUBLIC_URL` 访问宿主机 Nginx，继续校验证书、live 和部署版本；该网络保留默认出站能力，不设置 Docker `internal: true`。测试 CA 按需只读挂载。宿主机 Nginx 须允许来自 Docker 网络的 HTTPS 探测访问。

业务 gateway 的 Nginx 配置包含稳定的 `active_frontend` 和 `active_backend` upstream，目标使用 Compose 服务名：

```nginx
upstream active_frontend {
    server frontend_blue:8080;
}

upstream active_backend {
    server backend_blue:3100;
}

location /api/ {
    proxy_pass http://active_backend;
}

location / {
    proxy_pass http://active_frontend;
}
```

交付脚本生成 blue 或 green upstream，先执行 `nginx -t`，再对业务 gateway 平滑 reload。reload 失败保留原活动槽位。共享入口的域名和 TLS 配置由服务器级部署维护，业务脚本不修改其他业务路由。

Compose 项目名为 `<project-id>-<部署实例>`，部署实例默认使用环境名。槽位服务名为 `frontend_blue`、`backend_blue`、`frontend_green`、`backend_green`，日志路径为 `<日志根目录>/<project-id>/<部署实例>/<slot>`。两套隔离验收实例使用不同项目名、回环端口、入口域名、目录及独立 PostgreSQL 实例，运行账号与迁移账号分开。应用配置只读挂载，后端非 root 运行，日志目录预先准备写权限，容器重建后日志仍保留。

每个 backend 容器直接启动 `node dist/backend/server/main.js`，一个容器运行一个 Node.js 进程。迁移通过同一 backend 镜像启动一次性容器执行 `node dist/backend/db/migrations/main.js`，完成后退出。

仅以 `GET /api/health/live` 做容器及 HTTPS 链路存活检查，不增加数据库查询，也不将 live 成功解释为数据库可达。迁移通过独立命令的真实 SQL 结果验证数据库。设置重启策略，说明 unhealthy 本身不触发 Docker 自动重启；停止宽限期大于应用 HTTP 退出期限与日志排空预算之和并留余量。

生产入口使用受信任证书；验收显式信任测试 CA 并匹配域名/SAN。入口 HTTPS 不代表 PostgreSQL 链路已加密：当前没有显式 PG TLS 配置，若测试连接要求 TLS，先确认所需范围，不能关闭校验绕过。

### 6. 显式迁移与应用回退

交付脚本用同一后端 digest 启动一次性迁移容器，显式选择 source 和迁移配置，沿用必填 `migration.schema/table`，保存 JSON 结束记录和退出码。迁移成功才启动或切换候选应用，失败停止。COMMIT 结果未知时先核对历史，不自动重试或宣称已回滚。多个独立数据库目标分别记录，不推断跨库原子性。

当前业务 SQL 目录为空。验收用独立只读测试目录和隔离数据库覆盖迁移成功、重跑及 SQL 失败阻断；正式部署使用镜像内 SQL，不将测试版本加入正式迁移。未知结果通过可控命令结果验证部署阻断，复用已有迁移测试，不破坏共享数据库网络。

蓝绿发布先启动非活动槽位，完成 live、页面、API 和必要业务验证后，由脚本生成对应 upstream、执行 `nginx -t` 和 gateway reload。reload 成功后记录新的活动槽位，等待旧槽位连接排空，再停止旧槽位。任一切换前检查失败都保留原活动槽位。应用回退切换上一组已确认的 gateway、frontend 和 backend digest，沿用实例配置，不自动执行 down。数据库兼容性不足时停止应用切换，按已确认的数据恢复方案处理。

### 7. 测试职责及交付记录

### 实施补充

交付脚本仅在服务器本地执行，SSH 由操作者及联调人员管理。`scripts/delivery-config.mjs` 使用 Node 标准解析器读取 `.env`，通过工具容器运行，保留进程环境优先级。项目名与版本只从 `package.json` 派生。发布输入改用 `--release` 指定生成的 JSON 记录，统一核验三个 digest、组件名称及前后端 revision；生产要求记录含匹配的测试部署验证。回退从持久槽位状态读取原镜像。

`DEPLOY_STATE_DIR/<项目>-<实例>` 保存发布锁、`state.json`、`events.jsonl`、生成的 Nginx 路由和历史散列静态资源。这些均为运行输出。普通发布保持业务 gateway 容器，gateway 镜像变化在迁移前阻断并提示入口维护升级。候选失败保留原路由，切流后外部验证失败时切回，排空旧 Nginx worker 后再停止旧前后端。路由与状态冲突、中断后无法确认活动版本时先人工核对。

应用配置和日志采用宿主机目录。`LOG_DIR` 下按项目、实例、槽位分目录，容器内日志固定为 `/app/logs`；检查配置监听 `0.0.0.0:3100`、`logging.directory=logs` 和退出预算。gateway 使用 Docker DNS 重新解析槽位地址；宿主机 Nginx 的域名、证书和转发配置由服务器维护。

### 验证分工

既有单元、集成和 UI 用例继续按当前入口运行。交付脚本流程控制的 Vitest 测试按职责归类，复用现有测试配置加载器；真实 Docker 验收由交付脚本在构建后显式触发，前置条件不足明确失败。不新增通用 Playwright 远程目标模式；部署后在工具容器执行少量专用 Chromium 检查，复用现有页面流程的验证目标。

| 范围 | 验证方式与边界 |
| --- | --- |
| 流程控制 | 可控命令结果验证检查、测试、推送、迁移和验收失败均停止后续阶段；不代替真实容器测试 |
| 构建与 Registry | 干净构建、组件残留清理、内容/依赖/版本核对、推送后重新拉取、配对 digest 一致 |
| HTTPS 与代理 | 真实容器及 Chromium 验证页面/资源/同源 live、后端停止与恢复、证书不受信失败、静态 404、后端无发布端口、共享入口按域名转发 |
| 配置与生命周期 | 缺应用配置/日志权限明确失败，入口或证书异常阻断 HTTPS 验证；优雅停止、日志排空、重建保留；两槽位日志和容器隔离 |
| 迁移与回退 | 真实 PG 验证一次性迁移、重跑及 SQL 失败阻断；可控结果验证未知提交阻断；蓝绿切换、reload 失败保留原槽位、回退不自动 down |

新增行为按 TDD 实施，复用已有低层覆盖，不重复穷举配置和迁移内部逻辑。各测试独立准备和清理专属资源，不依赖其他用例状态，不停止共享服务或全局 prune。环境缺失报告未执行，不以模板校验替代真实容器验收。

记录时间、操作、环境/实例、版本、commit、配对 digest、非敏感配置校验值、各阶段结果和失败退出码。持久结果写入 `DEPLOY_STATE_DIR`，后续晋级传递测试通过的 `release.json`。验收记录保留可复核摘要，完整配置、口令及私钥保持在各自运行配置位置。

## Risks / Trade-offs

### 配置评审整改

应用配置新增必填 api.bodyMaxSizeBytes 及 databases.<source>.migration.statementTimeoutMs，各环境显式填写，现有自定义配置需同步补项，缺失即拒绝，不保留旧配置的隐式回填兼容期。迁移连接使用专用期限，不影响服务查询。HTTP 接收请求头/完整请求期限固定 60/300 秒，keep-alive 为 5 秒、socket 空闲期限为 0；这些不是处理器执行总期限。Express 显式禁用代理信任，PG search_path 继续默认 Schema 后追加 public。

PGSSLMODE、PGSSLNEGOTIATION、PGAPPNAME、PGREPLICATION、PGBINARY、PGCLIENT_ENCODING、NODE_PG_FORCE_NATIVE 为未支持入口，环境快照及驱动导入前均拒绝，错误仅含变量名；连接显式禁用 SSL，不借此宣称支持 PG TLS。构建与测试使用相同约束。

交付工具镜像固定在脚本，删除环境覆盖；DEPLOY_TIMEOUT_SECONDS、DRAIN_TIMEOUT_SECONDS 在已有环境模板显式提供并校验。策略按环境派生，模板不全局设置 single。入口采用宿主机 Nginx 及回环端口；gateway 运行目录固定，测试用独立工作目录调用管理操作隔离状态。

gateway 启动时从 DRAIN_TIMEOUT_SECONDS 生成 worker 退出期限，容器宽限期为该值加 30 秒；排空等待使用同一输入，活动入口的期限变动要求先维护重建，不能仅更新脚本等待值。后端停止宽限期固定 30 秒，预检要求 HTTP 与日志各一次 shutdownTimeoutMs 加 5 秒余量小于宽限期。显式设置 gateway 代理与所有探测超时。内部状态及版本只派生，不增加用户配置文件。当前 Compose 仅支持 primary 环境凭据，不自动透传新增源或 fileEnv；README 明确扩展需要同步挂载与注入。

- 服务器与 Registry 尚未实际核验 -> 实施先做非破坏性预检，缺少权限、网络、证书或测试资源明确报告阻塞。
- 推送成功不等于验收通过，外部清理镜像会影响回退 -> 分别记录阶段状态，核对 Registry 持久化及保留条件，按已验证配对 digest 晋级。
- 隔离实例演练不等于生产部署 -> 实际生产仍遵循独立发布和部署关口。
- 远端 PG 网络可能不满足现有连接能力 -> 使用受控测试网络，确需新增 TLS 能力时先反馈影响范围。

## Migration Plan

按第 1 节完成测试环境检查、构建、分发、迁移和蓝绿部署验证，保留镜像及记录。后续生产复用同组 digest，要求蓝绿策略；失败按第 6 节切回已确认活动槽位，数据库遵循兼容性或备份恢复计划。部署说明随对应任务补充到应用 README，核对命令可执行且描述与实现一致；不修改仓库根 README、AGENTS 或工程规范。
