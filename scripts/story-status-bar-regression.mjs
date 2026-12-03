import assert from 'node:assert/strict';
import {
  extractStoryStatusBlocks,
  parseStoryStatusFields,
  restoreStoryStatusBlocks
} from '../js/ui/story-status-bar.js';
import {
  DEFAULT_MAIN_PRESET,
  STORY_STATUS_BAR_PRESET_ENTRY
} from '../js/data/default-preset.js';

let passed = 0;
const ok = label => {
  passed += 1;
  console.log(`PASS ${label}`);
};

// 1. Preset entry exists and is enabled by default
const presetEntry = DEFAULT_MAIN_PRESET.entries.find(e => e.id === STORY_STATUS_BAR_PRESET_ENTRY.id);
assert.ok(presetEntry, 'DEFAULT_MAIN_PRESET must include STORY_STATUS_BAR_PRESET_ENTRY');
assert.equal(presetEntry.enabled, true);
assert.match(presetEntry.content, /【状态栏】/);
assert.match(presetEntry.content, /【状态终】/);
ok('default main preset includes enabled story status bar entry');

// 2. Bracket format with explicit closing tag
const sample = [
  '微风拂过木叶演习场的木桩。',
  '',
  '【状态栏】',
  '时间：木叶48年4月12日 · 午后',
  '地点：木叶隐村 · 第三训练场',
  '状态：查克拉充沛 · 同行：旗木卡卡西、宇智波佐助',
  '节点：中忍考试前夕（待推进：前往火影大楼领取任务）',
  '【状态终】',
  '',
  '[行动1] 前往火影大楼'
].join('\n');

const extracted = extractStoryStatusBlocks(sample);
assert.equal(extracted.blocks.length, 1);
assert.ok(extracted.text.includes('%%%STORY_STATUS_0%%%'));
assert.ok(extracted.text.includes('[行动1] 前往火影大楼'));
assert.ok(!extracted.text.includes('【状态栏】'));
const card = extracted.blocks[0];
assert.ok(card.includes('class="story-status-bar"'));
assert.ok(card.includes('class="ssb-time">木叶48年4月12日 · 午后</span>'));
assert.ok(card.includes('ssb-item--location'));
assert.ok(card.includes('ssb-item--plot'));
assert.ok(card.includes('中忍考试前夕（待推进：前往火影大楼领取任务）'));
ok('bracket status block parses fields and renders styled card');

// 3. Unclosed block stops cleanly before [行动]
const unclosed = [
  '正段落。',
  '【状态栏】',
  '时间：木叶48年5月1日 · 清晨',
  '地点：一乐拉面',
  '[行动] 推门离开'
].join('\n');
const exUnclosed = extractStoryStatusBlocks(unclosed);
assert.equal(exUnclosed.blocks.length, 1);
assert.ok(exUnclosed.text.includes('[行动] 推门离开'), 'action option after unclosed status bar must remain intact');
assert.ok(exUnclosed.blocks[0].includes('一乐拉面'));
assert.ok(!exUnclosed.blocks[0].includes('推门离开'));
ok('unclosed bracket status block terminates before action options');

// 4. XML compatibility (<story_status> and <status_bar>) + XSS escaping
const xmlSample = `<story_status>\n时间：<img src=x onerror=alert(1)>\n节点：<script>evil()</script>波之国护送\n</story_status>`;
const exXml = extractStoryStatusBlocks(xmlSample);
assert.equal(exXml.blocks.length, 1);
assert.ok(!exXml.blocks[0].includes('<script>'), 'script tag must be HTML-escaped');
assert.ok(!exXml.blocks[0].includes('<img'), 'img tag must be HTML-escaped');
assert.ok(exXml.blocks[0].includes('&lt;script&gt;evil()&lt;/script&gt;波之国护送'));
ok('XML tags and XSS payloads are safely parsed and escaped');

// 5. Restore strips surrounding <p> wrapper cleanly
const restored = restoreStoryStatusBlocks('<p>正文</p><p>%%%STORY_STATUS_0%%%</p><p>后续</p>', extracted.blocks);
assert.ok(!restored.includes('<p><aside'));
assert.ok(restored.includes('<p>正文</p><aside class="story-status-bar"'));
ok('placeholder restoration removes redundant paragraph wrappers');

// 6. Streaming empty/pending header renders pending badge
const pending = extractStoryStatusBlocks('正文\n【状态栏】\n');
assert.equal(pending.blocks.length, 1);
assert.ok(pending.blocks[0].includes('story-status-bar--pending'));
assert.deepEqual(parseStoryStatusFields(''), []);
ok('streaming incomplete status header renders pending placeholder');

console.log(`Story status bar regression: ${passed} groups passed`);
