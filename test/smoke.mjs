/**
 * Smoke test for dsh-connect-minimax against the locally signed-in MiniMax
 * Code account. Requires `@deepseek-ai/dsh-llm` (install devDependencies first)
 * and a local MiniMax Code desktop sign-in. Makes a few small live requests.
 *
 *   node test/smoke.mjs
 */
import { BlockAssembler, LlmAdapter } from '@deepseek-ai/dsh-llm'
import { apply } from '../index.js'
import { buildRequest, translateMessages } from '../src/anthropic.js'
import { collectSystem } from '../src/anthropic.js'

let failures = 0
function check(condition, label, detail = '') {
  if (condition) {
    console.log(`  ok   ${label}`)
  } else {
    failures++
    console.log(`  FAIL ${label} ${detail}`)
  }
}

// ---- mock host ------------------------------------------------------------
const registered = []
const ctx = {
  llm: {
    registerAdapter(providers, adapter) {
      registered.push({ providers, adapter })
      return () => {}
    },
  },
  get() {
    return undefined
  },
  // Sign-in routes live behind the optional Web carrier; the mock host has none.
  inject() {},
  logger: { info() {}, warn() {}, error() {} },
}
apply(ctx, { region: 'cn' })
const { providers, adapter } = registered[0]
const provider = providers[0]
check(provider === 'minimax', 'provider route is minimax', provider)
check(adapter instanceof LlmAdapter, 'adapter extends LlmAdapter')

// ---- catalog --------------------------------------------------------------
const models = await adapter.listModels(provider)
check(models.length === 4, 'listModels returns 4 models', JSON.stringify(models.map(m => m.id)))
check(models.some(m => m.id === 'MiniMax-M3.1-Flash'), 'catalog has MiniMax-M3.1-Flash')
const info = await adapter.resolveModel(provider, 'MiniMax-M3.1-Flash')
check(info.context.contextWindow === 512000, 'context window resolved', JSON.stringify(info.context))
check(info.reasoning?.defaultEffort === 'default', 'reasoning efforts advertised')
check(info.inputModalities.includes('image'), 'image input advertised')

// ---- request translation (no network) --------------------------------------
{
  const messages = await translateMessages({
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'SYS' }] },
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'private thoughts' },
          { type: 'tool-call', id: 'call_1', name: 'get_time', arguments: '{"timezone":"Asia/Shanghai"}' },
        ],
      },
      { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: '12:00' }], isError: false },
      { role: 'user', content: [{ type: 'text', text: 'thanks' }] },
    ],
  }, async () => undefined)
  check(collectSystem({ messages: [{ role: 'system', content: [{ type: 'text', text: 'SYS' }] }] }) === 'SYS', 'system collected')
  check(messages.length === 3, 'user -> assistant -> merged user turn', JSON.stringify(messages.map(m => m.role)))
  check(messages[1].role === 'assistant' && messages[1].content.some(b => b.type === 'tool_use' && b.input.timezone === 'Asia/Shanghai'), 'tool_use serialized')
  check(messages[1].content.every(b => b.type !== 'thinking' && b.type !== 'reasoning'), 'reasoning not replayed')
  const last = messages[2].content
  check(last[0].type === 'tool_result' && last[0].tool_use_id === 'call_1', 'tool_result first in user turn')
  check(last.some(b => b.type === 'text' && b.text === 'thanks'), 'following user text merged')
  check(last.length === 2, 'merged user turn has exactly tool_result + text')
}

{
  const body = await buildRequest({
    options: {
      model: 'MiniMax-M3.1-Flash',
      maxTokens: 4000,
      reasoningEffort: 'low',
      temperature: 0.2,
      messages: [{ role: 'user', content: [{ type: 'image', attachment: { mediaType: 'image/png' } }, { type: 'text', text: 'describe' }] }],
    },
    model: { reasoning: true, maxTokens: 128000 },
    resolveImage: async () => ({ mediaType: 'image/png', data: 'QUJD' }),
  })
  check(body.thinking?.type === 'enabled' && body.thinking.budget_tokens === 2048, 'effort low maps to 2048 budget')
  check(body.temperature === undefined, 'temperature omitted while thinking is on')
  check(body.messages[0].content[0].type === 'image' && body.messages[0].content[0].source.data === 'QUJD', 'image inlined as base64')
  const clamped = await buildRequest({
    options: { model: 'MiniMax-M3.1-Flash', maxTokens: 1500, reasoningEffort: 'max', messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] },
    model: { reasoning: true, maxTokens: 128000 },
    resolveImage: async () => undefined,
  })
  check(clamped.thinking === undefined, 'budget clamped away when max_tokens leaves no room')
}

// ---- live text call -------------------------------------------------------
async function runStream(options) {
  const assembler = new BlockAssembler()
  const count = { chunks: 0 }
  for await (const chunk of adapter.stream({ provider, ...options })) {
    count.chunks++
    assembler.push(chunk)
  }
  return { assembler, count }
}

console.log('\nlive text call...')
{
  const { assembler, count } = await runStream({
    model: 'MiniMax-M3.1-Flash',
    reasoningEffort: 'default',
    maxTokens: 512,
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'Answer in one short sentence.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Name the capital of France.' }] },
    ],
  })
  const blocks = assembler.blocks()
  console.log('  chunks:', count.chunks, 'finish:', JSON.stringify(assembler.finish), 'usage:', JSON.stringify(assembler.usage))
  console.log('  blocks:', JSON.stringify(blocks).slice(0, 300))
  check(blocks.some(b => b.type === 'text' && b.text.toLowerCase().includes('paris')), 'text answer mentions Paris')
  check(assembler.finish.kind === 'stop', 'finish is stop', JSON.stringify(assembler.finish))
  check(assembler.usage && assembler.usage.outputTokens > 0, 'usage reported', JSON.stringify(assembler.usage))
}

console.log('\nlive tool call...')
{
  const { assembler } = await runStream({
    model: 'MiniMax-M3.1-Flash',
    reasoningEffort: 'default',
    maxTokens: 1024,
    tools: [{
      name: 'get_time',
      description: 'Get the current time in a named timezone.',
      parameters: {
        type: 'object',
        properties: { timezone: { type: 'string' } },
        required: ['timezone'],
      },
    }],
    messages: [{
      role: 'user',
      content: [{ type: 'text', text: 'Call the get_time tool for Asia/Shanghai. Do not write text.' }],
    }],
  })
  const blocks = assembler.blocks()
  console.log('  finish:', JSON.stringify(assembler.finish), 'blocks:', JSON.stringify(blocks).slice(0, 400))
  const call = blocks.find(b => b.type === 'tool-call')
  check(call !== undefined, 'tool-call block emitted')
  if (call !== undefined) {
    check(call.name === 'get_time', 'tool name matches', call.name)
    check(JSON.parse(call.arguments).timezone === 'Asia/Shanghai', 'tool arguments are valid JSON', call.arguments)
    check(assembler.finish.kind === 'tool-calls', 'finish is tool-calls', JSON.stringify(assembler.finish))
  }
}

console.log('\nlive thinking call...')
{
  const { assembler } = await runStream({
    model: 'MiniMax-M3.1-Flash',
    reasoningEffort: 'low',
    maxTokens: 4096,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'What is 17*23? Show only the number.' }] }],
  })
  const blocks = assembler.blocks()
  console.log('  finish:', JSON.stringify(assembler.finish), 'types:', blocks.map(b => b.type).join(','), 'usage:', JSON.stringify(assembler.usage))
  check(blocks.some(b => b.type === 'text' && b.text.includes('391')), 'thinking call returns 391')
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
