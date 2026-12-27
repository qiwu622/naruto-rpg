function capacitorBridge() {
  return globalThis?.Capacitor || null;
}

function createSillyTavernContextBridge(parentWin) {
  return {
    generate: (opts) => createSillyTavernContextBridge(parentWin).generateRaw(opts),
    async generateRaw(opts = {}) {
      const ctx = parentWin.SillyTavern?.getContext?.();
      if (typeof ctx?.generateRaw !== 'function') {
        throw new Error('当前酒馆环境未启用酒馆助手 (JS-Slash-Runner)，且未暴露 generateRaw 接口');
      }
      const prompts = Array.isArray(opts.ordered_prompts) ? opts.ordered_prompts : [];
      const sysText = prompts
        .filter(p => p && typeof p === 'object' && p.role === 'system' && p.content)
        .map(p => p.content)
        .join('\n\n');
      const nonSysText = prompts
        .filter(p => p && typeof p === 'object' && p.role !== 'system' && p.content)
        .map(p => `${p.role === 'assistant' ? 'Assistant' : 'User'}: ${p.content}`)
        .join('\n\n');
      const finalPrompt = [nonSysText, opts.user_input || ''].filter(Boolean).join('\n\n');
      return ctx.generateRaw({
        systemPrompt: sysText,
        prompt: finalPrompt,
        streaming: Boolean(opts.should_stream)
      });
    },
    stopGenerationById() {
      try { parentWin.SillyTavern?.getContext?.()?.stopGeneration?.(); } catch { /* best-effort */ }
    },
    eventOn(eventName, handler) {
      const ctx = parentWin.SillyTavern?.getContext?.();
      const es = ctx?.eventSource;
      const ev = ctx?.event_types?.STREAM_TOKEN_RECEIVED || eventName;
      if (typeof es?.on !== 'function') return null;
      const wrapped = (token) => handler(token, null);
      es.on(ev, wrapped);
      return () => { try { es.removeListener?.(ev, wrapped); } catch { /* no-op */ } };
    }
  };
}

export function resolveTavernBridge(root = globalThis) {
  if (!root || typeof root !== 'object') return null;
  if (typeof root.generateRaw === 'function' || typeof root.generate === 'function') {
    return root;
  }
  if (root.TavernHelper && typeof root.TavernHelper.generateRaw === 'function') {
    return root.TavernHelper;
  }
  try {
    const parentWin = root.parent;
    if (parentWin && parentWin !== root) {
      if (parentWin.TavernHelper && typeof parentWin.TavernHelper.generateRaw === 'function') {
        return {
          generate: parentWin.TavernHelper.generate.bind(parentWin.TavernHelper),
          generateRaw: parentWin.TavernHelper.generateRaw.bind(parentWin.TavernHelper),
          stopGenerationById: typeof parentWin.TavernHelper.stopGenerationById === 'function'
            ? parentWin.TavernHelper.stopGenerationById.bind(parentWin.TavernHelper)
            : undefined,
          eventOn: typeof parentWin.eventOn === 'function'
            ? parentWin.eventOn.bind(parentWin)
            : (typeof parentWin.TavernHelper.eventOn === 'function' ? parentWin.TavernHelper.eventOn.bind(parentWin.TavernHelper) : undefined),
          eventRemoveListener: typeof parentWin.eventRemoveListener === 'function'
            ? parentWin.eventRemoveListener.bind(parentWin)
            : undefined,
          iframe_events: parentWin.iframe_events || parentWin.TavernHelper.iframe_events
        };
      }
      if (typeof parentWin.generateRaw === 'function' || typeof parentWin.generate === 'function') {
        return parentWin;
      }
      if (typeof parentWin.SillyTavern?.getContext === 'function') {
        return createSillyTavernContextBridge(parentWin);
      }
    }
  } catch { /* cross-origin parent frame */ }
  return null;
}

export function isTavernRuntime(root = globalThis) {
  if (!root || typeof root !== 'object') return false;
  if (root.__NARUTO_TAVERN_MODE__ === true) return true;
  if (typeof root.STscript === 'function') return true;
  return Boolean(resolveTavernBridge(root));
}

export function isStandaloneFileRuntime() {
  try {
    return typeof globalThis.location !== 'undefined' && globalThis.location.protocol === 'file:';
  } catch {
    return false;
  }
}

export function getRuntimePlatform() {
  const capacitor = capacitorBridge();
  try {
    const platform = capacitor?.getPlatform?.();
    if (typeof platform === 'string' && platform) return platform.toLowerCase();
  } catch { /* malformed or unavailable native bridge */ }
  if (isTavernRuntime()) return 'tavern';
  return 'web';
}

export function isNativeApp() {
  const capacitor = capacitorBridge();
  try {
    if (typeof capacitor?.isNativePlatform === 'function') {
      return capacitor.isNativePlatform() === true;
    }
  } catch { /* fall through to the platform check */ }
  const platform = getRuntimePlatform();
  return platform !== 'web' && platform !== 'tavern';
}

export function isNativeAndroidApp() {
  return isNativeApp() && getRuntimePlatform() === 'android';
}

export function usesProjectServerFeatures() {
  if (isTavernRuntime() || isStandaloneFileRuntime()) return false;
  return true; // Optional cloud services also work in the bundled Android UI.
}

// Shared entry gate for the toolbar, room history and session restoration.
export function isMultiplayerEntryVisible() {
  if (isTavernRuntime() || isStandaloneFileRuntime()) return false;
  return true;
}

export default Object.freeze({
  getRuntimePlatform,
  isNativeApp,
  isNativeAndroidApp,
  isTavernRuntime,
  resolveTavernBridge,
  usesProjectServerFeatures,
  isMultiplayerEntryVisible
});
