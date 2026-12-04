/**
 * Consultant: an independent advisor that the working agent can consult before
 * committing to a plan, publishing a long artifact, or trusting a conclusion.
 *
 * The advisor runs as one auxiliary model call on the session's own route. It
 * never touches the Session log, so a consultation costs tokens but no
 * conversation context beyond the tool result.
 *
 * No imports from @deepseek-ai packages: the profile links this directory, so
 * every capability comes from injected Cordis services.
 */

import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'consultant'
export const inject = ['tools', 'systemPrompt', 'llm']

/**
 * Candidate builds of the schema library this deployment ships. The profile
 * links this directory, so a bare specifier does not resolve from here; the
 * running installation is the only reliable source.
 */
function schemaCandidates() {
  const roots = [join(dirname(process.execPath), 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'schemastery', 'lib')]
  const profiles = join(homedir(), '.dsh', 'profiles')
  try {
    for (const profile of readdirSync(profiles)) {
      roots.push(join(profiles, profile, 'node_modules', '@deepseek-ai', 'schemastery', 'lib'))
    }
  } catch { /* no profiles directory */ }
  const candidates = []
  for (const root of roots) {
    for (const file of ['index.mjs', 'index.cjs', 'index.js']) candidates.push(join(root, file))
  }
  return candidates
}

/** Import the first reachable schema build, or nothing when this install exposes none. */
async function loadSchema() {
  for (const file of schemaCandidates()) {
    try {
      if (!existsSync(file)) continue
      const loaded = await import(pathToFileURL(file).href)
      if (typeof loaded.default === 'function') return loaded.default
    } catch { /* try the next candidate */ }
  }
  return undefined
}

const z = await loadSchema()

/**
 * Editable settings surfaced in the model menu. The three live fields are
 * volatile, so switching the advisor on or picking its route updates the
 * running plugin instead of restarting it.
 */
export const Config = z?.object({
  enabled: z.boolean().description('在模型菜单里开关顾问').default(true).volatile(),
  provider: z.string().description('顾问使用的 provider，留空跟随会话').default('').volatile(),
  model: z.string().description('顾问使用的 model，留空跟随会话').default('').volatile(),
  maxTokens: z.number().step(1).min(256).max(16000).default(2600),
  timeoutMs: z.number().step(1000).min(10000).max(600000).default(180000),
})

/** Upper bound for one advisory payload; longer input is cut with an explicit marker. */
const MAX_INPUT = 16000

const MODE_HINTS = {
  advise: '给出推荐做法：首选方案、备选方案、取舍理由，以及最可能踩的坑。',
  review: '按严重程度审核产物或方案：只报真实缺陷，没有就说没有，不要凑数。',
  challenge: '站在反方：假设这个方案注定失败，找出最可能的失败链条、反例和被忽略的约束。',
  verify: '核对结论与证据：哪些结论有材料支撑，哪些是推断或猜测，哪些材料还缺。',
}

const BASE_POLICY = `你是一位独立的高级顾问，只提供第二意见，不执行任务，也不需要讨好提要求的人。

规则：
1. 只依据给出的材料判断。材料不足时直接说明缺什么，不要补写不存在的事实。
2. 结论先行。每条意见必须落到具体位置、具体假设或具体步骤，并给出可执行的修法。
3. 区分事实、推断、猜测，三者不要混写。
4. 不写客套话，不复述需求，不做道德说教，不为了显得有用而制造问题。
5. 只输出一个 JSON 对象，不要 markdown 代码块，不要解释你在做什么。
6. 使用与材料相同的语言回答（中文材料用中文）。

输出 JSON 结构：
{
  "verdict": "approve" | "revise" | "reject",
  "headline": "一句话结论，40 字以内",
  "answer": "主要建议或直接回答（可多段，允许为空字符串）",
  "findings": [
    { "severity": "blocker" | "major" | "minor" | "nit", "issue": "问题是什么", "why": "为什么会出问题", "fix": "怎么改" }
  ],
  "blind_spots": ["被忽略的约束、假设或风险"],
  "next_actions": ["按优先级排列的下一步"],
  "confidence": 0.0
}

findings 最多 6 条；没有缺陷时给空数组。confidence 是你对本次结论的把握，0 到 1。`

const SECTION_TEXT = `## 独立顾问（consult 工具）

遇到下面这些情况，先用 \`consult\` 取一次第二意见，再决定或交付：

- 不可逆或高成本操作（删除、发布、覆盖、批量改写、对外发送）执行之前；
- 两个以上方案都说得通、取舍基本靠猜；
- 方案、代码、报告这类长交付物完成前的自审；
- 结论里有未经验证的推断，或用户明确要求「审一下 / 挑毛病 / 换个角度看」。

把目标、约束、当前方案或产物、以及具体问题写进参数；顾问只看你给的材料，给不了材料就没有意见。
它的输出是输入而不是命令：与你的判断冲突时，用证据裁决，并把关键分歧告诉用户。`

const MODES = new Set(Object.keys(MODE_HINTS))

const TOOL_DESCRIPTION = 'Consult an independent advisor model for a second opinion before committing to a plan, publishing a deliverable, or trusting a conclusion. '
  + 'The advisor sees only the arguments you pass, answers as a critic rather than a cheerleader, and returns a verdict with findings, blind spots and next actions. '
  + 'Modes: advise (recommended approach and tradeoffs), review (defect audit, severity-ranked), challenge (red-team the plan), verify (check claims against evidence). '
  + 'Use it before irreversible or expensive operations, when options are evenly matched, before delivering long artifacts, or when the user asks for a review.'

/** Clamp one advisory input field and note any cut. */
function clip(value, budget) {
  if (value === undefined || value === null) return { text: '', cut: false }
  const text = String(value)
  if (text.length <= budget) return { text, cut: false }
  return { text: `${text.slice(0, budget)}\n…[已截断 ${text.length - budget} 字]`, cut: true }
}

/** Compose the advisor's user message from the supplied material. */
function buildPrompt(args, truncated) {
  const parts = [`模式：${args.mode}`, `任务 / 目标：${args.subject}`]
  const context = clip(args.context, 6000)
  const material = clip(args.plan ?? args.artifact ?? args.draft, 14000)
  const question = clip(args.question, 1200)
  if (context.text) parts.push(`背景与约束：\n${context.text}`)
  if (material.text) parts.push(`当前方案 / 待审内容：\n<<<\n${material.text}\n>>>`)
  if (question.text) parts.push(`具体问题：${question.text}`)
  if (truncated) parts.push('注意：上面材料有截断，判断时以可见部分为限。')
  return parts.join('\n\n')
}

/** Resolve provider/model: explicit config, then the session's last request header, then the deployment default. */
function resolveRoute(ctx, exec, config) {
  if (config.provider && config.model) return { provider: config.provider, model: config.model }
  try {
    const routed = exec?.agent?.session?.requestHeader?.()?.config
    if (routed?.provider && routed?.model) return { provider: routed.provider, model: routed.model }
  } catch { /* header unavailable */ }
  try {
    const selection = ctx.get?.('agentDefaultModel')?.currentSelection?.()
    if (selection?.provider && selection?.model) return { provider: selection.provider, model: selection.model }
  } catch { /* default model service absent */ }
  return undefined
}

/** Bound one advisory call by an end-to-end deadline tied to the tool's cancellation. */
function guard(outer, timeoutMs) {
  const controller = new AbortController()
  const relay = () => controller.abort(outer?.reason)
  if (outer) {
    if (outer.aborted) controller.abort(outer.reason)
    else outer.addEventListener('abort', relay, { once: true })
  }
  const timer = setTimeout(() => {
    const error = new Error(`consultant: advisor call exceeded ${timeoutMs}ms`)
    error.code = 'CONSULT_TIMEOUT'
    controller.abort(error)
  }, timeoutMs)
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer)
      outer?.removeEventListener?.('abort', relay)
    },
  }
}

/** Run the advisor and return its assembled text plus terminal finish reason. */
async function askAdvisor(ctx, route, system, user, sessionId, maxTokens, signal) {
  const call = await ctx.llm.prepareCall({ provider: route.provider, model: route.model, maxTokens }, signal)
  const options = {
    ...call.config,
    system,
    messages: [{
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: user }],
      source: { kind: 'user' },
    }],
    ...sessionId === undefined ? {} : { sessionId },
    purpose: 'consultant',
    signal,
  }
  let text = ''
  let finish
  for await (const chunk of call.stream(options)) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'text-delta') text += chunk.text ?? ''
    else if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
    const detail = finish.failure?.message ?? finish.kind
    throw new Error(`consultant: advisor call failed (${finish.kind}): ${detail}`)
  }
  return { text, finish }
}

const SEVERITIES = new Set(['blocker', 'major', 'minor', 'nit'])

function strings(value) {
  return Array.isArray(value)
    ? value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim()).slice(0, 8)
    : []
}

/** Normalize model output into the documented shape, tolerating partial objects. */
function normalize(raw) {
  const verdict = ['approve', 'revise', 'reject'].includes(raw?.verdict) ? raw.verdict : 'revise'
  const findings = Array.isArray(raw?.findings)
    ? raw.findings
      .filter(item => item && typeof item === 'object')
      .slice(0, 6)
      .map(item => ({
        severity: SEVERITIES.has(item.severity) ? item.severity : 'minor',
        issue: String(item.issue ?? '').trim(),
        why: String(item.why ?? '').trim(),
        fix: String(item.fix ?? '').trim(),
      }))
      .filter(item => item.issue !== '')
    : []
  const confidence = typeof raw?.confidence === 'number' && Number.isFinite(raw.confidence)
    ? Math.min(1, Math.max(0, raw.confidence))
    : undefined
  const result = {
    verdict,
    headline: String(raw?.headline ?? '').trim(),
    answer: String(raw?.answer ?? '').trim(),
    findings,
    blind_spots: strings(raw?.blind_spots),
    next_actions: strings(raw?.next_actions),
  }
  // A JSON round trip is what the tool boundary does, so an undefined score
  // must be absent rather than a key holding undefined.
  if (confidence !== undefined) result.confidence = confidence
  return result
}

/** Recover the JSON object from advisor text, tolerating fences and stray prose. */
function parseAdvice(text) {
  const body = String(text ?? '').trim()
  const cleaned = body.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      return { ...normalize(JSON.parse(cleaned.slice(start, end + 1))), unparsed: false }
    } catch { /* fall through to raw text */ }
  }
  return {
    verdict: 'unknown',
    headline: '',
    answer: body,
    findings: [],
    blind_spots: [],
    next_actions: [],
    unparsed: true,
  }
}

const LABELS = { blocker: '阻断', major: '重要', minor: '次要', nit: '细节' }

/** Render one normalized advisory result as bounded model-facing text. */
function renderAdvice(advice, meta) {
  const lines = []
  const score = advice.confidence === undefined ? '' : ` · 把握 ${Math.round(advice.confidence * 100)}%`
  const verdict = advice.verdict === 'unknown' ? '未结构化' : advice.verdict
  lines.push(`[consult · ${meta.mode} · ${verdict}${score} · ${meta.provider}/${meta.model}]`)
  if (advice.headline) lines.push(advice.headline)
  if (advice.answer) lines.push('', advice.answer)
  if (advice.findings.length) {
    lines.push('', '问题：')
    for (const finding of advice.findings) {
      const why = finding.why ? ` — ${finding.why}` : ''
      const fix = finding.fix ? ` → ${finding.fix}` : ''
      lines.push(`- [${LABELS[finding.severity] ?? finding.severity}] ${finding.issue}${why}${fix}`)
    }
  }
  if (advice.blind_spots.length) {
    lines.push('', '盲区：')
    for (const item of advice.blind_spots) lines.push(`- ${item}`)
  }
  if (advice.next_actions.length) {
    lines.push('', '建议下一步：')
    for (const item of advice.next_actions) lines.push(`- ${item}`)
  }
  if (advice.unparsed) lines.push('', '（顾问未按 JSON 返回，以上为原文。）')
  if (meta.truncated) lines.push('', `（输入材料超过 ${MAX_INPUT} 字上限，已截断。）`)
  return lines.join('\n').slice(0, 12000)
}

/** Read one configuration value with a fallback. */
function number(value, fallback, min, max) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
}

/** Read one configuration value, unwrapping the volatile reference the loader hands out. */
function read(value, fallback) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined ? fallback : current
  }
  return value === undefined ? fallback : value
}

export function apply(ctx, config = {}) {
  // Volatile fields are read per call so a menu change reaches the next consultation.
  const live = () => {
    const provider = read(config.provider, '')
    const model = read(config.model, '')
    return {
      enabled: read(config.enabled, true) !== false,
      provider: typeof provider === 'string' && provider.trim() ? provider.trim() : undefined,
      model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
    }
  }
  const settings = {
    maxTokens: number(read(config.maxTokens, 2600), 2600, 256, 16000),
    timeoutMs: number(read(config.timeoutMs, 180000), 180000, 10000, 600000),
  }

  ctx.tools.register({
    name: 'consult',
    description: TOOL_DESCRIPTION,
    parameters: {
      mode: {
        type: 'string',
        required: true,
        enum: [...MODES],
        description: 'advise: how to proceed. review: audit a plan or artifact. challenge: argue the plan fails. verify: check claims against evidence.',
      },
      subject: {
        type: 'string',
        required: true,
        description: 'What the advisor is being asked about: the task, decision or deliverable, in one or two sentences.',
      },
      plan: {
        type: 'string',
        description: 'The plan, draft, diff, code or conclusion under review. Pass the artifact itself, not a summary, when one exists.',
      },
      context: {
        type: 'string',
        description: 'Constraints, prior decisions, user requirements and evidence the advisor needs to judge correctly.',
      },
      question: {
        type: 'string',
        description: 'The specific question to answer when it is narrower than the mode default.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          verdict: { type: 'string' },
          headline: { type: 'string' },
          answer: { type: 'string' },
          findings: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                severity: { type: 'string' },
                issue: { type: 'string' },
                why: { type: 'string' },
                fix: { type: 'string' },
              },
            },
          },
          blind_spots: { type: 'array', items: { type: 'string' } },
          next_actions: { type: 'array', items: { type: 'string' } },
          confidence: { type: 'number' },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    async execute(args, exec) {
      const mode = MODES.has(args.mode) ? args.mode : 'advise'
      const state = live()
      if (!state.enabled) {
        return {
          verdict: 'off',
          headline: '咨询顾问已关闭',
          answer: '',
          findings: [],
          blind_spots: [],
          next_actions: ['在模型菜单的「咨询顾问」开关里打开后再次调用 consult'],
          confidence: 0,
          text: '咨询顾问已关闭：模型菜单里的「咨询顾问」开关处于关闭状态。需要第二意见时请先打开它；不需要时直接继续当前任务。',
        }
      }
      const route = resolveRoute(ctx, exec, { provider: state.provider, model: state.model })
      if (!route) throw new Error('consultant: no model route available; set provider and model in the consultant plugin config')

      const subject = clip(args.subject, 2000)
      const contextPart = clip(args.context, 6000)
      const materialPart = clip(args.plan, 14000)
      const truncated = contextPart.cut || materialPart.cut
      const system = `${BASE_POLICY}\n\n本模式要求：${MODE_HINTS[mode]}`
      const prompt = buildPrompt({
        mode,
        subject: subject.text,
        context: contextPart.text,
        plan: materialPart.text,
        question: args.question,
      }, truncated)

      const gate = guard(exec?.signal, settings.timeoutMs)
      let reply
      try {
        reply = await askAdvisor(
          ctx,
          route,
          system,
          prompt,
          exec?.agent?.session?.id,
          settings.maxTokens,
          gate.signal,
        )
      } finally {
        gate.dispose()
      }

      const advice = parseAdvice(reply.text)
      const text = renderAdvice(advice, { mode, provider: route.provider, model: route.model, truncated })
      const result = { ...advice, text }
      delete result.unparsed
      return result
    },
  })

  ctx.effect(() => {
    let dispose
    try {
      dispose = ctx.systemPrompt.section({
        name: 'consultant:guidance',
        order: 8700,
        text: SECTION_TEXT,
      })
    } catch (error) {
      // A reload can find the previous section still registered; that keeps the guidance live.
      if (!String(error?.message ?? error).includes('already registered')) throw error
    }
    return () => {
      try { dispose?.() } catch { /* already released */ }
    }
  })
}
