/**
 * 通过 GitHub API 推送（绕开 git push，因为 github.com 域名被 DNS 污染）。
 *
 * ⚠️ 这里用 Node 而不是 python/bash 生成 JSON，是为了**编码安全**：
 * 之前用 `python -c "... sys.stdin.read() ..."` 把提交信息塞进 JSON，
 * 结果中文被按 GBK 解码，GitHub 上显示成"寮曟搸鍔í²..."一堆乱码。
 * Node 的 stdin/文件默认就是 UTF-8，而且 JSON.stringify 会正确转义。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const REPO = 'xiaoou6630/berlin-moscow-xiangqi';
const FROM = process.argv[2] ?? 'HEAD~1';
const TO = process.argv[3] ?? 'HEAD';

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20 }).trim();
const gh = (args, input) => {
  const out = execFileSync('gh', args, { input, encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.trim();
};

// 1. 远端当前 head
const remote = JSON.parse(gh(['api', `repos/${REPO}/commits/main`]));
const baseCommit = remote.sha;
const baseTree = remote.commit.tree.sha;
console.log(`远端 main: ${baseCommit}`);
console.log(`base tree: ${baseTree}`);

// 2. 改动文件（用本地等价提交做 diff）
const files = sh('git', ['diff', '--name-only', FROM, TO]).split('\n').filter(Boolean);
if (!files.length) { console.log('没有改动'); process.exit(0); }
console.log('改动文件:'); files.forEach((f) => console.log('  ' + f));

// 3. 建 blob
const items = [];
for (const f of files) {
  const b64 = readFileSync(f).toString('base64');
  const body = JSON.stringify({ content: b64, encoding: 'base64' });
  const res = JSON.parse(gh(['api', `repos/${REPO}/git/blobs`, '--method', 'POST', '--input', '-'], body));
  console.log(`  ${f} -> ${res.sha.slice(0, 8)}`);
  items.push({ path: f, mode: '100644', type: 'blob', sha: res.sha });
}

// 4. 建 tree
const treeBody = JSON.stringify({ base_tree: baseTree, tree: items });
const newTree = JSON.parse(gh(['api', `repos/${REPO}/git/trees`, '--method', 'POST', '--input', '-'], treeBody)).sha;
console.log(`tree: ${newTree}`);

// 5. 建 commit（消息从 git 读，全程 UTF-8）
const message = sh('git', ['log', '-1', '--format=%B', TO]);
const commitBody = JSON.stringify({ message, tree: newTree, parents: [baseCommit] });
const newCommit = JSON.parse(gh(['api', `repos/${REPO}/git/commits`, '--method', 'POST', '--input', '-'], commitBody)).sha;
console.log(`commit: ${newCommit}`);

// 6. 更新 ref
const refBody = JSON.stringify({ sha: newCommit, force: false });
gh(['api', `repos/${REPO}/git/refs/heads/main`, '--method', 'PATCH', '--input', '-'], refBody);
console.log(`main -> ${newCommit}`);

// 7. 验证编码
const check = JSON.parse(gh(['api', `repos/${REPO}/commits/${newCommit}`]));
const firstLine = check.commit.message.split('\n')[0];
console.log(`\n验证提交信息首行: ${firstLine}`);
const bad = /[\uFFFD]|锛|鈥|寮|鎵|涓/.test(firstLine);
console.log(bad ? '✗ 仍有乱码' : '✓ 编码正常');
