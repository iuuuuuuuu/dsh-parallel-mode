/**
 * 并行提醒（parallel-reminder）
 *
 * 只对并行编排模式（preset parallel）的 lead 生效：子代理树的根在一轮里
 * 连续执行若干次工具调用、却一次都没派发子代理时，通过
 * tools/post-execute 的 additionalContexts 注入一条温和提醒。
 *
 * 设计约束：
 * - 只提醒，不拦截、不改写、不强制拆分；确实不该拆时模型可以直接继续。
 * - 派发（subagent / subagent_fork / workflow）会重置计数；协调类工具
 *   （todo_write、list_agents、wait_agent、team_task_* 等）既不计数也不重置。
 * - 用户新发言（agent/pre-step 携带 user 消息）重置计数，所以计数按轮走。
 * - 子代理树根之外的 agent（fork 子级、spawn 子级）不会收到提醒。
 */

export const name = 'parallel-reminder'

/** 真正发生派发的工具名：命中即重置计数。 */
const DELEGATION_TOOLS = new Set(['subagent', 'subagent_fork', 'workflow'])

/** 编排或协调类工具：既不计数，也不重置。 */
const NEUTRAL_TOOLS = new Set([
  'todo_write',
  'list_agents',
  'wait_agent',
  'send_message',
  'interrupt_agent',
  'ask_user_question',
  'list_subagent_models',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
  'job_list',
  'job_output',
  'job_kill',
  'schedule_list',
  'schedule_view',
  'load_workspace_dependencies',
  'skill',
])

/** 连续 N 次工具调用后各提醒一次。 */
const DEFAULT_THRESHOLDS = [8, 16]

/** 子代理返回时注入的调度提醒：先同步 todo 状态，再决定派下一批还是结束回合。 */
const SETTLED_NUDGE = '子代理已返回：先更新 todo 里对应项的状态（完成标 completed、失败改回 pending 并写明原因），'
  + '再重扫未开始且可独立交付的项，立刻派下一批（并行容量 8）；集成、编译、设备验收留给 lead。'
  + '派发前先 list_agents 对照在跑子代理：同一份产出（同一文件、同一遍历、同一定位目标）只允许一个执行者；'
  + '要给在跑代理追加工作用 send_message，不要开重复的新代理。'
  + '不要用 wait_agent 等其余子代理，它们完成会自动唤醒新一轮。'

/** 对 lead 的 wait_agent 硬拒绝文案：等待等于不干活。 */
const WAIT_AGENT_DENIAL = '本模式禁用 wait_agent：子代理完成会自动唤醒新一轮。'
  + '现在要么立刻派发下一批可独立交付的任务，要么结束本回合汇报进展。'

/** 提醒正文：先给并行选项，再明确允许"不拆"，并限制重复声明。 */
function reminderText(count) {
  return '并行提醒：本轮已连续执行 ' + count + ' 次工具调用，还没有派发任何子代理。'
    + '若还能拆出互不影响的独立部分（不同文件或模块、独立调研、独立验证），现在并行派发 subagent；'
    + '若确实不拆（单点改动、同一文件同一处逻辑、必须顺序依赖、体量很小），用一句话说明即可继续，同一轮不必重复声明，更不要为了并行而拆。'
}

/** 提醒升级档：阈值打满仍未派发时点名 Autonomous 承诺，要求汇报里说明。 */
const ESCALATION_COUNT = 40

function escalationText(count) {
  return '并行提醒（第 ' + count + ' 次工具调用）：这是本轮的最终提醒。'
    + '若你在做串行收尾（如等待编译、设备独占验证、单点调试），在下次给用户的汇报里用一句话说明"为什么这阶段不可拆"；'
    + '否则把剩余工作切成互不影响的部分并行派发。长期目标（goal）推进中，"自主轮先重扫可并行项"是本模式的承诺，不要让提醒连续空转。'
}

/** 构造一条模型可见的 notice 上下文；形状与 dsh-llm 的 createUserMessage 一致。 */
function createNotice(text, summary) {
  return Object.freeze({
    id: globalThis.crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: text }],
    source: { kind: 'parallel-reminder', form: 'notice', summary: summary },
  })
}

/**
 * 安装提醒监听。
 * @param ctx - 插件上下文；监听随 preset 修订一起释放。
 * @param config - 可选配置，目前只认 thresholds。
 */
export function apply(ctx, config) {
  const options = config === null || config === undefined ? {} : config
  const raw = Array.isArray(options.thresholds) && options.thresholds.length > 0
    ? options.thresholds
    : DEFAULT_THRESHOLDS
  const thresholds = [...new Set(raw.filter(function (value) {
    return Number.isInteger(value) && value >= 2
  }))].sort(function (a, b) { return a - b })
  if (thresholds.length === 0) {
    throw new Error('parallel-reminder: thresholds must contain integers >= 2')
  }
  const denyWaitAgent = options.denyWaitAgent !== false

  /** agent -> { count, fired } */
  const counters = new WeakMap()

  /** 判断调用方是否子代理树的根：先比对象，再比 Session id，避免包装对象不同一。 */
  function isLead(agent) {
    const subagents = ctx.get('subagents')
    if (subagents !== undefined) {
      try {
        const root = subagents.rootOf(agent)
        if (root === agent) return true
        const rootId = root.session === undefined ? undefined : root.session.id
        const agentId = agent.session === undefined ? undefined : agent.session.id
        if (rootId !== undefined && agentId !== undefined) return rootId === agentId
      } catch {
        // 退回下面的 origin 判断。
      }
    }
    const origin = agent.session === undefined ? undefined : agent.session.header.origin
    return origin !== 'subagent'
  }

  /** 派发后只清空计数，保留本轮已提醒记录，避免同一阈值反复触发。 */
  function rearm(agent) {
    const state = counters.get(agent)
    if (state !== undefined) state.count = 0
  }

  /** 用户新发言：整轮状态清零。 */
  function reset(agent) {
    counters.delete(agent)
  }

  // 本模式下任何 agent 都不该用 wait_agent 顶替调度：直接拒绝，子代理也一样。
  ctx.on('tools/pre-execute', function (exec, next) {
    const agent = exec === null || exec === undefined ? undefined : exec.agent
    if (!denyWaitAgent || agent === undefined) return next()
    if (exec.name !== 'wait_agent') return next()
    const denial = {}
    denial.kind = 'deny'
    denial.reason = WAIT_AGENT_DENIAL
    return Promise.resolve(denial)
  })

  // 第二道闸：tools.guard 是分层注册（不走事件），在 pre-execute 之后强制拒绝。
  // 实测 pre-execute 监听在部分组合下没有生效，guard 作为主闸保留。
  if (denyWaitAgent) {
    try {
      ctx.tools.guard(function (exec) {
        if (exec === null || exec === undefined) return undefined
        if (exec.name !== 'wait_agent') return undefined
        return WAIT_AGENT_DENIAL
      })
    } catch {
      // 服务不可用或旧版本：保留上面的 pre-execute 监听作为兜底。
    }
  }

  ctx.on('tools/post-execute', async function (exec, _result, next) {
    const decision = await next()
    const agent = exec === null || exec === undefined ? undefined : exec.agent
    if (agent === undefined) return decision
    const toolName = typeof exec.name === 'string' ? exec.name : ''

    if (DELEGATION_TOOLS.has(toolName)) {
      rearm(agent)
      return decision
    }
    if (NEUTRAL_TOOLS.has(toolName)) return decision
    if (!isLead(agent)) return decision

    const state = counters.get(agent) === undefined
      ? { count: 0, fired: new Set() }
      : counters.get(agent)
    state.count += 1
    counters.set(agent, state)
    if (state.fired.has(state.count)) return decision

    let notice = null
    if (thresholds.includes(state.count)) {
      notice = createNotice(reminderText(state.count), '尚未派发 · ' + state.count + ' 次工具调用')
    } else if (state.count > 0 && state.count % ESCALATION_COUNT === 0) {
      notice = createNotice(escalationText(state.count), '长期未派发 · ' + state.count + ' 次')
    }
    if (notice === null) return decision
    state.fired.add(state.count)

    const inherited = Array.isArray(decision.additionalContexts) ? decision.additionalContexts : []
    return Object.assign({}, decision, { additionalContexts: [notice].concat(inherited) })
  })

  // 新一轮重置计数；有子代理返回时注入一次调度提醒（重扫 todo，再决定派下一批还是收尾）。
  ctx.on('agent/pre-step', async function (input, next) {
    const decision = await next()
    const messages = input === null || input === undefined ? undefined : input.messages
    const agent = input === null || input === undefined ? undefined : input.agent
    if (agent === undefined) return decision

    const hasUser = Array.isArray(messages) && messages.some(function (message) {
      return message.source !== undefined && message.source.kind === 'user'
    })
    if (hasUser) reset(agent)

    if (decision.kind !== 'enter') return decision
    if (!isLead(agent)) return decision
    if (!Array.isArray(decision.messages)) return decision

    let settled = false
    for (const message of decision.messages) {
      if (message.source !== undefined && message.source.kind === 'subagent-settled') settled = true
    }
    if (!settled) return decision

    const notice = createNotice(SETTLED_NUDGE, '子代理已返回 · 重扫 todo')
    const nextMessages = decision.messages.slice()
    nextMessages.push(notice)
    const updated = {}
    updated.kind = decision.kind
    updated.messages = nextMessages
    if (decision.startsRequestSeries !== undefined) {
      updated.startsRequestSeries = decision.startsRequestSeries
    }
    return updated
  })
}
