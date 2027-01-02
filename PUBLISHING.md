# 发布指南（维护者）

这份文件不在 npm 发布包内（`package.json` 的 `files` 未包含它），只用于维护者自己。

## 0. 当前状态（2026-12-26 核对）

- 仓库：`https://github.com/shiduwanjia-gh/dsh-connect-minimax`（已推送 `main` 与 `v0.4.1`）；发布策略为 **只发 GitHub**。
- `package.json` 已把 4 处 `OWNER` 占位符替换为 `shiduwanjia-gh`（`author`、`repository.url`、`homepage`、`bugs.url`）。
- 包名 `dsh-connect-minimax` 在 npm 上仍可用（未发布 npm）。
- 包已具备收录所需的结构：`dsh.bundle.patch`（`cordis.patch.yml` 在发布包内）、`./client` 客户端入口、
  `locale/*.json`、`icon.svg`、`README.md`、`CHANGELOG.md`、`LICENSE`、`vendor/qrcode-generator.LICENSE.txt`。
- `npm pack --dry-run` 结果：19 个文件、约 57 KB（解包约 200 KB）。发布包里没有 `test/`、没有 MiniMax 应用源码、
  没有凭据。

## 1. 替换占位符（已完成）

`package.json` 里的 `author` / `repository` / `homepage` / `bugs` 已指向 GitHub 用户名 `shiduwanjia-gh`；
后续如更换仓库所有者，改这 4 处即可。

`LICENSE` 的版权行目前是 `dsh-connect-minimax authors`，愿意的话改成自己的名字。

## 2. 打包自检

```powershell
cd "D:\AI Work\dsh-connect-minimax"
npm pack --dry-run
```

确认输出包含：`index.js`、`client.js`、`src/*`、`vendor/qrcode.mjs`、`vendor/qrcode-generator.LICENSE.txt`、
`cordis.patch.yml`、`locale/en.json`、`locale/zh.json`、`icon.svg`、`README.md`、`CHANGELOG.md`、`LICENSE`、
`package.json`；不包含 `test/`、`PUBLISHING.md`、`node_modules/`。

本地测试（可选；会访问 MiniMax 并使用本机登录态）：

```powershell
npm install
node test/qr-decode.mjs
node test/checkin-test.mjs
node test/login-test.mjs
node test/smoke.mjs
```

## 2b. 只发布到 GitHub（不发 npm）

可以。DSH 的插件安装器直接接受 Git spec 和 tarball URL（`dsh-plugin-manager` 的 `install-spec`），
本包是纯 ESM、没有构建步骤、没有 `prepare` 脚本，所以从 Git 安装不需要给 pnpm 授权 `allowBuilds`。
三条消费路径：

| 用户怎么装 | 命令 / 入口 | 说明 |
| --- | --- | --- |
| Git 源码（pnpm 拉取并打包） | `dsh plugin --profile desktop add github:shiduwanjia-gh/dsh-connect-minimax#<40位commit>` | 推荐固定 commit；分支/标签也能装，但插件管理器的「可更新」只认完整 40 位 SHA |
| GitHub Release 的 tgz 附件 | 推送 `v0.4.1` 后 Actions 自动生成；用户 `dsh plugin --profile desktop add https://github.com/shiduwanjia-gh/dsh-connect-minimax/releases/download/v0.4.1/dsh-connect-minimax-0.4.1.tgz`，或下载后 `add ./dsh-connect-minimax-0.4.1.tgz` | 插件管理器把 `.tgz` URL 识别为 tarball 来源；curl/浏览器也能直接下载 |
| DSH 界面「添加插件」 | 在 **设置 → 插件 → 添加插件** 里粘贴上面两种 spec 之一 | 界面与 CLI 走同一套 `pluginManager.installBundle` |

GitHub Release 的优势是“没有 npm 账号也能发”。本仓库自带 `.github/workflows/release.yml`：推送 `v*` 标签时
CI 运行 `npm pack` 并创建 Release、附上 tgz（用仓库自带的 `GITHUB_TOKEN`，无需额外密钥）。

**不发 npm 时，开放插件市场（dshopen）仍可收录**：按[贡献指南](https://github.com/polang233/dsh-plugin-index/blob/main/.github/CONTRIBUTING.md)
的「Git 来源」一节，在收录申请里写公开仓库、版本号和完整的 40 位 commit SHA（插件在子目录时再写相对路径）；
维护者会核对归档并记录哈希。注意 **GitHub Release 的附件不能作为市场的安装源**，所以市场条目要用固定 Git 提交；
用户从市场安装时若走 Git 来源，pnpm 会从 GitHub 拉取该提交对应的源码。

dsh-purge 索引亦可使用 `source.type: git` + commit（见第 7 节）。

## 3. 建公开仓库并推送

仓库根目录就是 `D:\AI Work\dsh-connect-minimax`。只提交这个目录；`D:\AI Work\tools\` 下有解包出来的
MiniMax 桌面端代码和本机探测脚本，**不要**放进仓库（版权与本机路径问题）。

```powershell
cd "D:\AI Work\dsh-connect-minimax"
git init -b main
git add -A
git commit -m "dsh-connect-minimax 0.4.1"
git remote add origin https://github.com/shiduwanjia-gh/dsh-connect-minimax.git
git push -u origin main
git tag v0.4.1
git push origin v0.4.1
```

在 GitHub 新建同名空仓库（Public），README 里的仓库链接会自动生效。建议顺手在仓库 About 里填上描述和 topics：
`dsh-plugin`、`deepseek-harness`、`minimax`。

## 4. 发布到 npm（可选；只发 GitHub 时跳过）

如果决定只走 GitHub（2b 节），这一步可以完全不做，也不影响自用、Release tgz 分发和 dshopen 的 Git 来源收录。

```powershell
cd "D:\AI Work\dsh-connect-minimax"
npm login                       # 浏览器授权或输入 token（开启 2FA 时 publish 会要 OTP）
npm whoami
npm publish --access public     # 包名未被占用；unscoped 包默认就是 public
npm view dsh-connect-minimax version dist.tarball
```

注意：

- `package.json` 里的 `private` 已移除；不要重新加回。
- 发布后版本号不可复用；升版本走 `npm version patch|minor|major`（会改 `package.json` 并打 tag），再 `npm publish`、`git push --follow-tags`。
- 发布包里没有构建步骤，`src/` 是直接运行的 ESM；改代码后只需重新发布。
- 如果 npm 账号开启了 2FA，`npm publish` 会提示输入一次性验证码；也可以在 GitHub Actions 里用 Trusted Publishing
  发布带 provenance 的版本（可选）。

## 5. 安装验收

```powershell
# CLI（profile 名按实际使用的写）
dsh plugin --profile desktop add dsh-connect-minimax

# 或在 DSH 的 设置 → 插件 → 添加插件 里直接输入包名；或让宿主执行 plugin_manager install_bundle，
# target 填 dsh-connect-minimax@0.4.1
```

重启/刷新后：设置 → MiniMax 能看到登录卡片和每日签到面板；模型选择器出现 MiniMax 分组；日志没有
`dsh-connect-minimax` 的加载错误。DSH 版本需满足 `engines.dsh`：`>=0.2.2-rc.5 <0.3.0-0`。

## 6. 提交到开放插件市场（dshopen.org）

按[贡献指南](https://github.com/polang233/dsh-plugin-index/blob/main/.github/CONTRIBUTING.md)，收录需要：
公开的 npm 版本，或固定 Git 提交（只发 GitHub 时用后者）、`package.json` 声明 `dsh.bundle.patch` 且补丁在发布包里、公开源码仓库、
`license` 字段 + 仓库里的 LICENSE 文件、清楚的用途。兼容范围写在 `engines.dsh`（本包已写）。

开一个[插件收录申请](https://github.com/polang233/dsh-plugin-index/issues/new?template=plugin-add.yml)：

- **插件地址 / Plugin link**：`dsh-connect-minimax`
- **简短说明 / Summary**（可直接用）：
  - 中文：把 MiniMax Code 账号接入 DSH：复用本机桌面端登录或在设置里扫码/浏览器登录（OAuth 设备授权 + PKCE），
    在模型选择器注册 MiniMax 模型，并提供每日签到（可选自动）。只读取 `~/.minimax/auth`，令牌只发往 MiniMax 域名。
  - English: Connects MiniMax Code accounts to DSH: reuses the desktop sign-in or starts an OAuth device flow
    (QR / browser) in Settings, registers MiniMax models in the model selector, and adds the daily check-in
    (optionally automatic). Reads `~/.minimax/auth` read-only; tokens only go to MiniMax domains.
- **插件实际效果**：可选，1–6 张真实截图（设置 → MiniMax 的登录卡片、签到面板、模型选择器里的 MiniMax 分组；遮住账号与令牌）。
- **补充信息**：Logo 用仓库里的 `icon.svg`；已验证 DSH 0.2.2-rc.5（Windows）；国际区（`region: en`）尚未实测；
  需要 `engines.dsh >=0.2.2-rc.5 <0.3.0-0`；Node ≥ 22.19。

维护者会在 Issue 里做归属 / 用途 / 许可证 / 补丁 / 入口核对与一次安全审查；收录后默认跟随 npm 的 `latest`，
新版本需要重新审查。超过 7 天没回复的 Issue 会先关闭，随时可以再回复。

已按审查常见退回原因自查：

- 本机路由使用 `connection.requestRejection(req)` 做准入，没有 `connection` 或抛错时拒绝（不是只查回环）；
- 没有 `Access-Control-Allow-Origin: *`，也不发任何 CORS 头；
- 令牌只发往 MiniMax 域名（默认白名单），携带令牌的请求 `redirect: 'error'`；
- 不执行命令、不写工作区文件；只写 `$DSH_HOME/minimax-vault/<region>.json`（0600）；
- 有 `license` 字段、LICENSE 文件、公开 `repository`，发布包含全部运行文件；
- 不提交任何用户凭据或 MiniMax 桌面端源码。

## 7. 其他分发方式

- **离线 tarball**：`npm pack` 生成 `dsh-connect-minimax-0.4.1.tgz`；用户
  `dsh plugin --profile desktop add ./dsh-connect-minimax-0.4.1.tgz`。GitHub Release 可附上这个 tgz，但市场上的
  安装源还不能直接指向 Release 附件（需要 npm 版本或固定 Git 提交）。
- **dsh-purge 社区索引**（`https://kingcharleslzy-ai.github.io/dsh-purge/index.json`）：它是由维护者维护的
  curated 列表，条目可以使用 npm 源或固定 Git 提交（`source.type: git` + 40 位 commit）。没有公开的收录表单；
  如果希望被收录，到 <https://github.com/kingcharleslzy-ai/dsh-purge/issues> 说明插件与用途即可，属于可选渠道。
- **固定 Git 提交**：dshopen 也接受尚未发 npm 的固定 GitHub 提交：在收录申请里写 `https://github.com/<owner>/dsh-connect-minimax`、
  版本号 `0.4.1` 和完整的 40 位 commit SHA（`git rev-parse HEAD`），并说明「未发布 npm，请按 Git 来源收录」；
  维护者核对后会以 `source.type: git` 记录，用户从市场安装时走 Git。能发 npm 的话可以附上一句，但不是必需。

## 8. 收录后的可选完善

- 在 README 顶部加 dshopen 徽章（把 `dsh-connect-minimax` 放进路径里）：

  ```md
  [![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.polang.workers.dev%2Fbadge%2Fdsh-connect-minimax.json)](https://dshopen.org/zh/plugins/dsh-connect-minimax/)
  ```

- 补充 1–6 张真实截图到 `docs/`，并在 `locale/*.json` 的 `meta.detail` 指向单图详情文档（参考技能里的 plugin-details 规则）。
- 如果以后验证了 DSH 0.3.x，再把 `engines.dsh` 放宽并在 CHANGELOG 记录；当前只声明已验证的 0.2.2-rc.5 范围。
