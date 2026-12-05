// 维护脚本：盘点 / 清空 %TEMP% 下的 dsh-* 全家族（DSH 与各插件的运行时临时物）。
//
// 背景：每次启动会泄漏空目录（dsh-jet-hub-* / dsh-officeace-* / dsh-home-model-catalog-* /
// dsh-codearts-cache-* / dsh-autoclaw-* 各一个），dsh-workspace-changes-* 还会积累工作区变更快照
// （2026-12-05 实测 29118 个目录 / 340MB）。DSH 停机时清理是安全的，之后会重新积累。
//
// 用法：
//   node Others/Archive/scripts/cleanup-dsh-temp.mjs            只盘点（dry-run），不删任何东西
//   node Others/Archive/scripts/cleanup-dsh-temp.mjs --delete   先摘链接并核对目标，再清空
//
// 安全要点（2026-10-18 事故教训：递归删除穿过 junction 会删掉目标内容）：
//   - 树内的 junction / 符号链接一律先用 unlink / rmdir 摘除链接本身，绝不触及目标；
//     2026-12-05 就发现过 dsh-ph-baseline/node_modules -> providers-hub 真实 node_modules 的悬存链接。
//   - 服务在听 3080/3099 时拒绝执行删除。
import { lstatSync, readdirSync, readlinkSync, rmSync, rmdirSync, unlinkSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const deleteMode = process.argv.includes('--delete')
const temp = tmpdir()

function lstatOrUndefined(path) {
  try { return lstatSync(path) } catch { return undefined }
}

function listening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    socket.setTimeout(800)
    socket.on('connect', () => { socket.destroy(); resolve(true) })
    socket.on('timeout', () => { socket.destroy(); resolve(false) })
    socket.on('error', () => resolve(false))
  })
}

function detachLink(link) {
  try { unlinkSync(link) } catch { rmdirSync(link) }
}

/** 递归求大小；遇到的链接只记录、不跟随。 */
function measure(dir, depth, links) {
  let total = 0
  let names
  try { names = readdirSync(dir) } catch { return 0 }
  for (const name of names) {
    const full = join(dir, name)
    const st = lstatOrUndefined(full)
    if (st === undefined) continue
    if (st.isSymbolicLink()) { links.push(full); continue }
    if (st.isDirectory()) {
      if (depth < 12) total += measure(full, depth + 1, links)
      continue
    }
    total += st.size
  }
  return total
}

const mb = n => (n / 1048576).toFixed(1) + ' MB'
const entries = []
const links = []
let emptyDirs = 0
let bytes = 0
for (const name of readdirSync(temp)) {
  if (!name.startsWith('dsh-')) continue
  const full = join(temp, name)
  const st = lstatOrUndefined(full)
  if (st === undefined) continue
  if (st.isSymbolicLink()) { links.push(full); entries.push({ full, kind: 'link', family: name, size: 0 }); continue }
  if (!st.isDirectory()) {
    const size = st.size
    bytes += size
    entries.push({ full, kind: 'file', family: name, size })
    continue
  }
  const size = measure(full, 0, links)
  bytes += size
  if (size === 0 && readdirSync(full).length === 0) emptyDirs += 1
  entries.push({ full, kind: 'dir', family: name.replace(/^(dsh-[a-z]+).*/, '$1'), size })
}

const byFamily = new Map()
for (const entry of entries) {
  const row = byFamily.get(entry.family) ?? { count: 0, bytes: 0 }
  row.count += 1
  row.bytes += entry.size
  byFamily.set(entry.family, row)
}
console.log('temp dir   ' + temp)
console.log('entries    ' + entries.length + ' (empty dirs ' + emptyDirs + ')')
console.log('size       ' + mb(bytes))
console.log('links      ' + links.length)
for (const link of links) console.log('  LINK ' + link)
console.log('--- families by size ---')
for (const [family, row] of [...byFamily].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 25)) {
  console.log('  ' + mb(row.bytes).padStart(10) + '  ' + String(row.count).padStart(6) + '  ' + family)
}

if (!deleteMode) {
  console.log('dry-run: nothing deleted (pass --delete to clean)')
  process.exit(0)
}

if (await listening(3080) || await listening(3099)) {
  console.log('ABORT: a DSH service is listening on 3080/3099; stop it first.')
  process.exit(1)
}

// 1. 先摘全部链接，并逐个核对目标条目数不变
for (const link of links) {
  let target
  try { target = readlinkSync(link) } catch { target = undefined }
  const before = target === undefined ? undefined : safeCount(target)
  detachLink(link)
  const after = target === undefined ? undefined : safeCount(target)
  console.log('detached  ' + link + '  target entries ' + before + ' -> ' + after)
  if (before !== after) {
    console.log('ABORT: link target changed unexpectedly.')
    process.exit(1)
  }
}

// 2. 再删其余条目
let dirs = 0
let files = 0
const failed = []
for (const entry of entries) {
  if (entry.kind === 'link') continue
  try {
    if (entry.kind === 'dir') { rmSync(entry.full, { recursive: true, force: true }); dirs += 1 } else { unlinkSync(entry.full); files += 1 }
  } catch (error) {
    failed.push(entry.full + ': ' + error.code)
  }
}
console.log('removed   dirs=' + dirs + ' files=' + files + ' failed=' + failed.length)
for (const line of failed.slice(0, 20)) console.log('  FAILED ' + line)
console.log('left      ' + readdirSync(temp).filter(name => name.startsWith('dsh-')).length)

function safeCount(dir) {
  try { return readdirSync(dir).length } catch { return -1 }
}
