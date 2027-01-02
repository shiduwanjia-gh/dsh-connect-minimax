# Changelog

## 0.4.1 — 2027-01-02

- **签到真正入账（修复「提示已签到、过一会又变回未签到」）**：根因是云网关按 User-Agent 分流。
  用 Node 默认的 `node` UA 发 `POST signin/claim` 时，服务端回 `claim_result: 1` 并给一个全新的
  `claim_id`，但什么都不记录，紧接着的 `signin/status` 仍把今天报成可签，于是面板 1.5 秒后刷新又
  退回「可签到」。对照实验：`node` / `curl` / `python` / `axios` / `Go` / `Java` / `okhttp` / `Electron`
  这些 UA 都走假成功路径；任何含 `Mozilla/5.0` 的 UA（哪怕 `curl Mozilla/5.0`）都走真实记录路径
  （`claim_id` 稳定返回同一条记录）。参数（`uuid` / `user_id` / `screen_*`）、`unix` 的单位、
  `Origin` / `Referer`、`x-requested-with`、签名头都不影响分流。
  - `src/cloud.js`：新增 `desktopUserAgent()`，按桌面端 `getStandardUserAgent` 的形态生成
    `MiniMaxAgent Mozilla/5.0 … MiniMax/3.1.30 Chrome/148…`（按平台选 Windows / macOS / Linux），
    所有云请求带上 `user-agent`、`origin`、`referer`，`accept` 改为桌面端的
    `application/json, text/plain, */*`；`unix` 改为毫秒（桌面端发 `1798732287000`）。
- **未入账不再谎报成功**：`claim` 收到 `claim_result: 1` 后重读 `signin/status`，若今天仍是可签，
  返回 `result: "unconfirmed"` / `claimed: false`（跨午夜导致 `day_no` 变化时不误判）。
  - 单账号签到面板显示「签到未入账：服务器仍显示今天可签到，请稍后再试。」并保持按钮可点；
  - 账号池批量签到的行状态新增 `unconfirmed`（红字、计入失败）；
  - 自动签到把未入账计为失败并记录观测，不再写「自动签到成功」。
- **测试**：`checkin-test` 增加桌面端 UA / `Origin` / `Referer` / 毫秒 `unix` 断言，以及未入账
  （`unconfirmed`）与跨午夜两个用例；`login-test` 的合并顺序用例不再硬编码「晚 10 小时」，改为以
  桌面端令牌实际到期时间为基准（之前桌面端令牌剩余时间较短时会把顺序测反）。
- **文档**：`README.md` / `README.detail.md` 更新请求头说明、UA 分流原理与 `unconfirmed` 行为；
  安装版本引用同步到 0.4.1。

## 0.4.0 — 2026-12-27

- **账号池**：`src/credentials.js` 升级为 vault v2（账号按哈希 id 索引，带来源、身份哈希、池设置、失败观测、
  隐藏列表；v1 自动迁移）。支持同一区域多账号：
  - 池成员显式勾选（默认空，空池不退化为全部账号）；`enabled` 开启后按「可用 → 临期积分 → 积分 → 到期 → id」
    排序选号，429 / 402 / 401 / 403 自动换下一个成员；关闭时只用当前选定账号。
  - 失败观测写入 vault：限流冷却（按 `retry-after` 或 5 分钟）、积分耗尽（正余额读数或成功签到后解除）、
    凭据失效（重新登录解除）；成功请求清除标记。
  - 批量签到（`POST pool/checkin`，先查状态、已签不写）、批量测试（`POST pool/test`，真实极小请求并记录观测）、
    移除（桌面端账号隐藏，`auth.json` 不改）/ 重新检测找回；后台 `autoCheckin` 也按勾选成员逐个处理。
  - 扫码登录用 `/v1/api/user/info` 的用户标识哈希合并同一账号，重登不产生重复槽位。
  - 新路由：`GET/POST pool`、`POST pool/checkin`、`POST pool/test`、`POST pool/restore`、`POST account/remove`；
    `checkin/*` 与 `overview` 支持 `accountId` 指向单个池成员。
- **设置卡片**：新增「账号池」面板（启用开关、成员勾选、当前使用、状态 / 积分行、服务顺序、批量签到 / 测试、
  移除 / 重新检测），中英文案 105 键对齐。
- 测试：新增 `test/pool-test.mjs`（约 70 项检查）；`checkin-test` 增加账号池自动签到用例；
  `login-test` 改用账号 id 断言并覆盖 12 条路由。
- **积分与额度面板**：设置卡片新增「积分与额度」，读取桌面端同款只读接口
  `GET /minimax-cloud/api/v1/credit/details` 与 `POST /matrix/api/v1/commerce/get_membership_info`，
  显示可用积分（签到 / 购买分项）、最近到期日、积分明细（过期划线）与套餐状态；
  两个请求失败互相隔离，签到成功后自动刷新。新增路由 `GET /plugins/dsh-connect-minimax/overview`。
- **动态模型目录**：新增 `MiniMaxCatalog`，从 `GET /minimax-cloud/api/v1/config` 读取模型、上下文上限、
  思考模式与档位（10 分钟 TTL，后台刷新，单飞，失败回退内置表），目录变化时发出 `llm/models-updated`。
  未知模型 id 会再尝试一次刷新，仍未知则用默认能力。
- **模型可用性徽章**：`get_membership_info` 的 `model_display` 中 `upgrade` 的模型在选择器里带
  「需升级 / Upgrade」徽章（5 分钟缓存，后台刷新）。
- **云接口公共客户端**：抽出 `src/cloud.js`（桌面端公共参数、401 续期重试、`redirect: 'error'`），
  签到与积分/套餐共用；`src/checkin.js` 行为不变。
- **签到修复**：云请求补上桌面端签名头（`x-timestamp`、`x-signature = md5(秒 + 密钥 + body)`、
  `yy = md5(encodeURIComponent(path?query) + '_' + body + md5(毫秒) + 'ooui')`、`token`）；
  缺这些头时服务端会回 `claim_result: 1` 却不入账，签到永远签不上。`claim` 收到 `claim_result: 1`
  后再读一次 `signin/status` 以确认是否真的签上；签到面板每分钟检查跨天、每 5 分钟静默刷新、
  标签页回到前台时刷新，签到成功后 1.5 秒再刷一次，跨午夜后按钮不再停留在禁用的旧状态。
- **账号池下的界面与积分**：`GET status` 返回 `pool: { enabled, members }`；账号池启用时设置卡片
  隐藏单账号「每日签到」面板，改由「自动签到」卡片负责；「积分与额度」改为逐账号读取后**加和**
  （标题「账号池合计（N 个账号）」，列出每个账号余额与最近到期日，明细按账号标注，模型可用性取并集，
  单账号失败只点名不影响合计；`?accountId=` 仍返回单个账号）。
- **自动签到（卡片开关 + 后台任务）**：新增 `createAutoCheckinRunner`（`tick` / `runNow` / `start` /
  `stop`），开关存在 vault（`autoCheckin`，默认 `null` 时取配置 `autoCheckin` / 环境变量作为初始值），
  每 30 分钟按池成员（无成员则当前账号）逐个「先查状态、可签才领」；每次运行写各账号的
  `checkin` 观测与运行汇总（时间 / 领取 / 失败），领取后刷新该账号积分读数。
  新路由 `GET/POST auto-checkin`、`POST auto-checkin/run`（运行中 409）；设置卡片新增「自动签到」卡片
  （开关、上次检查、立即检查）。`store` 新增 `recordCheckin` / `autoCheckinSettings` /
  `setAutoCheckin` / `recordAutoCheckinRun`。
- 测试：新增 `test/overview-test.mjs`（配置解析、目录缓存、积分/会员解析、失败隔离、徽章、真实只读接口）、
  `test/client-keys.mjs`（中英文案对齐）与 `test/client-render.mjs`（桩 React 渲染卡片骨架）；
  `test/login-test.mjs` 增加 overview 路由与跨源 403 检查。
- 说明：`MiniMax-M3` 无 `effort_options`，目录不再为其提供思考档位；`DeepSeek-Flash` 显示名以云端为准。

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
