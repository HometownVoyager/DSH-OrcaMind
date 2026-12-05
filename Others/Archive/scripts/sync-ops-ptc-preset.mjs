// 维护脚本：把 dsh-ops 的 presets/ops-ptc.patch.yml 重新生成为
// 「宿主上游 ptc 预设逐字副本 + ops-ptc 身份行」。
//
// 何时需要：dsh-ops 的 ops-ptc 预设是从某个宿主版本的 @deepseek-ai/dsh-web-app/presets/ptc.patch.yml
// 逐字抄来的（见该文件头）。DSH 升级后若上游改了 ptc 预设，副本就会引用已不存在的组件——
// 症状是 ROSTER 里 ops-ptc 为 BROKEN: tool-executor-ptc ... never started，该预设新建会话失败
// （2026-12-05 升 0.2.3-alpha.4 时发生：上游已把 tool-executor-ptc 换成 tool-registry-ptc）。
// dsh-ops 源码仓有 scripts/sync-preset-ops-ptc.mjs 做同样的事，但 tgz 发行包不带，故本地等价实现。
//
// 用法（在工作区根执行）：
//   node Others/Archive/scripts/sync-ops-ptc-preset.mjs \
//     source/packages/bundle/web-app/presets/ptc.patch.yml \
//     Plugins/dsh-ops/presets/ops-ptc.patch.yml \
//     <旧副本的备份路径>
//
// 之后用 probe-session-create 探针复核（ROSTER_BROKEN 应为 0、ops-ptc 会话可创建）。
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const [upstreamPath, copyPath, backupPath] = process.argv.slice(2)
if (!upstreamPath || !copyPath || !backupPath) {
  console.error('usage: node sync-ops-ptc-preset.mjs <upstream ptc.patch.yml> <ops-ptc.patch.yml> <backup path>')
  process.exit(1)
}
const upstreamBytes = readFileSync(upstreamPath)
const sha = createHash('sha256').update(upstreamBytes).digest('hex')
copyFileSync(copyPath, backupPath)

const lines = upstreamBytes.toString('utf8').split('\n')
let i = 0
while (lines[i].startsWith('#')) i++
let body = lines.slice(i).join('\n')
const swap = (from, to) => {
  if (!body.includes(from)) throw new Error('anchor not found: ' + JSON.stringify(from))
  body = body.replace(from, to)
}
swap('    - id: preset-ptc' + '\n', '    - id: preset-ops-ptc' + '\n')
swap(
  '        id: ptc' + '\n' + '        order: 2' + '\n',
  '        id: ops-ptc' + '\n'
    + "        name: 'OPS (PTC)'" + '\n'
    + '        description: 代码驱动的 PTC 工具面，由 dsh-ops 的 ops_* 工具扩展。' + '\n'
    + '        order: 6' + '\n',
)
const header = [
  '# Generated file: do not edit by hand. Regenerate it from the installed',
  '# host bundle with:',
  '#   node scripts/sync-preset-ops-ptc.mjs',
  '#',
  '# Source: @deepseek-ai/dsh-web-app/presets/ptc.patch.yml',
  '# Source sha256: ' + sha,
  '#',
  '# The patch below is the upstream preset byte for byte, except that the row',
  '# id, preset id, name, description and order are the ops-ptc identity.',
  '',
].join('\n')
// 头注释与正文之间保留一个空行（原副本格式）
writeFileSync(copyPath, header + '\n' + body)
console.log('source sha256 ' + sha)
console.log('backup       ' + backupPath)
console.log('written      ' + copyPath)
