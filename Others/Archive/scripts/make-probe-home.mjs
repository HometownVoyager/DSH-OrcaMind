// 隔离探针环境（搭）：克隆一份独立的 DSH_HOME，供探针在「宿主正在运行」时使用。
// 为什么需要：探针若与运行中的实例共用 ~/.dsh，第二个进程会同时加载并可能回写 providers-hub 的
//   state/签到文件、凭据、会话库（2026-12-05 实测： providers-hub 的 state.json / auto-checkin.json
//   正被 3080 实例实时写入），还有 8326 网关端口冲突。独立 DSH_HOME 下这些全部落到副本里。
// 做了什么：
//   - profile 的小文件逐个拷贝（package.json / cordis.patch.yml / compatibility.json / pnpm-*.yaml），
//     凭据、会话、插件状态一概不带；
//   - bundles 里摘掉与工具面无关、但带进程级副作用或监听端口的插件（PROBE_DROP_BUNDLES 可改）；
//   - node_modules 用「逐条目 junction / 文件副本」做影子目录：真实 node_modules 顶层目录本身不被
//     挂链接，宿主启动期的任何写入都落不进真实 profile；
//   - 副本里把 session-log-deepseek 关掉（不产生任何上传）。
// 用法（在工作区根执行）：
//   node Others/Archive/scripts/make-probe-home.mjs <home 目录> <会话工作目录> [--keep-all]
//   目录建议都放在 Dependency/tmp 下（如 Dependency/tmp/<名>/home 与 /work）；DSH_HOME 必须在会话
//   工作目录之外（dsh-ops 每次调用都检查这条边界）。
//   搭好后： DSH_HOME=<home> node source/apps/cli/lib/bin.js --profile web --patch <探针.patch.yml> --no-open --port 3099
//   用完：     node Others/Archive/scripts/teardown-probe-home.mjs <home 的上级目录>
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const keepAll = args.includes('--keep-all')
const positional = args.filter(arg => !arg.startsWith('--'))
if (positional.length < 2) {
  console.error('usage: node make-probe-home.mjs <home 目录> <会话工作目录> [--keep-all]')
  process.exit(2)
}
const home = path.resolve(positional[0])
const work = path.resolve(positional[1])
const real = path.join(process.env.DSH_PROFILE ?? path.join(process.env.USERPROFILE, '.dsh', 'profiles', 'web'))
const workspace = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const defaultDrop = [
  'dsh-providers-hub',
  'dsh-antigravity',
  'dsh-doubao-image-free',
  '@deepseek-ai/dsh-experimental-auto-review',
  '@deepseek-ai/dsh-experimental-voice-input-bundle',
  '@dsh-external/dsh-desktop-notifier',
  '@dsh-external/dsh-auto-continue',
  '@local/dsh-step-fpga',
  '@local/dsh-preset-menu-compress',
]
const drop = new Set(keepAll ? [] : (process.env.PROBE_DROP_BUNDLES ?? defaultDrop.join(',')).split(',').map(item => item.trim()).filter(Boolean))
const scratch = path.join(workspace, 'Dependency', 'tmp') + path.sep
for (const target of [home, work]) {
  if (!target.startsWith(scratch)) throw new Error(`refusing to create a probe environment outside Dependency/tmp: ${target}`)
}
if (fs.existsSync(home)) throw new Error(`home already exists: ${home}`)

const dir = path.join(home, 'profiles', 'web')
fs.mkdirSync(dir, { recursive: true })
fs.mkdirSync(work, { recursive: true })

const pkg = JSON.parse(fs.readFileSync(path.join(real, 'package.json'), 'utf8'))
const bundles = pkg.dsh.profile.bundles
const kept = bundles.filter(bundle => !drop.has(bundle))
pkg.dsh.profile.bundles = kept
fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
for (const file of ['compatibility.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
  fs.copyFileSync(path.join(real, file), path.join(dir, file))
}
const original = fs.readFileSync(path.join(real, 'cordis.patch.yml'), 'utf8')
const patch = original.replace(
  /(id: session-log-deepseek\r?\n\s+name: "@deepseek-ai\/dsh-session-log-deepseek"\r?\n\s+config:\r?\n\s+enabled: )true/,
  '$1false',
)
if (patch === original) throw new Error('session-log-deepseek block not found in the profile patch')
fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), patch)

const realModules = path.join(real, 'node_modules')
const shadow = path.join(dir, 'node_modules')
fs.mkdirSync(shadow)
let links = 0
let files = 0
for (const entry of fs.readdirSync(realModules, { withFileTypes: true })) {
  const source = path.join(realModules, entry.name)
  const target = path.join(shadow, entry.name)
  if (entry.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(source), target, 'junction')
    links++
  } else if (entry.isDirectory()) {
    fs.symlinkSync(source, target, 'junction')
    links++
  } else if (entry.isFile()) {
    fs.copyFileSync(source, target)
    files++
  }
}
console.log(`HOME\t${home}`)
console.log(`WORK\t${work}`)
console.log(`BUNDLES\t${kept.join(' | ')}`)
console.log(`DROPPED\t${bundles.filter(bundle => drop.has(bundle)).join(' | ') || '(none)'}`)
console.log(`NODE_MODULES_SHADOW\tlinks=${links}\tfiles=${files}`)
