/**
 * 构建产物完整性校验 —— 在 vite build 之后运行，阻止部署「缺 chunk」的 dist。
 *
 * 背景：Cloudflare Workers / Netlify 等平台每次部署都会整体替换静态资源。如果构建
 * 因为内存不足、磁盘中断或上传截断少写了一部分懒加载 chunk，index.html 仍会引用它，
 * 用户点开对应 App 就得到 "Failed to fetch dynamically imported module"。
 * 这里从 index.html 出发遍历所有 JS 引用，任何一个被引用文件不存在就让构建失败。
 */
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

const dist = resolve(process.argv[2] || 'dist');
const isFile = async path => {
  try { return (await stat(path)).isFile(); } catch { return false; }
};

const indexPath = join(dist, 'index.html');
let html;
try {
  html = await readFile(indexPath, 'utf8');
} catch {
  console.error(`[verify-build] 找不到 ${indexPath}，构建没有完成。`);
  process.exit(1);
}

const startRefs = [];
for (const match of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)) startRefs.push(match[1]);

/**
 * 已知不会被真正 fetch 的库内兜底字符串。这些路径是依赖的默认配置/Node 端候选名，
 * 应用在对应功能里始终显式传入替代实现；若未来某条真的需要在运行时加载，
 * 请把文件放进 public/ 对应目录让它随构建进入 dist，而不是删这里的条目。
 */
const ALLOW_MISSING = new Set([
  // pdf.js：fallbackWorkerSrc 仅在 AMD/Node 环境用；浏览器走 GlobalWorkerOptions.workerSrc
  // （vite 已产出带 hash 的 pdf.worker.min-*.js，见 utils/pdfText.ts）
  'assets/build/pdf.worker.js',
  // @zip.js/zip.js：默认 workerURI，应用所有 ZipReader 调用点都传 useWebWorkers:false，
  // 该 worker 文件不会被创建
  'assets/build/core/web-worker-wasm.js',
  // public/vendor/tailwind-3.4.17.js：这是 tailwind Node 端 CLI 的配置文件候选名数组
  // （配合 fs.accessSync），浏览器 Play CDN 版只读内联 tailwind.config 全局，不 fetch
  'vendor/tailwind.config.js',
]);

const queue = startRefs.map(ref => ({ ref, from: indexPath }));
const visited = new Set();
const missing = new Map();
const JS_REF = /["']((?:\.\/|\/|assets\/)[^"'\s]+?\.(?:js|css))["']/g;

while (queue.length) {
  const { ref, from } = queue.shift();
  const clean = ref.split('?')[0].split('#')[0];
  if (!clean || /^(https?:|data:|blob:)/.test(clean)) continue;
  const target = clean.startsWith('.') ? resolve(dirname(from), clean) : join(dist, clean.replace(/^\/+/, ''));
  if (visited.has(target)) continue;
  visited.add(target);
  if (!(await isFile(target))) {
    const rel = relative(dist, target).split('\\').join('/');
    if (!ALLOW_MISSING.has(rel)) missing.set(rel, relative(dist, from).split('\\').join('/'));
    continue;
  }
  if (!target.endsWith('.js')) continue;
  const code = await readFile(target, 'utf8');
  for (const match of code.matchAll(JS_REF)) queue.push({ ref: match[1], from: target });
}

if (missing.size) {
  console.error('[verify-build] 构建产物不完整，以下文件被引用但不存在：');
  for (const [file, from] of [...missing.entries()].sort()) console.error(`  - ${file}（引用自 ${from}）`);
  console.error('[verify-build] 请重新完整构建后再部署，不要上传缺文件的 dist。');
  process.exit(1);
}

console.log(`[verify-build] OK：${visited.size} 个入口/分块引用全部存在。`);
