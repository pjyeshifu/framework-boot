# Tasks

涉及可观察行为的任务先验证预期失败，再实现并复跑相关测试。

## 1. 工程工具与配置

- [x] 1.1 根目录精确锁定运行和开发依赖，复用 OpenSpec、Vitest 和 Playwright，建立共享与分端 TypeScript 配置，以及 ESLint、Prettier 及根脚本。以干净 `npm ci`、`npm run typecheck`、`npm run lint` 和 `npm run format:check` 验证，并检查最低 Node.js 版本。
- [x] 1.2 实现[分环境配置](specs/runtime-configuration/spec.md)及 `.env.example`，补齐 README 启动步骤。测试合法环境、YAML 注入后的类型转换、未声明环境变量、无效或冲突配置、挂载密钥和脱敏退出。

## 2. HTTP 与日志

- [x] 2.1 实现[共享 API 契约](specs/http-api/spec.md)、Express 统一路由、响应和错误边界，通过 HTTP 验证成功、400、404、匿名声明及非法出参或未知异常返回通用 500。验证开发与测试 OpenAPI JSON 和界面、生产默认关闭和契约一致性。
- [x] 2.2 建立[请求和异常日志](specs/service-logging/spec.md)，接入存活路由和进程启停。验证正常及异常响应、提前断连、日志唯一性和关联、原始字段与请求路径保留、原因链、滚动与写入故障，并检查退出时等待日志写出。
- [x] 2.3 补齐日志验收评审的七项边界覆盖：并发请求上下文隔离，200/204/3xx/4xx/5xx 状态与级别，响应头发送后异常及断连，多级及循环 cause、无堆栈与非 Error 抛出值，info/warn/error 阈值与必要日志，UTC 跨日轮转及保留期清理，请求内容不采集、分类型文件隔离和大小轮转记录完整性。通过真实 HTTP、日志文件与可控日期验证既有行为，运行覆盖率并独立审查。

## 3. 前端与本地交付

- [x] 3.1 建立静态前端、基础组件、默认语言和统一客户端。按[本地运行规格](specs/web-runtime/spec.md)用浏览器验证同源访问存活接口、加载、超时、主动取消与重试恢复，并记录本地开发入口。
- [x] 3.2 实现静态导出和后端编译，独立运行 `dist/` 中的产物。检查共享契约随产物输出，启动日志包含版本和 commit。在无外部服务的环境完成干净安装、构建、Vitest 覆盖率及 Playwright 验证。
