// 诊断插件：用「脚本化假模型」驱动一次真实的 agent 循环——零模型额度。
// 动机：dsh-ops 这类发布型插件的部分工具面是异步落地的，会话刚创建时的工具清单并不等于模型
//       看到的清单；工具能否执行也只有走完「pre-step 发布 → 模型步骤捕获 → 调用 → 结果入上下文」
//       整条链路才作数。本探针注册一个假 provider，按脚本逐步吐出工具调用，于是：
//   ① MODEL_STEP   每个模型步骤上「模型实际收到」的工具表体积、ops_/官方工具可见性、系统提示词体积
//   ② RESULT       每个被调工具的真实执行结果（成败/错误码/结果字符数），含 PTC 的嵌套派发
//   ③ TURN         整轮汇总：工具结果进入上下文的总字符数
// Native 形态的脚本里每一步都写了 ops 变体与官方对照变体（同一件事的两种做法）：ops 不可见就退到
// 官方变体。把「dsh-ops 开」与「dsh-ops 关」两轮输出并排，就是一份同脚本 A/B。
// 用法（在工作区根执行；--patch 是 launcher 级选项，须放在 app 参数之前）：
//   node source/apps/cli/lib/bin.js --profile web --patch Others/Archive/scripts/probe-scripted-agent.patch.yml --no-open --port 3099
//   环境变量：
//     PROBE_PRESETS=standard,novel-writing,ops-ptc   逐个预设各跑一轮（默认 standard）
//     PROBE_CWD=...                                   会话目录（默认本工作区根）
//     PROBE_FILE=...                                  读取样本（相对会话目录；默认 Others/Archive/scripts/cleanup-dsh-temp.mjs）
//     PROBE_GREP=junction                             grep 样本模式（在会话目录里搜）
//     PROBE_GREP_MANY=fs\\.                           大结果 grep 样本模式
//     PROBE_SETTLE_MS=6000                            会话创建后等多少毫秒再发首条提示（默认 0；真实使用里
//                                                     用户打字的间隔就是它，发布型工具面靠这段时间落地）
//   宿主在跑时请用独立 DSH_HOME 跑：make-probe-home.mjs 搭、teardown-probe-home.mjs 拆。
export const name = 'scripted-agent-probe'
export const inject = ['sessionController', 'agentPresets', 'workspaceRegistry', 'agents', 'tools', 'llm']

const PROVIDER = 'probe-scripted'
const MODEL = 'scripted'
const OFFICIAL = ['bash', 'pwsh', 'read', 'glob', 'grep', 'edit', 'write', 'apply_patch']
const TURN_TIMEOUT_MS = 120_000

function firstLine(value) {
  return String(value?.message ?? value).split('\n')[0]
}

function textOf(content) {
  return (content ?? []).filter(block => block.type === 'text').map(block => block.text).join('\n')
}

/** 一次模型调用的分块流：若干工具调用，或一段收尾文本。 */
function chunksFor(step, calls) {
  const chunks = []
  if (calls.length === 0) {
    chunks.push({ type: 'block-start', index: 0, blockType: 'text' })
    chunks.push({ type: 'text-delta', index: 0, text: 'PROBE_SCRIPTED_DONE' })
    chunks.push({ type: 'block-end', index: 0, block: { type: 'text', text: 'PROBE_SCRIPTED_DONE' } })
    chunks.push({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } })
    chunks.push({ type: 'finish', reason: { kind: 'stop' } })
    return chunks
  }
  calls.forEach((call, index) => {
    const argumentsJson = JSON.stringify(call.args)
    const id = `probe-${step}-${index}`
    chunks.push({ type: 'block-start', index, blockType: 'tool-call' })
    chunks.push({ type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: argumentsJson })
    chunks.push({ type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: argumentsJson } })
  })
  chunks.push({ type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } })
  chunks.push({ type: 'finish', reason: { kind: 'tool-calls' } })
  return chunks
}

/**
 * Native 形态预设的脚本。`keepAlive` 的步骤在目标工具不可见时改发一次无害调用把这一轮续下去，
 * 用来观察「下一步才激活」的承诺是否兑现。
 */
function nativeScript(file, grep, grepMany) {
  const opsShell = (command, description) => ({ name: 'ops_bash', args: { command, description } })
  const pwsh = (command, description) => ({ name: 'pwsh', args: { command, description } })
  return [
    {
      label: 'shell-identity',
      calls: [{
        ops: opsShell("printf 'OPS_BASH_OK\\n'; uname -s", 'probe shell identity'),
        native: pwsh("Write-Output 'NATIVE_SHELL_OK'; $PSVersionTable.PSVersion.ToString()", 'probe shell identity'),
      }],
    },
    {
      label: 'files',
      calls: [
        { ops: { name: 'ops_inspect_local_file', args: { path: file, limit: 40 } }, native: { name: 'read', args: { file_path: file, limit: 40 } } },
        { ops: { name: 'ops_glob', args: { pattern: '**/*.mjs' } }, native: { name: 'glob', args: { pattern: '**/*.mjs' } } },
        {
          ops: { name: 'ops_grep', args: { pattern: grep, path: '.', outputMode: 'content', lineNumbers: true } },
          native: { name: 'grep', args: { pattern: grep, path: '.', output_mode: 'content' } },
        },
      ],
    },
    {
      // 示意性对照：两种 shell 里「列目录」最顺手的写法各自的默认输出
      label: 'shell-list',
      calls: [{
        ops: opsShell('ls -l .', 'probe list the working directory'),
        native: pwsh('Get-ChildItem .', 'probe list the working directory'),
      }],
    },
    {
      label: 'grep-many',
      calls: [{
        ops: { name: 'ops_grep', args: { pattern: grepMany, path: '.', outputMode: 'content', lineNumbers: true } },
        native: { name: 'grep', args: { pattern: grepMany, path: '.', output_mode: 'content' } },
      }],
    },
    {
      label: 'read-full',
      calls: [{ ops: { name: 'ops_inspect_local_file', args: { path: file } }, native: { name: 'read', args: { file_path: file } } }],
    },
    {
      label: 'shell-big-output',
      calls: [{
        ops: opsShell('cat *.mjs', 'probe print every script in the working directory'),
        native: pwsh('Get-ChildItem *.mjs | Get-Content', 'probe print every script in the working directory'),
      }],
    },
    { label: 'discover', calls: [{ ops: { name: 'ops_discover_tools', args: { query: 'select:ops_stat' } } }] },
    { label: 'stat', keepAlive: true, calls: [{ ops: { name: 'ops_stat', args: { path: file } } }] },
    { label: 'stat-again', keepAlive: true, calls: [{ ops: { name: 'ops_stat', args: { path: file } } }] },
  ]
}

/**
 * PTC 形态预设的脚本：全部经 run_code 程序调用 SDK 绑定。`binding` 是该程序依赖的 SDK 名；
 * ops_* 绑定要求它出现在系统提示词的 SDK 文本里，官方绑定在 run_code-only 的呈现下默认存在。
 */
function ptcScript(file, grep) {
  const run = (code, description, binding) => ({ name: 'run_code', binding, args: { code, description } })
  return [
    {
      label: 'resident-read',
      calls: [{
        ops: run(`inspect(await tools.ops_inspect_local_file({ path: ${JSON.stringify(file)}, limit: 40 }))`, 'probe: resident OPS read', 'ops_inspect_local_file'),
        native: run(`inspect(await tools.read({ file_path: ${JSON.stringify(file)}, limit: 40 }))`, 'probe: official read binding', 'read'),
      }],
    },
    {
      label: 'bash',
      calls: [{
        ops: run("inspect(await tools.ops_bash({ command: \"printf 'OPS_BASH_OK\\\\n'; uname -s\", description: 'probe' }))", 'probe: OPS bash binding', 'ops_bash'),
        native: run("inspect(await tools.pwsh({ command: \"Write-Output 'NATIVE_SHELL_OK'\", description: 'probe' }))", 'probe: official pwsh binding', 'pwsh'),
      }],
    },
    {
      label: 'load-sdk',
      calls: [{
        ops: run("inspect(await tools.ops_load_sdk({ tools: ['grep'] }))", 'probe: select the grep SDK', 'ops_load_sdk'),
        native: run("inspect(await tools.glob({ pattern: '**/*.mjs' }))", 'probe: official glob binding', 'glob'),
      }],
    },
    {
      label: 'loaded-grep',
      calls: [{
        ops: run(`inspect(await tools.ops_grep({ pattern: ${JSON.stringify(grep)}, path: '.', outputMode: 'files_with_matches' }))`, 'probe: grep through the loaded SDK', 'ops_grep'),
        native: run(`inspect(await tools.grep({ pattern: ${JSON.stringify(grep)}, path: '.', output_mode: 'files_with_matches' }))`, 'probe: official grep binding', 'grep'),
      }],
    },
  ]
}

export function apply(ctx) {
  const presets = (process.env.PROBE_PRESETS || 'standard').split(',').map(item => item.trim()).filter(Boolean)
  const cwd = process.env.PROBE_CWD || 'D:/Tools/DeepSeek Harness'
  const file = `${cwd}/${process.env.PROBE_FILE || 'Others/Archive/scripts/cleanup-dsh-temp.mjs'}`
  const grep = process.env.PROBE_GREP || 'junction'
  const grepMany = process.env.PROBE_GREP_MANY || 'fs\\.'
  const settleMs = Number(process.env.PROBE_SETTLE_MS ?? 0)
  const deadline = Date.now() + 90_000
  const state = { step: 0, log: [] }

  // 鸭子类型的 LlmAdapter：宿主不查 instanceof，但会调基类默认方法，这里把用到的几个按基类默认行为补齐
  const adapter = {
    providerInfo: provider => ({ id: provider, name: 'Probe Scripted Model' }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({ width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }),
    listModels: async provider => [{ provider, id: MODEL, name: 'Probe Scripted Model' }],
    resolveModel: async (provider, model) => ({ provider, id: model, name: model }),
    async prepareCall(provider, model, signal) {
      return { model: await this.resolveModel(provider, model, signal), stream: options => this.stream(options) }
    },
    async * stream(options) {
      // 辅助用途的请求（如标题模型）不是脚本的一部分，直接回一段文本
      if (options.purpose !== undefined) {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'probe' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'probe' } }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const index = state.step++
      const tools = options.tools ?? []
      const system = textOf(options.messages?.[0]?.content)
      const toolChars = tools.reduce((sum, tool) => sum + (tool.description ?? '').length + JSON.stringify(tool.parameters ?? {}).length, 0)
      const names = new Set(tools.map(tool => tool.name))
      const sdkOps = [...new Set(system.match(/\bops_[a-z_]+/g) ?? [])].sort()
      const opsNames = tools.filter(tool => tool.name.startsWith('ops_')).map(tool => tool.name).sort()
      const official = OFFICIAL.map(name => `${name}=${names.has(name) ? 1 : 0}`).join(',')
      state.log.push(`MODEL_STEP\tstep=${index}\ttools=${tools.length}\ttoolChars=${toolChars}\tsystemChars=${system.length}\trequestChars=${JSON.stringify(options.messages ?? []).length}\tops=${opsNames.join(',') || '(none)'}\tofficial=${official}\tsdkOps=${sdkOps.join(',') || '(none)'}`)
      if (index === 0) {
        for (const tool of tools) {
          state.log.push(`MODEL_TOOL\t${tool.name}\tchars=${(tool.description ?? '').length + JSON.stringify(tool.parameters ?? {}).length}`)
        }
        const sdkLines = system.split('\n').filter(line => /ops_/.test(line))
        state.log.push(`SYSTEM_OPS_LINES\t${sdkLines.length}`)
        for (const line of sdkLines.slice(0, 24)) state.log.push(`SYSTEM_OPS\t${line.trim().slice(0, 220)}`)
      }
      // 模型可见 = 顶层工具表里有，且该调用依赖的 SDK 绑定也在（PTC 形态）
      const bindingVisible = call => call.binding === undefined || names.has(call.binding)
        || (call.binding.startsWith('ops_') ? system.includes(call.binding) : true)
      const visible = call => names.has(call.name) && bindingVisible(call)
      const script = names.has('run_code') ? ptcScript(file, grep) : nativeScript(file, grep, grepMany)
      const entry = script[index]
      const calls = []
      const skipped = []
      if (entry !== undefined) {
        for (const call of entry.calls) {
          const chosen = call.ops !== undefined && visible(call.ops) ? call.ops
            : call.native !== undefined && visible(call.native) ? call.native
              : undefined
          if (chosen === undefined) {
            skipped.push(`${call.ops?.binding ?? call.ops?.name}`)
            continue
          }
          state.log.push(`MODEL_CALL\tstep=${index}\t${entry.label}\t${chosen.name}\t${String(chosen.args.code ?? chosen.args.command ?? chosen.args.pattern ?? '').split('\n')[0]}`.slice(0, 240))
          calls.push(chosen)
        }
      }
      if (calls.length === 0 && skipped.length > 0) {
        state.log.push(`MODEL_CALL_SKIPPED\tstep=${index}\t${entry.label}\t${skipped.join(',')} not visible to the model`)
      }
      if (calls.length === 0 && skipped.length > 0 && entry?.keepAlive === true) {
        // 目标工具还没激活：发一个必在场的无害调用，把轮次续到下一步再看
        const keepAlive = names.has('ops_status') ? { name: 'ops_status', args: {} }
          : names.has('glob') ? { name: 'glob', args: { pattern: 'zz-probe-no-such-file' } } : undefined
        if (keepAlive !== undefined) {
          state.log.push(`MODEL_KEEPALIVE\tstep=${index}\t${keepAlive.name}`)
          calls.push(keepAlive)
        }
      }
      for (const chunk of chunksFor(index, calls)) yield chunk
    },
  }
  ctx.llm.registerAdapter([PROVIDER], adapter)

  const dump = (agent) => {
    const calls = new Map()
    let resultChars = 0
    for (const event of agent.session.snapshotEvents()) {
      const data = event.data ?? {}
      if (event.type === 'tool/call') {
        calls.set(data.callId, data.name)
      } else if (event.type === 'tool/result') {
        const name = calls.get(data.message?.toolCallId) ?? '?'
        const text = textOf(data.message?.content)
        resultChars += text.length
        const failed = data.message?.isError === true || data.error !== undefined
        state.log.push(`RESULT\tstep=${data.step}\t${name}\t${failed ? 'FAIL' : 'OK'}\tchars=${text.length}\tlines=${text.split('\n').length}\t${data.error ? `[${data.error.code ?? data.error.name}] ` : ''}${text.split('\n')[0]?.slice(0, 150) ?? ''}`)
      } else if (event.type === 'turn/end') {
        state.log.push(`TURN_END\t${JSON.stringify(data.reason ?? data).slice(0, 200)}`)
      } else if (/ptc/.test(event.type)) {
        state.log.push(`PTC_EVENT\t${event.type}\t${JSON.stringify(data).slice(0, 300)}`)
      }
    }
    state.log.push(`TURN_RESULT_CHARS\t${resultChars}`)
  }

  const waitForTurnEnd = async (agent) => {
    const until = Date.now() + TURN_TIMEOUT_MS
    while (Date.now() < until) {
      if (agent.session.snapshotEvents().some(event => event.type === 'turn/end')) return true
      await new Promise(resolve => setTimeout(resolve, 400))
    }
    return false
  }

  const visit = async (preset) => {
    let sessionId
    state.step = 0
    state.log = []
    try {
      const value = await ctx.sessionController.create({ agentPreset: preset, cwd })
      sessionId = value.sessionId
      console.log(`PRESET\t${preset}\tSESSION\tOK\t${sessionId}`)
    } catch (error) {
      console.log(`PRESET\t${preset}\tSESSION\tFAIL\t${firstLine(error)}`)
      for (const cause of error?.errors ?? []) console.log(`  CAUSE\t${firstLine(cause)}`)
      return
    }
    const agent = ctx.agents.get(sessionId)
    let phase = 'settle'
    try {
      // 发布型工具面靠这段时间异步落地
      if (settleMs > 0) await new Promise(resolve => setTimeout(resolve, settleMs))
      const before = ctx.tools.getAll(agent)
      state.log.push(`PRE_PROMPT_TOOLS\tcount=${before.length}\tops=${before.filter(tool => tool.name.startsWith('ops_')).map(tool => tool.name).sort().join(',') || '(none)'}`)
      phase = 'selectModel'
      await ctx.sessionController.selectModel({ sessionId, provider: PROVIDER, model: MODEL })
      phase = 'prompt'
      // 服务层签名是 prompt(request, signal)：消息来源（rpcId/时区）由它自己从 request 派生
      await ctx.sessionController.prompt(
        { requestId: `probe-${Date.now()}`, sessionId, mode: 'queue', content: [{ type: 'text', text: 'Run the probe.' }] },
        AbortSignal.timeout(TURN_TIMEOUT_MS),
      )
      phase = 'turn'
      if (!await waitForTurnEnd(agent)) state.log.push('TURN\tTIMEOUT')
      await new Promise(resolve => setTimeout(resolve, 800))
      dump(agent)
    } catch (error) {
      state.log.push(`RUN\tERR\t${phase}\t${firstLine(error)}`)
      for (const line of String(error?.stack ?? '').split('\n').slice(1, 7)) state.log.push(`RUN\tAT\t${line.trim().slice(0, 200)}`)
    }
    for (const line of state.log) console.log(`${preset}\t${line}`)
    try {
      await ctx.workspaceRegistry.deleteSession(sessionId, { stopActivity: true })
      console.log(`PRESET\t${preset}\tCLEANUP\tOK`)
    } catch (error) {
      console.log(`PRESET\t${preset}\tCLEANUP\tFAIL\t${firstLine(error)}`)
    }
  }

  const tick = async () => {
    try {
      const rows = await ctx.agentPresets.list()
      if (rows.length > 0) {
        console.log(`ROSTER_TOTAL\t${rows.length}`)
        console.log(`ROSTER_BROKEN\t${rows.filter(row => row.broken !== undefined).length}`)
        // roster 非空后再留 8 秒给异步接入的插件（MCP、发布型插件）完成注册
        await new Promise(resolve => setTimeout(resolve, 8000))
        for (const preset of presets) await visit(preset)
        console.log('PROBE_DONE')
        process.exit(0)
      }
    } catch (error) {
      console.log(`PROBE_ERROR\t${firstLine(error)}`)
    }
    if (Date.now() > deadline) {
      console.log('PROBE_TIMEOUT')
      process.exit(1)
    }
    setTimeout(() => { void tick() }, 500)
  }
  setTimeout(() => { void tick() }, 1500)
}
