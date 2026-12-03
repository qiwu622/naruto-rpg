import { escHtml } from '../utils/format.js';

const STORY_STATUS_BLOCK_PATTERN = new RegExp(
  [
    // 1) 【状态栏】 ... 【状态终】（兼容省略闭合标记，截止到行动选项或文末）
    String.raw`(?:\*\*)?(?:≈\s*状态栏\s*≈|【\s*(?:剧情)?状态栏\s*】)(?:\*\*)?[ \t]*\n*([\s\S]*?)(?:(?:\*\*)?(?:≈\s*状态终\s*≈|【\s*状态终\s*】)(?:\*\*)?|(?=\n[ \t]*(?:(?:[-*•]|\d+[.、])\s*)?(?:\[\s*行动(?:\s*\d+)?\s*\]|【\s*行动(?:选项)?\s*】))|$)`,
    // 2) <story_status>...</story_status> 或 <status_bar>...</status_bar>（兼容流式未闭合）
    String.raw`<(story_status|status_bar)(?:\s[^>]*)?>[ \t]*\n*([\s\S]*?)(?:<\/\1\s*>|$)`
  ].join('|'),
  'gi'
);

function classifyField(label) {
  const key = String(label || '').trim();
  if (/^(?:时间|日期|当前时间|木叶时间|时段|年代)$/.test(key)) return 'time';
  if (/^(?:地点|位置|当前地点|场景)$/.test(key)) return 'location';
  if (/^(?:节点|剧情|剧情节点|当前节点|当前剧情|主线|进度|事件|任务|待办)$/.test(key)) return 'plot';
  return 'state';
}

export function parseStoryStatusFields(body) {
  const lines = String(body || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const fields = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^[-=─━·•*]{2,}$/.test(line)) continue;
    const cleaned = line.replace(/^(?:[-*•▪▸◆]\s*|\d+[.、]\s*)/, '').trim();
    const match = cleaned.match(/^(?:\*\*)?([^:：\n]{1,16}?)(?:\*\*)?\s*[:：]\s*(.+)$/);
    if (match) {
      const label = match[1].replace(/^\*+|\*+$/g, '').trim();
      const value = match[2].trim();
      if (label && value) {
        fields.push({ label, value, kind: classifyField(label) });
        continue;
      }
    }
    if (fields.length > 0) {
      fields[fields.length - 1].value += `\n${cleaned}`;
    } else {
      fields.push({ label: '记录', value: cleaned, kind: 'state' });
    }
  }
  return fields;
}

export function renderStoryStatusCard(fields, { esc = escHtml } = {}) {
  const safeFields = Array.isArray(fields) ? fields : [];
  if (safeFields.length === 0) {
    return `<aside class="story-status-bar story-status-bar--pending" aria-label="剧情状态栏"><div class="ssb-head"><span class="ssb-badge">忍录 · 状态锚点</span><span class="ssb-pending">记录中…</span></div></aside>`;
  }

  let timeField = null;
  const bodyFields = [];
  for (const field of safeFields) {
    if (!timeField && field.kind === 'time') {
      timeField = field;
    } else {
      bodyFields.push(field);
    }
  }

  const timeHtml = timeField
    ? `<span class="ssb-time">${esc(timeField.value).replace(/\n/g, ' · ')}</span>`
    : '';
  const itemsHtml = bodyFields.map(field => {
    const mod = field.kind === 'plot'
      ? ' ssb-item--plot'
      : field.kind === 'location'
        ? ' ssb-item--location'
        : '';
    return `<div class="ssb-item${mod}"><span class="ssb-k">${esc(field.label)}</span><span class="ssb-v">${esc(field.value).replace(/\n/g, '<br>')}</span></div>`;
  }).join('');

  return `<aside class="story-status-bar" aria-label="剧情状态栏"><div class="ssb-head"><span class="ssb-badge">忍录 · 状态锚点</span>${timeHtml}</div>${itemsHtml ? `<div class="ssb-grid">${itemsHtml}</div>` : ''}</aside>`;
}

/**
 * Extracts formatted story status blocks into placeholders so subsequent
 * Markdown / bracket rules never mangle them, then restores them as styled cards.
 */
export function extractStoryStatusBlocks(text, { esc = escHtml } = {}) {
  const blocks = [];
  if (!text) return { text: '', blocks };
  const replaced = String(text).replace(STORY_STATUS_BLOCK_PATTERN, (_match, bracketBody, _xmlTag, xmlBody) => {
    const body = bracketBody !== undefined ? bracketBody : xmlBody;
    const fields = parseStoryStatusFields(body);
    blocks.push(renderStoryStatusCard(fields, { esc }));
    return `%%%STORY_STATUS_${blocks.length - 1}%%%`;
  });
  return { text: replaced, blocks };
}

export function restoreStoryStatusBlocks(html, blocks) {
  if (!blocks || blocks.length === 0) return html;
  return String(html)
    .replace(/<p>\s*%%%STORY_STATUS_(\d+)%%%\s*<\/p>/g, '%%%STORY_STATUS_$1%%%')
    .replace(/<br>\s*%%%STORY_STATUS_(\d+)%%%\s*(?:<br>)?/g, '%%%STORY_STATUS_$1%%%')
    .replace(/%%%STORY_STATUS_(\d+)%%%/g, (_match, idx) => blocks[Number(idx)] || '');
}
