// @ts-check
/**
 * 酒馆版（SillyTavern + 酒馆助手 JS-Slash-Runner）云端微加载器生成器。
 *
 * 设计原因：
 * 1. 此前将 13.3 MB 完整 HTML+JS（含 10 MB 原著库）直接塞入酒馆正则 replaceString，
 *    不仅使正则 JSON 膨胀至 13.75 MB、角色卡 PNG 膨胀至 40~45 MB（手机端导入与
 *    Markdown/DOMPurify 解析峰值超 2 GB 内存导致必崩），而且内联 JS 中的 ```、$1、
 *    {{user}} 还会被酒馆 Markdown 与正则宏引擎截断或静默篡改。
 * 2. 改为 ~5 KB 微加载器后：
 *    - 零 ```、零 $0/$1、零 {{...}} 宏冲突，酒馆助手 <30ms 秒开，主页面内存仅 ~30 MB；
 *    - 动态向 <head> 注入 <base href="https://www.qiwu.asia/">（不干扰酒馆助手自身
 *      predefine.js 加载），并复用正式站海外边缘节点的 30 天 immutable 分包缓存
 *      （entry-<hash>.js 与 canon-data-<hash>.js），每次正式站更新后酒馆端自动同步最新版。
 */

export const DEFAULT_TAVERN_ASSET_ORIGIN = 'https://www.qiwu.asia';

/**
 * 构建酒馆端微加载器 HTML。
 * @param {{ serverOrigin?: string }} [options]
 * @returns {string}
 */
export function buildTavernLoaderHtml({ serverOrigin = DEFAULT_TAVERN_ASSET_ORIGIN } = {}) {
  const origin = String(serverOrigin || DEFAULT_TAVERN_ASSET_ORIGIN).replace(/\/+$/, '');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <meta name="theme-color" content="#0d0b0a" />
  <title>忍者手记</title>
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: #0d0b0a;
      color: #e8e4d9;
      overflow: hidden;
      width: 100%;
    }
    #app {
      position: relative;
      width: 100%;
      height: 100%;
      overflow: hidden;
    }
    #naruto-tavern-boot {
      position: absolute;
      inset: 0;
      z-index: 9000;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      padding: 20px;
      text-align: center;
      background: radial-gradient(circle at 50% 38%, #1d1714 0%, #0d0b0a 75%);
      font-family: "Noto Serif SC", "Songti SC", serif;
      transition: opacity 0.25s ease;
    }
    .ntb-seal {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 2px solid rgba(235, 97, 63, 0.35);
      border-top-color: #eb613f;
      animation: ntb-spin 0.9s linear infinite;
    }
    .ntb-title {
      font-size: 16px;
      letter-spacing: 3px;
      color: #f3ede2;
      font-weight: 700;
    }
    .ntb-sub {
      font-size: 12px;
      color: #a79d91;
      max-width: 280px;
      line-height: 1.5;
    }
    .ntb-retry {
      display: none;
      margin-top: 6px;
      padding: 7px 16px;
      border-radius: 6px;
      border: 1px solid #9e5341;
      background: #6c3326;
      color: #f6f1e7;
      font-size: 13px;
      cursor: pointer;
    }
    @keyframes ntb-spin {
      to { transform: rotate(360deg); }
    }
  </style>
</head>
<body>
  <div id="app">
    <canvas id="chakra-canvas" style="position:absolute;inset:0;pointer-events:none;z-index:0;opacity:0.4;"></canvas>
    <div id="naruto-tavern-boot">
      <div class="ntb-seal" id="ntb-spinner"></div>
      <div class="ntb-title">忍者手记</div>
      <div class="ntb-sub" id="ntb-status">正在展开忍界卷轴...</div>
      <button type="button" class="ntb-retry" id="ntb-retry">重新连接</button>
    </div>
  </div>

  <div id="naruto-svg-sprite-host" style="display:none" aria-hidden="true"></div>

  <svg xmlns="http://www.w3.org/2000/svg" style="display:none" aria-hidden="true">
    <defs>
      <filter id="ink-bleed">
        <feTurbulence type="fractalNoise" baseFrequency="0.015" numOctaves="3" result="noise" />
        <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.5" xChannelSelector="R" yChannelSelector="G" />
        <feGaussianBlur stdDeviation="0.4" result="blur" />
        <feComposite in="SourceGraphic" in2="blur" operator="over" />
      </filter>
      <filter id="chakra-flow">
        <feTurbulence type="turbulence" baseFrequency="0.02 0.1" numOctaves="2" seed="1">
          <animate attributeName="baseFrequency" dur="10s" values="0.02 0.1;0.03 0.15;0.02 0.1" repeatCount="indefinite" />
        </feTurbulence>
        <feDisplacementMap in="SourceGraphic" scale="5" />
      </filter>
    </defs>
  </svg>

  <script>
    (function() {
      var ORIGIN = ${JSON.stringify(origin)};
      window.__NARUTO_TAVERN_MODE__ = true;

      // 在酒馆助手 <head> 预置脚本执行完毕后再注入 <base>，确保游戏内所有相对路径图片指向正式站 CDN
      if (!document.querySelector('base')) {
        var baseEl = document.createElement('base');
        baseEl.href = ORIGIN + '/';
        document.head.appendChild(baseEl);
      }

      var getParentMetrics = function() {
        try {
          return {
            w: parent.window.innerWidth || window.innerWidth || 390,
            h: parent.window.innerHeight || window.innerHeight || 680
          };
        } catch (e) {
          return { w: window.innerWidth || 390, h: window.innerHeight || 680 };
        }
      };

      var isZenActive = function() {
        var appEl = document.getElementById('app');
        if (appEl && appEl.classList.contains('web-fullscreen')) return true;
        if (document.body && document.body.classList.contains('web-fullscreen')) return true;
        try {
          if (window.frameElement && window.frameElement.dataset && window.frameElement.dataset.narutoZen === '1') {
            return true;
          }
        } catch (e) {}
        return false;
      };

      var syncLayout = function() {
        if (isZenActive()) return;
        var m = getParentMetrics();
        var isMobile = m.w <= 768 || document.body.classList.contains('is-mobile-forced');
        document.body.classList.toggle('is-mobile-view', isMobile);
        document.body.classList.toggle('standalone-mode', window === window.parent);

        var targetH = isMobile
          ? Math.max(560, Math.min(720, Math.round(m.h * 0.82)))
          : 680;
        var px = targetH + 'px';
        if (document.body.style.height !== px) document.body.style.height = px;
        var appEl = document.getElementById('app');
        if (appEl && appEl.style.height !== px) appEl.style.height = px;

        try {
          if (window !== window.parent) {
            try {
              if (window.frameElement && window.frameElement.style.height !== px) {
                window.frameElement.style.height = px;
              }
            } catch (err) {}
            if (window.STBridge && typeof window.STBridge.sendMessageToST === 'function') {
              window.STBridge.sendMessageToST('resize', { height: targetH });
            }
            window.parent.postMessage({ type: 'setHeight', height: targetH }, '*');
            window.parent.postMessage({ type: 'resize-iframe', height: targetH }, '*');
            window.parent.postMessage({ action: 'resize', height: targetH }, '*');
          }
        } catch (e) {}
      };

      window.addEventListener('resize', syncLayout);
      try { parent.window.addEventListener('resize', syncLayout); } catch (e) {}
      syncLayout();
      setInterval(syncLayout, 1200);

      var cssLoaded = false;
      var retrySeq = 0;

      function loadSingleStyle(rel, attempt) {
        return new Promise(function(resolve, reject) {
          var link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = ORIGIN + '/' + rel + (attempt > 0 ? '?r=' + attempt : '');
          link.crossOrigin = 'anonymous';
          link.onload = resolve;
          link.onerror = function() {
            link.remove();
            reject(new Error('样式加载失败: ' + rel));
          };
          document.head.appendChild(link);
        });
      }

      function loadStyles(attempt) {
        if (cssLoaded) return Promise.resolve();
        var files = ['css/tokens.css', 'css/layout.css', 'css/components.css'];
        return Promise.all(files.map(function(rel) {
          return loadSingleStyle(rel, attempt);
        })).then(function() { cssLoaded = true; });
      }

      function loadIcons() {
        var host = document.getElementById('naruto-svg-sprite-host');
        if (!host || host.children.length > 0) return Promise.resolve();
        return fetch(ORIGIN + '/img/icons.svg', { mode: 'cors' })
          .then(function(r) { return r.ok ? r.text() : ''; })
          .then(function(svg) { if (svg) host.innerHTML = svg; })
          .catch(function() {});
      }

      function tryBootAttempt(attempt) {
        var bucket = Math.floor(Date.now() / 600000);
        var bust = attempt === 0 ? String(bucket) : (bucket + '-r' + (++retrySeq));
        return Promise.all([
          loadStyles(attempt),
          loadIcons(),
          import(ORIGIN + '/bundles/web/app.js?tavern=' + bust)
        ]);
      }

      function bootGame() {
        var statusEl = document.getElementById('ntb-status');
        var retryBtn = document.getElementById('ntb-retry');
        var spinnerEl = document.getElementById('ntb-spinner');
        if (statusEl) statusEl.textContent = '正在展开忍界卷轴...';
        if (retryBtn) retryBtn.style.display = 'none';
        if (spinnerEl) spinnerEl.style.display = 'block';

        var maxAttempts = 3;
        function run(attempt) {
          return tryBootAttempt(attempt).catch(function(err) {
            // 若浏览器 ES Module Map 已缓存了传递依赖（entry/canon）的断流失败，自动重置一次 srcdoc 清空模块映射
            try {
              var autoReloadKey = '__naruto_tavern_autoreload__';
              var reloaded = Number(sessionStorage.getItem(autoReloadKey) || '0');
              if (reloaded < 2 && window.frameElement && window.frameElement.srcdoc) {
                sessionStorage.setItem(autoReloadKey, String(reloaded + 1));
                if (statusEl) statusEl.textContent = '网络波动，正在重新展开卷轴 (' + (reloaded + 1) + '/2)...';
                setTimeout(function() {
                  window.frameElement.srcdoc = window.frameElement.srcdoc;
                }, 600);
                return new Promise(function() {});
              }
            } catch (e) {}
            if (attempt + 1 < maxAttempts) {
              if (statusEl) statusEl.textContent = '网络波动，正在自动重连 (' + (attempt + 1) + '/' + (maxAttempts - 1) + ')...';
              return new Promise(function(r) { setTimeout(r, 700); }).then(function() {
                return run(attempt + 1);
              });
            }
            throw err;
          });
        }

        run(0)
          .then(function() {
            try { sessionStorage.removeItem('__naruto_tavern_autoreload__'); } catch (e) {}
            var bootOverlay = document.getElementById('naruto-tavern-boot');
            if (bootOverlay) {
              bootOverlay.style.opacity = '0';
              setTimeout(function() { bootOverlay.remove(); }, 260);
            }
            if (document.readyState !== 'loading') {
              document.dispatchEvent(new Event('DOMContentLoaded'));
            }
          })
          .catch(function(err) {
            console.error('[NarutoRPG TavernLoader] Boot error:', err);
            if (spinnerEl) spinnerEl.style.display = 'none';
            if (statusEl) {
              statusEl.textContent = '连接忍界资源节点 (' + ORIGIN + ') 失败，请检查网络或代理后重试。';
            }
            if (retryBtn) retryBtn.style.display = 'inline-block';
          });
      }

      var retryBtnEl = document.getElementById('ntb-retry');
      if (retryBtnEl) {
        retryBtnEl.addEventListener('click', function() {
          // 浏览器 ES Module Map 会缓存子依赖（entry/canon）的失败状态；重置 srcdoc 可彻底清空失败缓存
          try {
            if (window.frameElement && window.frameElement.srcdoc) {
              window.frameElement.srcdoc = window.frameElement.srcdoc;
              return;
            }
          } catch (e) {}
          bootGame();
        });
      }
      bootGame();
    })();
  </script>
</body>
</html>`;

  // 防回归断言：确保酒馆 Markdown 代码块与正则引擎绝不截断或篡改加载器
  if (/```/.test(html)) {
    throw new Error('Tavern loader HTML must not contain triple backticks (```)');
  }
  if (/\$\d/.test(html)) {
    throw new Error('Tavern loader HTML must not contain $0..$9 regex capture tokens');
  }
  if (/\{\{/.test(html)) {
    throw new Error('Tavern loader HTML must not contain {{...}} Tavern macro tokens');
  }

  return html;
}
