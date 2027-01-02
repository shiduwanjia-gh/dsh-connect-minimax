# dsh-connect-minimax

> 📄 **文档导航**：**简洁版（本页，功能与安装）** · [详细版 README（原理 / 接口 / 配置 / 开发与测试）](README.detail.md)

把 **MiniMax Code 账号**接入 DeepSeek Harness（DSH）的插件（Host + Web 设置卡片）：在设置卡片里扫码或浏览器登录，在模型选择器里使用 MiniMax 模型，附带每日签到、自动签到、积分面板与多账号池。

## 功能

- **扫码 / 浏览器登录**：在 **设置 → MiniMax** 点“登录 MiniMax 账号”，弹出 MiniMax 授权页并显示可扫描的二维码与授权码；在浏览器（桌面或手机）里登录并确认后，卡片自动变成登录成功。
- **复用桌面端登录**：直接使用本机 **MiniMax Code 桌面端**已登录的账号（只读 `~/.minimax/auth/.../mcode-public/auth.json`，不改动）。
- **模型选择器**：出现 **MiniMax** 分组（国际区账号为 **MiniMax Global**）；支持文本、图片、工具调用与思考等级；当前套餐不可用的模型带「需升级」徽章。默认模型不会被改动。
- **每日签到**：显示 7 天签到进度、本轮连续天数与当天状态，一键领取当日积分；跨天自动刷新，面板不会停留在旧状态。
- **自动签到**：设置卡片里的开关，开启后每 30 分钟检查一次，**只在服务器报告可签时才领取**；池内有勾选成员就逐个处理，没有就处理当前账号；也可随时点「立即检查」。
- **积分与额度**：显示账号可用积分（签到积分 / 购买积分）、最近到期时间、积分明细与套餐状态；签到成功后自动刷新。启用账号池后显示**池内所有账号的积分加和**与每个账号的余额。
- **账号池**：管理多个 MiniMax 账号——勾选池成员、启用自动选号与失败换号、批量签到、批量测试、移除 / 重新检测；成员默认空，池为空时不会退化成「全部账号」。
- 关闭插件即隐藏模型分组与设置卡片，不修改 profile 的默认模型。

## 安装

环境要求：DSH `>=0.2.2-rc.5 <0.3.0-0`（`engines.dsh`）、Node `>=22.19.0`。
装好后**刷新页面**（必要时重启 DSH），打开 **设置 → MiniMax** 登录，再到模型选择器里选 MiniMax 分组。

### 方式一：让 AI 一键安装（推荐）

把下面这段话发给 DSH 里的 agent（或 Claude Code / Codex 等能操作本机的 AI）：

```text
请帮我安装 DeepSeek Harness 插件 dsh-connect-minimax（MiniMax 模型接入 + 扫码登录 + 每日签到），来源：
https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.1/dsh-connect-minimax-0.4.1.tgz

步骤：
1. 确认当前 DSH 版本满足 engines.dsh >=0.2.2-rc.5 <0.3.0-0，并确认正在使用的 profile 名（桌面版通常是 desktop，CLI/Web 通常是 web）。
2. 如果当前会话提供 plugin_manager 工具：调用 install_bundle，target 填上面的 tgz 地址，等它返回 application: applied。
   如果没有该工具：先让我完全退出 DSH，再执行 `dsh plugin --profile <profile> add <上面的地址>`。
3. 检查该 profile 的 package.json：dsh.profile.bundles 与 dependencies 都出现 dsh-connect-minimax，版本为 0.4.1，把结果告诉我。
不要修改我的默认模型，也不要动其他插件。
```

说明：

- DSH 会话里的 agent 自带 `plugin_manager` 工具，直接调用即可，安装后经 HMR 生效（刷新页面加载设置卡片）。
- 终端里的 AI 用 `dsh plugin --profile <profile> add <地址>`；`dsh plugin` 不要在 DSH 运行时执行，先完全退出 DSH。
- 不想用 Release 附件时，把来源换成 Git 标签 `github:shiduwanjia-gh/dsh-connect-minimax#v0.4.1`（能装；要“可自动更新”需写完整的 40 位 commit SHA，见 [Releases](https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases) 页面上的标签提交）。
- 访问 GitHub 有困难时，让 AI 用代理，或先手动下载 tgz 再用下面的方式二。

### 方式二：手动安装

**A. 在 DSH 界面里（最简单）**

1. 打开 **设置 → 插件 → 添加插件**。
2. 在「包名或地址」里粘贴 Release 附件地址：
   ```text
   https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.1/dsh-connect-minimax-0.4.1.tgz
   ```
3. 点「安装」，等它完成并显示已启用；按提示刷新页面（必要时重启 DSH）。
4. 打开 **设置 → MiniMax** 点登录（或直接用本机已登录的 MiniMax Code 桌面端账号），然后到模型选择器选 MiniMax 分组。

**B. 命令行**

```powershell
# 先完全退出 DSH；profile 按实际使用的写（桌面版一般是 desktop，CLI/Web 一般是 web）
dsh plugin --profile desktop add https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.1/dsh-connect-minimax-0.4.1.tgz
```

装完重新打开 DSH，刷新页面。

**C. 离线 / 本机文件**

- 从 [Releases](https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases) 下载 `dsh-connect-minimax-0.4.1.tgz`，然后
  `dsh plugin --profile desktop add .\dsh-connect-minimax-0.4.1.tgz`；或在 **添加插件** 里填它的绝对路径。
- 或源码目录：`git clone https://github.com/shiduwanjia-gh/dsh-connect-minimax.git`，在 **添加插件** 里选该目录
  （或 `dsh plugin --profile desktop add D:\path\to\dsh-connect-minimax`）。
- 装完可用 profile 的 `package.json` 自检：`dsh.profile.bundles` 与 `dependencies` 里都应有 `dsh-connect-minimax`。

## 使用

1. 打开 **设置 → MiniMax**，点「登录 MiniMax 账号（扫码 / 浏览器）」，或用本机已登录的 MiniMax Code 桌面端账号。
2. 到模型选择器选 **MiniMax** 分组即可开始对话。
3. 设置卡片里可以签到 / 开自动签到、查看积分与额度、管理账号池。

## 隐私

- 只读取桌面端凭据文件；插件自己的令牌存在 `$DSH_HOME/minimax-vault/<region>.json`（0600）。
- 令牌只发往 MiniMax 域名；设置卡片的路由需要 DSH 的浏览器会话或 API 凭据。

## 更多

原理、云接口细节、全部配置项、模型目录与思考档位、账号池排序规则、隐私细节、已知限制与测试脚本，见 **[详细版 README](README.detail.md)**。

## English

`dsh-connect-minimax` connects MiniMax Code accounts to DeepSeek Harness: OAuth device sign-in (QR / browser), MiniMax models in the model selector, daily check-in (with auto check-in), a credits & plan panel and a multi-account pool. Installation and usage are above; see the [detailed README](README.detail.md) for internals, configuration and tests.
