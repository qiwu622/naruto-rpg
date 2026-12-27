#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'bundles', 'web');
const indexHtmlPath = path.join(root, 'index.html');
const canonSourcePath = path.join(root, 'js', 'data', 'generated', 'canon-runtime-data.js');
const workerSourcePath = path.join(root, 'js', 'core', 'timeline-storage-worker.js');
const appSourcePath = path.join(root, 'js', 'app.js');

function shortHash(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 10);
}

async function writeIfChanged(filePath, content) {
  try {
    const existing = await fs.readFile(filePath, 'utf8');
    if (existing === content) return false;
  } catch {}
  await fs.writeFile(filePath, content, 'utf8');
  return true;
}

await fs.mkdir(outDir, { recursive: true });

// 1. 独立打包 11MB 原著运行时数据库（跨版本哈希稳定，支持长期 immutable 边缘缓存）
const canonResult = await esbuild.build({
  entryPoints: [canonSourcePath],
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  charset: 'utf8',
  write: false
});
const canonCode = canonResult.outputFiles[0].text;
const canonHash = shortHash(canonCode);
const canonFilename = `canon-data-${canonHash}.js`;

// 2. 独立打包时间线存储 Web Worker（消除 Worker 内串行请求瀑布流）
const workerResult = await esbuild.build({
  entryPoints: [workerSourcePath],
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  charset: 'utf8',
  write: false
});
const workerCode = workerResult.outputFiles[0].text;
const workerHash = shortHash(workerCode);
const workerFilename = `timeline-storage-worker-${workerHash}.js`;

// 3. 打包主应用 220+ 业务模块，将原著库外部化指向 ./canon-data-<hash>.js，并将 Worker URL 指向带哈希文件
const externalizeCanonAndWorkerPlugin = {
  name: 'naruto-web-bundle-rewrites',
  setup(build) {
    build.onResolve({ filter: /canon-runtime-data\.js$/ }, (args) => {
      const resolved = path.resolve(args.resolveDir, args.path);
      if (resolved === canonSourcePath) {
        return { path: `./${canonFilename}`, external: true };
      }
      return null;
    });
    build.onLoad({ filter: /timeline-storage-client\.js$/ }, async (args) => {
      const raw = await fs.readFile(args.path, 'utf8');
      return {
        contents: raw.replace('./timeline-storage-worker.js', `./${workerFilename}`),
        loader: 'js'
      };
    });
  }
};

const entryResult = await esbuild.build({
  entryPoints: [appSourcePath],
  bundle: true,
  format: 'esm',
  minify: true,
  target: 'es2022',
  charset: 'utf8',
  logOverride: { 'duplicate-object-key': 'silent' },
  write: false,
  plugins: [externalizeCanonAndWorkerPlugin]
});
const entryCode = entryResult.outputFiles[0].text;
const entryHash = shortHash(entryCode);
const entryFilename = `entry-${entryHash}.js`;

const bridgeCode = `export * from './${entryFilename}';\nimport './${entryFilename}';\n`;
const keepFiles = new Set([canonFilename, workerFilename, entryFilename, 'app.js']);

await writeIfChanged(path.join(outDir, canonFilename), canonCode);
await writeIfChanged(path.join(outDir, workerFilename), workerCode);
await writeIfChanged(path.join(outDir, entryFilename), entryCode);
await writeIfChanged(path.join(outDir, 'app.js'), bridgeCode);

for (const existing of await fs.readdir(outDir)) {
  if (!keepFiles.has(existing)) {
    await fs.rm(path.join(outDir, existing), { recursive: true, force: true });
  }
}

// 4. 幂等更新 index.html 的 modulepreload 与打包入口（保留 app.js?v=... 版本检测契约）
const indexHtml = await fs.readFile(indexHtmlPath, 'utf8');
const currentVersionMatch = indexHtml.match(/app\.js\?v=(\d+)/);
const versionToken = currentVersionMatch ? currentVersionMatch[1] : '2607221448';

const bundleBlock = [
  '  <!-- WEB_BUNDLE_ENTRY_START -->',
  `  <link rel="modulepreload" href="bundles/web/${entryFilename}" />`,
  `  <link rel="modulepreload" href="bundles/web/${canonFilename}" />`,
  `  <script type="module" src="bundles/web/app.js?v=${versionToken}"></script>`,
  '  <!-- WEB_BUNDLE_ENTRY_END -->'
].join('\n');

let nextIndexHtml;
if (indexHtml.includes('<!-- WEB_BUNDLE_ENTRY_START -->')) {
  nextIndexHtml = indexHtml.replace(
    /[ \t]*<!-- WEB_BUNDLE_ENTRY_START -->[\s\S]*?<!-- WEB_BUNDLE_ENTRY_END -->/,
    bundleBlock
  );
} else {
  nextIndexHtml = indexHtml.replace(
    /[ \t]*<script\s+type="module"\s+src="(?:js|bundles\/web)\/app\.js\?v=\d+"><\/script>/,
    bundleBlock
  );
}

if (!nextIndexHtml.includes(`bundles/web/${entryFilename}`)) {
  throw new Error('Failed to inject web bundle entry into index.html');
}
await writeIfChanged(indexHtmlPath, nextIndexHtml);

console.log(
  `Built web bundles: ${entryFilename} (${(Buffer.byteLength(entryCode) / 1024).toFixed(1)} KB), ` +
  `${canonFilename} (${(Buffer.byteLength(canonCode) / 1024).toFixed(1)} KB), ` +
  `${workerFilename} (${(Buffer.byteLength(workerCode) / 1024).toFixed(1)} KB)`
);
