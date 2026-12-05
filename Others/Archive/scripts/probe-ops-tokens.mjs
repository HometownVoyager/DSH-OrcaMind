// 诊断插件：不经模型，量化 dsh-ops 在当前 DSH 组合里的「token 账」与可用性。
// 对每个指定预设新建一个会话，然后：
//   ① TOOLS      模型可见工具清单 + 每个工具的 description/parameters 字符数（提示词里的硬成本）
//   ② OFFICIAL   官方工具是否仍可见（bash=Windows 下的 PowerShell、read/glob/grep/edit/write/apply_patch）
//   ③ PROMPT     系统提示词分节体积，点名 dsh-ops 注入的段
//   ④ EXEC       经 ctx.tools.execute() 走完整策略管线真实执行：ops_* 变体 + 官方对照变体
//                （同一预设里谁可见就执行谁），报告成败/耗时/结果字符数——这是「工具真的能跑」的证据，
//                不消耗任何模型额度。
// 用法（在工作区根执行；--patch 是 launcher 级选项，须放在 app 参数之前）：
//   node source/apps/cli/lib/bin.js --profile web --patch Others/Archive/scripts/probe-ops-tokens.patch.yml --no-open --port 3099
//   环境变量：
//     PROBE_PRESETS=standard,novel-writing        盘点哪些预设（默认 standard）
//     PROBE_EXEC_PRESETS=standard,novel-writing   其中对哪些预设执行 ④（默认同 PROBE_PRESETS）
//     PROBE_NO_EXEC=1                             只盘点不执行
//     PROBE_CWD=...                               会话目录（默认本工作区根）
//     PROBE_DIR=.  PROBE_FILE=<相对路径>            glob/grep/read 的样本目录与文件（相对会话目录）
//     PROBE_GREP=junction                         grep 样本模式
//   A/B 对照：追加 --patch Others/Archive/scripts/probe-disable-dsh-ops.patch.yml 再跑一遍，
//   两份输出相减即 dsh-ops 带来的提示词/工具 schema 增量。
// 局限：①②③是「会话刚创建」那一刻的快照——发布型插件的工具面是异步落地的（dsh-ops 的文件工具
//   要等原生 worker 起来），要看模型步骤上真实的工具面与执行结果，用 probe-scripted-agent。
// 注意：宿主在跑时不要让探针共用 ~/.dsh（providers-hub 的 state/签到文件会被第二实例踩写），
//       用独立 DSH_HOME 跑：make-probe-home.mjs 搭、teardown-probe-home.mjs 拆。
export const name = 'ops-tokens-probe'
export const inject = ['sessionController', 'agentPresets', 'workspaceRegistry', 'agents', 'tools', 'systemPrompt']

const OFFICIAL = ['bash', 'read', 'glob', 'grep', 'edit', 'write', 'apply_patch', 'run_code']
const EXEC_TIMEOUT_MS = 240_000

function firstLine(value) {
  return String(value?.message ?? value).split('\n')[0]
}

function list(name) {
  return (process.env[name] ?? '').split(',').map(item => item.trim()).filter(Boolean)
}

function makePlan(cwd, sampleDir, sampleFile, grep) {
  const file = `${cwd}/${sampleFile}`
  // Windows 组合里官方 shell 工具是 pwsh（没有 bash 行）：两列都写上，执行时谁可见调谁
  const nativeShell = (command, ...rest) => [{ tool: 'pwsh', args: { command, description: 'probe' } }, { tool: 'bash', args: { command, description: 'probe' } }, ...rest]
  const opsShell = command => ({ tool: 'ops_bash', args: { command, description: 'probe' } })
  return [
    {
      label: 'shell-identity',
      ops: opsShell("printf 'OPS_BASH_OK\\n'; uname -s; pwd"),
      native: nativeShell("Write-Output 'NATIVE_SHELL_OK'; $PSVersionTable.PSVersion.ToString(); (Get-Location).Path"),
    },
    {
      label: 'ls-names',
      ops: opsShell(`ls -1 "${sampleDir}"`),
      native: nativeShell(`Get-ChildItem -Name "${sampleDir}"`),
    },
    {
      label: 'ls-long',
      ops: opsShell(`ls -la "${sampleDir}"`),
      native: nativeShell(`Get-ChildItem -Force "${sampleDir}" | Select-Object Mode,Length,Name | Format-Table -AutoSize`),
    },
    {
      label: 'read-file',
      ops: { tool: 'ops_inspect_local_file', args: { path: file } },
      native: { tool: 'read', args: { file_path: file } },
    },
    {
      label: 'read-range',
      ops: { tool: 'ops_inspect_local_file', args: { path: file, offset: 1, limit: 40 } },
      native: { tool: 'read', args: { file_path: file, offset: 1, limit: 40 } },
    },
    {
      label: 'glob',
      ops: { tool: 'ops_glob', args: { pattern: '**/*.mjs', path: sampleDir } },
      native: { tool: 'glob', args: { pattern: '**/*.mjs', path: sampleDir } },
    },
    {
      label: 'grep-files',
      ops: { tool: 'ops_grep', args: { pattern: grep, path: sampleDir, outputMode: 'files_with_matches' } },
      native: { tool: 'grep', args: { pattern: grep, path: sampleDir, output_mode: 'files_with_matches' } },
    },
    {
      label: 'grep-content',
      ops: { tool: 'ops_grep', args: { pattern: grep, path: sampleDir, outputMode: 'content', lineNumbers: true } },
      native: { tool: 'grep', args: { pattern: grep, path: sampleDir, output_mode: 'content' } },
    },
    {
      // PTC 类预设顶层只有 run_code：常驻 API 直接可用，加载器不需要模型步骤即可验证返回形状
      label: 'ptc-resident-read',
      ops: {
        tool: 'run_code',
        args: {
          code: `inspect(await tools.ops_inspect_local_file({ path: ${JSON.stringify(file)}, limit: 20 }))`,
          description: 'probe: read a file through the resident OPS SDK binding',
        },
      },
      native: {
        tool: 'run_code',
        args: {
          code: `inspect(await tools.read({ file_path: ${JSON.stringify(file)}, limit: 20 }))`,
          description: 'probe: read a file through the official SDK binding',
        },
      },
    },
    {
      label: 'ptc-load-sdk',
      ops: {
        tool: 'run_code',
        args: {
          code: "inspect(await tools.ops_load_sdk({ tools: ['grep'] }))",
          description: 'probe: select the grep SDK for the next model step',
        },
      },
    },
  ]
}

export function apply(ctx) {
  const presets = list('PROBE_PRESETS')
  const execPresets = new Set(list('PROBE_EXEC_PRESETS').length > 0 ? list('PROBE_EXEC_PRESETS') : presets)
  const noExec = process.env.PROBE_NO_EXEC === '1'
  const cwd = process.env.PROBE_CWD || 'D:/Tools/DeepSeek Harness'
  const plan = makePlan(
    cwd,
    process.env.PROBE_DIR || 'Others/Archive/scripts',
    process.env.PROBE_FILE || 'Others/Archive/scripts/cleanup-dsh-temp.mjs',
    process.env.PROBE_GREP || 'junction',
  )
  const deadline = Date.now() + 90_000
  let callSeq = 0

  const textOf = result => (result?.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('\n')

  const runCall = async (agent, tool, args) => {
    const started = Date.now()
    const id = `probe-${++callSeq}`
    try {
      const batch = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id, name: tool, arguments: JSON.stringify(args) }],
        signal: AbortSignal.timeout(EXEC_TIMEOUT_MS),
        agent,
      })
      const result = batch.results[0]?.result
      if (result === undefined) return { isError: true, chars: 0, ms: Date.now() - started, head: 'no result' }
      const text = textOf(result)
      return {
        isError: result.isError === true,
        chars: text.length,
        ms: Date.now() - started,
        head: `${result.error?.info ? `[${result.error.info.code}] ` : ''}${text.split('\n').slice(0, 3).join(' | ')}`,
      }
    } catch (error) {
      return { isError: true, chars: 0, ms: Date.now() - started, head: `THREW ${firstLine(error)}` }
    }
  }

  const inventory = async (preset, agent) => {
    let defs
    try {
      defs = ctx.tools.getAll(agent)
    } catch (error) {
      console.log(`PRESET\t${preset}\tTOOLS\tERR\t${firstLine(error)}`)
      return
    }
    const byName = new Map(defs.map(def => [def.name, def]))
    let desc = 0
    let schema = 0
    let opsDesc = 0
    let opsSchema = 0
    for (const def of defs) {
      const d = (def.description ?? '').length
      const s = JSON.stringify(def.parameters ?? {}).length
      desc += d
      schema += s
      const isOps = def.name.startsWith('ops_') || def.name === 'run_code'
      if (isOps) {
        opsDesc += d
        opsSchema += s
      }
      const props = Object.keys(def.parameters?.properties ?? {}).join(',')
      console.log(`TOOL\t${preset}\t${def.name}\tdesc=${d}\tschema=${s}\tprops=${props}${isOps ? '\tOPS' : ''}`)
    }
    console.log(`PRESET\t${preset}\tTOOLS_SIZE\tcount=${defs.length}\tdesc=${desc}\tschema=${schema}\ttotal=${desc + schema}\topsDesc=${opsDesc}\topsSchema=${opsSchema}`)
    console.log(`PRESET\t${preset}\tOPS_NAMES\t${defs.filter(def => def.name.startsWith('ops_')).map(def => def.name).sort().join(',') || '(none)'}`)
    console.log(`PRESET\t${preset}\tOFFICIAL\t${OFFICIAL.map(name => `${name}=${byName.has(name) ? 'VISIBLE' : 'hidden'}`).join(' ')}`)

    try {
      const assembly = await ctx.systemPrompt.assemble({ scope: agent })
      const sections = assembly.sections.map(section => ({ name: section.name, chars: (section.text ?? '').length }))
      const sectionChars = sections.reduce((sum, section) => sum + section.chars, 0)
      const contextChars = assembly.contexts.reduce((sum, entry) => sum + (entry.text ?? '').length, 0)
      const toolChars = assembly.tools.reduce((sum, tool) => sum + (tool.description ?? '').length + JSON.stringify(tool.parameters ?? {}).length, 0)
      const opsSections = sections.filter(section => /ops/i.test(section.name))
      console.log(`PRESET\t${preset}\tPROMPT\tsections=${sections.length}\tsectionChars=${sectionChars}\tcontextChars=${contextChars}\ttoolChars=${toolChars}\ttoolsInPrompt=${assembly.tools.length}`)
      for (const section of opsSections) console.log(`SECTION\t${preset}\t${section.name}\tchars=${section.chars}\tOPS`)
      for (const section of [...sections].sort((a, b) => b.chars - a.chars).slice(0, 12)) {
        if (!/ops/i.test(section.name)) console.log(`SECTION\t${preset}\t${section.name}\tchars=${section.chars}`)
      }
    } catch (error) {
      console.log(`PRESET\t${preset}\tPROMPT\tERR\t${firstLine(error)}`)
    }
  }

  const executePlan = async (preset, agent) => {
    const visible = new Set(ctx.tools.getAll(agent).map(def => def.name))
    for (const item of plan) {
      for (const arm of ['ops', 'native']) {
        // 一个变体可以给多个候选（如 pwsh/bash），谁可见就执行谁
        const candidates = [item[arm] ?? []].flat()
        if (candidates.length === 0) continue
        const call = candidates.find(candidate => visible.has(candidate.tool))
        if (call === undefined) {
          console.log(`EXEC\t${preset}\t${item.label}\t${arm.toUpperCase()}\tSKIP\t${candidates.map(candidate => candidate.tool).join('/')} not visible`)
          continue
        }
        const outcome = await runCall(agent, call.tool, call.args)
        console.log(`EXEC\t${preset}\t${item.label}\t${arm.toUpperCase()}\t${call.tool}\t${outcome.isError ? 'FAIL' : 'OK'}\tchars=${outcome.chars}\tms=${outcome.ms}\t${outcome.head.slice(0, 160)}`)
      }
    }
  }

  const visit = async (preset) => {
    let sessionId
    try {
      const value = await ctx.sessionController.create({ agentPreset: preset, cwd })
      sessionId = value.sessionId
      console.log(`PRESET\t${preset}\tSESSION\tOK\t${sessionId}`)
    } catch (error) {
      console.log(`PRESET\t${preset}\tSESSION\tFAIL\t${firstLine(error)}`)
      for (const cause of error?.errors ?? []) console.log(`  CAUSE\t${firstLine(cause)}`)
      return
    }
    try {
      const agent = ctx.agents.get(sessionId)
      await inventory(preset, agent)
      if (!noExec && execPresets.has(preset)) await executePlan(preset, agent)
    } catch (error) {
      console.log(`PRESET\t${preset}\tPROBE\tERR\t${firstLine(error)}`)
    }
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
        for (const row of rows.filter(row => row.broken !== undefined)) console.log(`ROSTER\t${row.id}\tBROKEN: ${firstLine(row.broken)}`)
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
