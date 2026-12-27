/**
 * dsh-connect-minimax — host plugin that exposes the MiniMax Code desktop
 * account as a DSH model provider, and adds a QR-code device sign-in card.
 *
 * Wiring (mirrors dsh-connect-workbuddy's "reuse the desktop sign-in" design):
 *
 *   DSH model selector -> ctx.llm adapter -> MiniMaxAdapter
 *     -> MiniMaxCredentialStore (reads ~/.minimax/auth, refreshes via OAuth)
 *     -> https://agent.minimaxi.com/mavis/api/v1/llm/v1/messages (Anthropic SSE)
 *
 *   Settings section (client.js) -> /plugins/dsh-connect-minimax/login/* routes
 *     -> MiniMaxDeviceLogin (OAuth 2.0 device authorization + PKCE)
 *        QR encodes verification_uri_complete; tokens land in the plugin vault.
 *
 * No separate OAuth login UI is provided: the account already signed in to the
 * MiniMax Code desktop app is the credential source. Refreshed tokens live in
 * $DSH_HOME/minimax-vault/<region>.json; the desktop app's own file is only
 * read.
 */

import { MiniMaxAdapter } from './src/adapter.js'
import { MiniMaxCredentialStore, normalizeConfig } from './src/credentials.js'
import { MiniMaxDeviceLogin } from './src/device-login.js'
import { MiniMaxCheckin, createAutoCheckinRunner } from './src/checkin.js'
import { MiniMaxAccountInfo } from './src/account.js'
import { MiniMaxCatalog, parseModelConfig } from './src/catalog.js'
import { MiniMaxCloudClient } from './src/cloud.js'
import { registerMiniMaxRoutes } from './src/routes.js'

export const name = 'dsh-connect-minimax'
export const inject = ['llm']

/**
 * Mount the plugin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} [config]
 */
export function apply(ctx, config = {}) {
  const settings = normalizeConfig(config ?? {})
  const logger = ctx.logger
  const warn = (message, error) => {
    if (typeof logger?.warn === 'function') logger.warn(message, error)
  }
  const store = new MiniMaxCredentialStore({
    region: settings.region,
    authFile: settings.authFile,
    vaultFile: settings.vaultFile,
    warn,
    autoCheckinDefault: settings.autoCheckin,
  })
  const cloud = new MiniMaxCloudClient({
    region: settings.region,
    store,
    cloudOrigin: settings.cloudOrigin,
    subject: '模型目录',
  })
  const onModelsChanged = () => {
    try { ctx.emit('llm/models-updated', settings.region.provider) } catch (error) {
      warn('dsh-connect-minimax: 发布模型目录更新失败', error)
    }
  }
  // The desktop app's cloud config lists the models and their capabilities;
  // the static table stays as an offline fallback.
  const catalog = new MiniMaxCatalog({
    warn,
    onChanged: onModelsChanged,
    fetchModels: async (signal) => {
      const { json } = await cloud.request('GET', '/minimax-cloud/api/v1/config', { signal })
      return parseModelConfig(json)
    },
  })
  const account = new MiniMaxAccountInfo({
    region: settings.region,
    store,
    cloudOrigin: settings.cloudOrigin,
    warn,
    onAccessChanged: onModelsChanged,
  })
  const adapter = new MiniMaxAdapter({
    provider: settings.region.provider,
    displayName: settings.region.displayName,
    baseURL: settings.baseURL,
    store,
    catalog,
    modelAccess: () => account.accessSnapshot(),
    resolveAttachments: () => ctx.get('attachments'),
    warn,
  })
  // The settings card's batch "test" uses the adapter's real probe, so both
  // paths record account observations identically.
  account.testAccount = (accountId, modelId, signal) => adapter.testAccount(accountId, modelId, signal)
  // registerAdapter binds its cleanup to this plugin's fiber.
  ctx.llm.registerAdapter([settings.region.provider], adapter)
  if (typeof logger?.info === 'function') {
    logger.info(
      `dsh-connect-minimax: provider "${settings.region.provider}" registered`
      + ` (region ${settings.regionKey}, auth ${settings.authFile})`,
    )
  }

  // Sign-in routes are optional: profiles without the Web carrier still get
  // the provider (desktop sign-in remains the credential source there).
  const login = new MiniMaxDeviceLogin({
    region: settings.region,
    store,
    // Resolve the upstream account identity (hashed) so signing in again to
    // the same account updates its pool entry instead of adding a duplicate.
    // Existing accounts without an identity are matched first, so the fresh
    // grant lands in the desktop slot of the same account.
    resolveIdentity: async (grant) => {
      const hash = await cloud.identityHash(grant)
      if (hash !== undefined) await account.backfillIdentities().catch(() => {})
      return hash
    },
  })
  const checkin = new MiniMaxCheckin({ region: settings.region, store, cloudOrigin: settings.cloudOrigin })
  // Daily check-in runner. The switch is a vault setting (settings card toggle)
  // with the row config `autoCheckin: true` as the initial value; the runner
  // itself is always mounted and stays inert while the switch is off.
  let autoWarnKey = ''
  let autoWarnAt = 0
  const autoCheckin = createAutoCheckinRunner({
    checkin,
    store,
    intervalMs: 30 * 60_000,
    initialDelayMs: 15_000,
    info: (message) => { if (typeof logger?.info === 'function') logger.info(message) },
    warn: (message, error) => {
      // One failed cycle repeats every 30 minutes; keep it to one warning
      // per hour unless the message changes.
      const key = `${message}:${error?.message ?? error}`
      if (autoWarnKey !== key || Date.now() - autoWarnAt > 60 * 60_000) {
        autoWarnKey = key
        autoWarnAt = Date.now()
        warn(message, error)
      }
    },
    onClaimed: async (accountId) => {
      // A claimed reward changes the credit balance shown in the overview.
      if (typeof accountId === 'string') await account.credits(undefined, accountId).catch(() => {})
    },
  })
  const mountAutoCheckin = () => {
    autoCheckin.start()
    return () => autoCheckin.stop()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(mountAutoCheckin, 'dsh-connect-minimax: auto check-in')
  } else {
    mountAutoCheckin()
  }

  ctx.inject(['webServer'], (webCtx) => {
    registerMiniMaxRoutes(webCtx, {
      login,
      store,
      checkin,
      account,
      autoCheckin,
      region: settings.region,
      onModelsChanged,
    })
  })
}
