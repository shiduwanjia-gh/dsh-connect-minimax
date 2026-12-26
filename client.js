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

    function CheckinPanel({ t, hasAccounts, reloadKey }) {
      const [state, setState] = useState({ panel: undefined, busy: '', error: null, notice: null })
      const mounted = useRef(true)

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
          setState(previous => ({ ...previous, panel: response.data, busy: '', error: null }))
        } catch (error) {
          if (mounted.current) setState(previous => ({ ...previous, busy: '', error: messageOf(error) }))
        }
      }, [hasAccounts])

      useEffect(() => {
        if (hasAccounts) void load(false)
        else setState({ panel: undefined, busy: '', error: null, notice: null })
      }, [hasAccounts, reloadKey, load])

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
          setState(previous => ({
            ...previous,
            panel: result,
            busy: '',
            error: null,
            notice: { kind: result.claimed ? 'success' : 'already', points: result.points },
          }))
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

    function MiniMaxSection(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const [phase, setPhase] = useState({ kind: 'idle' })
      const [summary, setSummary] = useState(undefined)
      const [copied, setCopied] = useState(false)
      const [nowMs, setNowMs] = useState(() => Date.now())
      const [pollTick, setPollTick] = useState(0)
      const [statusTick, setStatusTick] = useState(0)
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

      return h('section', { style: styles.root, 'aria-label': t('section.heading') },
        h('h2', { style: styles.heading }, t('section.heading')),
        h('p', { style: styles.hint }, t('section.description')),
        h(AccountSummary, { t, summary, onRefresh: () => void refresh() }),
        h(CheckinPanel, {
          t,
          hasAccounts: (summary?.accounts?.length ?? 0) > 0,
          reloadKey: statusTick,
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
