// @ts-check
import { JsonStore } from './json-store.js';

const RETENTION_DAYS = 90;

function toUtcDate(date) {
  return (date instanceof Date ? date : new Date(date)).toISOString().slice(0, 10);
}

function normalizeSource(source) {
  return source === 'app' ? 'app' : 'web';
}

export class ActivityLogRepository {
  #store;
  #seenDate = '';
  #seenKeys = new Set();

  constructor(filePath) {
    this.#store = new JsonStore(filePath, {});
  }

  async init() {
    await this.#store.ensureExists();
  }

  /**
   * 按账号 ID + 日期 + 端(web/app)去重记录活跃；同一账号同一天同一端只写盘一次。
   */
  async record(userId, source = 'web', now = new Date()) {
    const uid = String(userId || '').trim();
    if (!uid || uid === 'dev_user') return false;
    const platform = normalizeSource(source);
    const ts = now instanceof Date ? now : new Date(now);
    const date = toUtcDate(ts);
    const cacheKey = `${date}|${uid}|${platform}`;

    if (this.#seenDate !== date) {
      this.#seenDate = date;
      this.#seenKeys.clear();
    }
    if (this.#seenKeys.has(cacheKey)) return false;
    this.#seenKeys.add(cacheKey);

    try {
      await this.#store.update((data) => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          throw new TypeError('Daily activity store must be an object');
        }
        const dayBucket = (data[date] && typeof data[date] === 'object' && !Array.isArray(data[date]))
          ? data[date]
          : (data[date] = {});
        const existing = dayBucket[uid];
        const prevSources = Array.isArray(existing?.sources) ? existing.sources : [];
        const hasSource = prevSources.includes(platform);
        if (existing && hasSource) {
          return { persist: false };
        }
        dayBucket[uid] = {
          last_seen: ts.toISOString(),
          sources: hasSource ? prevSources : [...prevSources, platform]
        };

        const cutoff = toUtcDate(new Date(ts.getTime() - RETENTION_DAYS * 86400000));
        for (const dayKey of Object.keys(data)) {
          if (dayKey < cutoff) delete data[dayKey];
        }
        return { persist: true };
      });
      return true;
    } catch (error) {
      this.#seenKeys.delete(cacheKey);
      throw error;
    }
  }

  async getDailyMap() {
    const data = await this.#store.read();
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return data;
  }
}

/**
 * 合并每日账号活跃（daily_activity.json）与历史 OAuth 登录日志（login_log.json），
 * 严格按账号 ID 去重，完全不受梯子/代理切 IP 影响。
 */
export function summarizeAccountActivity({ activityMap = {}, loginLog = [], now = new Date() } = {}) {
  const ts = now instanceof Date ? now : new Date(now);
  const dayUsers = new Map();
  const dayWeb = new Map();
  const dayApp = new Map();
  const dayOauth = new Map();

  const ensureSet = (map, day) => {
    let set = map.get(day);
    if (!set) {
      set = new Set();
      map.set(day, set);
    }
    return set;
  };

  for (const [day, bucket] of Object.entries(activityMap || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !bucket || typeof bucket !== 'object') continue;
    for (const [uid, info] of Object.entries(bucket)) {
      if (!uid || uid === 'dev_user') continue;
      ensureSet(dayUsers, day).add(uid);
      const sources = Array.isArray(info?.sources) ? info.sources : ['web'];
      if (sources.includes('app')) ensureSet(dayApp, day).add(uid);
      if (sources.includes('web')) ensureSet(dayWeb, day).add(uid);
    }
  }

  for (const entry of Array.isArray(loginLog) ? loginLog : []) {
    const day = String(entry?.date || '').slice(0, 10);
    const uid = String(entry?.id || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !uid || uid === 'dev_user') continue;
    ensureSet(dayUsers, day).add(uid);
    ensureSet(dayOauth, day).add(uid);
  }

  const dayStats = (day) => ({
    date: day,
    count: dayUsers.get(day)?.size || 0,
    web: dayWeb.get(day)?.size || 0,
    app: dayApp.get(day)?.size || 0,
    oauth: dayOauth.get(day)?.size || 0
  });

  const today = toUtcDate(ts);
  const yesterday = toUtcDate(new Date(ts.getTime() - 86400000));

  const last7Days = [];
  const wauSet = new Set();
  for (let i = 6; i >= 0; i--) {
    const d = toUtcDate(new Date(ts.getTime() - i * 86400000));
    last7Days.push(dayStats(d));
    for (const uid of dayUsers.get(d) || []) wauSet.add(uid);
  }

  const mauSet = new Set();
  let sum7Completed = 0;
  let sum30Completed = 0;
  for (let i = 1; i <= 30; i++) {
    const d = toUtcDate(new Date(ts.getTime() - i * 86400000));
    const count = dayUsers.get(d)?.size || 0;
    if (i <= 7) sum7Completed += count;
    sum30Completed += count;
    for (const uid of dayUsers.get(d) || []) mauSet.add(uid);
  }
  for (const uid of dayUsers.get(today) || []) mauSet.add(uid);

  const todaySummary = dayStats(today);
  const yesterdaySummary = dayStats(yesterday);

  return {
    todayActive: todaySummary.count,
    yesterdayActive: yesterdaySummary.count,
    todayBreakdown: {
      web: todaySummary.web,
      app: todaySummary.app,
      oauth: todaySummary.oauth
    },
    avg7dActive: Number((sum7Completed / 7).toFixed(1)),
    avg30dActive: Number((sum30Completed / 30).toFixed(1)),
    wau: wauSet.size,
    mau: mauSet.size,
    last7Days
  };
}
