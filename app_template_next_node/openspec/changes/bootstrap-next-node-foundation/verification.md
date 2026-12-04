# 本地 Web 底座验收记录

- 验收日期为 2026-12-04（Asia/Shanghai）。
- 验证和独立审查均以 Git commit `40463aff860172fb2dbc32cba0bbec7ec59c5abd` 为比较基准，加上当时工作区中本 change 的实现、配置、依赖锁文件、测试、文档及规划产物。其余五个 change 为独立提案。
- 技术栈为 Next.js 16.4.6、Express 5.3.0、TypeScript 6.0.3，工程规范版本为 `0.1.0`。验证环境为 Windows、Node.js 22.12.0 和 24.11.0。
- 验收依据为[提案](proposal.md)、[设计](design.md)、[任务](tasks.md)、[运行配置](specs/runtime-configuration/spec.md)、[HTTP API](specs/http-api/spec.md)、[服务日志](specs/service-logging/spec.md)和[本地 Web 运行](specs/web-runtime/spec.md)规格。

## 验证结果

| 检查 | 命令和结果 |
| --- | --- |
| 干净安装 | `npm ci --offline --no-audit --cache .npm-cache` 通过，使用最终锁文件与本地缓存。早期锁文件缺少可选依赖，由 npm 重新生成后复验通过。 |
| 类型、静态及格式 | `npm run typecheck`、`npm run lint`、`npm run format:check` 通过。最低 Node.js 版本也通过类型检查。 |
| 单元与 HTTP 集成 | 两个 Node.js 版本的 `npm test -- --coverage` 均为 4 个文件、17 个用例通过。语句 76.15%、分支 77.77%、函数 76.31%、行 78.13%。 |
| 构建 | `npm run build` 在 Node.js 22.12.0 和 24.11.0 通过，分别产出静态前端和后端入口。最终最低版本构建包含审查后的 API 修正。 |
| 浏览器 | `npm run test:e2e` 和设置 `TEST_WEB_MODE=static` 后执行同一命令，各通过 2 个 Chromium 用例。验证同源存活、加载、服务不可用和人工重试。最终回归使用 Node.js 22.12.0。 |
| 独立产物 | 将后端包和配置复制到仓库外的临时目录，只安装产物清单指定的运行依赖。无效环境退出码为 1，未创建日志目录，也未回显传入值。合法配置下存活和 OpenAPI 均返回 200，启动日志含版本和构建 commit。 |
| 后端关闭 | 直接运行编译入口，经健康接口确认监听后触发 SIGINT 处理器，随后请求无法再建立连接。日志轮转用例在关闭返回后立即读取最后一条日志。 |
| 规格与差异 | `npm run spec:validate` 严格校验 6 项通过。当前 change 的 6 项任务和 4 份规格逐项核验。 |

Vitest 度量只包括其进程内执行的代码。React 渲染、Next.js 代理和启动入口的运行结果由浏览器及独立进程检查，报表不合并这些结果。浏览器超时和取消由可控时钟测试验证，浏览器端到端用例覆盖可见加载和失败恢复。文档开关使用实际 Express 路由、Swagger 初始化响应和环境配置验证。数据库、缓存和容器编排的验收归各自 change。

## 代码审查

独立子 Agent 直接检查变更、规格、工程规范和实际依赖源码。主 Agent 修复并复核下列问题。

- `src/backend/api/router.ts` 与 `errors.ts` 原先将成功状态固定为 200，创建响应缺少 Location，文档会跳过部分输入定义，错误详情未按契约限制。已统一路由声明、运行响应和文档，并验证 201、204、公开详情和失败状态。
- `src/backend/logging/logger.ts` 原先会遗漏高阈值下的必要日志，重复处理会破坏 JSON，底层写入错误也可能中断服务。已保留必要事件、在序列化前脱敏、处理底层流错误并限时等待写出。回归覆盖日志解析、文件故障、轮转和即刻读取。
- 请求生命周期已移至 `src/backend/api/middleware/request-log.ts`。监听地址在初始化前校验，Playwright 从被测后端配置读取地址并隔离测试日志。
- 独立运行和构建验证已完成。临时进程和测试结果用于验证，验收结论与关键证据摘要保留于本记录。

完整联网依赖审计未执行。自动审批拒绝向公开 npm registry 发送模板的精确依赖清单。安装过程中已发现的开发工具间接依赖问题通过将 cross-spawn 锁定为 7.1.0 处理。ESLint 9.39.0 提示已停止维护，本次用于保留 Node.js 22.12.0 兼容性。

**验收结论为通过。**
