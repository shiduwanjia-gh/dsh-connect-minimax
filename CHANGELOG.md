# Changelog

## 0.3.1 — 2026-12-26

- README 安装章节重写：新增「让 AI 一键安装」提示词（DSH agent 用 `plugin_manager` 的 `install_bundle`，终端 AI 用
  `dsh plugin add`），并给出界面 / 命令行 / 离线 tgz / 源码目录四种手动安装方式。
- 仓库增加 GitHub Actions workflow（`release.yml`）：推送 `v*` 标签时自动 `npm pack` 并创建 GitHub Release 附件，
  让「只发 GitHub」也能一键安装。
- `package.json` 元数据补全（license、repository、homepage、bugs、engines.dsh、devDependencies），发布流程与安全自查项
  记录在 `PUBLISHING.md`（本文件与 `PUBLISHING.md`、`test/` 均不在 npm 发布包内）。
- 安全加固：插件 HTTP 路由先经宿主 `connection.requestRejection(req)` 准入；`baseURL`/`cloudOrigin` 默认限定 MiniMax
  域名；所有携带凭据的请求 `redirect: 'error'`。

## 0.3.0 — 2026-12-26

- **每日签到**：新增 `src/checkin.js`，调用 MiniMax Code 官方签到云接口
  （`GET /minimax-cloud/api/v1/signin/status`、`POST /minimax-cloud/api/v1/signin/claim`），
  带 `timezone_offset` 与桌面端公共参数；校验 7 天面板、解析 `claim_result`（1=领取 / 2=今日已领）、
  计算本轮连续天数。
- **设置卡片**：在 设置 → MiniMax 里新增「每日签到」面板（7 天格子、今天高亮、已签打勾、
  连续天数、签到按钮、刷新、失败重试）。
- **自动签到（可选，默认关闭）**：`autoCheckin: true` / `MINIMAX_CODE_AUTO_CHECKIN=1` 时，
  挂载 15 秒后及每 30 分钟读一次状态，仅在服务器报告可签时领取。
- **配置**：新增 `cloudOrigin`、`allowCustomEndpoint`；`baseURL` / `cloudOrigin` 默认只接受
  MiniMax 域名下的 https 地址（令牌不会随配置发往任意主机）。
- **安全**：插件 HTTP 路由改用宿主 `connection.requestRejection(req)` 做准入
  （未认证 / 无 connection 服务时拒绝），并保留回环 Host/Origin 校验作为纵深防御；
  所有携带令牌/refresh token 的请求设置 `redirect: 'error'`。
- 适配器与签到请求的错误信息细化（HTTP 状态映射为 `AUTH` / `RATE_LIMIT` / `HTTP_<n>`）。

## 0.2.0 — 2026-12-26

- **扫码 / 浏览器登录**：设置卡片 + OAuth 2.0 设备授权（PKCE S256，`mcode-public`），
  在 DSH 里显示二维码（编码 `verification_uri_complete`，SVG data URL）与授权码，轮询令牌端点；
  登录令牌写入 `$DSH_HOME/minimax-vault/<region>.json`，与桌面端共用同一 record key。
- 新增插件 HTTP 路由（`/plugins/dsh-connect-minimax/status|login/*`），回环 Host/Origin 校验。
- 新增 `client.js`：注册 `settings.section`（设置 → MiniMax）与 `settings.section.icon`，中英文文案。
- 引入 `vendor/qrcode.mjs`（qrcode-generator 2.0.4，MIT）。

## 0.1.0

- 初始版本：复用 MiniMax Code 桌面端 OAuth 凭据（只读 `~/.minimax/auth/.../auth.json`），
  过期用 refresh token 续期到 `$DSH_HOME/minimax-vault/`，多账号池自动换号。
- 注册 `minimax`（国际区 `minimax-global`）模型提供方：Anthropic Messages SSE
  （`agent.minimaxi.com/mavis/api/v1/llm/v1/messages`），支持文本、图片、工具调用、思考等级、usage。
- 静态模型目录：MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3 / DeepSeek-Flash。
