import { eventBus } from './event-bus.js';
import { normalizePresetActivation } from '../data/default-preset.js';
import { GAME_DATA } from '../data/game-data.js';
import { resolveCanonTechnique, sanitizeGeneratedStateSkill, toCanonicalStateSkill } from '../data/canon-database.js';
import { projectCorrectedMemory } from './memory-corrections.js';

const UPDATER_ENABLED_OWNERSHIP_PATTERN = /(?:变量模型开启时|后台(?:独立|二次)?变量(?:更新)?模型(?:已)?启用|由(?:后台|二次)变量模型(?:独立)?(?:生成|负责))/u;
const UPDATER_DISABLED_OWNERSHIP_PATTERN = /(?:变量模型关闭时|后台变量模型(?:未启用|已关闭)|严格只调用一次主模型|没有后台变量模型补写)/u;
const REASONING_CHECKLIST_MARKERS = Object.freeze([
  '1. 本轮请求原文：',
  '2. 任务拆解与硬约束：',
  '3. 权威证据与不确定项：',
  '4. 时间线、地点与场景：',
  '5. 玩家意图、行动边界与判定：',
  '6. NPC动机、知识边界与关系：',
  '7. 连续性状态：',
  '8. 因果、结果、记账与停止点：'
]);

export function containsFullReasoningChecklist(content) {
  const text = String(content || '');
  return text.includes('<reasoning>')
    && REASONING_CHECKLIST_MARKERS.every(marker => text.includes(marker));
}

export function conflictsWithEffectiveUpdaterMode(entry, updaterEnabled) {
  if (normalizePresetActivation(entry?.activation) !== 'always') return false;
  const content = String(entry?.content || '');
  return updaterEnabled
    ? UPDATER_DISABLED_OWNERSHIP_PATTERN.test(content)
    : UPDATER_ENABLED_OWNERSHIP_PATTERN.test(content);
}

export function normalizeTavernPosition(entry) {
  const position = String(entry?.tavernPosition || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  const absolute = Number(entry?.sourceMeta?.injectionPosition) === 1;
  if (absolute || ['absolute', 'depth', 'in-chat', 'inchat'].includes(position)) return 'depth';
  if (['bottom', 'after-history', 'afterhistory'].includes(position)) return 'bottom';
  return 'top';
}

export function normalizeTavernDepth(entry) {
  const value = entry?.tavernDepth ?? entry?.sourceMeta?.injectionDepth;
  const depth = Number(value);
  return Number.isInteger(depth) && depth >= 0 ? depth : 0;
}

export function normalizeTavernOrder(entry, fallback = 0) {
  const value = entry?.tavernOrder ?? entry?.sourceMeta?.injectionOrder;
  const order = Number(value);
  return Number.isFinite(order) ? order : fallback;
}

export function injectPresetDepthMessages(conversation, injections) {
  const base = Array.isArray(conversation) ? conversation : [];
  if (!Array.isArray(injections) || injections.length === 0) return [...base];

  const slots = new Map();
  for (const injection of injections) {
    const depth = normalizeTavernDepth(injection.entry);
    const anchor = Math.max(0, base.length - Math.min(depth, base.length));
    if (!slots.has(anchor)) slots.set(anchor, []);
    slots.get(anchor).push(injection);
  }
  for (const slot of slots.values()) {
    slot.sort((left, right) => (
      normalizeTavernOrder(left.entry, left.sourceOrder)
      - normalizeTavernOrder(right.entry, right.sourceOrder)
      || left.sourceOrder - right.sourceOrder
    ));
  }

  const merged = [];
  for (let index = 0; index <= base.length; index++) {
    if (slots.has(index)) merged.push(...slots.get(index));
    if (index < base.length) merged.push(base[index]);
  }
  return merged;
}

export function filterCharacterMemoryDelta(delta, presentNpcs = []) {
  if (!delta?.changes || typeof delta.changes !== 'object') return delta || null;
  const allowed = new Set((presentNpcs || []).flatMap(item => [item?.npc, ...(item?.aliases || [])])
    .map(value => String(value || '').trim()).filter(Boolean));
  const changes = Object.fromEntries(Object.entries(delta.changes).filter(([name, change]) => (
    allowed.has(String(change?.npcName || name).trim())
  )));
  return Object.keys(changes).length ? { ...delta, changes } : null;
}

export const IMAGE_CONTRACT_PROMPT = `【隐藏绘图契约】
当且仅当你完成本回合全部正文和运行时结构标签后，再追加一个 <image_contract version="1"> 标签。标签内容必须是严格 JSON，不得使用 Markdown 代码围栏，不得在正文中提及它。
JSON 格式：
{"schema":"naruto.visual-contract/v1","purpose":"turn_illustration","scene":{"summary":"最值得定格的单一画面","location":"地点","action":"动作与环境","mood":"氛围"},"shot":{"framing":"景别","viewpoint":"视角","composition":"构图","lighting":"光线"},"subjects":[{"id":"稳定角色ID（未知可留空）","name":"姓名","appearance":"仅写已知外观","pose":"姿态","expression":"表情"}],"style":{"positive":["画面风格"],"negative":["应避免的元素"]},"continuity":{"keep":["必须保持的已知特征"],"avoid":["不得出现的错误或剧透"]}}
绘图契约内所有文本字段（scene 的 summary/location/action/mood、shot、subjects 的外观姿态表情、style.positive/negative、continuity.keep/avoid）一律用英文书写，优先采用动漫常见的英文标签词汇；正文叙事仍用中文，二者互不影响。
不得把未公开秘密、NPC心声或推理过程写入绘图契约。`;

const PLAYER_SKILL_TYPES = new Set(['jutsu', 'taijutsu', 'genjutsu', 'support']);
const PLAYER_SKILL_CATEGORIES = new Map([
  ['忍术', 'jutsu'], ['体术', 'taijutsu'], ['幻术', 'genjutsu'], ['支援', 'support'], ['辅助', 'support']
]);
const PLAYER_SKILL_FIELDS = new Map([
  ['名称', 'name'], ['等级', 'rank'], ['属性', 'element'], ['消耗', 'cost'],
  ['消耗资源', 'resource_type'], ['威力', 'power'], ['熟练度', 'mastery'],
  ['描述', 'description'], ['类型', 'type'], ['数据库ID', 'technique_id'], ['来源', 'source'],
  ['name', 'name'], ['rank', 'rank'], ['element', 'element'], ['cost', 'cost'], ['resource', 'resource_type'],
  ['resource_type', 'resource_type'], ['power', 'power'], ['mastery', 'mastery'], ['description', 'description'],
  ['type', 'type'], ['technique_id', 'technique_id'], ['source', 'source']
]);
const PLAYER_SKILL_CATEGORY_NAMES = {
  jutsu: '忍术', taijutsu: '体术', genjutsu: '幻术', support: '支援'
};
const PLAYER_SKILL_FIELD_NAMES = {
  name: '名称', rank: '等级', element: '属性', cost: '消耗',
  resource_type: '消耗资源', power: '威力', mastery: '熟练度',
  description: '描述', type: '类型', technique_id: '数据库ID', source: '来源'
};

export function normalizePlayerSkillName(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\u00b7:?,??!???()??\-?_]/g, '');
}

function splitSkillField(body, separator) {
  for (const [field, normalized] of PLAYER_SKILL_FIELDS) {
    const suffix = separator + field;
    if (body.endsWith(suffix)) return { name: body.slice(0, -suffix.length), field: normalized };
  }
  return { name: body, field: null };
}

export function parseFlatPlayerSkillWrite(update) {
  const prefix = '技能·';
  const key = String(update?.key || '');
  if (!key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  for (const [category, type] of PLAYER_SKILL_CATEGORIES) {
    const categoryPrefix = category + '·';
    if (!rest.startsWith(categoryPrefix)) continue;
    const parsed = splitSkillField(rest.slice(categoryPrefix.length), '·');
    return parsed.name ? { ...parsed, type } : null;
  }
  return null;
}

export function parsePathPlayerSkillWrite(update) {
  const path = String(update?.path || '');
  if (!path.startsWith('skills.')) return null;
  const rest = path.slice(7);
  const separator = rest.indexOf('.');
  if (separator < 0) return null;
  const type = rest.slice(0, separator);
  if (!PLAYER_SKILL_TYPES.has(type)) return null;
  const parsed = splitSkillField(rest.slice(separator + 1), '.');
  const assignedField = update.op === 'assign' && PLAYER_SKILL_FIELDS.get(String(update.key || ''));
  return parsed.name ? { ...parsed, field: assignedField || parsed.field, type } : null;
}

export function canonicalizePlayerSkillWrites(flatVars, pathVars, orderedVars = [], existingState = {}) {
  const groups = new Map();
  const addUpdate = (update, collection, parsed) => {
    if (!parsed || !parsed.name) return;
    const key = parsed.type + '|' + normalizePlayerSkillName(parsed.name);
    const group = groups.get(key) || { type: parsed.type, name: parsed.name, refs: [] };
    group.refs.push({ update, collection, parsed });
    groups.set(key, group);
  };
  for (const update of flatVars) addUpdate(update, flatVars, parseFlatPlayerSkillWrite(update));
  for (const update of pathVars) addUpdate(update, pathVars, parsePathPlayerSkillWrite(update));
  if (!groups.size) return;

  const existingKeys = new Set();
  const existingByTechniqueId = new Map();
  for (const key of Object.keys(existingState || {})) {
    const parsed = parseFlatPlayerSkillWrite({ key });
    if (!parsed) continue;
    existingKeys.add(parsed.type + '|' + normalizePlayerSkillName(parsed.name));
    const resolution = resolveCanonTechnique(parsed.name);
    if (resolution.status === 'matched' && !existingByTechniqueId.has(resolution.technique.id)) {
      existingByTechniqueId.set(resolution.technique.id, { type: parsed.type, name: parsed.name });
    }
  }

  const removals = new Set();
  const additions = new Map();
  for (const group of groups.values()) {
    const candidate = { type: group.type, name: group.name };
    for (const { update, parsed } of group.refs) {
      if (!parsed.field && update.value && typeof update.value === 'object') Object.assign(candidate, update.value);
      else if (parsed.field) candidate[parsed.field] = update.value;
    }
    const proposedName = candidate.name || candidate['名称'] || group.name;
    const resolution = resolveCanonTechnique(proposedName);
    const addressedExisting = existingKeys.has(group.type + '|' + normalizePlayerSkillName(group.name));
    if (addressedExisting) continue;

    const existing = resolution.status === 'matched'
      ? existingByTechniqueId.get(resolution.technique.id)
      : null;
    if (existing) {
      for (const { update, collection, parsed } of group.refs) {
        if (collection === flatVars) {
          const category = PLAYER_SKILL_CATEGORY_NAMES[existing.type] || PLAYER_SKILL_CATEGORY_NAMES[group.type];
          const field = parsed.field ? `·${PLAYER_SKILL_FIELD_NAMES[parsed.field] || parsed.field}` : '';
          update.key = `技能·${category}·${existing.name}${field}`;
        } else {
          const field = parsed.field && update.op !== 'assign' ? `.${parsed.field}` : '';
          update.path = `skills.${existing.type}.${existing.name}${field}`;
        }
        if (!parsed.field && update.value && typeof update.value === 'object') {
          update.value = { ...update.value, name: existing.name, type: existing.type };
          if ('名称' in update.value) update.value['名称'] = existing.name;
        }
      }
      continue;
    }

    let skill;
    if (resolution.status === 'matched') {
      skill = toCanonicalStateSkill(resolution.technique, { mastery: candidate.mastery ?? candidate['熟练度'] });
    } else {
      skill = sanitizeGeneratedStateSkill(candidate, { typeHint: group.type });
      if (resolution.status === 'ambiguous') {
        const diagnostic = { name: proposedName, candidates: resolution.candidates.map(item => item.id) };
        console.warn('[Pipeline] Ambiguous canonical technique alias:', diagnostic);
        eventBus.emit('canon:ambiguous-technique', diagnostic);
      }
    }
    for (const ref of group.refs) removals.add(ref.update);
    const replacement = { path: 'skills.' + skill.type + '.' + skill.name, op: 'set', value: skill };
    const key = skill.type + '|' + normalizePlayerSkillName(skill.name);
    const priorReplacement = additions.get(key);
    const index = orderedVars.findIndex(update => update === priorReplacement || group.refs.some(ref => ref.update === update));
    if (index >= 0) orderedVars.splice(index, 0, replacement);
    additions.set(key, replacement);
  }

  for (let index = flatVars.length - 1; index >= 0; index--) if (removals.has(flatVars[index])) flatVars.splice(index, 1);
  for (let index = pathVars.length - 1; index >= 0; index--) if (removals.has(pathVars[index])) pathVars.splice(index, 1);
  pathVars.push(...additions.values());
}

export function extractPipelineKonohaYear(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const match = String(value || '').match(/木叶\s*(\d+)\s*年/);
  return match ? Number(match[1]) : null;
}

export function resolvePipelineKonohaYear(state) {
  const memory = state._memory?.corrections?.length
    ? projectCorrectedMemory(state._memory, state._continuity)
    : state._memory;
  const values = [
    state['世界·时间'],
    state['世界·年代'],
    memory?.recent_summary,
    memory?.compressed_summary
  ];
  for (const value of values) {
    const year = extractPipelineKonohaYear(value);
    if (Number.isFinite(year)) return year;
  }
  return 48;
}

export function describePipelineEraNote(year) {
  if (year < 0) return '远古/忍宗相关时代，现代忍村、五影、晓和原作角色通常不存在。';
  if (year < 20) return '忍村制度早期或第一次忍界大战前后，许多后世组织与角色尚未出现。';
  if (year < 35) return '第二次忍界大战前后，三忍、雨之国创伤和早期晓理念可作为时代重点。';
  if (year < 48) return '第三次忍界大战及战后余波阶段，九尾之乱和鸣人出生可能尚未发生或刚发生。';
  if (year < 55) return '木叶战后重建期，鸣人/佐助幼年，卡卡西暗部期，宇智波灭族尚未发生。';
  if (year < 60) return '原作第一部前后，宇智波灭族可能已发生；晓仍未全面公开捕捉尾兽。';
  if (year < 63) return '疾风传前后，晓公开行动、尾兽捕捉、佩恩袭击和五影会谈需按具体日期判断。';
  return '战后/新时代阶段，需区分六代、七代火影与博人时代科技化进程。';
}

export function summarizePipelineEquipment(items) {
  if (!items || Object.keys(items).length === 0) return '无';
  return Object.entries(items).map(([name, info]) => {
    if (typeof info === 'object') return `${name}×${info.quantity || 1}(${info.quality || '普通'})`;
    return name;
  }).join(' | ');
}

export function summarizePipelineEquipmentFull(items) {
  return [
    `- 武器: ${summarizePipelineEquipment(items.weapons)}`,
    `- 忍具: ${summarizePipelineEquipment(items.tools)}`,
    `- 消耗品: ${summarizePipelineEquipment(items.consumables)}`,
    `- 金钱: ${items.ryo || 0}两`
  ].join('\n');
}

export function summarizePipelineEquipmentCompact(items) {
  const equipped = Object.entries(items.equipped || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
  return [
    equipped.length ? `已装备: ${equipped.join(' | ')}` : '已装备: 无',
    `- 金钱: ${items.ryo || 0}两`
  ].join('\n');
}

export function summarizePipelineMissions(activeMissions) {
  if (!activeMissions || activeMissions.length === 0) return '无进行中的任务';
  return activeMissions.map(m => `[${m.rank || 'D'}] ${m.title}`).join('\n');
}

export function summarizePipelineMissionsCompact(activeMissions) {
  if (!activeMissions || activeMissions.length === 0) return '无进行中的任务';
  return activeMissions.slice(0, 4).map(m => `[${m.rank || 'D'}] ${m.title}${m.status ? ' ' + m.status : ''}`).join(' | ');
}

export function summarizePipelinePromotion(state) {
  return [
    `- 经验: ${state['进度·经验'] || 0}/${state['进度·下一级经验'] || 100}`,
    `- 已完成任务: ${state['进度·已完成任务'] || 0}`,
    `- 突破待处理: ${state['进度·突破待处理'] || 0}`
  ].join('\n');
}

export function scanPipelineFlatSkills(state) {
  const result = { jutsu: {}, taijutsu: {}, genjutsu: {}, support: {}, talents: {}, kekkei_genkai: {} };
  const fieldMap = {
    '名称': 'name', '等级': 'rank', '属性': 'element', '消耗': 'cost', '消耗资源': 'resource_type',
    '威力': 'power', '熟练度': 'mastery', '描述': 'description', '类型': 'type',
    '数据库ID': 'technique_id', '来源': 'source'
  };
  for (const key of Object.keys(state)) {
    const m = key.match(/^技能·(忍术|体术|幻术|支援|天赋|血继限界)·(.+)·(名称|等级|属性|消耗|消耗资源|威力|熟练度|描述|类型|数据库ID|来源)$/);
    if (m) {
      const [, cat, name, field] = m;
      const catKey = cat === '忍术' ? 'jutsu' : cat === '体术' ? 'taijutsu' : cat === '幻术' ? 'genjutsu' : cat === '支援' ? 'support' : cat === '血继限界' ? 'kekkei_genkai' : 'talents';
      if (!result[catKey][name]) result[catKey][name] = { name };
      result[catKey][name][fieldMap[field] || field] = state[key];
    }
  }
  if (state['技能·血继限界'] && Object.keys(result.kekkei_genkai).length === 0) {
    result.kekkei_genkai = state['技能·血继限界'];
  }
  return result;
}

export function scanPipelineFlatItems(state) {
  const result = { weapons: {}, armor: {}, tools: {}, consumables: {}, ryo: state['进度·金钱'] || 0, equipped: {} };
  const catMap = { '道具': 'tools', '消耗品': 'consumables', '武器': 'weapons', '防具': 'armor' };
  for (const key of Object.keys(state)) {
    const m = key.match(/^物品·(道具|消耗品|武器|防具)·(.+)·(数量|品质|描述|说明)$/);
    if (m) {
      const [, cat, name, field] = m;
      const catKey = catMap[cat];
      const fieldRev = { '数量': 'quantity', '品质': 'quality', '描述': 'description', '说明': 'description' };
      if (!result[catKey][name]) result[catKey][name] = {};
      result[catKey][name][fieldRev[field] || field] = state[key];
    }
  }
  for (const slot of ['武器', '防具', '饰品1', '饰品2']) {
    const val = state[`物品·已装备·${slot}`];
    if (val) result.equipped[slot] = val;
  }
  return result;
}

export function summarizePipelineDerivedStats(state) {
  const skills = scanPipelineFlatSkills(state);
  const best = (group) => Math.max(0, ...Object.values(group || {}).map(item => Number(item?.mastery) || 0));
  const jutsu = best(skills.jutsu);
  const taijutsu = best(skills.taijutsu);
  const genjutsu = best(skills.genjutsu);
  const derived = {
    ninjutsu: Math.round((state['属性·查克拉'] || 0) * 0.45 + (state['属性·精神力'] || 0) * 0.25 + jutsu * 0.7),
    taijutsu: Math.round((state['属性·体力'] || 0) * 0.45 + (state['属性·速度'] || 0) * 0.9 + taijutsu * 0.9),
    genjutsu: Math.round((state['属性·精神力'] || 0) * 0.75 + (state['属性·查克拉'] || 0) * 0.2 + genjutsu * 0.9),
    defense: Math.round((state['属性·生命力'] || 0) * 0.18 + (state['属性·体力'] || 0) * 0.25),
    initiative: Math.round((state['属性·速度'] || 0) * 0.8 + (state['属性·精神力'] || 0) * 0.15 + (state['属性·幸运'] || 0) * 0.5)
  };
  const rank = state['玩家·忍阶'] || '下忍';
  const benchmark = GAME_DATA.getRankBenchmark(rank);
  return [
    `- 忍术战力: ${derived.ninjutsu}`,
    `- 体术战力: ${derived.taijutsu}`,
    `- 幻术战力: ${derived.genjutsu}`,
    `- 防御韧性: ${derived.defense}`,
    `- 先手/反应: ${derived.initiative}`,
    `- 当前忍阶参考区间: 查克拉${benchmark.chakra[0]}-${benchmark.chakra[1]} | 生命力${benchmark.vitality[0]}-${benchmark.vitality[1]} | 体力${benchmark.stamina[0]}-${benchmark.stamina[1]} | 速度${benchmark.speed[0]}-${benchmark.speed[1]}`
  ].join('\n');
}

export function topPipelineSkillEntries(group) {
  if (!group || typeof group !== 'object') return [];
  return Object.entries(group)
    .map(([name, data]) => `${name}${data.mastery != null ? '(' + data.mastery + ')' : ''}`)
    .slice(0, 8);
}

export function formatPipelineBloodlineEntries(group, { compact = false } = {}) {
  if (group == null || group === '') return [];
  if (typeof group !== 'object' || Array.isArray(group)) return [String(group)];

  const formatEntry = (fallbackName, data) => {
    if (data == null) return fallbackName;
    if (typeof data !== 'object' || Array.isArray(data)) return `${fallbackName}: ${String(data)}`;
    const name = data.name || data['名称'] || fallbackName;
    const rank = data.rank ?? data['等级'];
    const mastery = data.mastery ?? data['熟练度'];
    const description = data.description ?? data['描述'] ?? data['说明'];
    const status = [
      rank ? String(rank) : '',
      mastery != null && mastery !== '' ? `熟练${mastery}` : ''
    ].filter(Boolean).join('/');
    const base = `${name}${status ? `[${status}]` : ''}`;
    if (!description) return base;
    const limit = compact ? 80 : 160;
    const detail = String(description).trim();
    return `${base}：${detail.length > limit ? `${detail.slice(0, limit)}…` : detail}`;
  };

  const isSingleRecord = ['name', '名称', 'rank', '等级', 'mastery', '熟练度', 'description', '描述']
    .some(field => Object.prototype.hasOwnProperty.call(group, field));
  if (isSingleRecord) return [formatEntry(group.name || group['名称'] || '血继限界', group)];
  return Object.entries(group).map(([name, data]) => formatEntry(name, data));
}

export function summarizePipelineSkillsCompact(skills = {}, topN = 5) {
  const allEntries = [];
  const categories = [
    ['忍', skills.jutsu], ['体', skills.taijutsu],
    ['幻', skills.genjutsu], ['辅', skills.support],
    ['天赋', skills.talents]
  ];
  for (const [label, group] of categories) {
    if (!group || typeof group !== 'object') continue;
    for (const [name, data] of Object.entries(group)) {
      allEntries.push({ label, name, mastery: Number(data?.mastery) || 0 });
    }
  }
  allEntries.sort((a, b) => b.mastery - a.mastery);
  const top = allEntries.slice(0, topN);
  const sections = [];
  const bloodlines = formatPipelineBloodlineEntries(skills.kekkei_genkai, { compact: true });
  if (bloodlines.length) sections.push(`血继: ${bloodlines.join(' | ')}`);
  const skillLine = top.map(e => `${e.name}(${e.label}${e.mastery})`).join(' | ');
  if (skillLine) sections.push(skillLine);
  return sections.join(' | ') || '无';
}

export function describePipelineTrackLabel(track) {
  const labels = {
    balanced: '均衡型',
    ninjutsu: '忍术型',
    taijutsu: '体术型',
    genjutsu: '幻术型',
    medical: '医疗/辅助型',
    sensory: '感知/情报型',
    command: '指挥型',
    infiltration: '潜入/暗杀型'
  };
  return labels[track] || track;
}

export function buildPipelinePinnedNpcBlock(name, rel) {
  const a = rel.affection || 0, t = rel.trust || 0, r = rel.respect || 0;
  const lines = [`<pinned_npc name="${name}">`];
  lines.push(`关系数值: 好感${a} 信任${t} 敬畏${r}`);
  if (rel.role) lines.push(`身份: ${rel.role}`);
  if (rel.faction) lines.push(`阵营: ${rel.faction}`);
  if (rel.info) lines.push(`简介: ${rel.info}`);
  if (rel.grand_summary) lines.push(`[关系编年史] ${rel.grand_summary}`);
  if (Array.isArray(rel.summaries) && rel.summaries.length > 0) {
    lines.push('[近期阶段总结]');
    for (const s of rel.summaries) lines.push(`- ${s.content}`);
  }
  if (Array.isArray(rel.history) && rel.history.length > 0) {
    lines.push('[最新互动]');
    for (const h of rel.history.slice(0, 10)) lines.push(`- [${h.time || ''}] ${h.summary}`);
  }
  if (rel.combat_stats) {
    const cs = rel.combat_stats;
    const statStr = Object.entries(cs)
      .filter(([k]) => !['忍术', '查克拉属性'].includes(k))
      .map(([k, v]) => `${k}:${v}`).join(' ');
    if (statStr) lines.push(`[战斗数据] ${statStr}`);
    if (Array.isArray(cs.忍术) && cs.忍术.length) {
      lines.push(`[已知招式] ${cs.忍术.map(item => `${item.名称}(${item.等级}/消耗${item.消耗})`).join('、')}`);
    }
  }
  if (Array.isArray(rel.tags) && rel.tags.length) lines.push(`标签: ${rel.tags.join('、')}`);
  if (Array.isArray(rel.known_secrets) && rel.known_secrets.length) lines.push(`已知秘密: ${rel.known_secrets.join('、')}`);
  lines.push('</pinned_npc>');
  return lines.join('\n');
}

export function summarizePipelineRelationships(relationships) {
  if (!relationships || Object.keys(relationships).length === 0) return '暂无特别关系';
  const parts = [];
  const pinnedParts = [];
  for (const [name, rel] of Object.entries(relationships)) {
    if (rel.pinned) {
      pinnedParts.push(buildPipelinePinnedNpcBlock(name, rel));
    } else {
      const a = rel.affection || 0, t = rel.trust || 0, r = rel.respect || 0;
      parts.push(`${name}: ${a > 30 ? '友好' : a < -30 ? '敌意' : '中立'}(${a}) 信${t} 敬${r}${rel.role ? ' ' + rel.role : ''}`);
    }
  }
  let result = '';
  if (pinnedParts.length) result += pinnedParts.join('\n');
  if (parts.length) result += (result ? '\n' : '') + parts.join(' | ');
  return result || '暂无特别关系';
}

export function summarizePipelineRelationshipsCompact(relationships) {
  if (!relationships || Object.keys(relationships).length === 0) return '暂无特别关系';
  const parts = [];
  const pinnedParts = [];
  for (const [name, rel] of Object.entries(relationships)) {
    if (rel.pinned) {
      pinnedParts.push(buildPipelinePinnedNpcBlock(name, rel));
    } else {
      const a = rel.affection || 0;
      if (Math.abs(a) >= 30 || (rel.role && rel.role !== '路人')) {
        parts.push(`${name}: ${a > 30 ? '友好' : a < -30 ? '敌意' : '中立'}(${a})`);
      }
    }
  }
  let result = '';
  if (pinnedParts.length) result += pinnedParts.join('\n');
  if (parts.length) result += (result ? '\n' : '') + parts.slice(0, 6).join(' | ');
  return result || '暂无特别关系';
}

export function summarizePipelineEventsStr(events) {
  if (!Array.isArray(events) || !events.length) return '无';
  return events.filter(Boolean).join('；') || '无';
}

export function summarizePipelineEvents(events) {
  if (!Array.isArray(events) || !events.length) return '无';
  return events.slice(-6).map(event => {
    if (typeof event === 'string') return event;
    if (!event || typeof event !== 'object') return '';
    const title = event.title || event.name || event.id || '未命名事件';
    const status = event.status ? `(${event.status})` : '';
    const detail = event.description || event.detail || event.location || '';
    return [title + status, detail].filter(Boolean).join(': ');
  }).filter(Boolean).join('；') || '无';
}

export function truncatePipelineSentence(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const strongBreak = cut.match(/^.*[。！？\n]/);
  if (strongBreak && strongBreak[0].length > limit * 0.5) return strongBreak[0];
  const softBreak = cut.match(/^.*[，,]/);
  if (softBreak && softBreak[0].length > limit * 0.4) return softBreak[0];
  return cut;
}
