/*
 * dsh-connect-minimax — browser half.
 *
 * Registers one Settings section ("MiniMax") with a QR/browser device sign-in
 * card. The card only talks to this plugin's Host routes:
 *
 *   GET  /plugins/dsh-connect-minimax/status
 *   POST /plugins/dsh-connect-minimax/login/start
 *   POST /plugins/dsh-connect-minimax/login/poll      { loginId }
 *   POST /plugins/dsh-connect-minimax/login/cancel    { loginId }
 */
window.__ModuleLoader__.load({
  id: 'dsh-connect-minimax',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState } = React

    const NS = 'settings.minimax'
    const SECTION_ID = 'dsh-connect-minimax'
    const API = {
      status: 'plugins/dsh-connect-minimax/status',
      start: 'plugins/dsh-connect-minimax/login/start',
      poll: 'plugins/dsh-connect-minimax/login/poll',
      cancel: 'plugins/dsh-connect-minimax/login/cancel',
      checkinStatus: 'plugins/dsh-connect-minimax/checkin/status',
      checkinClaim: 'plugins/dsh-connect-minimax/checkin/claim',
      overview: 'plugins/dsh-connect-minimax/overview',
      pool: 'plugins/dsh-connect-minimax/pool',
      poolCheckin: 'plugins/dsh-connect-minimax/pool/checkin',
      poolTest: 'plugins/dsh-connect-minimax/pool/test',
      poolRestore: 'plugins/dsh-connect-minimax/pool/restore',
      accountRemove: 'plugins/dsh-connect-minimax/account/remove',
      autoCheckin: 'plugins/dsh-connect-minimax/auto-checkin',
      autoCheckinRun: 'plugins/dsh-connect-minimax/auto-checkin/run',
    }

    const zh = {
      'nav.title': 'MiniMax',
      'section.heading': 'MiniMax 账号',
      'section.description': '使用 MiniMax Code 的账号在 DSH 中选择 MiniMax 模型。凭据只保存在本机；这里登录得到的账号会存进插件自己的凭据库。',
      'status.loading': '正在读取账号状态…',
      'status.none': '还没有可用的 MiniMax 账号。点下方按钮扫码登录，或先在本机 MiniMax Code 桌面端登录。',
      'status.accounts': '已发现 {count} 个 MiniMax 账号：',
      'status.accountLine': '账号 {label} · 到期 {time}',
      'status.expired': ' · 已过期，使用时会自动续期',
      'status.error': '读取账号状态失败：{message}',
      'status.refresh': '刷新状态',
      'login.start': '登录 MiniMax 账号（扫码 / 浏览器）',
      'login.starting': '正在创建登录…',
      'login.openHint': '用手机扫码打开授权页，或在浏览器里完成登录并确认授权。授权完成后这里会自动继续。',
      'login.manual': '也可以直接打开这个链接：',
      'login.code': '授权码：{code}',
      'login.waiting': '等待授权… 已等待 {seconds} 秒，约 {minutes} 分钟后失效',
      'login.reopen': '在浏览器中打开',
      'login.copy': '复制链接',
      'login.copied': '已复制',
      'login.cancel': '取消',
      'login.done': '登录成功，账号已保存。现在可以在模型选择器里选择 MiniMax 模型。',
      'login.close': '完成',
      'login.failed': '登录失败：{message}',
      'login.expired': '授权已过期，请重新发起登录。',
      'login.qrAlt': 'MiniMax 登录二维码',
      'login.retry': '重试',
      'login.qrHint': '扫码后可继续用手机浏览器登录并授权',
      'checkin.title': '每日签到',
      'checkin.subtitle': '连续签到得更多积分',
      'checkin.loading': '正在读取签到状态…',
      'checkin.info': '签到积分 30 天有效，仅限 MiniMax Code 使用（以服务端为准）。',
      'checkin.refresh': '刷新签到',
      'checkin.day': '第 {day} 天',
      'checkin.bonus': '额外 +{points}',
      'checkin.today': '今天',
      'checkin.streak': '本轮已连续签到 {count} 天',
      'checkin.claim': '签到得 {points} 积分',
      'checkin.claiming': '签到中…',
      'checkin.claimedToday': '今日已签到',
      'checkin.unavailable': '暂不可签到',
      'checkin.success': '签到成功 +{points} 积分',
      'checkin.already': '今日已签到',
      'checkin.error': '签到暂时不可用：{message}',
      'checkin.unconfirmed': '签到未入账：服务器仍显示今天可签到，请稍后再试。',
      'auto.title': '自动签到',
      'auto.subtitle': '后台定时检查，只有在服务器报告可签时才领取',
      'auto.enable': '启用自动签到（每 30 分钟检查一次）',
      'auto.enabled': '已启用',
      'auto.disabled': '未启用',
      'auto.last': '上次检查：{time} · 领取 {claimed} · 失败 {failed}',
      'auto.never': '还没有运行过',
      'auto.run': '立即检查',
      'auto.running': '检查中…',
      'auto.done': '本次完成：领取 {claimed} · 失败 {failed}',
      'auto.error': '自动签到操作失败：{message}',
      'overview.title': '积分与额度',
      'overview.subtitle': '账号当前的积分余额与套餐状态',
      'overview.loading': '正在读取积分与额度…',
      'overview.refresh': '刷新额度',
      'overview.total': '可用积分',
      'overview.free': '签到积分 {amount}',
      'overview.purchased': '购买积分 {amount}',
      'overview.nextExpire': '最近到期 {time}',
      'overview.plan': '当前套餐：{plan}',
      'overview.planNone': '免费版（按量使用积分）',
      'overview.planUnknown': '未知',
      'overview.planExpire': '套餐到期 {time}',
      'overview.grants': '积分明细',
      'overview.grantKind': '签到',
      'overview.grantPurchased': '购买',
      'overview.grantLine': '剩余 {remaining} / 共 {granted} · {kind} · {expire} 到期',
      'overview.grantExpired': '已过期',
      'overview.upgradeHint': '需升级套餐后可用：{models}',
      'overview.error': '读取积分与额度失败：{message}',
      'overview.partial': '部分数据读取失败：{message}',
      'pool.title': '账号池',
      'pool.subtitle': '勾选参与账号池的账号；开启后按顺序自动选号，失败时换下一个账号重试。',
      'pool.loading': '正在读取账号池…',
      'pool.enable': '启用账号池（自动选号与换号）',
      'pool.enabled': '已启用',
      'pool.disabled': '未启用（只用下方选定的账号）',
      'pool.members': '池成员',
      'pool.noMembers': '还没有账号。先在 MiniMax Code 桌面端登录，或在下方扫码登录。',
      'pool.sourceDesktop': '桌面端',
      'pool.sourceLogin': '扫码登录',
      'pool.accountLine': '账号 {label} · {source} · 到期 {time}',
      'pool.expired': '已过期',
      'pool.member': '池成员',
      'pool.state.ok': '可用',
      'pool.state.cooling': '限流中，至 {time}',
      'pool.state.exhausted': '积分不足',
      'pool.state.invalid': '凭据失效',
      'pool.state.error': '暂时不可用，至 {time}',
      'pool.credits': '积分 {amount}',
      'pool.preferred': '当前账号',
      'pool.useThis': '使用此账号',
      'pool.order': '服务顺序：{order}',
      'pool.emptyOrder': '池为空或未启用，不会自动换号。',
      'pool.save': '保存账号池设置',
      'pool.saving': '保存中…',
      'pool.saved': '账号池设置已保存。',
      'pool.checkin': '签到勾选的账号',
      'pool.checkin.busy': '正在签到勾选的账号…',
      'pool.checkin.done': '签到完成：{claimed} 个领取成功，{already} 个今日已签，{failed} 个失败。',
      'pool.test': '测试勾选的账号',
      'pool.test.busy': '正在测试勾选的账号…',
      'pool.test.done': '测试完成：{ok} 个可用，{failed} 个失败。',
      'pool.testModel': '测试模型（留空用默认）',
      'pool.remove': '移除',
      'pool.restore': '重新检测账号（{count}）',
      'pool.restoreNone': '重新检测账号',
      'pool.removeConfirm': '从插件里移除账号 {label}？桌面端的登录不会受影响。',
      'pool.emptySelect': '请先勾选至少一个账号。',
      'pool.error': '账号池操作失败：{message}',
      'pool.needMember': '勾选账号后才能批量签到 / 测试。',
      'pool.currentUse': '当前使用：{label}',
      'pool.notMember': '未勾选',
      'pool.overviewSum': '账号池合计（{count} 个账号）',
      'pool.overviewHint': '账号池已启用：积分按池成员求和，每日签到由后台自动签到负责。',
    }

    const en = {
      'nav.title': 'MiniMax',
      'section.heading': 'MiniMax account',
      'section.description': 'Use a MiniMax Code account to select MiniMax models in DSH. Credentials stay on this machine; an account signed in here is stored in the plugin\'s own vault.',
      'status.loading': 'Loading account status…',
      'status.none': 'No MiniMax account yet. Scan to sign in below, or sign in with the MiniMax Code desktop app on this machine first.',
      'status.accounts': '{count} MiniMax account(s) found:',
      'status.accountLine': 'Account {label} · expires {time}',
      'status.expired': ' · expired, refreshed on use',
      'status.error': 'Could not read account status: {message}',
      'status.refresh': 'Refresh status',
      'login.start': 'Sign in to MiniMax (QR / browser)',
      'login.starting': 'Starting sign-in…',
      'login.openHint': 'Scan the QR code with your phone to open the authorization page, or sign in and approve in the browser. This card continues automatically once approved.',
      'login.manual': 'Or open this link:',
      'login.code': 'Authorization code: {code}',
      'login.waiting': 'Waiting for approval… {seconds}s elapsed, expires in about {minutes} min',
      'login.reopen': 'Open in browser',
      'login.copy': 'Copy link',
      'login.copied': 'Copied',
      'login.cancel': 'Cancel',
      'login.done': 'Signed in. The account is saved; pick a MiniMax model in the model selector.',
      'login.close': 'Done',
      'login.failed': 'Sign-in failed: {message}',
      'login.expired': 'The authorization expired. Start again.',
      'login.qrAlt': 'MiniMax sign-in QR code',
      'login.retry': 'Try again',
      'login.qrHint': 'After scanning, finish signing in and approve in the phone browser',
      'checkin.title': 'Daily check-in',
      'checkin.subtitle': 'Check in daily to earn more credits',
      'checkin.loading': 'Loading check-in status…',
      'checkin.info': 'Check-in credits stay valid for 30 days and apply to MiniMax Code only (as decided by the server).',
      'checkin.refresh': 'Refresh check-in',
      'checkin.day': 'Day {day}',
      'checkin.bonus': 'bonus +{points}',
      'checkin.today': 'Today',
      'checkin.streak': '{count}-day streak this round',
      'checkin.claim': 'Claim {points} credits',
      'checkin.claiming': 'Claiming…',
      'checkin.claimedToday': 'Checked in today',
      'checkin.unavailable': 'Not available now',
      'checkin.success': 'Checked in +{points} credits',
      'checkin.already': 'Already checked in today',
      'checkin.error': 'Check-in unavailable: {message}',
      'checkin.unconfirmed': 'Check-in not recorded: the server still reports today as claimable. Try again shortly.',
      'overview.title': 'Credits & plan',
      'overview.subtitle': 'Current credit balance and plan status of the account',
      'overview.loading': 'Loading credits and plan…',
      'overview.refresh': 'Refresh credits',
      'overview.total': 'Available credits',
      'overview.free': 'Check-in {amount}',
      'overview.purchased': 'Purchased {amount}',
      'overview.nextExpire': 'next expiry {time}',
      'overview.plan': 'Plan: {plan}',
      'overview.planNone': 'Free (pay-as-you-go credits)',
      'overview.planUnknown': 'Unknown',
      'overview.planExpire': 'Plan expires {time}',
      'overview.grants': 'Credit details',
      'overview.grantKind': 'Check-in',
      'overview.grantPurchased': 'Purchased',
      'overview.grantLine': '{remaining} left of {granted} · {kind} · expires {expire}',
      'overview.grantExpired': 'expired',
      'overview.upgradeHint': 'Requires a plan upgrade: {models}',
      'overview.error': 'Could not load credits and plan: {message}',
      'overview.partial': 'Some data could not be loaded: {message}',
      'pool.title': 'Account pool',
      'pool.subtitle': 'Check the accounts that may serve requests. With the pool enabled, requests go to the first usable account and fail over to the next one on failure.',
      'pool.loading': 'Loading account pool…',
      'pool.enable': 'Enable account pool (auto selection & failover)',
      'pool.enabled': 'Enabled',
      'pool.disabled': 'Disabled (uses the selected account only)',
      'pool.members': 'Members',
      'pool.noMembers': 'No accounts yet. Sign in with the MiniMax Code desktop app, or scan to sign in below.',
      'pool.sourceDesktop': 'desktop',
      'pool.sourceLogin': 'QR sign-in',
      'pool.accountLine': 'Account {label} · {source} · expires {time}',
      'pool.expired': 'expired',
      'pool.member': 'Member',
      'pool.state.ok': 'Available',
      'pool.state.cooling': 'Rate limited until {time}',
      'pool.state.exhausted': 'Out of credits',
      'pool.state.invalid': 'Grant rejected',
      'pool.state.error': 'Temporarily unavailable until {time}',
      'pool.credits': '{amount} credits',
      'pool.preferred': 'Current account',
      'pool.useThis': 'Use this account',
      'pool.order': 'Serving order: {order}',
      'pool.emptyOrder': 'The pool is empty or disabled; no automatic failover.',
      'pool.save': 'Save pool settings',
      'pool.saving': 'Saving…',
      'pool.saved': 'Account pool settings saved.',
      'pool.checkin': 'Check in checked accounts',
      'pool.checkin.busy': 'Checking in checked accounts…',
      'pool.checkin.done': 'Check-in done: {claimed} claimed, {already} already checked in, {failed} failed.',
      'pool.test': 'Test checked accounts',
      'pool.test.busy': 'Testing checked accounts…',
      'pool.test.done': 'Test done: {ok} usable, {failed} failed.',
      'pool.testModel': 'Test model (empty = default)',
      'pool.remove': 'Remove',
      'pool.restore': 'Re-detect accounts ({count})',
      'pool.restoreNone': 'Re-detect accounts',
      'pool.removeConfirm': 'Remove account {label} from the plugin? The desktop sign-in is untouched.',
      'pool.emptySelect': 'Check at least one account first.',
      'pool.error': 'Account pool action failed: {message}',
      'pool.needMember': 'Check accounts before batch check-in / test.',
      'pool.currentUse': 'Currently used: {label}',
      'pool.notMember': 'not checked',
      'pool.overviewSum': 'Pool total ({count} accounts)',
      'pool.overviewHint': 'The account pool is enabled: credits are summed across members, and daily check-in runs in the background instead of this card.',
      'auto.title': 'Auto check-in',
      'auto.subtitle': 'Checks in the background on a schedule, and claims only when the server reports a claimable day',
      'auto.enable': 'Enable auto check-in (checks every 30 minutes)',
      'auto.enabled': 'Enabled',
      'auto.disabled': 'Disabled',
      'auto.last': 'Last check: {time} · claimed {claimed} · failed {failed}',
      'auto.never': 'Has not run yet',
      'auto.run': 'Check now',
      'auto.running': 'Checking…',
      'auto.done': 'Run finished: claimed {claimed} · failed {failed}',
      'auto.error': 'Auto check-in action failed: {message}',
    }

    function resolveUrl(logical) {
      try {
        const url = new URL(logical.replace(/^\/+/u, ''), document.baseURI)
        return `${url.pathname}${url.search}`
      } catch {
        return `/${logical.replace(/^\/+/u, '')}`
      }
    }

    async function requestJson(method, logical, body) {
      const response = await fetch(resolveUrl(logical), {
        method,
        headers: {
          accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        credentials: 'same-origin',
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      })
      let data
      try {
        data = await response.json()
      } catch {
        data = undefined
      }
      return { ok: response.ok, status: response.status, data }
    }

    function messageOf(error) {
      return error instanceof Error && error.message !== '' ? error.message : String(error)
    }

    const styles = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        maxWidth: '600px',
        fontSize: '13px',
        lineHeight: 1.55,
        color: 'inherit',
      },
      heading: { margin: 0, fontSize: '16px', fontWeight: 600 },
      hint: { margin: 0, opacity: 0.78 },
      status: { margin: 0 },
      list: { margin: 0, padding: '0 0 0 18px', display: 'flex', flexDirection: 'column', gap: '2px' },
      row: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' },
      button: {
        appearance: 'none',
        border: '1px solid currentColor',
        background: 'transparent',
        color: 'inherit',
        borderRadius: '6px',
        padding: '6px 12px',
        fontSize: '13px',
        lineHeight: 1.4,
        cursor: 'pointer',
      },
      primary: {
        appearance: 'none',
        border: '1px solid #e0348b',
        background: '#e0348b',
        color: '#ffffff',
        borderRadius: '6px',
        padding: '6px 14px',
        fontSize: '13px',
        lineHeight: 1.4,
        cursor: 'pointer',
        fontWeight: 600,
      },
      panel: {
        display: 'flex',
        flexWrap: 'wrap',
        gap: '16px',
        alignItems: 'flex-start',
        border: '1px solid rgba(128, 128, 128, 0.35)',
        borderRadius: '10px',
        padding: '14px',
      },
      qrBox: {
        flex: '0 0 auto',
        background: '#ffffff',
        borderRadius: '8px',
        padding: '8px',
        lineHeight: 0,
      },
      qr: { display: 'block', width: '196px', height: '196px' },
      qrHint: { margin: 0, maxWidth: '196px', fontSize: '12px', opacity: 0.7, lineHeight: 1.4, marginTop: '6px' },
      panelBody: { flex: '1 1 240px', minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '8px' },
      code: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '18px',
        letterSpacing: '2px',
        fontWeight: 600,
      },
      link: { wordBreak: 'break-all', color: 'inherit', textDecoration: 'underline' },
      error: { color: '#d64545', margin: 0 },
      success: { color: '#2e9e5b', margin: 0 },
      icon: { display: 'block' },
      checkin: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        border: '1px solid rgba(128, 128, 128, 0.35)',
        borderRadius: '10px',
        padding: '14px',
      },
      checkinHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' },
      checkinTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
      days: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
      day: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '2px',
        minWidth: '62px',
        padding: '6px 8px',
        borderRadius: '8px',
        border: '1px solid rgba(128, 128, 128, 0.35)',
        fontSize: '12px',
        lineHeight: 1.35,
      },
      dayToday: { borderColor: '#e0348b', boxShadow: 'inset 0 0 0 1px #e0348b' },
      dayClaimed: { background: 'rgba(46, 158, 91, 0.14)' },
      dayNo: { opacity: 0.72 },
      dayPoints: { fontWeight: 600 },
      dayState: { minHeight: '1.2em', fontSize: '11px', opacity: 0.85 },
      overview: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        border: '1px solid rgba(128, 128, 128, 0.35)',
        borderRadius: '10px',
        padding: '14px',
      },
      overviewHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' },
      overviewTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
      balanceRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '10px' },
      balanceLabel: { margin: 0, fontSize: '12px', opacity: 0.72 },
      balance: { margin: 0, fontSize: '24px', fontWeight: 600, lineHeight: 1.2 },
      balanceMeta: { margin: 0, fontSize: '12px', opacity: 0.78 },
      grants: { margin: 0, padding: '0 0 0 18px', display: 'flex', flexDirection: 'column', gap: '2px', fontSize: '12px' },
      grantExpired: { opacity: 0.55, textDecoration: 'line-through' },
      pool: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        border: '1px solid rgba(128, 128, 128, 0.35)',
        borderRadius: '10px',
        padding: '14px',
      },
      poolHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' },
      poolTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
      poolList: { margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '6px' },
      poolRow: {
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px',
        border: '1px solid rgba(128, 128, 128, 0.28)',
        borderRadius: '8px',
        padding: '8px 10px',
        fontSize: '12px',
      },
      poolRowMain: { display: 'flex', alignItems: 'center', gap: '8px', flex: '1 1 240px', minWidth: '200px' },
      poolRowMeta: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      poolRowName: { fontWeight: 600, fontSize: '13px' },
      poolRowLine: { opacity: 0.78, wordBreak: 'break-word' },
      poolRowActions: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' },
      poolCheckbox: { margin: 0, width: '16px', height: '16px', accentColor: '#e0348b' },
      poolBadge: {
        display: 'inline-block',
        padding: '1px 6px',
        borderRadius: '999px',
        border: '1px solid currentColor',
        fontSize: '11px',
        lineHeight: 1.4,
      },
      poolOrder: { margin: 0, fontSize: '12px', opacity: 0.8 },
      poolNotice: { margin: 0, fontSize: '12px' },
      auto: {
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        border: '1px solid rgba(128, 128, 128, 0.35)',
        borderRadius: '10px',
        padding: '14px',
      },
      autoHead: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' },
      autoTitle: { margin: 0, fontSize: '14px', fontWeight: 600 },
    }

    function MiniMaxIcon(props) {
      const size = typeof props?.size === 'number' ? props.size : 16
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2.2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        style: { ...styles.icon, opacity: props?.active === false ? 0.75 : 1 },
        'aria-hidden': true,
      },
        h('path', { d: 'M3 20V5.5l4.6 4.8L12 4l4.4 6.3L21 5.5V20' }),
      )
    }

    function AccountSummary({ t, summary, onRefresh }) {
      if (summary === undefined) {
        return h('p', { style: styles.hint }, t('status.loading'))
      }
      if (summary.error !== undefined && summary.accounts.length === 0) {
        return h('div', { style: styles.row },
          h('p', { style: styles.error }, t('status.error', { message: summary.error })),
          h('button', { type: 'button', style: styles.button, onClick: onRefresh }, t('status.refresh')),
        )
      }
      if (summary.accounts.length === 0) {
        return h('p', { style: styles.hint }, t('status.none'))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
        h('p', { style: styles.status }, t('status.accounts', { count: summary.accounts.length })),
        h('ul', { style: styles.list },
          summary.accounts.map((account) => h('li', { key: account.label },
            t('status.accountLine', {
              label: account.label,
              time: new Date(account.expiresAtMs).toLocaleString(),
            }),
            account.expired ? t('status.expired') : '',
          )),
        ),
      )
    }

    function formatCredits(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const rounded = Math.round(value * 100) / 100
      return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/u, '').replace(/\.$/u, '')
    }

    function formatExpiry(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
      return new Date(ms).toLocaleDateString()
    }

    function OverviewPanel({ t, hasAccounts, reloadKey, refreshKey }) {
      const [state, setState] = useState({ data: undefined, busy: false, error: null })
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const load = useCallback(async () => {
        if (!hasAccounts) {
          setState({ data: undefined, busy: false, error: null })
          return
        }
        setState(previous => ({ ...previous, busy: true, error: null }))
        try {
          const response = await requestJson('GET', API.overview)
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: false, error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState({ data: response.data, busy: false, error: null })
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: false, error: messageOf(error) }))
        }
      }, [hasAccounts])

      useEffect(() => {
        if (hasAccounts) void load()
        else setState({ data: undefined, busy: false, error: null })
      }, [hasAccounts, reloadKey, refreshKey, load])

      if (!hasAccounts) return null

      const data = state.data
      const credits = data?.credits
      const membership = data?.membership
      const errors = data?.errors ?? {}
      const pool = data?.pool
      const errorText = Object.values(errors).filter(value => typeof value === 'string').join('；')
      const upgradeModels = membership === undefined
        ? []
        : Object.entries(membership.modelAccess ?? {})
          .filter(([, access]) => access === 'upgrade')
          .map(([id]) => id)
      const planName = membership === undefined
        ? ''
        : membership.planName !== ''
          ? membership.planName
          : membership.subscriptionType === 'none' || membership.subscriptionType === 'unknown'
            ? t('overview.planNone')
            : membership.subscriptionType
      const pooled = pool !== undefined && Array.isArray(pool.accounts)

      return h('section', { style: styles.overview, 'aria-label': t('overview.title') },
        h('div', { style: styles.overviewHead },
          h('div', null,
            h('h3', { style: styles.overviewTitle }, t('overview.title')),
            h('p', { style: styles.hint }, t('overview.subtitle')),
          ),
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: state.busy,
            onClick: () => void load(),
          }, t('overview.refresh')),
        ),
        data === undefined
          ? (state.error === null
            ? h('p', { style: styles.hint }, t('overview.loading'))
            : h('p', { style: styles.error }, t('overview.error', { message: state.error })))
          : h(React.Fragment, null,
            pooled
              ? h('p', { style: styles.hint }, t('pool.overviewHint'))
              : null,
            credits !== undefined
              ? h(React.Fragment, null,
                h('div', { style: styles.balanceRow },
                  h('div', null,
                    h('p', { style: styles.balanceLabel }, pooled
                      ? t('pool.overviewSum', { count: pool.accounts.length })
                      : t('overview.total')),
                    h('p', { style: styles.balance }, formatCredits(credits.totalRemaining)),
                  ),
                  h('div', null,
                    h('p', { style: styles.balanceMeta },
                      t('overview.free', { amount: formatCredits(credits.freeRemaining) }),
                      ' · ',
                      t('overview.purchased', { amount: formatCredits(credits.purchasedRemaining) }),
                    ),
                    credits.nextExpireAtMs === undefined
                      ? null
                      : h('p', { style: styles.balanceMeta },
                        t('overview.nextExpire', { time: formatExpiry(credits.nextExpireAtMs) })),
                  ),
                ),
                pooled && pool.accounts.length > 0
                  ? h('ul', { style: styles.grants },
                    pool.accounts.map(account => h('li', { key: account.accountId },
                      `${account.accountLabel} · ${formatCredits(account.totalRemaining)}`,
                      account.nextExpireAtMs === undefined
                        ? ''
                        : ` · ${t('overview.nextExpire', { time: formatExpiry(account.nextExpireAtMs) })}`,
                    )),
                  )
                  : null,
                credits.items.length > 0
                  ? h('ul', { style: styles.grants },
                    credits.items.map((item) => {
                      const line = t('overview.grantLine', {
                        remaining: formatCredits(item.remaining),
                        granted: formatCredits(item.granted),
                        kind: item.kind === 'purchased' ? t('overview.grantPurchased') : t('overview.grantKind'),
                        expire: item.expired ? t('overview.grantExpired') : formatExpiry(item.expireAtMs),
                      })
                      return h('li', {
                        key: `${item.accountLabel ?? ''}-${item.creditType}-${item.grantedAtMs}-${item.expireAtMs}`,
                        style: item.expired ? styles.grantExpired : undefined,
                      }, item.accountLabel === undefined ? line : `${item.accountLabel} · ${line}`)
                    }),
                  )
                  : null,
              )
              : null,
            membership !== undefined
              ? h('p', { style: styles.hint },
                t('overview.plan', { plan: planName }),
                membership.expiresAtMs === undefined
                  ? ''
                  : ` · ${t('overview.planExpire', { time: formatExpiry(membership.expiresAtMs) })}`,
              )
              : null,
            upgradeModels.length > 0
              ? h('p', { style: styles.hint }, t('overview.upgradeHint', { models: upgradeModels.join('、') }))
              : null,
            errorText !== ''
              ? h('p', { style: styles.error }, t('overview.partial', { message: errorText }))
              : null,
            state.error !== null
              ? h('p', { style: styles.error }, t('overview.error', { message: state.error }))
              : null,
          ),
      )
    }

    function AutoCheckinPanel({ t, hasAccounts, reloadKey, onClaimed }) {
      const [state, setState] = useState({ enabled: false, last: null, busy: '', error: null, notice: null })
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const load = useCallback(async (silent) => {
        if (!hasAccounts) return
        if (!silent) setState(previous => ({ ...previous, error: null }))
        try {
          const response = await requestJson('GET', API.autoCheckin)
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState(previous => ({
            ...previous,
            enabled: response.data.enabled === true,
            last: response.data.last ?? null,
            error: null,
          }))
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, error: messageOf(error) }))
        }
      }, [hasAccounts])

      useEffect(() => {
        if (hasAccounts) void load(false)
      }, [hasAccounts, reloadKey, load])

      // Keep the last-run line current while the card stays open.
      useEffect(() => {
        if (!hasAccounts) return undefined
        const timer = setInterval(() => { void load(true) }, 60_000)
        return () => clearInterval(timer)
      }, [hasAccounts, load])

      const toggle = async (enabled) => {
        setState(previous => ({ ...previous, busy: 'toggle', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.autoCheckin, { enabled })
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState(previous => ({
            ...previous,
            enabled: response.data.enabled === true,
            last: response.data.last ?? previous.last,
            busy: '',
            error: null,
          }))
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      const runNow = async () => {
        setState(previous => ({ ...previous, busy: 'run', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.autoCheckinRun, {})
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          const summary = response.data.summary
          setState(previous => ({
            ...previous,
            enabled: response.data.enabled === true,
            last: response.data.last ?? previous.last,
            busy: '',
            error: null,
            notice: { claimed: summary?.claimed ?? 0, failed: summary?.failed ?? 0 },
          }))
          if ((summary?.claimed ?? 0) > 0) onClaimed?.()
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      if (!hasAccounts) return null
      const busy = state.busy !== ''
      const last = state.last

      return h('section', { style: styles.auto, 'aria-label': t('auto.title') },
        h('div', { style: styles.autoHead },
          h('div', null,
            h('h3', { style: styles.autoTitle }, t('auto.title')),
            h('p', { style: styles.hint }, t('auto.subtitle')),
          ),
        ),
        h('label', { style: { ...styles.row, cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: state.enabled === true,
            disabled: busy,
            onChange: event => void toggle(event.target.checked),
            style: styles.poolCheckbox,
          }),
          h('span', null, t('auto.enable')),
          h('span', { style: styles.hint }, state.enabled ? t('auto.enabled') : t('auto.disabled')),
        ),
        h('div', { style: styles.row },
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: busy,
            onClick: () => void runNow(),
          }, state.busy === 'run' ? t('auto.running') : t('auto.run')),
          h('span', { style: styles.hint }, last === null
            ? t('auto.never')
            : t('auto.last', {
              time: new Date(last.atMs).toLocaleString(),
              claimed: last.claimed ?? 0,
              failed: last.failed ?? 0,
            })),
        ),
        state.notice !== null
          ? h('p', { style: state.notice.failed > 0 ? styles.hint : styles.success },
            t('auto.done', { claimed: state.notice.claimed, failed: state.notice.failed }))
          : null,
        state.error !== null
          ? h('p', { style: styles.error }, t('auto.error', { message: state.error }))
          : null,
      )
    }

    function CheckinPanel({ t, hasAccounts, reloadKey, onClaimed }) {
      const [state, setState] = useState({ panel: undefined, busy: '', error: null, notice: null })
      const mounted = useRef(true)
      const stateRef = useRef(state)
      stateRef.current = state
      // Local day the cached panel was read on. A panel read before midnight
      // still says "upcoming" for today, so the claim button stays disabled
      // even though the server would now accept the claim.
      const loadedDay = useRef(undefined)

      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const load = useCallback(async (silent) => {
        if (!hasAccounts) {
          setState({ panel: undefined, busy: '', error: null, notice: null })
          return
        }
        setState(previous => ({ ...previous, busy: silent ? previous.busy : 'loading', error: null }))
        try {
          const response = await requestJson('GET', API.checkinStatus)
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          loadedDay.current = new Date().toDateString()
          setState(previous => ({ ...previous, panel: response.data, busy: '', error: null }))
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }, [hasAccounts])

      useEffect(() => {
        if (hasAccounts) void load(false)
        else setState({ panel: undefined, busy: '', error: null, notice: null })
      }, [hasAccounts, reloadKey, load])

      // Keep the panel from going stale while the card stays open: re-read it
      // when the local day rolls over (the claim button then enables itself),
      // on tab focus after a long idle, and every few minutes regardless.
      // A refresh is skipped while a claim is in flight so it cannot overwrite
      // the claim's own answer.
      useEffect(() => {
        if (!hasAccounts) return undefined
        const dayChanged = () => loadedDay.current !== undefined && loadedDay.current !== new Date().toDateString()
        const check = () => {
          if (stateRef.current.busy !== '') return
          if (dayChanged()) void load(true)
        }
        const timer = setInterval(check, 60_000)
        const periodic = setInterval(() => {
          if (stateRef.current.busy !== '') return
          void load(true)
        }, 5 * 60_000)
        const onVisible = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') check()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          clearInterval(periodic)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        }
      }, [hasAccounts, load])

      const claim = async () => {
        setState(previous => ({ ...previous, busy: 'claiming', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.checkinClaim, {})
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          const result = response.data
          // The server can answer "claimed" while recording nothing: the
          // re-read status still shows today as claimable. Show that as an
          // error instead of a success so the button state matches reality.
          if (result.result === 'unconfirmed') {
            setState(previous => ({
              ...previous,
              panel: result,
              busy: '',
              error: t('checkin.unconfirmed'),
              notice: null,
            }))
            return
          }
          setState(previous => ({
            ...previous,
            panel: result,
            busy: '',
            error: null,
            notice: { kind: result.claimed ? 'success' : 'already', points: result.points },
          }))
          // A claimed reward changes the credit balance shown above.
          if (result.claimed) onClaimed?.()
          // Re-read the panel once more shortly after: the server can answer
          // "claimed" before its own status reflects it, and the button must
          // follow whatever the server really holds.
          if (result.claimed) {
            setTimeout(() => {
              if (mounted.current) void load(true)
            }, 1500)
          }
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      if (!hasAccounts) return null

      const panel = state.panel
      const claimableDay = panel?.days?.find(day => day.status === 2)
      const busy = state.busy === 'claiming'

      return h('section', { style: styles.checkin, 'aria-label': t('checkin.title') },
        h('div', { style: styles.checkinHead },
          h('div', null,
            h('h3', { style: styles.checkinTitle }, t('checkin.title')),
            h('p', { style: styles.hint }, t('checkin.subtitle')),
          ),
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: state.busy !== '',
            onClick: () => void load(true),
          }, t('checkin.refresh')),
        ),
        panel === undefined
          ? (state.error === null
            ? h('p', { style: styles.hint }, t('checkin.loading'))
            : h('p', { style: styles.error }, t('checkin.error', { message: state.error })))
          : h(React.Fragment, null,
            h('div', { style: styles.days },
              panel.days.map(day => h('div', {
                key: day.day_no,
                style: {
                  ...styles.day,
                  ...(day.is_today ? styles.dayToday : {}),
                  ...(day.status === 3 ? styles.dayClaimed : {}),
                },
              },
                h('span', { style: styles.dayNo }, t('checkin.day', { day: day.day_no })),
                h('span', { style: styles.dayPoints }, `+${day.points}`),
                day.bonus_points > 0
                  ? h('span', { style: styles.dayNo }, t('checkin.bonus', { points: day.bonus_points }))
                  : null,
                h('span', { style: styles.dayState },
                  day.status === 3 ? '✓' : day.is_today ? t('checkin.today') : ''),
              )),
            ),
            h('div', { style: styles.row },
              h('button', {
                type: 'button',
                style: panel.claimable && !busy ? styles.primary : styles.button,
                disabled: !panel.claimable || state.busy !== '',
                onClick: () => void claim(),
              }, busy
                ? t('checkin.claiming')
                : panel.claimable
                  ? t('checkin.claim', { points: claimableDay?.points ?? 0 })
                  : panel.claimedToday ? t('checkin.claimedToday') : t('checkin.unavailable')),
              h('span', { style: styles.hint }, t('checkin.streak', { count: panel.streak ?? 0 })),
            ),
            state.notice !== null
              ? h('p', { style: styles.success }, state.notice.kind === 'success'
                ? t('checkin.success', { points: state.notice.points })
                : t('checkin.already'))
              : null,
            state.error !== null
              ? h('p', { style: styles.error }, t('checkin.error', { message: state.error }))
              : null,
            h('p', { style: styles.hint }, t('checkin.info')),
          ),
      )
    }

    function PoolPanel({ t, hasAccounts, reloadKey, onChanged }) {
      const [state, setState] = useState({
        view: undefined,
        draft: undefined,
        busy: '',
        error: null,
        notice: null,
        rows: undefined,
      })
      const [testModel, setTestModel] = useState('')
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => { mounted.current = false }
      }, [])

      const applyView = (view) => {
        setState(previous => ({
          ...previous,
          view,
          draft: previous.draft === undefined
            ? { enabled: view.pool.enabled, memberIds: [...view.pool.memberIds], preferredAccountId: view.pool.preferredAccountId }
            : previous.draft,
        }))
      }

      const load = useCallback(async () => {
        if (!hasAccounts) {
          setState(previous => ({ ...previous, view: undefined, draft: undefined, error: null }))
          return
        }
        setState(previous => ({ ...previous, busy: previous.busy || 'loading', error: null }))
        try {
          const response = await requestJson('GET', API.pool)
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState((previous) => {
            const view = response.data
            const draft = previous.draft === undefined
              ? { enabled: view.pool.enabled, memberIds: [...view.pool.memberIds], preferredAccountId: view.pool.preferredAccountId }
              : previous.draft
            return { ...previous, view, draft, busy: '', error: null }
          })
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }, [hasAccounts])

      useEffect(() => {
        if (hasAccounts) void load()
        else setState({ view: undefined, draft: undefined, busy: '', error: null, notice: null, rows: undefined })
      }, [hasAccounts, reloadKey, load])

      const setDraft = (patch) => {
        setState(previous => ({ ...previous, draft: { ...previous.draft, ...patch }, notice: null }))
      }
      const toggleMember = (id, checked) => {
        setState((previous) => {
          const current = new Set(previous.draft?.memberIds ?? [])
          if (checked) current.add(id)
          else current.delete(id)
          return { ...previous, draft: { ...previous.draft, memberIds: [...current] }, notice: null }
        })
      }

      const save = async () => {
        if (state.draft === undefined) return
        setState(previous => ({ ...previous, busy: 'saving', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.pool, state.draft)
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState(previous => ({
            ...previous,
            view: response.data,
            draft: { enabled: response.data.pool.enabled, memberIds: [...response.data.pool.memberIds], preferredAccountId: response.data.pool.preferredAccountId },
            busy: '',
            error: null,
            notice: { kind: 'saved' },
          }))
          onChanged?.()
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      const useAccount = async (id) => {
        setState(previous => ({ ...previous, busy: 'saving', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.pool, { preferredAccountId: id })
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState(previous => ({
            ...previous,
            view: response.data,
            draft: previous.draft === undefined ? undefined : { ...previous.draft, preferredAccountId: response.data.pool.preferredAccountId },
            busy: '',
            error: null,
          }))
          onChanged?.()
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      const batch = async (kind) => {
        const ids = state.draft?.memberIds ?? []
        if (ids.length === 0) {
          setState(previous => ({ ...previous, error: null, notice: { kind: 'empty' } }))
          return
        }
        setState(previous => ({ ...previous, busy: kind, error: null, notice: null, rows: undefined }))
        try {
          const response = kind === 'checkin'
            ? await requestJson('POST', API.poolCheckin, { accountIds: ids })
            : await requestJson('POST', API.poolTest, { accountIds: ids, ...(testModel.trim() === '' ? {} : { model: testModel.trim() }) })
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          const rows = Array.isArray(response.data.rows) ? response.data.rows : []
          const claimed = rows.filter(row => row.status === 'claimed').length
          const already = rows.filter(row => row.status === 'already' || row.status === 'unavailable').length
          const ok = rows.filter(row => row.ok === true).length
          const failed = rows.filter(row => row.status === 'failed' || row.status === 'unconfirmed' || row.ok === false).length
          setState(previous => ({
            ...previous,
            busy: '',
            error: null,
            rows,
            notice: kind === 'checkin'
              ? { kind: 'checkin', claimed, already, failed }
              : { kind: 'test', ok, failed },
          }))
          if (kind === 'checkin' && claimed > 0) onChanged?.()
          // Refresh observations (states, credits) after a batch.
          void load()
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      const remove = async (id, label) => {
        if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(t('pool.removeConfirm', { label }))) return
        setState(previous => ({ ...previous, busy: 'removing', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.accountRemove, { accountId: id })
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          const view = response.data.view
          setState(previous => ({
            ...previous,
            view,
            draft: previous.draft === undefined ? undefined : {
              ...previous.draft,
              memberIds: previous.draft.memberIds.filter(member => member !== id),
              preferredAccountId: previous.draft.preferredAccountId === id ? null : previous.draft.preferredAccountId,
            },
            busy: '',
            error: null,
          }))
          onChanged?.()
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      const restore = async () => {
        setState(previous => ({ ...previous, busy: 'restoring', error: null, notice: null }))
        try {
          const response = await requestJson('POST', API.poolRestore, {})
          if (!mounted.current) return
          if (!response.ok || response.data === undefined) {
            setState(previous => ({ ...previous, busy: '', error: response.data?.error ?? `HTTP ${response.status}` }))
            return
          }
          setState(previous => ({ ...previous, view: response.data, busy: '', error: null }))
          onChanged?.()
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }

      if (!hasAccounts) return null

      const view = state.view
      const draft = state.draft
      if (view === undefined || draft === undefined) {
        return h('section', { style: styles.pool, 'aria-label': t('pool.title') },
          h('div', { style: styles.poolHead },
            h('div', null,
              h('h3', { style: styles.poolTitle }, t('pool.title')),
              h('p', { style: styles.hint }, t('pool.subtitle')),
            ),
          ),
          state.error === null
            ? h('p', { style: styles.hint }, t('pool.loading'))
            : h('p', { style: styles.error }, t('pool.error', { message: state.error })),
        )
      }

      const busy = state.busy !== ''
      const order = view.pool.order ?? []
      const labels = new Map(view.accounts.map(account => [account.id, account.label]))
      const rowById = new Map((state.rows ?? []).map(row => [row.accountId, row]))
      const selectedCount = draft.memberIds.length

      const stateText = (account) => {
        if (account.state === undefined) return ''
        if (account.state === 'ok') return ''
        if (account.state === 'cooling' || account.state === 'error') {
          const until = account.untilMs > 0 ? new Date(account.untilMs).toLocaleTimeString() : ''
          return until === '' ? t('pool.state.error', { time: '—' }) : t(`pool.state.${account.state}`, { time: until })
        }
        return t(`pool.state.${account.state}`)
      }

      return h('section', { style: styles.pool, 'aria-label': t('pool.title') },
        h('div', { style: styles.poolHead },
          h('div', null,
            h('h3', { style: styles.poolTitle }, t('pool.title')),
            h('p', { style: styles.hint }, t('pool.subtitle')),
          ),
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: busy,
            onClick: () => void load(),
          }, t('status.refresh')),
        ),
        view.accounts.length === 0
          ? h('p', { style: styles.hint }, t('pool.noMembers'))
          : h(React.Fragment, null,
            h('label', { style: { ...styles.row, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: draft.enabled === true,
                onChange: event => setDraft({ enabled: event.target.checked }),
                style: styles.poolCheckbox,
              }),
              h('span', null, t('pool.enable')),
              h('span', { style: styles.hint }, draft.enabled ? t('pool.enabled') : t('pool.disabled')),
            ),
            h('ul', { style: styles.poolList },
              view.accounts.map((account) => {
                const checked = draft.memberIds.includes(account.id)
                const row = rowById.get(account.id)
                const badge = stateText(account)
                return h('li', { key: account.id, style: styles.poolRow },
                  h('label', { style: styles.poolRowMain },
                    h('input', {
                      type: 'checkbox',
                      checked,
                      onChange: event => toggleMember(account.id, event.target.checked),
                      style: styles.poolCheckbox,
                      'aria-label': `${t('pool.member')} ${account.label}`,
                    }),
                    h('span', { style: styles.poolRowMeta },
                      h('span', { style: styles.poolRowName }, account.label),
                      h('span', { style: styles.poolRowLine },
                        t('pool.accountLine', {
                          label: account.label,
                          source: account.source === 'login' ? t('pool.sourceLogin') : t('pool.sourceDesktop'),
                          time: new Date(account.expiresAtMs).toLocaleString(),
                        }),
                        account.expired ? ` · ${t('pool.expired')}` : '',
                      ),
                      h('span', { style: styles.poolRowLine },
                        account.credits === undefined ? '' : t('pool.credits', { amount: formatCredits(account.credits.totalRemaining) }),
                        account.credits === undefined || badge === '' ? '' : ' · ',
                        badge,
                        draft.preferredAccountId === account.id ? ` · ${t('pool.preferred')}` : '',
                      ),
                    ),
                  ),
                  h('span', { style: styles.poolRowActions },
                    row === undefined
                      ? null
                      : h('span', {
                        style: row.status === 'failed' || row.status === 'unconfirmed' || row.ok === false
                          ? { ...styles.poolBadge, color: '#d64545' }
                          : { ...styles.poolBadge, color: '#2e9e5b' },
                      }, row.status === 'claimed'
                        ? t('checkin.success', { points: row.points ?? 0 })
                        : row.status === 'already'
                          ? t('checkin.already')
                          : row.status === 'unavailable'
                            ? t('checkin.unavailable')
                            : row.status === 'unconfirmed'
                              ? t('checkin.unconfirmed')
                              : row.ok === true
                                ? `${t('pool.state.ok')} · ${row.latencyMs}ms`
                                : row.error ?? ''),
                    h('button', {
                      type: 'button',
                      style: styles.button,
                      disabled: busy || draft.preferredAccountId === account.id,
                      onClick: () => void useAccount(account.id),
                    }, t('pool.useThis')),
                    h('button', {
                      type: 'button',
                      style: styles.button,
                      disabled: busy,
                      onClick: () => void remove(account.id, account.label),
                    }, t('pool.remove')),
                  ),
                )
              }),
            ),
            order.length > 0
              ? h('p', { style: styles.poolOrder }, t('pool.order', { order: order.map(id => labels.get(id) ?? id).join(' → ') }))
              : h('p', { style: styles.poolOrder }, t('pool.emptyOrder')),
            h('div', { style: styles.row },
              h('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' } },
                h('span', { style: styles.hint }, t('pool.testModel')),
                h('input', {
                  type: 'text',
                  value: testModel,
                  onChange: event => setTestModel(event.target.value),
                  placeholder: 'MiniMax-M3.1-Flash',
                  style: {
                    border: '1px solid rgba(128, 128, 128, 0.45)',
                    borderRadius: '6px',
                    background: 'transparent',
                    color: 'inherit',
                    padding: '4px 8px',
                    fontSize: '12px',
                    width: '170px',
                  },
                }),
              ),
            ),
            h('div', { style: styles.row },
              h('button', {
                type: 'button',
                style: styles.primary,
                disabled: busy,
                onClick: () => void save(),
              }, state.busy === 'saving' ? t('pool.saving') : t('pool.save')),
              h('button', {
                type: 'button',
                style: styles.button,
                disabled: busy || selectedCount === 0,
                onClick: () => void batch('checkin'),
              }, state.busy === 'checkin' ? t('pool.checkin.busy') : t('pool.checkin')),
              h('button', {
                type: 'button',
                style: styles.button,
                disabled: busy || selectedCount === 0,
                onClick: () => void batch('test'),
              }, state.busy === 'test' ? t('pool.test.busy') : t('pool.test')),
              view.hidden > 0
                ? h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: busy,
                  onClick: () => void restore(),
                }, t('pool.restore', { count: view.hidden }))
                : null,
            ),
            selectedCount === 0
              ? h('p', { style: styles.hint }, t('pool.needMember'))
              : null,
            state.notice?.kind === 'saved'
              ? h('p', { style: styles.success }, t('pool.saved'))
              : null,
            state.notice?.kind === 'empty'
              ? h('p', { style: styles.error }, t('pool.emptySelect'))
              : null,
            state.notice?.kind === 'checkin'
              ? h('p', { style: styles.success }, t('pool.checkin.done', { claimed: state.notice.claimed, already: state.notice.already, failed: state.notice.failed }))
              : null,
            state.notice?.kind === 'test'
              ? h('p', { style: state.notice.failed > 0 ? styles.hint : styles.success }, t('pool.test.done', { ok: state.notice.ok, failed: state.notice.failed }))
              : null,
            state.error !== null
              ? h('p', { style: styles.error }, t('pool.error', { message: state.error }))
              : null,
          ),
      )
    }

    function MiniMaxSection(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const [phase, setPhase] = useState({ kind: 'idle' })
      const [summary, setSummary] = useState(undefined)
      const [copied, setCopied] = useState(false)
      const [nowMs, setNowMs] = useState(() => Date.now())
      const [pollTick, setPollTick] = useState(0)
      const [statusTick, setStatusTick] = useState(0)
      const [overviewTick, setOverviewTick] = useState(0)
      const mounted = useRef(true)
      const waitingLogin = useRef(undefined)

      useEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
          if (waitingLogin.current !== undefined) {
            const loginId = waitingLogin.current
            waitingLogin.current = undefined
            requestJson('POST', API.cancel, { loginId }).catch(() => {})
          }
        }
      }, [])

      useEffect(() => {
        waitingLogin.current = phase.kind === 'waiting' ? phase.loginId : undefined
      }, [phase])

      const refresh = useCallback(async () => {
        try {
          const response = await requestJson('GET', API.status)
          if (!mounted.current) return
          if (response.ok && response.data !== undefined) {
            setSummary(response.data)
          } else {
            setSummary({
              accounts: [],
              error: response.data?.error ?? `HTTP ${response.status}`,
            })
          }
        } catch (error) {
          if (mounted.current) setSummary({ accounts: [], error: messageOf(error) })
        }
        // Lets the check-in panel reload together with the account list (for
        // example right after a sign-in adds an account).
        if (mounted.current) setStatusTick(tick => tick + 1)
      }, [])

      useEffect(() => {
        void refresh()
      }, [refresh])

      // One-second countdown while waiting; expires the dialog client-side even
      // if the browser stops reaching the Host.
      useEffect(() => {
        if (phase.kind !== 'waiting') return undefined
        const timer = setInterval(() => {
          const current = Date.now()
          setNowMs(current)
          if (current > phase.expiresAtMs) {
            clearInterval(timer)
            requestJson('POST', API.cancel, { loginId: phase.loginId }).catch(() => {})
            setPhase({ kind: 'error', message: t('login.expired') })
          }
        }, 1000)
        return () => clearInterval(timer)
      }, [phase, t])

      // Poll the Host every ~2.5 s while the user completes authorization.
      useEffect(() => {
        if (phase.kind !== 'waiting') return undefined
        let cancelled = false
        const timer = setTimeout(async () => {
          try {
            const response = await requestJson('POST', API.poll, { loginId: phase.loginId })
            if (cancelled || !mounted.current) return
            if (!response.ok) {
              const message = response.data?.error ?? `HTTP ${response.status}`
              if (response.status === 404) {
                setPhase({ kind: 'error', message })
              } else {
                setPollTick(tick => tick + 1)
              }
              return
            }
            const status = response.data?.status
            if (status === 'pending') {
              setPollTick(tick => tick + 1)
              return
            }
            if (status === 'done') {
              setPhase({ kind: 'done' })
              void refresh()
              return
            }
            setPhase({ kind: 'error', message: response.data?.error ?? t('login.failed', { message: status ?? 'unknown' }) })
          } catch {
            if (!cancelled) setPollTick(tick => tick + 1)
          }
        }, 2500)
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [phase, pollTick, refresh, t])

      const begin = async () => {
        // Open the placeholder synchronously inside the click's user gesture;
        // navigate it once the Host answers with the authorization URL.
        let placeholder
        try {
          placeholder = window.open('', '_blank')
          if (placeholder !== null) placeholder.opener = null
        } catch {
          placeholder = undefined
        }
        setCopied(false)
        setPhase({ kind: 'starting' })
        try {
          const response = await requestJson('POST', API.start, {})
          if (!response.ok || typeof response.data?.loginId !== 'string') {
            placeholder?.close?.()
            setPhase({ kind: 'error', message: response.data?.error ?? `HTTP ${response.status}` })
            return
          }
          const view = response.data
          if (placeholder !== null && placeholder !== undefined) {
            try {
              placeholder.location.href = typeof view.verificationUriComplete === 'string'
                ? view.verificationUriComplete
                : view.verificationUri
            } catch { /* blocked popup: the dialog still shows the link */ }
          }
          setNowMs(Date.now())
          setPhase({ kind: 'waiting', ...view, startedAtMs: Date.now() })
        } catch (error) {
          placeholder?.close?.()
          setPhase({ kind: 'error', message: messageOf(error) })
        }
      }

      const cancel = async () => {
        if (phase.kind === 'waiting') {
          try { await requestJson('POST', API.cancel, { loginId: phase.loginId }) } catch { /* best effort */ }
        }
        setPhase({ kind: 'idle' })
      }

      const reopen = () => {
        if (phase.kind !== 'waiting') return
        window.open(
          typeof phase.verificationUriComplete === 'string' ? phase.verificationUriComplete : phase.verificationUri,
          '_blank',
          'noopener,noreferrer',
        )
      }

      const copyLink = async () => {
        if (phase.kind !== 'waiting') return
        try {
          await navigator.clipboard.writeText(
            typeof phase.verificationUriComplete === 'string' ? phase.verificationUriComplete : phase.verificationUri,
          )
          if (mounted.current) setCopied(true)
        } catch { /* clipboard denied: the link stays selectable */ }
      }

      const waiting = phase.kind === 'waiting'
      const elapsedSeconds = waiting ? Math.max(0, Math.floor((nowMs - phase.startedAtMs) / 1000)) : 0
      const minutesLeft = waiting ? Math.max(1, Math.round((phase.expiresAtMs - nowMs) / 60000)) : 0

      const poolEnabled = summary?.pool?.enabled === true
      const accountCount = summary?.accounts?.length ?? 0

      return h('section', { style: styles.root, 'aria-label': t('section.heading') },
        h('h2', { style: styles.heading }, t('section.heading')),
        h('p', { style: styles.hint }, t('section.description')),
        h(AccountSummary, { t, summary, onRefresh: () => void refresh() }),
        h(PoolPanel, {
          t,
          hasAccounts: accountCount > 0,
          reloadKey: statusTick,
          onChanged: () => {
            void refresh()
            setOverviewTick(tick => tick + 1)
          },
        }),
        h(OverviewPanel, {
          t,
          hasAccounts: accountCount > 0,
          reloadKey: statusTick,
          refreshKey: overviewTick,
        }),
        // With the account pool enabled, daily check-in is a pool-wide
        // background job: the single-account panel is replaced by the
        // auto check-in card (the pool panel has per-member batch check-in).
        h(AutoCheckinPanel, {
          t,
          hasAccounts: accountCount > 0,
          reloadKey: statusTick,
          onClaimed: () => setOverviewTick(tick => tick + 1),
        }),
        poolEnabled
          ? null
          : h(CheckinPanel, {
            t,
            hasAccounts: accountCount > 0,
            reloadKey: statusTick,
            onClaimed: () => setOverviewTick(tick => tick + 1),
          }),

        phase.kind !== 'waiting' && phase.kind !== 'starting'
          ? h('div', { style: styles.row },
            h('button', { type: 'button', style: styles.primary, onClick: () => void begin() },
              phase.kind === 'done' ? t('login.start') : t('login.start')),
            h('button', { type: 'button', style: styles.button, onClick: () => void refresh() }, t('status.refresh')),
          )
          : null,

        phase.kind === 'starting'
          ? h('p', { style: styles.hint }, t('login.starting'))
          : null,

        phase.kind === 'waiting'
          ? h('div', { style: styles.panel },
            h('div', { style: styles.qrBox },
              h('img', {
                src: phase.qrDataUrl,
                alt: t('login.qrAlt'),
                width: 196,
                height: 196,
                draggable: false,
                style: styles.qr,
              }),
              h('p', { style: { ...styles.qrHint, marginTop: '6px' } }, t('login.qrHint')),
            ),
            h('div', { style: styles.panelBody },
              h('p', { style: styles.status }, t('login.openHint')),
              h('p', { style: styles.code }, t('login.code', { code: phase.userCode })),
              h('p', { style: styles.hint }, t('login.waiting', { seconds: elapsedSeconds, minutes: minutesLeft })),
              h('p', { style: styles.hint },
                t('login.manual'), ' ',
                h('a', {
                  href: phase.verificationUriComplete ?? phase.verificationUri,
                  target: '_blank',
                  rel: 'noopener noreferrer',
                  style: styles.link,
                }, phase.verificationUriComplete ?? phase.verificationUri),
              ),
              h('div', { style: styles.row },
                h('button', { type: 'button', style: styles.button, onClick: reopen }, t('login.reopen')),
                h('button', { type: 'button', style: styles.button, onClick: () => void copyLink() }, copied ? t('login.copied') : t('login.copy')),
                h('button', { type: 'button', style: styles.button, onClick: () => void cancel() }, t('login.cancel')),
              ),
            ),
          )
          : null,

        phase.kind === 'done'
          ? h('div', { style: styles.row },
            h('p', { style: styles.success }, t('login.done')),
            h('button', { type: 'button', style: styles.button, onClick: () => setPhase({ kind: 'idle' }) }, t('login.close')),
          )
          : null,

        phase.kind === 'error'
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('p', { style: styles.error }, t('login.failed', { message: phase.message })),
            h('div', { style: styles.row },
              h('button', { type: 'button', style: styles.primary, onClick: () => void begin() }, t('login.retry')),
              h('button', { type: 'button', style: styles.button, onClick: () => setPhase({ kind: 'idle' }) }, t('login.cancel')),
            ),
          )
          : null,
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-connect-minimax: copy')
      const t = ctx.locale.bind(NS)

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: SECTION_ID,
        order: 36,
        label: () => t('nav.title'),
        locale: NS,
        inject: () => ({ t }),
      }, MiniMaxSection))

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: SECTION_ID,
        locale: NS,
      }, MiniMaxIcon))
    }

    return {
      name: 'dsh-connect-minimax-client',
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
