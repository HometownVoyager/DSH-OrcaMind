// 隔离探针环境（拆）：安全删除 make-probe-home.mjs 搭出的目录。
// 纪律：Windows 上递归删除会穿过 junction 删到目标（2026-10-18 事故同型）。这里的影子 node_modules
//   里全是 junction，所以顺序是：先摘掉树内全部链接 → 复核真实 profile 的 node_modules 条目数不变
//   → 复核树内链接归零 → 才 rmSync。
// 用法（在工作区根执行）：
//   node Others/Archive/scripts/teardown-probe-home.mjs <home 的上级目录>
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(process.argv[2] ?? '')
const workspace = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))
const scratch = path.join(workspace, 'Dependency', 'tmp')
const realModules = path.join(process.env.DSH_PROFILE ?? path.join(process.env.USERPROFILE, '.dsh', 'profiles', 'web'), 'node_modules')
if (process.argv[2] === undefined || root === scratch || !root.startsWith(scratch + path.sep)) {
  console.error('refusing to tear down anything that is not a proper subdirectory of Dependency/tmp')
  process.exit(2)
}
if (!fs.existsSync(root)) {
  console.log(`ABSENT\t${root}`)
  process.exit(0)
}

const countEntries = dir => fs.readdirSync(dir).length
const walk = (dir, onLink) => {
  let links = 0
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      links++
      onLink?.(full)
    } else if (entry.isDirectory()) {
      links += walk(full, onLink)
    }
  }
  return links
}

const before = { top: countEntries(realModules), pnpm: countEntries(path.join(realModules, '.pnpm')) }
const detached = walk(root, full => {
  try {
    fs.unlinkSync(full)
  } catch {
    fs.rmdirSync(full)
  }
})
const remaining = walk(root)
const after = { top: countEntries(realModules), pnpm: countEntries(path.join(realModules, '.pnpm')) }
console.log(`DETACHED\t${detached}`)
console.log(`REMAINING_LINKS\t${remaining}`)
console.log(`REAL_NODE_MODULES\tbefore=${JSON.stringify(before)}\tafter=${JSON.stringify(after)}`)
if (remaining !== 0) throw new Error('links remain inside the probe home; refusing recursive removal')
if (before.top !== after.top || before.pnpm !== after.pnpm) throw new Error('real node_modules entry count changed; investigate before deleting anything')
fs.rmSync(root, { recursive: true, force: true })
console.log(`REMOVED\t${root}\texists=${fs.existsSync(root)}`)
