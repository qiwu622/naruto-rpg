import { stateManager } from '../core/state-manager.js';
import { normalizeHistoryViewTurns } from '../core/timeline-preferences.js';

export const THEME_PRESETS = {
  konoha: { label: '木叶卷轴', modeLabel: '暖墨', textColor: '#e8e4d9', accentColor: '#eb613f', goldColor: '#c69c6d', backgroundColor: '#070a0e',
    inkDeep: '7, 10, 14', ink: '11, 14, 19', paper: '255, 255, 255', washi: '244, 241, 234',
    dialogueColor: '#bae6fd', thoughtColor: '#c4b5fd', markColor: '#CE93D8',
    ui: {
      colorScheme: 'dark',
      canvas: '#0b0e13', surface1: '#12161d', surface2: '#181d26', elevated: '#1e2430',
      backdrop: 'rgba(3, 5, 8, 0.80)',
      border: 'rgba(244, 241, 234, 0.09)', borderStrong: 'rgba(244, 241, 234, 0.20)',
      ink: '#f0ece2', inkMuted: '#aba69b', inkFaint: '#757168',
      accentInk: '#ffffff', stateOn: '#58b97c', stateAlways: '#6da8ec', stateDanger: '#e2645a',
      shadow: '0 24px 64px rgba(0, 0, 0, 0.50)'
    }
  },
  anbu: { label: '暗部夜行', modeLabel: '青夜', textColor: '#e6edf5', accentColor: '#6aa4ff', goldColor: '#9fb7d9', backgroundColor: '#080d16',
    inkDeep: '6, 10, 18', ink: '10, 16, 26', paper: '255, 255, 255', washi: '230, 237, 245',
    dialogueColor: '#a8c8ff', thoughtColor: '#b8a8e8', markColor: '#8fb8ff',
    ui: {
      colorScheme: 'dark',
      canvas: '#090e17', surface1: '#101725', surface2: '#162033', elevated: '#1c2940',
      backdrop: 'rgba(4, 8, 15, 0.82)',
      border: 'rgba(220, 234, 255, 0.10)', borderStrong: 'rgba(220, 234, 255, 0.22)',
      ink: '#e8eff8', inkMuted: '#9fb0c8', inkFaint: '#697b95',
      accentInk: '#ffffff', stateOn: '#56c28b', stateAlways: '#78b6ff', stateDanger: '#ee6f6b',
      shadow: '0 24px 64px rgba(2, 6, 14, 0.56)'
    }
  },
  akatsuki: { label: '晓之绯云', modeLabel: '绯夜', textColor: '#f1e8e8', accentColor: '#d7263d', goldColor: '#e0b15a', backgroundColor: '#12070a',
    inkDeep: '18, 7, 10', ink: '24, 12, 15', paper: '255, 255, 255', washi: '241, 232, 232',
    dialogueColor: '#f0a8a8', thoughtColor: '#d8a8c8', markColor: '#e8a0b0',
    ui: {
      colorScheme: 'dark',
      canvas: '#13090c', surface1: '#1c0e13', surface2: '#26141a', elevated: '#311a22',
      backdrop: 'rgba(12, 4, 7, 0.84)',
      border: 'rgba(255, 228, 232, 0.10)', borderStrong: 'rgba(255, 228, 232, 0.22)',
      ink: '#f4ebeb', inkMuted: '#b9a2a5', inkFaint: '#836a6e',
      accentInk: '#ffffff', stateOn: '#5ebc82', stateAlways: '#75aeea', stateDanger: '#ff7077',
      shadow: '0 24px 64px rgba(10, 2, 4, 0.58)'
    }
  },
  scroll: { label: '古旧卷轴', modeLabel: '和纸', textColor: '#3b2a18', accentColor: '#9a4b24', goldColor: '#8a5f2a', backgroundColor: '#ead7a8',
    inkDeep: '226, 208, 164', ink: '240, 228, 196', paper: '80, 58, 32', washi: '70, 52, 30',
    dialogueColor: '#8a4b1e', thoughtColor: '#6b5a9e', markColor: '#9a3b2e',
    ui: {
      colorScheme: 'light',
      canvas: '#f4ebd6', surface1: '#ebe0c5', surface2: '#e2d4b4', elevated: '#faf4e6',
      backdrop: 'rgba(42, 30, 18, 0.56)',
      border: 'rgba(74, 52, 26, 0.14)', borderStrong: 'rgba(74, 52, 26, 0.28)',
      ink: '#2e2012', inkMuted: '#5d4831', inkFaint: '#7c664d',
      accentInk: '#fffaf2', stateOn: '#267a48', stateAlways: '#2764a6', stateDanger: '#b9382e',
      shadow: '0 20px 52px rgba(42, 30, 18, 0.24)'
    }
  },
  mist: { label: '雾隐冷雨', modeLabel: '冷雾', textColor: '#e8f3f5', accentColor: '#6bc7d9', goldColor: '#a8d8df', backgroundColor: '#0b1a1f',
    inkDeep: '8, 20, 25', ink: '12, 26, 32', paper: '255, 255, 255', washi: '232, 243, 245',
    dialogueColor: '#a8e0ea', thoughtColor: '#b0c8e8', markColor: '#8fd8e8',
    ui: {
      colorScheme: 'dark',
      canvas: '#0b181d', surface1: '#11232a', surface2: '#172f38', elevated: '#1e3b46',
      backdrop: 'rgba(5, 13, 16, 0.82)',
      border: 'rgba(220, 244, 248, 0.10)', borderStrong: 'rgba(220, 244, 248, 0.22)',
      ink: '#e8f3f5', inkMuted: '#99b9c1', inkFaint: '#658790',
      accentInk: '#062028', stateOn: '#56c297', stateAlways: '#72b9ea', stateDanger: '#f07167',
      shadow: '0 24px 64px rgba(3, 11, 14, 0.54)'
    }
  }
};

export const FONT_PRESETS = {
  system: { label: '系统黑体', family: "'Noto Sans SC','Microsoft YaHei UI','PingFang SC','Segoe UI',system-ui,sans-serif" },
  serif: { label: '宋明体', family: "'Noto Serif SC','Source Han Serif SC','Songti SC','SimSun',serif" },
  kai: { label: '楷体手札', family: "'Kaiti SC','STKaiti','KaiTi',cursive" },
  mono: { label: '等宽字体', family: "'JetBrains Mono','Fira Code','Noto Sans SC',monospace" },
  round: { label: '圆润黑体', family: "'Noto Sans SC','Microsoft YaHei UI','PingFang SC',sans-serif" },
  song: { label: '中文宋体', family: "'Noto Serif SC','SimSun','Songti SC',serif" },
  fangsong: { label: '仿宋卷文', family: "'FangSong','STFangsong','Noto Serif SC',serif" },
  brush: { label: '毛笔手写', family: "'Kaiti SC','STKaiti','KaiTi',cursive" },
  custom: { label: '自定义', family: '' }
};

export const DEFAULT_UI_SETTINGS = stateManager.getDefaultState()._ui.settings;
export const PLAYER_SECTION_ORDER = Object.freeze(['appearance', 'gameplay', 'connection', 'media']);
export const PLAYER_SECTION_FIELDS = Object.freeze({
  appearance: Object.freeze(['themePreset', 'fontPreset', 'fontFamily', 'fontSize', 'lineHeight', 'chatMaxWidth', 'paragraphIndent', 'aiCardStyle', 'textColor', 'accentColor', 'goldColor', 'backgroundColor', 'backgroundImage', 'backgroundOpacity']),
  gameplay: Object.freeze(['showVariableSummary', 'reasoningOpen', 'tacticalCombat', 'autoArchive', 'historyViewTurns']),
  media: Object.freeze(['musicEnabled', 'musicVolume', 'musicLoop', 'musicShuffle'])
});

export function clampSettingRange(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

export function normalizeSettingsAudioList(list) {
  return (Array.isArray(list) ? list : []).map(item => {
    if (typeof item === 'string') return { title: '', url: item.trim() };
    return { title: item.title || '', url: String(item.url || '').trim() };
  }).filter(item => item.url);
}

export function mergeSettings(settings = {}) {
  const next = { ...DEFAULT_UI_SETTINGS, ...settings };
  next.historyViewTurns = normalizeHistoryViewTurns(next.historyViewTurns);
  if (!THEME_PRESETS[next.themePreset]) next.themePreset = DEFAULT_UI_SETTINGS.themePreset;
  if (!FONT_PRESETS[next.fontPreset]) next.fontPreset = DEFAULT_UI_SETTINGS.fontPreset || 'system';
  next.fontSize = clampSettingRange(next.fontSize, 12, 24, DEFAULT_UI_SETTINGS.fontSize);
  next.lineHeight = clampSettingRange(next.lineHeight, 1.2, 2.4, DEFAULT_UI_SETTINGS.lineHeight);
  next.chatMaxWidth = clampSettingRange(next.chatMaxWidth, 560, 1400, DEFAULT_UI_SETTINGS.chatMaxWidth);
  next.backgroundOpacity = clampSettingRange(next.backgroundOpacity, 0.2, 1, DEFAULT_UI_SETTINGS.backgroundOpacity);
  next.musicVolume = clampSettingRange(next.musicVolume, 0, 100, DEFAULT_UI_SETTINGS.musicVolume);
  return next;
}

export function applyLocalSettings(settings = stateManager.getSub('_ui').settings) {
  const s = mergeSettings(settings);
  const root = document.documentElement;
  root.style.setProperty('--font-body', s.fontFamily);
  root.style.setProperty('--text-base', `${s.fontSize}px`);
  root.style.setProperty('--chat-font-size', `${s.fontSize}px`);
  root.style.setProperty('--chat-line-height', String(s.lineHeight));
  root.style.setProperty('--leading-relaxed', String(s.lineHeight));
  root.style.setProperty('--chat-max-w', `${s.chatMaxWidth}px`);
  root.style.setProperty('--text-primary', s.textColor);
  root.style.setProperty('--c-shuiro', s.accentColor);
  root.style.setProperty('--c-kin', s.goldColor);
  const preset = THEME_PRESETS[s.themePreset] || THEME_PRESETS.konoha;
  const ui = preset.ui || THEME_PRESETS.konoha.ui;
  root.style.setProperty('--ink-deep-rgb', preset.inkDeep);
  root.style.setProperty('--ink-rgb', preset.ink);
  root.style.setProperty('--paper-rgb', preset.paper);
  root.style.setProperty('--washi-rgb', preset.washi);
  root.style.setProperty('--chat-dialogue-color', preset.dialogueColor);
  root.style.setProperty('--chat-thought-color', preset.thoughtColor);
  root.style.setProperty('--chat-mark-color', preset.markColor);
  root.style.setProperty('--ui-canvas', ui.canvas);
  root.style.setProperty('--ui-surface-1', ui.surface1);
  root.style.setProperty('--ui-surface-2', ui.surface2);
  root.style.setProperty('--ui-surface-elevated', ui.elevated);
  root.style.setProperty('--ui-backdrop', ui.backdrop);
  root.style.setProperty('--ui-border', ui.border);
  root.style.setProperty('--ui-border-strong', ui.borderStrong);
  root.style.setProperty('--ui-ink', ui.ink);
  root.style.setProperty('--ui-ink-muted', ui.inkMuted);
  root.style.setProperty('--ui-ink-faint', ui.inkFaint);
  root.style.setProperty('--ui-accent', s.accentColor || preset.accentColor);
  root.style.setProperty('--ui-accent-ink', ui.accentInk);
  root.style.setProperty('--ui-gold', s.goldColor || preset.goldColor);
  root.style.setProperty('--ui-state-on', ui.stateOn);
  root.style.setProperty('--ui-state-always', ui.stateAlways);
  root.style.setProperty('--ui-state-danger', ui.stateDanger);
  root.style.setProperty('--ui-shadow', ui.shadow);
  root.style.setProperty('--ui-color-scheme', ui.colorScheme);
  root.dataset.theme = s.themePreset;
  root.dataset.colorScheme = ui.colorScheme;
  document.body.style.backgroundColor = s.backgroundColor;
  document.body.dataset.bgMode = 'image';
  if (s.backgroundImage && s.backgroundImage !== 'img/bg-home.png') {
    document.body.style.setProperty('--custom-bg-image', `url("${s.backgroundImage}")`);
  } else {
    document.body.style.removeProperty('--custom-bg-image');
  }
  document.body.style.setProperty('--custom-bg-opacity', String(s.backgroundOpacity));
  document.body.dataset.aiCardStyle = s.aiCardStyle;
  document.body.dataset.paragraphIndent = String(s.paragraphIndent);
}
