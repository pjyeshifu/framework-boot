# Proposal

## Why

业务项目需要轻量的行为采集和日志入口。浏览器采集、服务端接收和独立日志共同形成可直接验收的链路。

## What Changes

- 提供可启停的事件字典、浏览器有界队列及同源上报，状态页的「重新检查」作为首个示例事件。
- 提供批量接收接口、输入校验、限频和独立滚动日志，并从同源公开配置提供浏览器限额。

## Capabilities

### New Capabilities

- `behavior-tracking` 浏览器采集、批量接收、字段限制和埋点日志。

### Modified Capabilities

## Impact

- 依赖 `bootstrap-next-node-foundation`。验收使用 Node.js、Playwright Chromium 和临时日志目录，可独立运行。应用部署后沿用 `/api/` 同源代理。
- 通过标准为浏览器一个明确操作产生可追溯日志，非法批次整批拒绝，禁用时停止采集，上报失败时状态检查仍正常。
- 影响共享事件契约、前端请求及状态页、Express 路由、OpenAPI、公开配置和日志。首期为匿名、尽力上报。
