// 诊断插件：等服务稳定后 ①打印 roster；②用指定预设各新建一个会话，报告成败与该会话
// 可见工具数（含 ops_ 前缀计数），随后把测试会话移入回收站，退出进程。
// 用途：宿主 tools API 变更后（如 0.2.3-alpha.3/alpha.4），验证新建会话不被发布型插件
//       （dsh-ops 等）炸掉——「加载全绿 ≠ 新建会话不炸」，2026-11-30 事故即此形状。
// 用法（在工作区根执行；--patch 是 launcher 级选项，须放在 app 参数之前）：
//   node source/apps/cli/lib/bin.js --profile web --patch Others/Archive/scripts/probe-session-create.patch.yml --no-open --port 3099
//   环境变量：PROBE_PRESETS=standard,ops-ptc（默认 standard）；PROBE_CWD=会话目录（默认本工作区根）
export const name = 'session-create-probe'
export const inject = ['sessionController', 'agentPresets', 'workspaceRegistry', 'agents', 'tools']

function firstLine(value) {
  return String(value?.message ?? value).split('\n')[0]
}

export function apply(ctx) {
  const presets = (process.env.PROBE_PRESETS || 'standard').split(',').map(s => s.trim()).filter(Boolean)
  const cwd = process.env.PROBE_CWD || 'D:/Tools/DeepSeek Harness'
  const deadline = Date.now() + 60_000

  const createOne = async (preset) => {
    let sessionId
    try {
      const value = await ctx.sessionController.create({ agentPreset: preset, cwd })
      sessionId = value.sessionId
      let toolSummary = 'tools=n/a'
      try {
        const agent = ctx.agents.get(sessionId)
        const names = ctx.tools.getAll(agent).map(tool => tool.name)
        const ops = names.filter(name => name.startsWith('ops_')).length
        toolSummary = `tools=${names.length}\tops_=${ops}`
      } catch (error) {
        toolSummary = `tools=ERR\t${firstLine(error)}`
      }
      console.log(`SESSION_CREATE\t${preset}\tOK\t${sessionId}\t${toolSummary}`)
    } catch (error) {
      console.log(`SESSION_CREATE\t${preset}\tFAIL\t${firstLine(error)}`)
      for (const cause of error?.errors ?? []) console.log(`  CAUSE\t${firstLine(cause)}`)
    }
    if (sessionId === undefined) return
    try {
      await ctx.workspaceRegistry.deleteSession(sessionId, { stopActivity: true })
      console.log(`SESSION_CLEANUP\t${sessionId}\tOK`)
    } catch (error) {
      console.log(`SESSION_CLEANUP\t${sessionId}\tFAIL\t${firstLine(error)}`)
    }
  }

  const tick = async () => {
    try {
      const rows = await ctx.agentPresets.list()
      if (rows.length > 0) {
        for (const row of rows) {
          console.log(`ROSTER\t${row.id}\t${row.broken === undefined ? 'ok' : `BROKEN: ${firstLine(row.broken)}`}`)
        }
        console.log(`ROSTER_TOTAL\t${rows.length}`)
        console.log(`ROSTER_BROKEN\t${rows.filter(row => row.broken !== undefined).length}`)
        // roster 非空后再留 8 秒给异步接入的插件（MCP、发布型插件）完成注册
        await new Promise(resolve => setTimeout(resolve, 8000))
        for (const preset of presets) await createOne(preset)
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
