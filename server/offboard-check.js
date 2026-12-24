#!/usr/bin/env node
/* 鼎兆元｜電子佈告欄 — 「打卡同步自動停用離職者」打開前的檢查（只列出、不動資料）
 *
 * 用法：node server/offboard-check.js
 *   讀本機資料庫（唯讀開啟）與打卡名單（橋接 clock，只讀 Google），用跟 syncClock 同一套規則（js/logic.js 的 offboardPlan）
 *   算出「如果現在把 CLOCK_AUTO_OFFBOARD 打開、按一次同步，會停用誰」。只印人數與同仁編號（S-xxx）、單位，不印姓名。
 *   不寫資料庫、不寫任何檔案、不發訊息。打開開關前先跑這支，把「會停用幾人」給主管看。
 * 只適用 STAFF_SOURCE=clock（打卡同步）。STAFF_SOURCE=dzy 時名單由 server/staff-dzy.js 同步（本來就會停用管理系統離職者），
 * 要看那邊會停用幾人請跑：node server/staff-dzy.js sync --dry-run
 * 環境變數：DATA_DIR、BRIDGE_URL、BRIDGE_KEY（server/.env 會讀）。 */
'use strict';
const path = require('path');
const J = require('./job-common.js');
const L = require('../js/logic.js');
const { effectiveSource } = require('./staff-dzy.js');

// o: { dir, bridge, env, busyMs }；回傳 { ok, mode, switchOn, active, limit, wouldRemove:[{id,unit,store}], candidates, blocked, notes, error }
async function checkOffboard(o) {
  const env = o.env || process.env, res = { ok: true, mode: 'clock', switchOn: String(env.CLOCK_AUTO_OFFBOARD || '').trim() === '1' };
  const db = J.openDb(o.dir, { readOnly: true, busyMs: o.busyMs });
  let staff;
  try {
    res.mode = effectiveSource(env, db);
    staff = J.rows(db, 'SELECT json FROM staff ORDER BY rowid').map((r) => JSON.parse(r.json));
  } finally { try { db.close(); } catch (e) {} }
  if (res.mode === 'dzy') { res.note = '目前名單來源是管理系統（STAFF_SOURCE=dzy）：這個開關不適用；要看會停用幾人請跑 node server/staff-dzy.js sync --dry-run'; return res; }
  let got;
  try { got = await o.bridge.call('clock', {}, 90); }
  catch (e) { return Object.assign(res, { ok: false, error: '讀打卡名單失敗：' + J.errText(e) }); }
  const plan = L.offboardPlan(staff, got);
  const by = {}; staff.forEach((s) => { by[s.id] = s; });
  const brief = (id) => ({ id, unit: by[id].unit, store: by[id].store || '' });
  return Object.assign(res, { active: plan.active, limit: plan.limit, blocked: plan.blocked, notes: plan.notes,
    candidates: plan.candidates.map(brief),
    // 被擋時 plan.ids 是空的，但「打卡已離職、不被擋的話會停用」的人還是要讓主管看到＝candidates 扣掉「同名換編號」那幾位
    wouldRemove: (plan.blocked ? plan.candidates.filter((id) => !plan.notes.some((n) => n.indexOf(id + ' ') === 0)) : plan.ids).map(brief) });
}

async function main() {
  J.loadEnv(path.join(__dirname, '.env'));
  const { makeBridge } = require('./bridge.js');
  const dir = J.dataDir(process.env);
  const r = await checkOffboard({ dir, bridge: makeBridge(process.env.BRIDGE_URL, process.env.BRIDGE_KEY), env: process.env });
  if (!r.ok) { console.log('✗ ' + r.error); process.exit(1); }
  console.log('自動停用離職者開關（CLOCK_AUTO_OFFBOARD）目前：' + (r.switchOn ? '開' : '關'));
  if (r.note) { console.log(r.note); return; }
  console.log(`在職 ${r.active} 人；一次最多停用 ${r.limit} 人（在職的 ${Math.round(L.OFFBOARD_MAX_RATIO * 100)}%，且最多 ${L.OFFBOARD_MAX_COUNT} 人）`);
  console.log(`打卡名單上已離職、但仍在佈告欄在職的：${r.candidates.length} 人`);
  const fmt = (x) => `${x.id}（${x.unit}${x.store ? '／' + x.store : ''}）`;
  if (r.blocked) console.log('⚠ 現在打開也不會停用任何人：' + r.blocked);
  console.log(`${r.blocked ? '（若沒被擋）' : ''}會停用 ${r.wouldRemove.length} 人：` + (r.wouldRemove.map(fmt).join('、') || '無'));
  (r.notes || []).forEach((n) => console.log('  ' + n));
  console.log('只列出，沒有寫入任何資料。');
}
if (require.main === module) main().catch((e) => { console.error('✗ ' + (e && e.message || e)); process.exit(1); });
module.exports = { checkOffboard };
