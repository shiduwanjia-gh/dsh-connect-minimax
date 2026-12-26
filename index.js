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
import { MiniMaxCheckin, startAutoCheckin } from './src/checkin.js'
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
  })
  const adapter = new MiniMaxAdapter({
    provider: settings.region.provider,
    displayName: settings.region.displayName,
    baseURL: settings.baseURL,
    store,
    resolveAttachments: () => ctx.get('attachments'),
    warn,
  })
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
  const login = new MiniMaxDeviceLogin({ region: settings.region, store })
  const checkin = new MiniMaxCheckin({ region: settings.region, store, cloudOrigin: settings.cloudOrigin })
  ctx.inject(['webServer'], (webCtx) => {
    registerMiniMaxRoutes(webCtx, {
      login,
      store,
      checkin,
      region: settings.region,
      onModelsChanged: () => {
        try { ctx.emit('llm/models-updated', settings.region.provider) } catch (error) {
          warn('dsh-connect-minimax: 发布模型目录更新失败', error)
        }
      },
    })
  })

  // Opt-in daily check-in (config autoCheckin: true). Off by default: every
  // claim is a real account action, so it only runs when explicitly enabled.
  if (settings.autoCheckin) {
    let autoWarnKey = ''
    let autoWarnAt = 0
    ctx.effect(() => startAutoCheckin({
      checkin,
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
    }), 'dsh-connect-minimax: auto check-in')
  }
}
