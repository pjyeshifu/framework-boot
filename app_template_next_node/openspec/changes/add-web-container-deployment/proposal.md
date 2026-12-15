# Proposal

## Why

Web 运行底座及 PostgreSQL 能力已验收归档，但尚未交付可重复的容器构建、镜像分发和蓝绿部署流程。需要利用已有 Docker/Compose Linux 服务器与 Registry，让测试通过的同一组镜像在测试和生产环境中可核对、可切换、可回退。

## What Changes

- 交付前端、后端和业务内部 gateway 镜像，使用 Docker Compose 管理 blue、green 两套前后端容器。gateway 通过内部服务名和网络代理页面及 `/api/`，不发布后端端口。
- 交付脚本在远程 Linux 串联工程检查、完整现有测试、镜像构建、Registry 推送、显式迁移、备用槽位启动、HTTPS 验证、gateway upstream 切换、旧槽位排空和失败回退。构建绑定明确 commit，修正所属 `dist/` 目录的残留产物问题。
- 通过部署策略参数支持 `single` 和 `blue-green`。两种模式共用镜像、Compose、配置和验证入口。测试环境可选择 `single`，生产环境要求 `blue-green`，蓝绿模式是本 change 的完整交付能力。
- 服务器使用宿主机 Nginx 提供 HTTPS，并通过各业务独立的本机回环端口转发到 gateway；当前项目映射 `127.0.0.1:8802:8080`。业务部署只管理自身 Compose 项目和 gateway upstream，不占用或修改其他业务的 HTTPS 入口。
- 镜像按 `<项目标识>-<组件>` 命名，应用版本取自根 `package.json`，前后端绑定同一 commit，gateway 保持已验证的稳定版本，三个组件以配套 digest 部署。生产复用测试验证通过的同一组镜像。
- 复用现有 `.env`、进程环境及分环境 YAML；交付操作、目标环境、commit 或待部署镜像通过脚本入参指定，不增加独立环境配置文件。Registry 凭据由执行用户的 Docker 登录配置管理。
- 提供 live 存活检查、实例隔离、日志挂载、显式迁移、优雅停止、蓝绿切换和应用镜像回退。后端容器每个运行一个 Node.js 进程，不引入 PM2。

## Capabilities

### New Capabilities

- `web-deployment`：容器托管、HTTPS、镜像分发、蓝绿切换、部署门禁和跨环境产物复用。

### Modified Capabilities

- `runtime-configuration`：显式请求体上限、迁移超时及未声明驱动环境入口约束。
- `postgres-persistence`：迁移使用独立语句期限，保持业务连接和搜索路径契约。

## Impact

- 本轮评审整改覆盖应用配置、PG 环境读取、交付参数与超时预算，同步代码、配置模板、README 和回归测试；不修改 AGENTS 或 docs/engineering，必要的规范建议仅在最终反馈列出。

- 实施范围为 `deploy/`、`scripts/`、已有 `.env.example`、受影响构建脚本、部署测试及应用 `README.md` 的部署说明。README 补齐现有“部署与分发”章节，不新增独立部署说明文档。
- 已知可用设施为安装 Docker/Compose 的 Linux 服务器及已有 Registry 2 服务；实际验收仍需 SSH 访问、Docker 权限、Registry 地址和命名空间、网络、证书、目录权限及独立测试 PostgreSQL 资源就绪。
- 保持一个 change，以任务分解完成可独立验收的蓝绿部署基线。测试和生产使用同一套拓扑及脚本，策略参数只决定是否启动备用槽位和执行流量切换，不改变镜像内容或配置来源。
- gateway 和两套前后端只加入 `<项目标识>-<部署实例>-internal` 网络，HTTPS 探测也使用该网络访问公开地址；移除共享入口网络、gateway 别名及容器化共享入口配置。宿主机 Nginx 和证书由服务器维护，多实例部署分别分配回环端口。
- 本轮不建设 CI/CD 或镜像仓库服务，不强制生成离线镜像归档，不增加 Redis、任务或埋点。不展开后端独立依赖打包优化及通用 Playwright 远程目标改造。
