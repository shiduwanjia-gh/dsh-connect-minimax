# dsh-connect-minimax（详细版）

> 📄 **文档导航**：[简洁版 README（功能与安装）](README.md) · **详细版（本页，原理 / 接口 / 配置 / 开发与测试）**

把 **MiniMax Code 账号**接入 DeepSeek Harness（DSH）的插件（Host + Web 设置卡片）。
思路仿照 [`dsh-connect-workbuddy`](https://github.com/dingminhua/dsh-connect-workbuddy)：
复用桌面端已经留下的登录，同时提供自己的登录入口（**OAuth 设备授权 + PKCE**，二维码 / 浏览器授权）。

- 在 **设置 → MiniMax** 里点“登录 MiniMax 账号”：弹出 MiniMax 授权页，并显示可扫描的二维码与授权码；
  用户在浏览器（桌面或手机）里登录并确认后，卡片自动变成登录成功。
- 也仍然复用 **MiniMax Code 桌面端**已登录的账号（`~/.minimax/auth/.../mcode-public/auth.json`，只读）。
- **每日签到**：设置卡片里显示 7 天签到进度与本轮连续天数，可一键领取当日积分；`autoCheckin: true` 时后台每 30 分钟检查一次、仅在服务器报告可签到时自动领取。
- **积分与额度**：设置卡片里显示账号当前可用积分（签到积分 / 购买积分）、最近到期时间、积分明细与套餐状态；签到成功后自动刷新。
- **账号池**：设置卡片里管理多个 MiniMax 账号——勾选池成员、启用自动选号与失败换号、批量签到、批量测试、移除 / 重新检测；成员默认空，池为空时不会退化成「全部账号」。
- **模型目录**：优先读取桌面端云端配置（模型、上下文上限、思考档位），云端不可达时回退到内置模型表；当前套餐不可用的模型在选择器里带「需升级」徽章。
- 模型选择器里出现 **MiniMax** 分组（国际区账号为 **MiniMax Global**）；默认模型不会被改动。
- 关闭插件即隐藏模型分组与设置卡片，不修改 profile 的默认模型。

## 安装

环境要求：DSH `>=0.2.2-rc.5 <0.3.0-0`（`engines.dsh`）、Node `>=22.19.0`。
装好后**刷新页面**（必要时重启 DSH），打开 **设置 → MiniMax** 登录，再到模型选择器里选 MiniMax 分组。
`cordis.patch.yml` 只插入一行插件记录，不修改 profile 的默认模型。

### 方式一：让 AI 一键安装（推荐）

把下面这段话发给 DSH 里的 agent（或 Claude Code / Codex 等能操作本机的 AI）：

```text
请帮我安装 DeepSeek Harness 插件 dsh-connect-minimax（MiniMax 模型接入 + 扫码登录 + 每日签到），来源：
https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.0/dsh-connect-minimax-0.4.0.tgz

步骤：
1. 确认当前 DSH 版本满足 engines.dsh >=0.2.2-rc.5 <0.3.0-0，并确认正在使用的 profile 名（桌面版通常是 desktop，CLI/Web 通常是 web）。
2. 如果当前会话提供 plugin_manager 工具：调用 install_bundle，target 填上面的 tgz 地址，等它返回 application: applied。
   如果没有该工具：先让我完全退出 DSH，再执行 `dsh plugin --profile <profile> add <上面的地址>`。
3. 检查该 profile 的 package.json：dsh.profile.bundles 与 dependencies 都出现 dsh-connect-minimax，版本为 0.4.0，把结果告诉我。
不要修改我的默认模型，也不要动其他插件。
```

说明：

- DSH 会话里的 agent 自带 `plugin_manager` 工具，直接调用即可，安装后经 HMR 生效（刷新页面加载设置卡片）。
- 终端里的 AI 用 `dsh plugin --profile <profile> add <地址>`；`dsh plugin` 不要在 DSH 运行时执行，先完全退出 DSH。
- 不想用 Release 附件时，把来源换成 Git 标签 `github:shiduwanjia-gh/dsh-connect-minimax#v0.4.0`（能装；要“可自动更新”需写完整的 40 位 commit SHA，见 [Releases](https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases) 页面上的标签提交）。
- 访问 GitHub 有困难时，让 AI 用代理，或先手动下载 tgz 再用下面的方式二。

### 方式二：手动安装

**A. 在 DSH 界面里（最简单）**

1. 打开 **设置 → 插件 → 添加插件**。
2. 在「包名或地址」里粘贴 Release 附件地址：
   ```text
   https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.0/dsh-connect-minimax-0.4.0.tgz
   ```
3. 点「安装」，等它完成并显示已启用；按提示刷新页面（必要时重启 DSH）。
4. 打开 **设置 → MiniMax** 点登录（或直接用本机已登录的 MiniMax Code 桌面端账号），然后到模型选择器选 MiniMax 分组。

**B. 命令行**

```powershell
# 先完全退出 DSH；profile 按实际使用的写（桌面版一般是 desktop，CLI/Web 一般是 web）
dsh plugin --profile desktop add https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.0/dsh-connect-minimax-0.4.0.tgz
```

装完重新打开 DSH，刷新页面。

**C. 离线 / 本机文件**

- 从 [Releases](https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases) 下载 `dsh-connect-minimax-0.4.0.tgz`，然后
  `dsh plugin --profile desktop add .\dsh-connect-minimax-0.4.0.tgz`；或在 **添加插件** 里填它的绝对路径。
- 或源码目录：`git clone https://github.com/shiduwanjia-gh/dsh-connect-minimax.git`，在 **添加插件** 里选该目录
  （或 `dsh plugin --profile desktop add D:\path\to\dsh-connect-minimax`）。
- 装完可用 profile 的 `package.json` 自检：`dsh.profile.bundles` 与 `dependencies` 里都应有 `dsh-connect-minimax`。

## 登录（扫码 / 浏览器）

1. 打开 **设置 → MiniMax**，点 **“登录 MiniMax 账号（扫码 / 浏览器）”**。
2. 插件像官方桌面端一样向 `https://account.minimax.cn/oauth2/device/code` 申请设备授权码（PKCE S256，
   client `mcode-public`，scope `agent.default`，audience `agent-backend`，有效期 300 秒）。
3. 同一个点击里会**新开浏览器标签**打开 MiniMax 授权页；卡片里同时显示：
   - **二维码**（编码 `verification_uri_complete`，带 `user_code`，手机相机扫一下即可在手机上打开同一授权页）；
   - 授权码（如 `NEUB-Q3AA`）、完整链接、剩余时间；
   - “在浏览器中打开 / 复制链接 / 取消”按钮（弹窗被拦截时用它们）。
4. 在 MiniMax 统一登录页里登录（手机号验证码 / 微信等，以页面为准）并**确认授权**。
5. 卡片每 2.5 秒向 Host 轮询一次；Host 按服务端给的 `interval` 向
   `https://account.minimax.cn/oauth2/token` 轮询 `grant_type=urn:ietf:params:oauth:grant-type:device_code`。
   成功后拿到 access/refresh token，写入插件自己的凭据库，卡片显示“登录成功”。
6. 之后在模型选择器里选 MiniMax 模型即可。Host 也会发出 `llm/models-updated` 通知已打开的模型目录。

说明：

- 授权页是 MiniMax 的网页登录（需要联网）；二维码只是把同一个授权链接交给手机去打开，**登录动作仍在 MiniMax 页面完成**。
- 写进凭据库的 record key 与桌面端一致（`com.minimax.mcode.oauth.prod.<region>\0<account>`，
  `<account>` 由 `auth.json` 所在 auth 目录按桌面端同样的 SHA-256 规则派生），因此两条来源是同一个账号，
  合并时按**到期时间更新的一方**为准，不会重复出现。
- 登录得到的令牌只存在 `$DSH_HOME/minimax-vault/<region>.json`（0600）；桌面端的 `~/.minimax/auth` 始终不被写入。
- 浏览器侧只拿到一个不透明的 `loginId` 与用户可见的授权信息；`device_code` 与 PKCE `code_verifier` 留在 Host 进程内。

## 每日签到

与官方桌面端的「每日签到」卡片同一套云接口（`cloudOrigin` 即桌面端的 `DOMAIN_URL`）：

```text
GET  {cloudOrigin}/minimax-cloud/api/v1/signin/status   （只读）
POST {cloudOrigin}/minimax-cloud/api/v1/signin/claim    body {}
  Authorization: Bearer <mcode access token>
  查询参数：client=desktop, device_platform=web, app_id=3001, biz_id=3,
            version_code=22201, is_desktop=1, desktop_version=3.1.30,
            unix, device_id, lang/sys_language, os_name,
            timezone_offset=<秒，东为正>      ← 服务端按它判定“今天”
  请求头：  token: <同 access token>
            x-timestamp: <秒>
            x-signature: md5(x-timestamp + "I*7Cf%WZ#S&%1RlZJ&C2" + body)
            yy: md5(encodeURIComponent(path?query) + "_" + bodyOrEmptyObject
                    + md5(毫秒) + "ooui")
            User-Agent: MiniMaxAgent Mozilla/5.0 … MiniMax/3.1.30 Chrome/148…
            Origin / Referer: <cloudOrigin>
```

- 官方桌面端（cn）的云地址是 `https://code.minimax.cn`；不带 `timezone_offset` 时服务端会回
  `1406010011 invalid timezone_id`。插件发送本机当前偏移，因此“今天”与你的本地日期一致。
- **请求必须像桌面端才会入账**：云网关按 User-Agent 分流——`node` / `curl` / `python` 这类
  UA 下 `claim` 会回 `claim_result: 1` 并给出一个新的 `claim_id`，但服务端什么都不记录，
  随后的 `status` 仍把今天报成可签（界面于是“提示已签到、过一会又变回未签到”）。
  带上浏览器式 `User-Agent`（含 `Mozilla/5.0`，桌面端是 `MiniMaxAgent Mozilla/5.0 …`）
  后同一次领取才会真正入账，`claim_id` 也会稳定返回同一条记录。插件因此固定发送桌面端 UA
  与 `Origin` / `Referer`，并把 `unix` 改成桌面端那样用毫秒。
- 响应：`status` 返回 `{ scene, days: [{ day_no(1..7), points, bonus_points, is_today, status }] }`；
  day status：`1` 未到、`2` 可签、`3` 已签、`4` 不可用。`claim` 返回
  `{ claim_id, claim_result(1=本次领取, 2=今日已领), day_no, points, expire_at_ms, panel }`。
- `claim_result` 只是服务端当次的说法：插件收到 `1` 后会再读一次 `status`，以服务端真正记录的
  状态为准渲染面板；若重读后今天仍是可签（没入账），结果标成 `result: "unconfirmed"`，
  面板报错提示「签到未入账」并保持按钮可点，不会卡在「今日已签到」。
- 规则以服务端为准：7 天一轮、每本地日一次、积分 30 天有效且仅限 MiniMax Code 使用。
  重复领取是幂等的（服务端回 `claim_result: 2`，插件显示「今日已签到」）。
- 设置卡片：标题「每日签到」、7 天格子（今天高亮、已签打勾、可显示 `额外 +N`）、
  「本轮已连续签到 N 天」、「签到得 N 积分 / 今日已签到 / 暂不可签到」按钮，以及手动刷新。
  对当前使用的账号（凭据池里最晚过期的那个）操作；401 时先续期一次再重试。
- 面板不会一直停在旧状态：每分钟检查本地日期是否翻篇（跨午夜后自动重读、按钮变回可点）、
  每 5 分钟静默刷新、标签页回到前台时刷新；签到成功后 1.5 秒再读一次确认。
- **启用账号池后**：单账号的「每日签到」面板隐藏（`GET status` 的 `pool.enabled` 为 true 时），
  改由「自动签到」卡片统一处理池内账号——同一套 7 天面板逻辑、同一批账号，但不再区分单个账号。
- **自动签到**：设置卡片里的「自动签到」开关（存在 vault 的 `autoCheckin` 字段，默认关闭；
  row config `autoCheckin: true` / 环境变量 `MINIMAX_CODE_AUTO_CHECKIN=1` 只是初始值）。
  开启后插件在挂载 15 秒后、以及之后每 30 分钟检查一次：有勾选的池成员就逐个处理，没有就处理
  当前账号；**只有服务器报告某天可签时才** POST 领取，已签的日期不再发写请求，一个账号失败
  不影响其余账号。每次运行记录各账号的 `checkin` 观测和本次汇总（时间 / 领取数 / 失败数），
  「立即检查」按钮（`POST auto-checkin/run`）可随时跑一次，开关关闭时也可用。
  失败日志同一原因每小时最多一条。
- 相关路由：`GET/POST /plugins/dsh-connect-minimax/auto-checkin`（读开关 + 上次汇总 / 写开关）、
  `POST /plugins/dsh-connect-minimax/auto-checkin/run`（立即检查一次，正在跑时回 409）。

## 配置

`cordis.patch.yml` 里的 row config，或环境变量：

| 配置 | 环境变量 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `region` | `MINIMAX_CODE_REGION` | `cn` | `cn` 或 `en`/`global` |
| `authFile` | `MINIMAX_CODE_AUTH_FILE` | `~/.minimax/auth/prod/<region>/mcode-public/auth.json` | 桌面端凭据文件（**只读**；也用于推导与桌面端一致的 record key） |
| `vaultFile` | — | `$DSH_HOME/minimax-vault/<region>.json` | 本插件续期/登录后的凭据库（0600） |
| `baseURL` | `MINIMAX_CODE_BASE_URL` | cn: `https://agent.minimaxi.com/mavis/api/v1/llm/v1`<br>en: `https://agent.minimax.io/mavis/api/v1/llm/v1` | Anthropic 兼容 API 根，默认只接受 MiniMax 域名下的 `https://` 地址 |
| `cloudOrigin` | `MINIMAX_CODE_CLOUD_ORIGIN` | cn: `https://code.minimax.cn`<br>en: `https://code.minimax.io` | 每日签到云接口的 origin，默认只接受 MiniMax 域名下的 `https://` 地址 |
| `allowCustomEndpoint` | `MINIMAX_CODE_ALLOW_CUSTOM_ENDPOINT` | `false` | 允许 `baseURL` / `cloudOrigin` 指向自建代理（非 MiniMax 域名）；令牌会发往该地址，仅在自建且可信时打开 |
| `autoCheckin` | `MINIMAX_CODE_AUTO_CHECKIN` | `false` | 自动签到的初始值（设置卡片里的开关存在 vault，可随时改） |

覆盖示例（写进 profile 的 `cordis.patch.yml`，或 Launcher 环境变量）：

```yaml
- id: dsh-connect-minimax
  name: dsh-connect-minimax
  config:
    region: cn
    autoCheckin: true   # 可选：后台自动每日签到
```

## 模型目录

优先来自桌面端的云端配置 `GET /minimax-cloud/api/v1/config`（与 MiniMax Code 自己读的是同一份），
它给出当前账号可选的模型、`context_limit`、`effort_options` 与 `thinking_config`。
云端配置在后台刷新（10 分钟 TTL，失败 60 秒内不重试），列表请求从不等待网络；
不可达时回退到内置模型表（`src/catalog.js`，来自 MiniMax Code 桌面端自带的模型表）：

| 模型 id | 显示名 | 上下文 | 最大输出 | 输入 |
| --- | --- | --- | --- | --- |
| `MiniMax-M4` | M4 | 400,000 | 128,000 | 文本、图片 |
| `DeepSeek-Flash` | DeepSeek-Flash-1214 | 400,000 | 128,000 | 文本、图片 |
| `MiniMax-M3.1-Flash` | M3.1-Flash | 512,000 | 128,000 | 文本、图片 |
| `MiniMax-M3` | M3 | 400,000 | 128,000 | 文本、图片 |

云端配置到达后模型名以服务端 `display_name` 为准；`MiniMax-M3` 没有 `effort_options`，不提供思考档位。
`/minimax-cloud/api/v1/config` 不可用时回退到内置表。

**套餐可用性**：`POST /matrix/api/v1/commerce/get_membership_info` 的 `model_display`
给出每个模型的 `access_state`（`available` / `upgrade`）；`upgrade` 的模型在模型选择器里带
「需升级 / Upgrade」徽章。该查询有 5 分钟缓存，旧数据先用、后台再刷新；查询失败时不显示徽章。

### 思考等级

`reasoningEffort` 映射为 Anthropic 的 `thinking: { type: "enabled", budget_tokens }`：

| 等级 | budget_tokens |
| --- | --- |
| `default` | 不发送 `thinking`，交给模型自身默认（M3.1-Flash / M4 默认开启） |
| `low` | 2,048 |
| `medium` | 8,192 |
| `high` | 16,384 |
| `xhigh` | 32,768 |
| `max` | 65,536 |

预算会被压到 `max_tokens - 1024` 以下；空间不足时不发送 thinking。开启 thinking 时不发送 `temperature`。

## 账号池

一台机器上可能登录过多个 MiniMax 账号（桌面端 `auth.json` 里有多条 record，或在本插件里扫码登录过多次）。
**账号池**把这些账号收进一处管理：

- **成员显式勾选，默认一个都不含**：「本机有登录」不等于「要拿它去签到和花积分」。
  空池不会退化成「全部账号」——批量签到 / 测试在没有勾选时直接拒绝（HTTP 400，`EMPTY_POOL`）。
- **启用账号池**（默认关闭）：开启后**每一次请求**都发给排序最靠前的可用成员，失败时依次换下一个成员重试；
  关闭时只用你在卡片里选定的「当前账号」，不自动换号。
- **排序规则**：可用优先 → 3 天内到期的积分先花（先到期的在前）→ 积分高者优先（10 分钟内的新鲜读数才参与）
  → 凭据更晚过期的优先 → 账号 id 兜底（全序、可复现）。
- **失败观测**：429 限流（按 `retry-after` 或 5 分钟冷却）、402/余额不足（积分耗尽）、401/403（凭据失效）
  都会记在该账号名下并写入 vault；冷却到期自动回池，积分读数恢复为正时清除「积分不足」，
  「凭据失效」需重新登录或手动测试通过。请求成功会清除该账号的失败标记。
- **批量签到**（`POST pool/checkin`）：对勾选成员逐个「先查状态、可签才领取」，已签的只读不发写请求；
  单个账号失败只标记该行，不中断整批。开启「自动签到」后，后台任务同样按勾选成员逐个处理
  （没有成员时退回当前账号）。
- **批量测试**（`POST pool/test`）：对每个勾选成员发一次极小的真实请求（默认 `MiniMax-M3.1-Flash`，可改），
  得出该账号此刻能否服务；测试会写观测记录，供下一次选号使用。测试是真实请求，会消耗极少量额度。
- **移除 / 重新检测**：移除桌面端账号只是在插件里隐藏它（桌面端 `auth.json` 始终只读、不改动），
  点「重新检测账号」即可找回；扫码登录得到的账号移除后记录删除，重新扫码会按身份哈希合并回同一个槽位。
- **身份合并**：扫码登录成功后会调用 `GET /v1/api/user/info` 取用户标识并做 SHA-256 截断哈希
  （原始用户 id 不落盘、不写日志），同一账号再次登录会更新已有账号槽位而不是产生重复项。

## 积分与额度

设置卡片里的「积分与额度」面板读取桌面端同样的两个只读接口：

- `GET /minimax-cloud/api/v1/credit/details`：每条积分记录的类型（`1` 购买 / `2` 签到）、总量、
  剩余、已用、获得时间与到期时间；面板显示可用总额、签到 / 购买分项、最近到期日与明细（过期记录划线）。
- `POST /matrix/api/v1/commerce/get_membership_info`：套餐类型 / 名称、到期时间，以及哪些模型需要升级。

两个请求并行发出，互不影响：一个失败时另一个照常显示，并在面板里给出「部分数据读取失败」。
签到成功后面板会自动重新读取余额。接口只读，不会购买或消耗积分；返回数据不含账号身份字段。

**启用账号池后**，这个面板显示的是**池内全部账号的积分加和**：逐个读取每个账号的
`credit/details` 与 `get_membership_info`，把可用积分相加（标题变为「账号池合计（N 个账号）」），
下面列出每个账号的余额与最近到期日，积分明细按账号标注；模型可用性取并集（任一账号可用即可用）。
单个账号读取失败只在「部分数据读取失败」里点名，不影响其余账号的合计。
`GET overview?accountId=<id>` 仍然返回单个账号的读数。

## 工作原理

```text
DSH 模型选择器 / Agent loop
  -> ctx.llm (LlmRuntime)
  -> MiniMaxAdapter (extends LlmAdapter)
     -> MiniMaxCredentialStore
        读 ~/.minimax/auth/.../mcode-public/auth.json（只读，每次请求重读）
        读/写 $DSH_HOME/minimax-vault/<region>.json
        过期或 401 时 POST https://account.minimax.cn/oauth2/token
          grant_type=refresh_token & client_id=mcode-public & scope=agent.default & audience=agent-backend
     -> POST <baseURL>/messages
        Authorization: Bearer <mcode access token>
        anthropic-version: 2023-06-01, content-type: application/json, accept: text/event-stream
  <- Anthropic SSE（message_start / content_block_* / message_delta / message_stop）
  <- StreamChunk（block-start / text-delta / reasoning-delta / tool-call-delta / block-end / usage / finish）
  -> DSH 在本地执行工具并把结果回传

设置 → MiniMax（client.js，settings.section 槽）
  -> GET  /plugins/dsh-connect-minimax/status
  -> POST /plugins/dsh-connect-minimax/login/start
  -> POST /plugins/dsh-connect-minimax/login/poll    { loginId }
  -> POST /plugins/dsh-connect-minimax/login/cancel  { loginId }
  -> GET  /plugins/dsh-connect-minimax/checkin/status
  -> POST /plugins/dsh-connect-minimax/checkin/claim
     -> MiniMaxCheckin -> {cloudOrigin}/minimax-cloud/api/v1/signin/{status,claim}
        Bearer token + timezone_offset（本机偏移，用于判定“今天”）
     -> MiniMaxDeviceLogin（设备授权 + PKCE）
        1. POST {accountOrigin}/oauth2/device/code    -> device_code + user_code + verification_uri
        2. QR = SVG(data URL) of verification_uri_complete（qrcode-generator，4 模块静区、白底）
        3. POST {accountOrigin}/oauth2/token          grant_type=device_code … 直到授权落地
        4. store.addAccount(...) -> vault（与桌面端相同的 record key）
```

- **只读桌面端文件**：续期与扫码登录得到的令牌都只写进插件自己的 vault，从不改 `~/.minimax/auth`。
- **账号池**：`auth.json` 的 `records` 与 vault 按 key 合并；每次请求按“访问令牌有效且最晚过期”排序取用。
  遇到 401/402/403/429 会换下一个账号（若该账号带 refresh token，401 时先刷新并重试一次）。
- **过期续期**：距过期不足 120 秒（或已过期）时用 refresh token 续期；续期与并发去重。
- **登录会话**：最多同时保留 3 个待授权会话；二维码过期（默认 300 秒）或取消后失效；Host 只向浏览器返回
  `loginId`、授权码、链接、二维码与过期时间。
- **接口防护**：登录与状态路由只接受回环对端、回环 `Host`、以及回环或缺席的 `Origin`；方法严格匹配。
- **能力映射**：文本、图片（base64，经 `attachments.readImage`）、工具调用、`tool_result`（含 `is_error`）、
  思考块（流式 `thinking_delta` → `reasoning-delta`）、usage（含缓存读/写与 thinking tokens）。
- **不回放历史 thinking**：请求里历史 assistant 的 `reasoning` 块会被丢弃，只发送可见文本与工具调用。
- **文件**：`FileBlock` 已在 DSH 请求组装阶段投影为文本句柄，本插件不处理文件字节。

## 隐私与权限

- 只读取 `~/.minimax/auth/prod/<region>/mcode-public/auth.json`。
- 访问令牌 / refresh token 只存在于内存与 `$DSH_HOME/minimax-vault/<region>.json`（写入权限 0600）。
- 日志不打印 token，只打印账号记录 key 的 SHA-256 前 8 位。
- 浏览器收到的 start 响应不包含 `device_code` 或 `code_verifier`；轮询接口只认 Host 内生成的 `loginId`。
- **路由准入**：`/plugins/dsh-connect-minimax/*` 先用宿主 `connection.requestRejection(req)` 校验
  （需要已登录的浏览器会话或 API 凭据）；拿不到 `connection` 服务或它抛错时直接拒绝（401/403），
  再叠加回环对端 / Host / Origin 的纵深校验。不返回任何 `Access-Control-Allow-*` 头。
- **令牌只发往 MiniMax 域名**：`baseURL` / `cloudOrigin` 默认限定在 `*.minimax.cn|io|com`、`*.minimaxi.com`、
  `*.minimax.chat` 的 https 地址；自建代理需显式 `allowCustomEndpoint: true`。
- **拒绝重定向**：所有携带令牌或 refresh token 的请求都使用 `redirect: 'error'`，3xx 不会把凭据带到别的主机。

## 已知限制

- 登录页由 MiniMax 网页承担（手机号 / 微信等以页面为准）；二维码是授权链接的载体，不是另一个登录系统。
- 同一区域只有一个桌面端账号命名空间，登录另一个账号会覆盖 vault 中同 key 的记录（`auth.json` 里的其它账号不受影响）。
- 云端模型目录不可达时回退到内置表；内置表需要随 MiniMax Code 上新手动更新 `src/catalog.js`。
- 积分面板只读；购买、兑换、订阅变更仍需在 MiniMax 自己的页面操作。
- 模型可用性徽章依赖 `get_membership_info` 的 `model_display`，字段缺失时不显示徽章。
- 国际区（`region: en`）的凭据路径与端点按桌面端源码推导，扫码登录与真实国际区账号尚未实测。
- 如果桌面端与插件先后用同一个 refresh token 续期，OAuth 轮换可能让较早的一方失效；重新登录即可恢复。
- 历史 assistant 的 thinking 不参与回放。
- 浏览器里的卡片渲染需要在刷新页面后确认；独立进程测试只覆盖了 client 模块的注册接线。
- 账号池只在**同一区域**内工作：cn 与 en 各有独立的凭据与 vault，不能跨区混池。
- 账号池的排序键里，积分只在有 10 分钟内新鲜读数时参与；没读过积分的账号按凭据到期时间排。
- 「移除」桌面端账号是隐藏而非删除（可重新检测找回）；删除插件里扫码登录的账号会丢弃其刷新令牌。
- 扫码登录的账号合并依赖 `/v1/api/user/info` 返回的用户标识；该接口不可用时按每次登录生成独立槽位（不会自动合并）。
- 签到只操作当前使用的账号（凭据池里最晚过期的那个）；多账号批量签到在账号池面板里进行。
- 签到接口按服务端时区判定“今天”；修改系统时区后，下一次签到可能落到不同的服务端日期。
- 卡片显示的 `+N` 是各天奖励分值；账户积分余额显示在上方的「积分与额度」面板里。

## 开发与验证

- 入口：`index.js`（`apply` / `inject = ['llm']`；`ctx.inject(['webServer'])` 注册登录、签到与概览路由；`autoCheckin` 开启时挂自动签到定时器）。
- 浏览器入口：`client.js`（`window.__ModuleLoader__.load({ id: 'dsh-connect-minimax', factory })`；
  注册 `settings.section` 与 `settings.section.icon`，通过 `ctx.locale` 提供 zh/en 文案）。
- 模块：适配器 `src/adapter.js`；协议序列化与 SSE `src/anthropic.js`；凭据 `src/credentials.js`；
  目录 `src/catalog.js`；设备登录 `src/device-login.js`；云接口公共客户端 `src/cloud.js`；
  每日签到 `src/checkin.js`；积分与套餐 `src/account.js`；HTTP 路由 `src/routes.js`；
  二维码 `vendor/qrcode.mjs`（MIT，见 `vendor/qrcode-generator.LICENSE.txt`）。
- `package.json` 的 `peerDependencies` 声明了 `@deepseek-ai/dsh-llm`；DSH 对 profile 外链接的插件按 peer 声明做运行时包解析，
  因此插件目录可以放在任意位置，不依赖 profile 的 `node_modules`。
- 测试脚本在 `test/`（不在 npm 发布包内）。先在仓库根目录 `npm install` 装好 devDependencies
  （`@deepseek-ai/dsh-llm`、`jsqr`），再按需运行；这些脚本直接访问 MiniMax 与本机登录态，不适合放进无人值守的 CI：
  - `node test/smoke.mjs` — 使用本机已登录账号对 MiniMax 发起真实的少量 token 请求；
    覆盖目录/描述解析、文本回复、工具调用（`get_time` → `tool-calls`）、思考（`low` → `reasoning` + 文本）、usage 统计。
  - `node test/login-test.mjs` — record key 与桌面端一致、vault 合并、启动真实设备授权、
    路由防护（跨源 Origin 403 / 非回环 Host 403 / 坏 JSON 400 / 方法 405 / 取消后 404）、宿主认证
    （无 connection → 403，`requestRejection` 的 401 原样返回）、轮询状态机
    （pending / slow_down / denied / expired / 成功写入 vault）、client 模块注册接线。
  - `node test/qr-decode.mjs` — 用独立解码器 jsQR 解码实际返回的 SVG 二维码，
    确认内容等于 `verification_uri_complete`（含 4 模块静区与白底）；离线可跑。
  - `node test/checkin-test.mjs` — 配置默认值与域名白名单、panel 校验与连续天数规则、请求形状
    （`code.minimax.cn` 的 `/minimax-cloud/api/v1/signin/*`、`timezone_offset`、桌面端公共参数、Bearer、
    `x-timestamp` / `x-signature` / `yy` / `token` 签名头、浏览器式 `User-Agent` 与 `Origin` / `Referer`、
    毫秒 `unix`）、`claim_result` 1/2 解析与领取后重读 status
    确认、未入账（`result: "unconfirmed"`）判定、业务错误透传、真实账号的 status/claim、自动签到调度器
    （仅在可签时领取一次、不可签不发 claim、未入账计为失败并留待下次）、
    vault 开关门控与手动运行（`createAutoCheckinRunner` 的 `tick` / `runNow`、观测与运行汇总）。
  - `node test/overview-test.mjs` — 云端模型配置解析、目录缓存（后台刷新 / 单飞 / 失败回退 / 未知模型再取一次）、
    积分与会员响应解析、概览的失败隔离、模型可用性快照与选择器徽章、真实账号的积分 / 套餐读取。
  - `node test/pool-test.mjs` — 账号池：vault v1→v2 迁移、身份哈希合并（同一账号重新登录不产生重复）、
    池设置校验（未知 id 丢弃、空池保持空）、移除 / 找回（桌面端文件不改动）、排序规则（可用 → 临期 → 积分 → 到期 → id）、
    选号规则（开启 = 成员顺序 + 换号；关闭 = 单个账号）、失败观测（冷却 / 积分耗尽 / 凭据失效及恢复）、
    适配器跨账号换号、池 HTTP 路由（快照 / 设置 / 批量签到 / 批量测试 / 找回 / 移除、空池 400、跨源 403）、
    池启用时 overview 走加和、`status` 的池开关、`auto-checkin` 开关 / 立即运行 / 409、真实桌面账号入池。
  - `node test/client-keys.mjs`、`node test/client-render.mjs` — 中英文案键对齐，以及用桩 React 渲染设置卡片骨架。
  - `node test/client-pool-layout.mjs` — 用带 Hook 的桩 React + 桩 fetch 渲染整个设置卡片，验证
    「账号池启用 → 隐藏每日签到面板、显示自动签到卡片、积分显示池内加和并列出每个账号」与
    「账号池关闭 → 显示每日签到面板、积分保留单账号标签」。
- 在运行中的 DSH 内已实测（加入宿主认证准入之前）：`GET /plugins/dsh-connect-minimax/status` 返回 200；
  `POST login/start` 返回 `loginId`、`userCode`、带 `user_code` 的链接、SVG 二维码；
  `POST login/poll` 未授权时返回 `pending`；`POST login/cancel` 返回 `{ ok: true }`；
  `GET checkin/status` 返回 7 天进度（含 `is_today`、`status`、`streak`），`POST checkin/claim` 在已签当天返回
  `claim_result: 2` / `result: "already-claimed"`（2026-12-26 当天已签，积分 400，到期 2027-01-25）。
  现在这些路由要求 DSH 的浏览器会话 / API 凭据：未认证的直接请求会得到 401/403；
  页面内卡片以同源 Cookie 请求。新增的 `GET overview` 在插件重载后同样要求会话（未认证 401），
  说明路由已随插件一起重新注册。
- `install_bundle` 返回 `application: applied`；`list_plugins` 中 `include:dsh-connect-minimax` 为
  `enabled: true`、`fiberPhase: active`。设置卡片（签到面板）与模型选择器的页面渲染尚未目视验证。

## English

`dsh-connect-minimax` connects MiniMax models to DSH. It registers a `minimax` provider route that
speaks the Anthropic Messages protocol with an mcode OAuth bearer token, and reuses the account
already signed in to the MiniMax Code desktop app (`~/.minimax/auth/.../mcode-public/auth.json`,
read-only). Refreshed grants are kept in `$DSH_HOME/minimax-vault/`.

A **Settings → MiniMax** card starts the same OAuth device-authorization flow the official desktop
app runs: it requests a device code with PKCE, opens the authorization page in a new browser tab,
shows a scannable QR code (the `verification_uri_complete` URL) with the user code, and polls the
token endpoint until the user approves. Tokens land in the plugin vault under the desktop app's
credential record key; the card never sees the device code or PKCE verifier. Login routes are
restricted to loopback peers with loopback Host/Origin headers.

The same card shows the MiniMax Code **daily check-in** (每日签到): it reads
`{cloudOrigin}/minimax-cloud/api/v1/signin/status` with the bearer token and the machine's
`timezone_offset`, renders the 7-day cycle with today's state and the streak, and claims today's
reward through `/signin/claim`. The card is hidden while the account pool is enabled (the pool's
**Auto check-in** card and batch check-in cover the same accounts). The **Auto check-in** switch
lives in the vault and starts from the `autoCheckin` config flag / `MINIMAX_CODE_AUTO_CHECKIN=1`;
while on, the Host checks every 30 minutes and claims only when the server reports a claimable day
(every checked pool member, or the current account when the pool is empty). **Check now**
(`POST /auto-checkin/run`) runs one pass at any time. The server owns eligibility and rewards
(one claim per local day, credits valid 30 days, MiniMax Code only); repeat claims answer
`claim_result: 2` and the card shows “today already checked in”.

Above it, a **Credits & plan** panel reads `GET /minimax-cloud/api/v1/credit/details` and
`POST /matrix/api/v1/commerce/get_membership_info` (both read-only): it shows available credits
(check-in vs purchased), the next expiry, each grant's remaining/total, and the plan name. Each
endpoint fails independently, and a successful check-in refreshes the panel. With the account
pool enabled, the panel **sums every account's credits** (title “Pool total (N accounts)”, one
line per account, grants labelled by account, model availability as the union of members).

The model catalog comes from the desktop app's cloud config (`GET /minimax-cloud/api/v1/config`)
with a static fallback; it supplies display names, context limits, thinking modes and effort lists.
Models the current plan cannot use (`model_display[*].access_state === "upgrade"`) carry an
“Upgrade / 需升级” badge in the model selector.
