import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { ActivityLogRepository, summarizeAccountActivity } from '../server/db/activity-log-repository.js';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

await test('ActivityLogRepository deduplicates per account/day/platform and ignores dev_user', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'naruto-activity-reg-'));
  try {
    const repo = new ActivityLogRepository(path.join(dir, 'daily_activity.json'));
    await repo.init();

    const today = new Date('2026-12-06T05:30:00.000Z');
    const yesterday = new Date('2026-12-05T10:00:00.000Z');

    assert.equal(await repo.record('dev_user', 'web', today), false);
    assert.equal(await repo.record('u1', 'web', today), true);
    assert.equal(await repo.record('u1', 'web', today), false);
    assert.equal(await repo.record('u1', 'app', today), true);
    assert.equal(await repo.record('u1', 'app', today), false);
    assert.equal(await repo.record('u2', 'app', today), true);
    assert.equal(await repo.record('u3', 'web', yesterday), true);

    const map = await repo.getDailyMap();
    const summary = summarizeAccountActivity({
      activityMap: map,
      loginLog: [
        { id: 'u1', date: '2026-12-06' },
        { id: 'u4', date: '2026-12-05' }
      ],
      now: today
    });

    assert.equal(summary.todayActive, 2);
    assert.equal(summary.todayBreakdown.web, 1);
    assert.equal(summary.todayBreakdown.app, 2);
    assert.equal(summary.todayBreakdown.oauth, 1);
    assert.equal(summary.yesterdayActive, 2);
    assert.equal(summary.wau, 4);
    assert.equal(summary.mau, 4);
    assert.equal(summary.last7Days.length, 7);
    assert.equal(summary.last7Days[6].count, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

await test('admin.html escapes user-controlled fields and avoids inline onclick ban interpolation', async () => {
  const html = await readFile(path.resolve('public/admin.html'), 'utf8');
  assert.match(html, /function escHtml\(/);
  assert.match(html, /escHtml\(u\.global_name \|\| u\.username/);
  assert.doesNotMatch(html, /onclick="ban\(/);
  assert.match(html, /data-uid="/);
  assert.match(html, /healthStrip/);
});

console.log(`Activity log & admin security regression passed (${passed} tests).`);
