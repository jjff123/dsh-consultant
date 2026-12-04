/**
 * Offline smoke test for the consultant plugin: exercises tool registration,
 * route resolution, advisory parsing, and rendering against a stubbed Cordis
 * context and a canned advisor stream. No network, no model.
 */

import assert from 'node:assert/strict'
import { apply } from '../index.js'

function stubContext(reply) {
  const tools = []
  const sections = []
  const ctx = {
    tools: { register: definition => tools.push(definition) },
    systemPrompt: { section: value => { sections.push(value); return () => sections.pop() } },
    llm: {
      async prepareCall(config) {
        assert.equal(config.provider, 'deepseek')
        assert.equal(config.model, 'deepseek-chat')
        return {
          config: { provider: config.provider, model: config.model, maxTokens: config.maxTokens },
          stream: async function* () {
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'text-delta', index: 0, text: reply.slice(0, 20) }
            yield { type: 'text-delta', index: 0, text: reply.slice(20) }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
            yield { type: 'finish', reason: { kind: 'stop' } }
          },
        }
      },
    },
    effect(factory) { const dispose = factory(); return dispose },
    get() { return undefined },
  }
  return { ctx, tools, sections }
}

const advisory = JSON.stringify({
  verdict: 'revise',
  headline: '先补失败路径再上线',
  answer: '当前方案缺少回滚设计。',
  findings: [
    { severity: 'blocker', issue: '没有回滚脚本', why: '批量改写失败后无法复原', fix: '先做备份并演练一次回滚' },
    { severity: 'nit', issue: '日志粒度太粗', why: '排障困难', fix: '按文件记录' },
  ],
  blind_spots: ['并发写入未考虑'],
  next_actions: ['补备份', '演练回滚'],
  confidence: 0.82,
})

const exec = { agent: { session: { id: 'session-1', requestHeader: () => ({ config: { provider: 'deepseek', model: 'deepseek-chat' } }) } } }

{
  const { ctx, tools, sections } = stubContext(advisory)
  apply(ctx, { maxTokens: 2600 })
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'consult')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'consultant:guidance')

  const value = await tools[0].execute({ mode: 'review', subject: '批量改写脚本', plan: 'rm -rf 目录后重写', context: '无备份' }, exec)
  assert.equal(value.verdict, 'revise')
  assert.equal(value.findings.length, 2)
  assert.equal(value.confidence, 0.82)
  assert.match(value.text, /\[consult · review · revise · 把握 82% · deepseek\/deepseek-chat]/)
  assert.match(value.text, /\[阻断] 没有回滚脚本/)
  assert.match(value.text, /盲区：/)
  assert.equal('unparsed' in value, false)
  console.log('structured reply: ok')
}

{
  const { ctx, tools } = stubContext('```json\n{"verdict":"approve","headline":"可以","confidence":0.5}\n```')
  apply(ctx, {})
  const value = await tools[0].execute({ mode: 'advise', subject: '选型' }, exec)
  assert.equal(value.verdict, 'approve')
  console.log('fenced reply: ok')
}

{
  const { ctx, tools } = stubContext('纯文本建议，不是 JSON。')
  apply(ctx, {})
  const value = await tools[0].execute({ mode: 'challenge', subject: '结论' }, exec)
  assert.equal(value.verdict, 'unknown')
  assert.match(value.text, /顾问未按 JSON 返回/)
  console.log('unstructured reply: ok')
}

{
  const { ctx, tools } = stubContext(advisory)
  apply(ctx, {})
  await assert.rejects(
    () => tools[0].execute({ mode: 'review', subject: 'x' }, { agent: { session: { id: 's' } } }),
    /no model route available/,
  )
  console.log('missing route: ok')
}

console.log('all consultant smoke tests passed')
