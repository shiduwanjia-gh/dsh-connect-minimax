/**
 * Static MiniMax catalog for the mcode (MiniMax Code desktop) routes.
 *
 * The values mirror the desktop app's own model table (its bundled
 * `MINIMAX_MODELS` / `config.yaml`). The agent route does not serve
 * `GET /llm/v1/models` (it answers 503 `direct_route_not_configured`), so the
 * catalog is local and requests never depend on a discovery call.
 */

/** Thinking budgets sent as Anthropic `thinking.budget_tokens` per effort id. */
export const EFFORT_BUDGETS = Object.freeze({
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
  max: 65536,
})

/**
 * Selectable reasoning efforts. `default` is the provider's own default and
 * sends no `thinking` field at all.
 */
export const REASONING_EFFORTS = Object.freeze([
  { id: 'default', name: 'Default' },
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'Extra high' },
  { id: 'max', name: 'Max' },
])

/** Models offered by the MiniMax Code plan, in the desktop app's own order. */
export const MINIMAX_MODELS = Object.freeze([
  {
    id: 'MiniMax-M4',
    name: 'MiniMax M4',
    contextWindow: 400000,
    maxTokens: 128000,
    inputModalities: ['text', 'image'],
    reasoning: true,
  },
  {
    id: 'DeepSeek-Flash',
    name: 'DeepSeek Flash',
    contextWindow: 400000,
    maxTokens: 128000,
    inputModalities: ['text', 'image'],
    reasoning: true,
  },
  {
    id: 'MiniMax-M3.1-Flash',
    name: 'MiniMax M3.1 Flash',
    contextWindow: 512000,
    maxTokens: 128000,
    inputModalities: ['text', 'image'],
    reasoning: true,
  },
  {
    id: 'MiniMax-M3',
    name: 'MiniMax M3',
    contextWindow: 512000,
    maxTokens: 128000,
    inputModalities: ['text', 'image'],
    reasoning: true,
  },
])

export const DEFAULT_CONTEXT_WINDOW = 512000
export const DEFAULT_MAX_TOKENS = 128000

/**
 * Find one catalog entry.
 * @param {string} id - exact model id.
 * @returns {(typeof MINIMAX_MODELS)[number] | undefined}
 */
export function modelDefinition(id) {
  return MINIMAX_MODELS.find(model => model.id === id)
}
