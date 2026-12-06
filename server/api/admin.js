import { Router } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getAllUsers, banUser, unbanUser, getLoginLog, getDailyActivity, getTotalSaveCount, getDataDir } from '../db/index.js';
import { summarizeAccountActivity } from '../db/activity-log-repository.js';
import { asyncRoute } from '../middleware/async-route.js';

async function collectSystemHealth(dataDir) {
  const mem = process.memoryUsage();
  const health = {
    nodeVersion: process.version,
    uptimeSec: Math.round(process.uptime()),
    memoryRssMb: Math.round(mem.rss / 1048576),
    heapUsedMb: Math.round(mem.heapUsed / 1048576),
    diskFreeBytes: null,
    diskTotalBytes: null,
    diskUsedPct: null,
    diskLevel: 'unknown',
    multiplayerBackupsCount: null
  };
  try {
    const st = await fs.statfs(dataDir);
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    if (Number.isFinite(total) && total > 0 && Number.isFinite(free)) {
      const usedPct = Number((((total - free) / total) * 100).toFixed(1));
      health.diskTotalBytes = total;
      health.diskFreeBytes = free;
      health.diskUsedPct = usedPct;
      health.diskLevel = usedPct >= 90 ? 'danger' : usedPct >= 80 ? 'warn' : 'ok';
    }
  } catch { /* statfs unavailable on some virtual filesystems */ }
  try {
    const entries = await fs.readdir(path.join(dataDir, 'multiplayer', 'backups'));
    health.multiplayerBackupsCount = entries.filter(name => name.endsWith('.sqlite')).length;
  } catch { /* backups dir may not exist in dev/test */ }
  return health;
}

// 管理员密钥：必须通过 .env ADMIN_KEY 配置，未配置时管理面板整体禁用（无默认密码）
const ADMIN_KEY = process.env.ADMIN_KEY || '';

const router = Router();

/** 常量时间比较：先做 sha256 归一化长度，避免 timingSafeEqual 因长度不同直接抛错/泄露长度信息 */
function safeKeyEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

function requireAdmin(req, res, next) {
  if (!ADMIN_KEY) {
    return res.status(503).json({ error: '管理面板未启用：请在 .env 中配置 ADMIN_KEY' });
  }
  // 仅接受请求头传递密钥；query/cookie 会残留在访问日志与浏览器历史中
  const key = req.headers['x-admin-key'];
  if (!key || !safeKeyEqual(key, ADMIN_KEY)) {
    return res.status(403).json({ error: '管理员密钥无效' });
  }
  next();
}

router.use(requireAdmin);

// GET /api/admin/stats - 概览统计
router.get('/stats', asyncRoute(async (req, res) => {
  try {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);

    // 读取所有数据
    const users = await getAllUsers();
    const userList = Object.values(users);

    const loginLog = await getLoginLog();
    const activityMap = await getDailyActivity();
    const activity = summarizeAccountActivity({ activityMap, loginLog, now });

    const totalUsers = userList.length;
    const bannedUsers = userList.filter(u => u.banned).length;
    const totalSaves = await getTotalSaveCount();
    const systemHealth = await collectSystemHealth(getDataDir());

    // 最近登录的用户
    const recentLogins = loginLog.slice(-20).reverse();

    res.json({
      totalUsers, bannedUsers, totalSaves,
      todayActive: activity.todayActive,
      yesterdayActive: activity.yesterdayActive,
      todayBreakdown: activity.todayBreakdown,
      avg7dActive: activity.avg7dActive,
      avg30dActive: activity.avg30dActive,
      wau: activity.wau,
      mau: activity.mau,
      todayLogins: activity.todayActive,
      yesterdayLogins: activity.yesterdayActive,
      todayOauthLogins: activity.todayBreakdown.oauth,
      last7Days: activity.last7Days,
      systemHealth,
      recentLogins
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// GET /api/admin/users - 用户列表
router.get('/users', asyncRoute(async (req, res) => {
  try {
    const users = await getAllUsers();
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const search = (req.query.search || '').toLowerCase();

    let userList = Object.values(users);
    if (search) {
      userList = userList.filter(u =>
        (u.username || '').toLowerCase().includes(search) ||
        (u.id || '').toLowerCase().includes(search)
      );
    }

    const total = userList.length;
    const start = (page - 1) * limit;
    const items = userList.slice(start, start + limit).map(u => ({
      id: u.id,
      username: u.username,
      global_name: u.global_name,
      banned: !!u.banned,
      ban_reason: u.ban_reason || '',
      created_at: u.created_at,
      last_login: u.last_login
    }));

    res.json({ total, page, limit, items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// POST /api/admin/users/:id/ban - 封禁用户
router.post('/users/:id/ban', asyncRoute(async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body || {};
    const user = await banUser(id, reason);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

// POST /api/admin/users/:id/unban - 解封用户
router.post('/users/:id/unban', asyncRoute(async (req, res) => {
  try {
    const { id } = req.params;
    const user = await unbanUser(id);
    if (!user) return res.status(404).json({ error: '用户不存在' });
    res.json({ success: true, user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

export default router;
