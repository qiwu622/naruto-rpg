#!/usr/bin/env node
// @ts-check
/**
 * ═══════════════════════════════════════════
 *   忍者手记 — 单文件打包脚本 v2.1
 *   将整个 naruto-rpg 项目打包为单个自包含 HTML
 *   所有图片 base64 内联，可独立运行
 *   用法: node scripts/bundle.mjs
 * ═══════════════════════════════════════════
 *
 * 说明：本脚本刻意保持零第三方依赖（可在未 npm install 的环境
 * 中直接运行，一键打包.bat 依赖此特性）。import 解析基于正则而非
 * AST —— 对本项目“每行一条静态 import”的代码风格足够，且与既有
 * 产物逐字节兼容；若未来引入动态 import/多行 import，应迁移到
 * es-module-lexer 等 AST 方案（见技术文档防坑指南）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

import { ROOT, DIST_DIR, DIST_FILES } from './lib/paths.mjs';

// ── 配置 ──────────────────────────────────
const CONFIG = Object.freeze({
  entryHtml: path.join(ROOT, 'index.html'),
  entryJs: path.join(ROOT, 'js', 'app.js'),
  cssFiles: [
    path.join(ROOT, 'css', 'tokens.css'),
    path.join(ROOT, 'css', 'layout.css'),
    path.join(ROOT, 'css', 'components.css'),
  ],
  svgIcons: path.join(ROOT, 'img', 'icons.svg'),
  outDir: DIST_DIR,
  outFile: DIST_FILES.bundleHtml,
});

/**
 * 体积较大的静态图改用外部图床，避免单文件 HTML 超过酒馆正则的体积上限；
 * 只有必须离线可用的地图走 base64 内联。
 */
const EXTERNAL_ASSET_URLS = Object.freeze({
  'img/logo-text.png': 'https://i.postimg.cc/HxrmZwpz/file-000000001608720ba6b31150e6493597.png',
  'img/bg-home-pc.png': 'https://i.postimg.cc/0j14YDrB/file-00000000d184720bb5b33b578c88aed8.png', // PC端背景
  'img/bg-home.png': 'https://i.postimg.cc/FRYvWy9P/ren-zhe-ri-ji.png', // 移动端背景
});

// ── MIME 类型映射 ──────────────────────────
const MIME_MAP = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
});

// ── 工具函数 ──────────────────────────────
/**
 * @param {string} filepath
 * @returns {string}
 */
function readFile(filepath) {
  return fs.readFileSync(filepath, 'utf-8');
}

/**
 * 统一为正斜杠，保证 Windows / POSIX 下依赖图的 key 一致。
 * @param {string} p
 */
function normalizePath(p) {
  return p.replace(/\\/g, '/');
}

/**
 * 解析相对 import 路径为绝对路径；无扩展名时按 .js 补全。
 * @param {string} importPath
 * @param {string} fromFile
 */
function resolveModulePath(importPath, fromFile) {
  const dir = path.dirname(fromFile);
  let resolved = path.resolve(dir, importPath);
  if (!path.extname(resolved)) {
    resolved += '.js';
  }
  return resolved;
}

/**
 * 将图片文件转为 base64 data URI。
 * 图片缺失/类型未知不视为致命错误（保持原路径引用），仅告警。
 * @param {string} filePath
 * @returns {string | null}
 */
function imageToDataURI(filePath) {
  if (!fs.existsSync(filePath)) {
    console.warn(`  ⚠ 图片不存在: ${filePath}`);
    return null;
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_MAP[ext];
  if (!mime) {
    console.warn(`  ⚠ 未知图片类型: ${ext} (${filePath})`);
    return null;
  }
  const buffer = fs.readFileSync(filePath);
  const base64 = buffer.toString('base64');
  const size = buffer.length;
  console.log(`     📎 ${normalizePath(path.relative(ROOT, filePath))} (${(size / 1024).toFixed(0)} KB → ${(base64.length / 1024).toFixed(0)} KB base64)`);
  return `data:${mime};base64,${base64}`;
}

/**
 * 构建资源路径 → URI 映射表（外部图床链接或 base64 内联）。
 * @returns {Map<string, string>}
 */
function buildAssetMap() {
  const assetMap = new Map(Object.entries(EXTERNAL_ASSET_URLS));

  // 本地内联 (地图 + 顶栏轻量小 Logo)
  const mapPath = path.join(ROOT, 'assets/map.jpg');
  const mapDataURI = imageToDataURI(mapPath);
  if (mapDataURI) {
    assetMap.set('assets/map.jpg', mapDataURI);
  }
  const topbarLogoPath = path.join(ROOT, 'img/logo-topbar.webp');
  const topbarLogoURI = imageToDataURI(topbarLogoPath);
  if (topbarLogoURI) {
    assetMap.set('img/logo-topbar.webp', topbarLogoURI);
  }

  return assetMap;
}

// ── 第一步：解析所有 JS 模块的依赖图 ──────
/**
 * 从单个模块中提取其相对 import 依赖（绝对路径）。
 * @param {string} filePath
 * @returns {string[]}
 */
function parseImports(filePath) {
  const content = readFile(filePath);
  const imports = [];
  const importRegex = /^\s*import\s+(?:(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+\w+))?)\s+from\s+)?['"]([^'"]+)['"]\s*;?\s*$/gm;

  let match;
  while ((match = importRegex.exec(content)) !== null) {
    const importPath = match[1];
    if (importPath.startsWith('.') || importPath.startsWith('/')) {
      const resolvedPath = resolveModulePath(importPath, filePath);
      if (fs.existsSync(resolvedPath)) {
        imports.push(resolvedPath);
      } else {
        console.warn(`  ⚠ 警告: 找不到模块 "${importPath}" (从 ${path.relative(ROOT, filePath)})`);
      }
    }
  }

  return imports;
}

/**
 * BFS 遍历 import 依赖，构建 模块 → 直接依赖 的邻接表。
 * @param {string} entryFile
 * @returns {Map<string, string[]>}
 */
function buildDependencyGraph(entryFile) {
  const graph = new Map();
  const visited = new Set();
  const queue = [entryFile];

  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.shift());
    const normalized = normalizePath(file);

    if (visited.has(normalized)) continue;
    visited.add(normalized);

    const deps = parseImports(file);
    graph.set(normalized, deps.map(normalizePath));

    for (const dep of deps) {
      if (!visited.has(normalizePath(dep))) {
        queue.push(dep);
      }
    }
  }

  return graph;
}

// ── 第二步：拓扑排序 ──────────────────────
/**
 * DFS 后序拓扑排序：被依赖者排前，保证合并为 IIFE 后声明先于使用。
 * 循环依赖不视为致命错误（ES 模块本身容忍），仅告警并按已访问顺序断环。
 * @param {Map<string, string[]>} graph
 * @returns {string[]}
 */
function topologicalSort(graph) {
  /** @type {string[]} */
  const sorted = [];
  const visited = new Set();
  const visiting = new Set();

  /** @param {string} node */
  function dfs(node) {
    if (visited.has(node)) return;
    if (visiting.has(node)) {
      console.warn(`  ⚠ 检测到循环依赖: ${path.relative(ROOT, node)}`);
      return;
    }

    visiting.add(node);
    const deps = graph.get(node) || [];
    for (const dep of deps) {
      dfs(dep);
    }
    visiting.delete(node);
    visited.add(node);
    sorted.push(node);
  }

  for (const node of graph.keys()) {
    dfs(node);
  }

  return sorted;
}

// ── 第三步：清除 import/export 语句 ──────
/**
 * 合并为单 IIFE 后模块语法不再合法，逐行移除 import/export；
 * CSS import 特殊处理：就地内联为字符串常量。
 * @param {string} code
 * @param {string} filePath
 * @returns {string}
 */
function stripImportsExports(code, filePath) {
  let result = code;

  // Intercept CSS imports and convert to inline strings
  // e.g. import hudStyles from '../../css/components/hud.css';
  result = result.replace(/^\s*import\s+(\w+)\s+from\s+['"]([^'"]+\.css)['"]\s*;?\s*$/gm, (match, varName, cssPath) => {
    try {
      const fullPath = path.resolve(path.dirname(filePath), cssPath);
      let cssContent = fs.readFileSync(fullPath, 'utf-8');
      // basic minification
      cssContent = cssContent.replace(/\s+/g, ' ').replace(/\/\*.*?\*\//g, '').trim();
      return `const ${varName} = \`${cssContent}\`;`;
    } catch (e) {
      console.warn(`  ⚠ Failed to inline CSS module: ${cssPath} at ${filePath}`);
      return match;
    }
  });

  // 移除 import 语句
  result = result.replace(/^\s*import\s+(?:(?:\{[^}]*\}|\*\s+as\s+\w+|\w+)(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+\w+))?)\s+from\s+['"][^'"]+['"]\s*;?\s*$/gm, '');
  result = result.replace(/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/gm, '');

  // 处理 export
  result = result.replace(/^\s*export\s+default\s+(class|function)\s/gm, '$1 ');
  result = result.replace(/^\s*export\s+default\s+/gm, '/* export default */ ');
  result = result.replace(/^\s*export\s+\{[^}]*\}\s*;?\s*$/gm, '');
  result = result.replace(/^\s*export\s+(const|let|var|function|class)\s/gm, '$1 ');
  result = result.replace(/^\s*export\s+(async\s+function)\s/gm, '$1 ');

  return result;
}

// ── 第 3.5 步：将图片路径替换为 base64 data URI ──
/**
 * @param {string} code
 * @param {Map<string, string>} assetMap
 * @returns {string}
 */
function inlineAssetsInJS(code, assetMap) {
  let result = code;

  for (const [relPath, dataURI] of assetMap) {
    const escaped = relPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // 1. 替换 HTML 模板中的 src="img/xxx" 或 src='img/xxx'
    //    匹配: src="img/logo-text.png"  src='assets/map.jpg'
    const srcRegex = new RegExp(`(src\\s*=\\s*)(["'\`])${escaped}\\2`, 'g');
    result = result.replace(srcRegex, `$1$2${dataURI}$2`);

    // 2. 替换转义引号中的 src: src=\"img/xxx\"  (模板字面量中常见)
    const srcEscRegex = new RegExp(`(src\\s*=\\s*)(\\\\["'])${escaped}(\\\\["'])`, 'g');
    result = result.replace(srcEscRegex, `$1$2${dataURI}$3`);

    // 3. 替换 url("img/xxx") 形式（JS 中动态设置 CSS 背景等）
    const urlRegex = new RegExp(`url\\(\\s*["']?${escaped}["']?\\s*\\)`, 'g');
    result = result.replace(urlRegex, `url("${dataURI}")`);
  }

  return result;
}

/**
 * @param {string} code
 * @param {Map<string, string>} assetMap
 * @returns {string}
 */
function inlineAssetsInCSS(code, assetMap) {
  let result = code;

  for (const [relPath, dataURI] of assetMap) {
    // CSS 中 url("../img/xxx") — 从 css/ 目录引用，路径带 ../
    const cssPath = '../' + relPath; // css/ 目录用 ../ 前缀访问项目根
    const escaped = cssPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`url\\(["']?${escaped}["']?\\)`, 'g');
    result = result.replace(regex, `url("${dataURI}")`);
  }

  return result;
}

// ── 第四步：使用 esbuild 隔离模块作用域并打包为单个 IIFE ──────
/**
 * @param {Map<string, string>} assetMap
 * @returns {Promise<string>}
 */
async function bundleJS(assetMap) {
  const workerEntry = path.join(ROOT, 'js', 'core', 'timeline-storage-worker.js');
  const workerBuilt = await esbuild.build({
    entryPoints: [workerEntry],
    bundle: true,
    format: 'iife',
    minify: true,
    target: 'es2022',
    charset: 'utf8',
    write: false,
  });
  const workerIifeCode = workerBuilt.outputFiles[0].text;

  const standaloneTavernPlugin = {
    name: 'naruto-singlefile-tavern-plugin',
    setup(build) {
      build.onLoad({ filter: /timeline-storage-client\.js$/ }, async (args) => {
        let raw = await fs.promises.readFile(args.path, 'utf8');
        raw = raw.replace(
          /const\s+workerScriptUrl\s*=\s*new\s+URL\(['"]\.\/timeline-storage-worker\.js['"]\s*,\s*import\.meta\.url\);[\s\S]*?: new Worker\(workerScriptUrl,\s*\{\s*type:\s*['"]module['"]\s*\}\s*\);/,
          () => `let blobWorkerUrl = URL.createObjectURL(new Blob([${JSON.stringify(workerIifeCode)}], { type: 'text/javascript' }));\n    const worker = new Worker(blobWorkerUrl);`
        );
        return { contents: raw, loader: 'js' };
      });
      build.onLoad({ filter: /settings-panel\.js$/ }, async (args) => {
        let raw = await fs.promises.readFile(args.path, 'utf8');
        const qrUri = assetMap.get('img/wechat-reward.png') || 'img/wechat-reward.png';
        raw = raw.replace(
          /new\s+URL\(['"]\.\.\/\.\.\/img\/wechat-reward\.png['"]\s*,\s*import\.meta\.url\)\.href/,
          () => JSON.stringify(qrUri)
        );
        return { contents: raw, loader: 'js' };
      });
    },
  };

  const mainBuilt = await esbuild.build({
    entryPoints: [CONFIG.entryJs],
    bundle: true,
    format: 'iife',
    minify: true,
    target: 'es2022',
    charset: 'utf8',
    define: { 'import.meta.url': 'window.location.href' },
    loader: { '.css': 'text' },
    logOverride: { 'duplicate-object-key': 'silent' },
    write: false,
    plugins: [standaloneTavernPlugin],
  });

  let bundled = mainBuilt.outputFiles[0].text;
  bundled = inlineAssetsInJS(bundled, assetMap);
  // 防止 JS 字符串字面量中的 </script> 提前闭合外层 HTML <script> 标签
  bundled = bundled.replace(/<\/script/gi, '<\\/script');
  return bundled;
}

// ── 第五步：合并所有 CSS ──────────────────
/**
 * @param {string[]} cssFiles
 * @param {Map<string, string>} assetMap
 * @returns {string}
 */
function bundleCSS(cssFiles, assetMap) {
  return cssFiles
    .filter(f => fs.existsSync(f))
    .map(f => {
      const relPath = normalizePath(path.relative(ROOT, f));
      let content = readFile(f);
      content = inlineAssetsInCSS(content, assetMap);
      return `/* ── ${relPath} ── */\n${content}`;
    })
    .join('\n\n');
}

// ── 第六步：读取 SVG icons ──────────────────
/**
 * @param {string} svgPath
 * @returns {string}
 */
function getSvgIcons(svgPath) {
  if (!fs.existsSync(svgPath)) return '';
  return readFile(svgPath);
}

// ── 第七步：生成最终 HTML ─────────────────
/**
 * @param {{ css: string, js: string, svgIcons: string }} parts
 * @returns {string}
 */
function generateHTML({ css, js, svgIcons }) {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="description" content="火影忍者世界观AI单人文字跑团游戏" />
  <meta name="theme-color" content="#0d0b0a" />
  <title>忍者手记 - 卷之卷</title>

  <script>
    (function() {
      const getParentWidth = () => { try { return parent.window.innerWidth; } catch(e) { return window.innerWidth; } };
      const syncIframeHeight = () => {
        try {
          if (window !== window.parent) {
            try {
              const frames = parent.document.querySelectorAll('iframe');
              for (const f of frames) {
                if (f.contentWindow === window) {
                  const targetHeight = getParentWidth() <= 768 ? '550px' : '680px';
                  if (f.style.height !== targetHeight) {
                    f.style.height = targetHeight;
                  }
                  break;
                }
              }
            } catch (err) {}
            
            const targetHeightNum = getParentWidth() <= 768 ? 550 : 680;
            window.parent.postMessage({ type: 'setHeight', height: targetHeightNum }, '*');
            window.parent.postMessage({ type: 'resize-iframe', height: targetHeightNum }, '*');
            window.parent.postMessage({ action: 'resize', height: targetHeightNum }, '*');
          }
        } catch (e) {
          console.warn('[NarutoRPG] Failed to sync iframe height:', e);
        }
      };
      const sync = () => {
        const isMobile = getParentWidth() <= 768 || document.body.classList.contains('is-mobile-forced');
        document.body.classList.toggle('is-mobile-view', isMobile);
        
        // 检测是否为独立网页运行模式 (非 iframe 嵌入)
        const isStandalone = window === window.parent;
        document.body.classList.toggle('standalone-mode', isStandalone);

        // 动态修正 viewport meta，让 iframe 内 CSS px 与父窗口一致
        const vp = document.querySelector('meta[name="viewport"]');
        if (vp) {
          const pw = getParentWidth();
          vp.setAttribute('content', 'width=' + pw + ', initial-scale=1.0, maximum-scale=1.0, user-scalable=no');
        }
        syncIframeHeight();
      };
      window.addEventListener('resize', sync);
      try { parent.window.addEventListener('resize', sync); } catch(e) {}
      document.addEventListener('DOMContentLoaded', () => {
        sync();
        setInterval(syncIframeHeight, 1000);
      });
    })();
  </script>

  <style>
${css}
  </style>

  <link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>&#x5370;</text></svg>" />
</head>
<body>
  <div id="app">
    <!-- 背景粒子系统移入 #app 内部，确保在原生全屏模式下仍能被正确渲染且不会超出容器 -->
    <canvas id="chakra-canvas" style="position:absolute;inset:0;pointer-events:none;z-index:0;opacity:0.4;"></canvas>
  </div>

  <!-- SVG 图标集 -->
  ${svgIcons}

  <!-- 滤镜系统 -->
  <svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">
    <defs>
      <!-- 水墨洇染滤镜 (Ink Bleed) -->
      <filter id="ink-bleed">
        <feTurbulence type="fractalNoise" baseFrequency="0.015" numOctaves="3" result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.5" xChannelSelector="R" yChannelSelector="G" />
        <feGaussianBlur stdDeviation="0.4" result="blur" />
        <feComposite in="SourceGraphic" in2="blur" operator="over" />
      </filter>
      <!-- 查克拉流动滤镜 (Chakra Flow) -->
      <filter id="chakra-flow">
        <feTurbulence type="turbulence" baseFrequency="0.02 0.1" numOctaves="2" seed="1">
          <animate attributeName="baseFrequency" dur="10s" values="0.02 0.1;0.03 0.15;0.02 0.1" repeatCount="indefinite" />
        </feTurbulence>
        <feDisplacementMap in="SourceGraphic" scale="5" />
      </filter>
    </defs>
  </svg>

  <script>
${js}
  </script>

  <noscript>
    <div style="padding:40px;text-align:center;color:#e8e4d9;font-family:serif;">
      <h1 style="font-weight:800;letter-spacing:4px;">忍者手记</h1>
      <p>请启用 JavaScript 来运行游戏</p>
    </div>
  </noscript>
</body>
</html>`;

  return html;
}

// ── 主流程 ─────────────────────────────────
/**
 * 执行完整打包流程并写出单文件 HTML。
 * @returns {Promise<{ outFile: string, totalSize: number }>}
 */
export async function bundle() {
  console.log('');
  console.log('  ═══════════════════════════════════════');
  console.log('  忍者手记 — 单文件打包器 v2.2 (esbuild)');
  console.log('  ═══════════════════════════════════════');
  console.log('');

  // 0. 构建资源映射表（图片 → base64 data URI）
  console.log('  🖼️  内联图片资源...');
  const assetMap = buildAssetMap();
  console.log(`     共 ${assetMap.size} 个图片已转为 base64`);

  // 1. 构建依赖图（保留拓扑摘要日志）
  console.log('  📦 分析模块依赖...');
  const graph = buildDependencyGraph(CONFIG.entryJs);
  console.log(`     发现 ${graph.size} 个模块`);

  // 2. 合并 JS（esbuild AST 作用域隔离 + 图片内联 + HTML script 安全转义）
  console.log('  ⚡ 合并 JavaScript...');
  const bundledJs = await bundleJS(assetMap);
  const jsSize = Buffer.byteLength(bundledJs, 'utf-8');
  console.log(`     JS 大小: ${(jsSize / 1024).toFixed(1)} KB`);

  // 4. 合并 CSS（含图片内联）
  console.log('  🎨 合并 CSS...');
  const bundledCss = bundleCSS(CONFIG.cssFiles, assetMap);
  const cssSize = Buffer.byteLength(bundledCss, 'utf-8');
  console.log(`     CSS 大小: ${(cssSize / 1024).toFixed(1)} KB`);

  // 5. 内联 SVG icons
  console.log('  🔷 内联 SVG 图标...');
  const svgIcons = getSvgIcons(CONFIG.svgIcons);

  // 6. 生成最终 HTML
  console.log('  📄 生成单文件 HTML...');
  const finalHtml = generateHTML({
    css: bundledCss,
    js: bundledJs,
    svgIcons,
  });

  // 7. 写入输出
  fs.mkdirSync(CONFIG.outDir, { recursive: true });
  fs.writeFileSync(CONFIG.outFile, finalHtml, 'utf-8');
  const totalSize = Buffer.byteLength(finalHtml, 'utf-8');

  console.log('');
  console.log('  ✅ 打包完成!');
  console.log(`  📁 输出: ${path.relative(ROOT, CONFIG.outFile)}`);
  console.log(`  📊 总大小: ${(totalSize / 1024).toFixed(1)} KB (${(totalSize / 1024 / 1024).toFixed(2)} MB)`);
  console.log('');
  console.log('  💡 这是一个完全自包含的单文件，所有图片已内联为 base64。');
  console.log('     可以放到任何位置直接用浏览器打开，无需依赖其他文件。');
  console.log('');

  return { outFile: CONFIG.outFile, totalSize };
}

// 直接执行时运行打包；被 import 时（watch-and-sync / 测试）仅导出函数
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await bundle();
  } catch (err) {
    console.error(`❌ 打包失败: ${err instanceof Error ? err.stack : err}`);
    process.exitCode = 1;
  }
}
