# 实施验证记录

- 日期为 2026-12-12，基准 commit 为 `93941d3572958364bd50efd41191a3917c66c644`。
- 技术栈为 Next.js、Node.js、Express、Docker Compose、Nginx，工程规范版本为 `0.1.0`。
- 比较范围为基准 commit 之后当前 change 的未提交实现，涵盖部署、交付脚本、运行配置及 PG 初始化、三环境及自动化测试 YAML、README 和受影响测试。工程规范此前独立优化的修改及其他未实施 change 不纳入本轮。
- 规格依据为 [部署增量](specs/web-deployment/spec.md)、[运行配置增量](specs/runtime-configuration/spec.md)及[数据库增量](specs/postgres-persistence/spec.md)，规划见 [设计](design.md)及[任务](tasks.md)。

## 已执行

| 命令或检查 | 结果 |
| --- | --- |
| `npm run check` | 通过类型、ESLint、格式及全部 9 项规格校验 |
| `npm run build` | 前后端构建通过；正常执行权限下 esbuild 和 Next 子进程可用 |
| `npm test -- --coverage` | 最终完整回归：20 文件、348 用例通过；语句75.60%、分支77.07%、函数74.07%、行75.22% |
| `npm run test:e2e` | 最终 Chromium 2 用例通过；完整应用测试配置包含新增 api 分组 |
| `npm test -- test/integration/backend/deployment/delivery.test.ts` | 14 项编排回归通过；其后新增活动入口期限核对、子进程清理由最终完整回归覆盖 |
| `npm test -- test/integration/backend/db/migrations/main.test.ts` | 31 项迁移入口回归通过，含独立期限及驱动加载前拒绝原生开关 |
| `git diff --check` | 通过，Git 提示部分文本未来按本机规则转为 CRLF；Shell 已通过 `.gitattributes` 固定 LF |

部署测试执行真实 Shell，Docker/Nginx 命令使用受控替代，仅证明配置和编排逻辑。受限环境的 spawn EPERM 在获准的本机执行权限下消失。初轮发现迁移登记校验与新增期限字段冲突、动态导入与故障注入不兼容、浏览器完整配置缺 api，均已修复并复验。三次连续部署/回退用例超过原60秒预算；该文件调整为120秒并补测试子进程清理，最终完整回归约217秒通过。子进程入口覆盖率未合并，main.ts 的0覆盖不代表无行为测试；本轮不引入跨进程覆盖采集。

## 本轮修正

新增必填 api.bodyMaxSizeBytes 和 migration.statementTimeoutMs，分别验证 HTTP 413 及迁移连接配置。服务显式固定 HTTP 请求接收/keep-alive 期限，关闭代理信任，PG保留 defaultSchema 后追加public。未支持的驱动环境变量在配置快照与PG导入前拒绝，连接显式ssl=false。

工具镜像固定版本，取消环境覆盖；部署/排空期限必须显式提供，共享入口别名不再使用冲突默认值。gateway worker使用同一排空期限，停止预算加30秒；活动入口期限不匹配时要求维护重建。后端30秒停止预算通过预检核对HTTP及日志期限，候选和公网探测均有界。帮助、模板、README同步，工程文档未进一步修改。

参数通过标准 `.env` 解析并保留进程环境优先级，项目标识从 package.json 派生，目录使用 LOG_DIR 等统一后缀。Compose 使用宿主机绝对路径，按项目/实例/槽位挂载日志，检查容器用户写权限。

发布记录保存配套 digest、commit 和测试验证，生产检查记录匹配。发布锁、活动槽位、旧版镜像和路由持久保存。候选失败停止后续阶段，切流失败恢复原路由，回退从历史槽位取原镜像。旧 worker 排空后才停止旧槽位。持久散列资源用于发布后旧页面延迟加载。

gateway 在普通发布中持续运行，其镜像变化触发明确维护升级提示。该限制已在设计、规格和 README 中说明。生成记录为运行输出，SSH 和 Registry 登录凭据分别由操作者的 SSH/Docker 管理。

## 未完成

当前没有连接远程 Docker、Registry 和 HTTPS 验收环境。尚未执行真实镜像内容/依赖检查、Compose 实际运行、共享入口多业务域名、证书信任、连续请求下平滑切换、真实旧 worker 排空、容器内迁移权限及失败演练。基础镜像不可变引用和远端原生依赖兼容性仍需实测核验。

本轮由主 Agent 检查受影响实现和测试结构，尚未进入最终独立代码审查和 change 验收。配置整改任务5.1/5.2已完成，整体2/7；原有5项仍待完整远程验证，当前结论为实施中、尚未验收，未提交或归档。

## 2026-12-14 宿主机入口优化复验

本节为当前实现的增量记录，前述完整通过结果属于此前实现，不能代替本轮复验。当前 HEAD 为 `2c9eb2a796cae9ba1c0c19f2bcc38bcc0a157cc5`，本轮修改尚未提交。

- 移除 `EDGE_NETWORK`、`GATEWAY_ALIAS`、`PUBLIC_HOST`、`EDGE_CERT_DIR` 及共享入口 Compose/模板；业务容器只加入按项目和实例派生的网络。gateway 保留 `127.0.0.1:8802:8080`，HTTPS 探测改用实例网络，保留证书、live 及 commit 校验。
- 同步提案、设计、部署规格、任务、环境模板和帮助；按用户此前确认的部署说明范围同步 README，工程规范未修改。未连接或修改服务器 Nginx。
- TDD：配置测试先因 gateway 仍加入共享网络失败，交付首次部署回归先因外部探测仍使用 `framework-edge` 失败；该次 Shell 测试在获准的本机执行条件下运行。
- 修改后 `npm test -- test/unit/deployment-config.test.ts` 通过（1/1）；`npm run check` 通过类型、ESLint、格式及全部9项规格校验；Compose 格式检查和 `git diff --check` 通过。运行实现、测试、环境模板和 README 中无旧共享入口变量或文件引用。
- `npm test -- --coverage` 未通过：20文件中16通过、4失败；348用例中278通过、15失败、55未执行。Shell/esbuild 子进程报 `spawn EPERM`，gateway 正常路径的 Shell 返回 `3221225794`；55项因准备阶段失败未执行。此次结果不用于声明完整回归通过，不归因为数据库连接故障。
- 为解除子进程限制请求本机执行，自动审批超时，按提示重试一次仍超时。因此修改后的交付脚本回归尚未取得有效通过结果；任务5.3保持未完成，整体2/8。真实 Docker、HTTPS 及多实例端口隔离仍按任务4.1验证。本轮由主 Agent 复核，未进入最终独立审查或验收，未提交、归档或部署。
