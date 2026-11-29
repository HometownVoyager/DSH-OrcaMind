// 经 Git Data API（api.github.com，gh token 认证）推送，绕过被墙的 github.com:443。
// 用法：
//   node api-push.mjs orca [--update]   — 通用：把本地 HEAD 按快进推到 DSH-OrcaMind main（字节等价，sha 一致）
//   node api-push.mjs imagemcp "<msg>" [--update] — 把工作区 dsh-image-mcp 两文件同步到独立发布仓
import { spawnSync, execFileSync } from 'node:child_process';

const MODE = process.argv[2];
const UPDATE = process.argv.includes('--update');
const MSG = MODE === 'imagemcp' ? process.argv[3] : undefined;
const REPO = MODE === 'imagemcp' ? 'HometownVoyager/dsh-image-mcp' : 'HometownVoyager/DSH-OrcaMind';
const CWD = 'D:/Tools/DeepSeek Harness';

function gh(method, url, body) {
  const r = spawnSync('gh', ['api', '--method', method, url, '--input', '-', '-H', 'Content-Type: application/json'],
    { input: body ? JSON.stringify(body) : undefined, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`gh api ${method} ${url} → ${r.stderr.trim().slice(0, 400)}`);
  return JSON.parse(r.stdout);
}
const git = (args, input) => execFileSync('git', args, { cwd: CWD, maxBuffer: 64 * 1024 * 1024, ...(input ? { input } : {}) });

// "1795960374 +0800" → "2026-11-29T15:52:54+08:00"（保留原偏移，保证字节等价）
function isoFromGit(when) {
  const m = when.match(/^(\d+)\s+([+-])(\d{2})(\d{2})$/);
  if (!m) throw new Error('无法解析 git 时间: ' + when);
  const offMin = (m[2] === '-' ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4]));
  const wall = new Date((Number(m[1]) + offMin * 60) * 1000).toISOString().replace(/\.\d+Z$/, '');
  const sign = offMin < 0 ? '-' : '+';
  const abs = Math.abs(offMin);
  return `${wall}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

// ---- 远端现状 ----
const ref = gh('GET', `repos/${REPO}/git/ref/heads/main`);
const remoteHead = ref.object.sha;
const remoteCommit = gh('GET', `repos/${REPO}/git/commits/${remoteHead}`);
const remoteTree = remoteCommit.tree.sha;
console.log(`remote main = ${remoteHead.slice(0, 10)} tree=${remoteTree.slice(0, 10)} msg=${remoteCommit.message.split('\n')[0].slice(0, 40)}`);

let entries, treeSha, commitBody;
if (MODE === 'orca') {
  const localHead = git(['rev-parse', 'HEAD']).toString().trim();
  const raw = git(['cat-file', 'commit', localHead]);
  const sep = raw.indexOf('\n\n');
  const headers = raw.slice(0, sep).toString('utf8').split('\n');
  const message = raw.slice(sep + 2).toString('utf8'); // 含尾换行，API 原样存 → 字节等价
  const h = Object.fromEntries(headers.filter((l) => /^[a-z]+ /i.test(l)).map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
  const parents = headers.filter((l) => l.startsWith('parent ')).map((l) => l.slice(7));
  if (parents[0] !== remoteHead) throw new Error(`非快进：远端 main=${remoteHead.slice(0, 10)} 本地父=${parents[0].slice(0, 10)}`);
  // 变更集：diff-tree 列出 parent..HEAD 全部变动（行形如 `:旧模式 新模式 旧sha 新sha 状态\t路径`）
  const rows = git(['diff-tree', '-r', '--no-renames', '--no-commit-id', parents[0], localHead]).toString('utf8').trim();
  entries = rows ? rows.split('\n').map((l) => {
    const [meta, path] = l.split('\t');
    const t = meta.split(' '); // [':旧mode', '新mode', '旧sha', '新sha', '状态']
    const deleted = /^0+$/.test(t[3]);
    return deleted ? { path, sha: null } : { path, mode: t[1], sha: t[3] };
  }) : [];
  if (entries.length === 0) throw new Error('本地 HEAD 与父提交无差异，无可推送内容');
  treeSha = h.tree;
  commitBody = {
    message,
    author: { name: h.author.slice(0, h.author.indexOf(' <')), email: h.author.slice(h.author.indexOf('<') + 1, h.author.indexOf('>')), date: isoFromGit(h.author.match(/(\d+ [+-]\d{4})$/)[1]) },
    committer: { name: h.committer.slice(0, h.committer.indexOf(' <')), email: h.committer.slice(h.committer.indexOf('<') + 1, h.committer.indexOf('>')), date: isoFromGit(h.committer.match(/(\d+ [+-]\d{4})$/)[1]) },
    parents,
  };
  console.log(`local HEAD = ${localHead.slice(0, 10)} tree=${h.tree.slice(0, 10)} 变更 ${entries.length} 文件`);
} else {
  entries = ['README.md', 'server.mjs'].map((p) => ({
    path: p,
    sha: git(['hash-object', `${CWD}/Plugins/dsh-image-mcp/${p}`]).toString().trim(),
    mode: '100644',
  }));
  commitBody = { message: MSG + '\n', parents: [remoteHead] };
}

// ---- blob 上传（返回 sha 即校验，git 内容寻址；sha=null 是删除条目，跳过）----
for (const e of entries.filter((x) => x.sha)) {
  const bytes = git(['cat-file', 'blob', e.sha]);
  const res = gh('POST', `repos/${REPO}/git/blobs`, { content: bytes.toString('base64'), encoding: 'base64' });
  if (res.sha !== e.sha) throw new Error(`blob sha 不符 ${e.path}: 期望 ${e.sha} 得到 ${res.sha}`);
  console.log(`blob ok  ${e.path}  ${res.sha.slice(0, 10)}`);
}

// ---- tree ----
const tree = gh('POST', `repos/${REPO}/git/trees`, {
  base_tree: remoteTree,
  tree: entries.map((e) => ({ path: e.path, mode: e.mode, type: 'blob', sha: e.sha })),
});
if (MODE === 'orca' && tree.sha !== treeSha) throw new Error(`tree sha 不符: 期望 ${treeSha} 得到 ${tree.sha}`);
console.log(`tree ok  ${tree.sha.slice(0, 10)}`);

// ---- commit ----
const commit = gh('POST', `repos/${REPO}/git/commits`, { ...commitBody, tree: tree.sha });
console.log(`commit   ${commit.sha.slice(0, 10)}  msg=${commit.message.split('\n')[0].slice(0, 44)}`);
if (MODE === 'orca' && commit.sha !== git(['rev-parse', 'HEAD']).toString().trim()) {
  throw new Error(`commit sha 不等价: ${commit.sha} ≠ 本地 HEAD（远端会分叉，中止）`);
}

// ---- ref ----
if (UPDATE) {
  gh('PATCH', `repos/${REPO}/git/refs/heads/main`, { sha: commit.sha, force: false });
  console.log('REF-UPDATED → ' + commit.sha);
} else {
  console.log('dry-run：未更新 ref，加 --update 生效');
}
