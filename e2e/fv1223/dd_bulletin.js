#!/usr/bin/env node
'use strict';
/* 電子佈告欄 — 整套資料帶入測試＋對抗性探測（fv1223，API 層，不開瀏覽器）
 *
 *   node e2e/fv1223/dd_bulletin.js
 *   DD_SEED=12345 node e2e/fv1223/dd_bulletin.js
 *   DD_TODAY=2027-01-15 node e2e/fv1223/dd_bulletin.js   （固定「伺服器的今天」；預設 2026-12-24；DD_TODAY=real 用真實日期）
 *
 * 為什麼要固定日期：公告日期都是相對「今天」算的，歷史區又依「月份」分組，所以檢查的項數會隨執行當天落在月初或月底而不同
 * （同一個種子在不同日子項數可能不一樣）。固定日期後，同一個種子在任何一天跑的項數與結果都一樣。固定的方法：
 * 起來後用測試入口 /__clock 把伺服器時鐘撥到 DD_TODAY（以整天為單位），之後所有「日期往後跳」都在這個基準上加。
 *
 * 在暫存資料夾起真的伺服器程式（server/index.js 的 makeApp，E2E 模式＝假橋接、不連 Google／LINE／管理系統），
 * 隨機產生同仁（六種單位、墨竹亭分門市、總監級、同名）與公告（單位組合、排定／上架中／到期／手動下架、置頂、附件），
 * 讓同仁隨機簽名，再穿插刪除同仁、改公告單位、下架／重新上架、日期往後跳。
 * 預期值由本檔照規格獨立計算（不 import js/logic.js）：誰看得到哪則、誰要簽、排序、已讀／應簽人數、回條名單。
 * 「探測」區：B1、B2、B4、B8 只記錄觀察到的行為；B3、B5、B6、B7 在 fx1223-bul（2026-12-24）改成斷言（簽名後內容有修改標示、擋重複上架、遮罩同名可分辨、連錯改等待）。不碰 ~/dzy-bulletin-data、不讀 .env。人名一律代號。
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..', '..');
const SEED = Number(process.env.DD_SEED) || Math.floor(Math.random() * 1e9) + 1;
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const DD_TODAY = process.env.DD_TODAY || '2026-12-24';
if (DD_TODAY !== 'real' && !/^\d{4}-\d\d-\d\d$/.test(DD_TODAY)) { console.error('DD_TODAY 要寫 YYYY-MM-DD 或 real'); process.exit(2); }
let CLOCK_BASE = 0;   // 伺服器時鐘相對真實時間撥了幾天（main 開頭設定）
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const chance = (p) => rnd() < p;
const pad = (n, w) => String(n).padStart(w || 2, '0');

let total = 0, failed = 0; const fails = [], findings = [];
function check(name, ok, detail) { total++; if (!ok) { failed++; fails.push(name + (detail ? '　' + String(detail).slice(0, 500) : '')); console.log('❌ ' + name + (detail ? '　' + String(detail).slice(0, 500) : '')); } }
function eq(name, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want); let d = '';
  if (a !== b && Array.isArray(got) && Array.isArray(want)) { const A = got.map((x) => JSON.stringify(x)), B = want.map((x) => JSON.stringify(x)); d = `（${A.length} 對 ${B.length}）只在實際：${A.filter((x) => !B.includes(x)).slice(0, 5).join(' ')}　只在預期：${B.filter((x) => !A.includes(x)).slice(0, 5).join(' ')}` + (A.length === B.length && A.every((x) => B.includes(x)) ? '　（內容相同、順序不同）' : ''); }
  check(name, a === b, a === b ? '' : d || '實際 ' + a.slice(0, 300) + '　預期 ' + b.slice(0, 300));
}
function finding(id, text) { findings.push(id + '｜' + text); console.log('🔎 發現 ' + id + '｜' + text); }

// ---------- 規格（docs/spec.md、docs/brand-visibility.md）的獨立寫法 ----------
const BRANDS = ['mzt', 'mala', 'cf'];
const STAFF_UNITS = ['mzt', 'mala', 'cf', 'hq-dzy', 'hq-mzt', 'hq-mala'];
const MZT_STORES = ['光復', '金山', '六張犁', '瑞光', '文心'];
// 看得到：門市看自己品牌；總部墨竹亭／小辛辣看該品牌；總部鼎兆元看墨竹亭；總監級以上三個品牌都看
const tabOf = { mzt: 'mzt', mala: 'mala', cf: 'cf', 'hq-mzt': 'mzt', 'hq-mala': 'mala', 'hq-dzy': 'mzt' };
const canSee = (s, p) => (s.seeAll ? p.units.length > 0 : p.units.includes(tabOf[s.unit]));
// 要簽：門市＝公告含自己單位；總部墨竹亭／小辛辣＝含該品牌；總部鼎兆元＝只簽發給全部三個品牌的
const mustSign = (s, p) => (s.unit === 'hq-dzy' ? p.units.length === 3 : p.units.includes(s.unit.replace('hq-', '')));
function stateOf(p, today) {
  if (!p.published) return { state: 'off', offDate: p.offOn || today };
  if (p.expiresOn && p.expiresOn < today) return { state: 'off', offDate: p.expiresOn };
  if (p.publishOn > today) return { state: 'plan', offDate: null };
  return { state: 'on', offDate: null };
}
const cmpDesc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
const maskName = (n) => { const c = Array.from(n); return c.length <= 1 ? n : c.length === 2 ? c[0] + 'O' : c[0] + 'O'.repeat(c.length - 2) + c[c.length - 1]; };
function addDays(d, n) { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const SIG = 'data:image/png;base64,' + Buffer.from('fake-signature').toString('base64');

// ---------- 啟動（E2E 模式、暫存資料夾、不讀 .env） ----------
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'fv1223-bulletin-'));
process.env.DZYB_NO_DOTENV = '1';
const { config, e2eProblem, makeApp } = require(path.join(ROOT, 'server', 'index.js'));
const env = { E2E: '1', DATA_DIR: DATA, HOME: DATA, PORT: '0', PIN_PER_MIN: '1000000', PIN_PER_HOUR: '100000000', LINE_LOGIN_PER_MIN: '100000', LINE_LOGIN_GLOBAL_PER_MIN: '1000000', DZY_LOGIN_PER_MIN: '100000', DZY_LOGIN_GLOBAL_PER_MIN: '1000000' };
const cfg = config(env);
const guard = e2eProblem(cfg, env);
if (guard) { console.error('拒絕啟動：' + guard); process.exit(2); }
const origLog = console.log; let quiet = true;
console.log = (...a) => { if (!quiet || !/^\d{4}-\d\d-\d\dT.* \d+ms /.test(String(a[0]))) origLog(...a); };   // 伺服器每請求一行的紀錄不印
const app = makeApp(cfg);
const server = http.createServer(app.onRequest);
let BASE = '';
async function post(pathname, body) { const r = await fetch(BASE + pathname, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) }); return r.json(); }
const api = (action, q) => post('/', Object.assign({ action }, q || {}));

// ---------- 隨機資料 ----------
const ADMIN_PASS = 'adm' + ri(100000, 999999);
const staff = [];
{
  const n = ri(40, 80);
  for (let i = 0; i < n; i++) {
    const unit = pick(['mzt', 'mzt', 'mzt', 'mala', 'mala', 'cf', 'cf', 'hq-dzy', 'hq-mzt', 'hq-mala']);
    const nm = '測' + pick(['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛']) + pick(['一', '二', '三', '四', '五', '六', '七', '']) + pad(i);
    let pin; do { pin = pad(ri(0, 9999), 4); } while (/^(\d)\1{3}$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin));
    staff.push({ id: 'S-' + pad(i + 1, 3), name: nm, unit, store: unit === 'mzt' ? pick(MZT_STORES) : '', pin, seeAll: chance(0.08), active: true, dzy: 'DZY' + pad(i + 1, 3), lineUid: chance(0.5) ? 'U' + ri(1e6, 9e6) + 'x' + i : '' });
  }
  // 每種單位至少一人
  STAFF_UNITS.forEach((u, i) => { staff[i].unit = u; staff[i].store = u === 'mzt' ? '光復' : ''; });
}
const model = { posts: [], reads: [], today: '' };
const readsOf = (pid) => model.reads.filter((r) => r.postId === pid);

function expectBoard(s) {
  return model.posts.filter((p) => stateOf(p, model.today).state === 'on' && canSee(s, p))
    .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || cmpDesc(a.publishOn, b.publishOn) || cmpDesc(a.id, b.id));
}
function expectHistory(s) {
  return model.posts.filter((p) => stateOf(p, model.today).state === 'off' && canSee(s, p))
    .sort((a, b) => cmpDesc(stateOf(a, model.today).offDate, stateOf(b, model.today).offDate) || cmpDesc(a.id, b.id));
}

async function compareAll(tag, atoken) {
  // 管理頁：每則的狀態、應簽人數、已簽人數（只算目前仍在應簽名單內的人）
  const ad = await api('adminData', { atoken });
  if (!ad.ok) { check(tag + ' adminData', false, JSON.stringify(ad)); return; }
  eq(tag + ' 管理頁：公告編號集合', ad.data.posts.map((p) => p.id).sort(), model.posts.map((p) => p.id).sort());
  for (const p of model.posts) {
    const g = ad.data.posts.find((x) => x.id === p.id); if (!g) continue;
    const tg = staff.filter((s) => s.active && mustSign(s, p)); const ids = new Set(tg.map((s) => s.id));
    const st = stateOf(p, model.today);
    eq(`${tag} 管理頁 ${p.id}：狀態／應簽／已簽`, [g.status.state, g.status.offDate, g.targetCount, g.readCount], [st.state, st.offDate, tg.length, readsOf(p.id).filter((r) => ids.has(r.staffId)).length]);
    eq(`${tag} 管理頁 ${p.id}：內容`, [g.title, g.units, g.publishOn, g.expiresOn, !!g.pinned, (g.files || []).map((f) => f.name)], [p.title, p.units, p.publishOn, p.expiresOn, p.pinned, p.files.map((f) => f.name)]);
  }
  eq(tag + ' 管理頁：在職同仁名單', ad.data.staff.map((s) => [s.id, s.name, s.unit, s.store]).sort(), staff.filter((s) => s.active).map((s) => [s.id, s.name, s.unit, s.store]).sort());
  // 回條：應簽名單逐人（簽了沒）＋不在名單內但簽過的人（不計入人數）
  for (const p of model.posts) {
    const r = await api('receipts', { atoken, postId: p.id });
    const tg = staff.filter((s) => s.active && mustSign(s, p)); const ids = new Set(tg.map((s) => s.id));
    const want = tg.map((s) => [s.id, s.name, s.unit, true, true, readsOf(p.id).some((x) => x.staffId === s.id)]);
    readsOf(p.id).filter((x) => !ids.has(x.staffId)).forEach((x) => { const s = staff.find((y) => y.id === x.staffId); want.push([x.staffId, x.name, x.unit, s.active, false, true]); });
    eq(`${tag} 回條 ${p.id}：逐人`, (r.data ? r.data.rows : []).map((x) => [x.staffId, x.name, x.unit, x.active, x.inTarget, x.read]).sort(), want.sort());
    check(`${tag} 回條 ${p.id}：簽了的有時間與簽名、沒簽的沒有`, (r.data ? r.data.rows : []).every((x) => (x.read ? !!x.at && !!x.sig : x.at === null && x.sig === null)));
  }
  // 每位在職同仁：佈告欄（上架中）與歷史區（已下架）看到的公告、順序、自己的已讀
  for (const s of staff.filter((x) => x.active)) {
    const b = await api('board', { token: s.token });
    if (!b.ok) { check(`${tag} 佈告欄 ${s.id}`, false, JSON.stringify(b)); continue; }
    const wb = expectBoard(s);
    eq(`${tag} 佈告欄 ${s.id}（${s.unit}${s.seeAll ? '・總監級' : ''}）：看到的公告與順序`, b.data.posts.map((p) => p.id), wb.map((p) => p.id));
    eq(`${tag} 佈告欄 ${s.id}：自己的已讀`, Object.keys(b.data.myReads).sort(), wb.filter((p) => readsOf(p.id).some((r) => r.staffId === s.id)).map((p) => p.id).sort());
    const h = await api('history', { token: s.token });
    const wh = expectHistory(s);
    eq(`${tag} 歷史區 ${s.id}：看到的公告與順序`, h.data.posts.map((p) => p.id), wh.map((p) => p.id));
    eq(`${tag} 歷史區 ${s.id}：下架日與月份`, h.data.posts.map((p) => [p.status.offDate, p.status.month]), wh.map((p) => { const o = stateOf(p, model.today).offDate; return [o, o.slice(0, 7)]; }));
  }
  // 沒登入時的名單：只有遮罩姓名、單位、門市，不含已刪除的人
  const ro = await api('roster', {});
  // 2026-12-24 起：同單位同門市「遮罩後一模一樣」的人才多露資訊；其他人仍是 頭尾字＋O。預期值照規格獨立寫（不 import 被測程式）
  const actS = staff.filter((s) => s.active);
  eq(tag + ' 登入名單：人、單位、門市', ro.data.map((x) => [x.id, x.unit, x.store]).sort(), actS.map((s) => [s.id, s.unit, s.store]).sort());
  const scopeOf = (s) => s.unit + '|' + s.store, grp = {};
  actS.forEach((s) => { const k = scopeOf(s) + '|' + maskName(s.name); (grp[k] = grp[k] || []).push(s.id); });
  const shownById = Object.fromEntries(ro.data.map((x) => [x.id, x.name]));
  eq(tag + ' 登入名單：沒撞名的人顯示名＝頭尾字＋O（與舊版相同）', actS.filter((s) => grp[scopeOf(s) + '|' + maskName(s.name)].length === 1).map((s) => [s.id, shownById[s.id]]).sort(), actS.filter((s) => grp[scopeOf(s) + '|' + maskName(s.name)].length === 1).map((s) => [s.id, maskName(s.name)]).sort());
  const seenShown = {}; let dupShown = 0;
  actS.forEach((s) => { const k = scopeOf(s) + '|' + shownById[s.id]; if (seenShown[k]) dupShown++; seenShown[k] = 1; });
  eq(tag + ' 登入名單：同單位同門市顯示名不重複（撞名的人已能分辨）', dupShown, 0);
  check(tag + ' 登入名單：沒有人顯示完整姓名或員編全碼', ro.data.every((x) => { const s = actS.find((y) => y.id === x.id); return x.name !== s.name && !x.name.includes(s.name) && !/DZY\d{3}/.test(x.name); }));
  check(tag + ' 登入名單不洩漏有沒有密碼', ro.data.every((x) => !('hasPin' in x) && !('pinHash' in x)));
}

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = 'http://127.0.0.1:' + server.address().port;
  origLog(`種子 DD_SEED=${SEED}　同仁 ${staff.length} 人　埠 ${server.address().port}　資料夾 ${DATA}`);
  let r = await post('/__seed', { staff: staff.map((s) => ({ id: s.id, name: s.name, unit: s.unit, store: s.store, pin: s.pin, seeAll: s.seeAll || undefined, dzy: s.dzy, lineUid: s.lineUid })), posts: [], reads: [], adminPass: ADMIN_PASS, clock: [] });
  check('帶入同仁', r.ok, JSON.stringify(r));
  {            // 固定伺服器的今天（見檔頭說明）：先問真實的今天，算出差幾天，之後 /__clock 一律加上這個基準
    const real = (await post('/__clock', { offDays: 0 })).data.today;
    if (DD_TODAY !== 'real') { CLOCK_BASE = Math.round((Date.parse(DD_TODAY + 'T00:00:00Z') - Date.parse(real + 'T00:00:00Z')) / 864e5); await post('/__clock', { offDays: CLOCK_BASE }); }
    origLog(`伺服器今天：${(await post('/__clock', { offDays: CLOCK_BASE })).data.today}（真實 ${real}；DD_TODAY=${DD_TODAY}；基準 ${CLOCK_BASE} 天）`);
  }
  r = await api('adminLogin', { pass: ADMIN_PASS });
  check('主管登入', r.ok, JSON.stringify(r).slice(0, 200));
  let atoken = r.data.atoken; model.today = r.data.data.today;
  const T = model.today;
  for (const s of staff) {            // 三種登入方式都用到：密碼、LINE、管理系統入場券
    const how = s.lineUid && chance(0.4) ? 'line' : chance(0.3) ? 'dzy' : 'pin';
    const g = how === 'line' ? await api('lineLogin', { idToken: 'TEST:' + s.lineUid }) : how === 'dzy' ? await api('dzyLogin', { ticket: 'e2e0' + '0'.repeat(57) + s.dzy.slice(3) }) : await api('login', { staffId: s.id, pin: s.pin });
    if (!g.ok) { check(`登入 ${s.id}（${how}）`, false, JSON.stringify(g)); continue; }
    s.token = g.data.token;
    eq(`登入 ${s.id}（${how}）：回的是本人`, [g.data.me.id, g.data.me.name, g.data.me.unit, g.data.me.seeAll === true], [s.id, s.name, s.unit, !!s.seeAll]);
  }

  // --- 帶入公告 ---
  const fileNames = ['公告附件.pdf', '排班表.xlsx', '辦法.docx', '舊檔.doc', '清單.xls', 'UPPER.PDF'];
  const nPosts = ri(25, 45);
  for (let i = 0; i < nPosts; i++) {
    const k = ri(0, 9);
    const units = k < 4 ? [pick(BRANDS)] : k < 7 ? BRANDS.filter(() => chance(0.6)) : BRANDS.slice();
    if (!units.length) units.push(pick(BRANDS));
    const when = ri(0, 9);
    const publishOn = when < 6 ? addDays(T, -ri(0, 40)) : when < 8 ? T : addDays(T, ri(1, 10));           // 過去／今天／排定
    const e = ri(0, 9);
    const expiresOn = e < 5 ? '' : e < 7 ? addDays(publishOn > T ? publishOn : T, ri(0, 6)) : e < 8 ? T : (publishOn < T ? addDays(T, -ri(1, 3)) : '');   // 無／未來幾天內／今天到期（當天仍在架上）／已過期
    const files = [];
    for (let f = 0, nf = pick([0, 0, 0, 1, 1, 2, 5]); f < nf; f++) {
      const name = pick(fileNames), up = await api('uploadFile', { atoken, name, data: Buffer.from('file-' + i + '-' + f + '-' + ri(1, 1e9)).toString('base64') });
      if (!up.ok) { check('上傳附件 ' + name, false, JSON.stringify(up)); continue; }
      files.push({ id: up.data.id, name, size: up.data.size });
    }
    const d = { title: '公告' + pad(i) + pick(['通知', '辦法', '提醒']), body: '內文' + i, units, publishOn, expiresOn: expiresOn && expiresOn < publishOn ? '' : expiresOn, pinned: chance(0.2), files };
    const sv = await api('savePost', { atoken, post: d, reqId: 'rq-' + SEED + '-' + i });
    if (!sv.ok) { check('上架公告 ' + i, false, JSON.stringify(sv)); continue; }
    const p = Object.assign({}, d, { id: sv.data.post.id, units: BRANDS.filter((u) => units.includes(u)), published: true, offOn: '' });
    model.posts.push(p);
    if (chance(0.3)) { const again = await api('savePost', { atoken, post: d, reqId: 'rq-' + SEED + '-' + i }); eq('同一 reqId 重送：回同一則、不重複上架', again.data && again.data.post.id, p.id); }
    if (chance(0.15)) { const off = await api('setPublished', { atoken, postId: p.id, on: false }); check('手動下架 ' + p.id, off.ok); p.published = false; p.offOn = T; }
    else if (chance(0.1)) { const pin = await api('setPinned', { atoken, postId: p.id, on: !p.pinned }); check('切換置頂 ' + p.id, pin.ok); p.pinned = !p.pinned; }
  }
  // --- 同仁簽名 ---
  let signed = 0;
  for (const s of staff) for (const p of model.posts) {
    const on = stateOf(p, T).state === 'on', see = canSee(s, p), must = mustSign(s, p);
    if (on && see && must) {
      if (!chance(0.6)) continue;
      const a = await api('ack', { token: s.token, postId: p.id, sig: SIG });
      if (!a.ok) { check(`簽名 ${s.id}→${p.id}`, false, JSON.stringify(a)); continue; }
      model.reads.push({ postId: p.id, staffId: s.id, name: s.name, unit: s.unit }); signed++;
      if (chance(0.1)) eq(`重複簽 ${s.id}→${p.id}`, (await api('ack', { token: s.token, postId: p.id, sig: SIG })).code, 'ALREADY');
    } else if (chance(0.06)) {
      // 不該能簽的：已下架／排定／看不到／看得到但不用簽
      const a = await api('ack', { token: s.token, postId: p.id, sig: SIG });
      eq(`不該能簽 ${s.id}→${p.id}（上架中=${on} 看得到=${see} 要簽=${must}）`, [a.ok, a.code], [false, 'BAD_REQ']);
    }
  }
  origLog(`帶入公告 ${model.posts.length} 則（上架中 ${model.posts.filter((p) => stateOf(p, T).state === 'on').length}、排定 ${model.posts.filter((p) => stateOf(p, T).state === 'plan').length}、已下架 ${model.posts.filter((p) => stateOf(p, T).state === 'off').length}），簽名 ${signed} 筆`);
  await compareAll('帶入後', atoken);

  // --- 連按簽名（並發）：同一人同一則同時送 6 次只記一筆 ---
  {
    const cand = []; for (const s of staff) for (const p of model.posts) if (stateOf(p, T).state === 'on' && canSee(s, p) && mustSign(s, p) && !readsOf(p.id).some((x) => x.staffId === s.id)) cand.push([s, p]);
    if (cand.length) {
      const [s, p] = pick(cand);
      const rs = await Promise.all(Array.from({ length: 6 }, () => api('ack', { token: s.token, postId: p.id, sig: SIG })));
      eq('同一人同一則同時簽 6 次：1 次成功、5 次已簽過', [rs.filter((x) => x.ok).length, rs.filter((x) => x.code === 'ALREADY').length], [1, 5]);
      model.reads.push({ postId: p.id, staffId: s.id, name: s.name, unit: s.unit });
    }
  }
  // --- 權限與輸入邊界 ---
  {
    const s = staff[0], p0 = model.posts[0];
    eq('同仁憑證不能看回條', (await api('receipts', { atoken: s.token, postId: p0.id })).code, 'AUTH');
    eq('同仁憑證不能上架', (await api('savePost', { atoken: s.token, post: { title: 'x', units: ['mzt'], publishOn: T } })).code, 'AUTH');
    eq('沒憑證不能看佈告欄', (await api('board', {})).code, 'AUTH');
    eq('亂改憑證', (await api('board', { token: s.token.slice(0, -2) + 'xx' })).code, 'AUTH');
    eq('拿別人的編號配自己的簽章', (await api('board', { token: [staff[1].id].concat(s.token.split('.').slice(1)).join('.') })).code, 'AUTH');
    eq('管理系統公告管理憑證不能動同仁名單', await (async () => { const d = await api('dzyAdminLogin', { ticket: 'e2ea' + '0'.repeat(57) + '001' }); return (await api('staffDelete', { atoken: d.data.atoken, staffId: staff[5].id })).code; })(), 'FORBIDDEN');
    const sp = (o) => api('savePost', { atoken, post: Object.assign({ title: '邊界', body: '', units: ['mzt'], publishOn: T, expiresOn: '', files: [] }, o) });
    for (const [n, o] of [['沒標題', { title: '  ' }], ['標題 61 字', { title: 'x'.repeat(61) }], ['內文 5001 字', { body: 'y'.repeat(5001) }], ['沒選單位', { units: [] }], ['單位亂填', { units: ['abc'] }], ['上架日格式錯', { publishOn: '2026/1/1' }], ['到期日早於上架日', { expiresOn: addDays(T, -1) }], ['附件 6 個', { files: Array.from({ length: 6 }, (_, i) => ({ id: 'F-' + i, name: 'a.pdf', size: 1 })) }]])
      eq('上架擋：' + n, (await sp(o)).code, 'BAD_REQ');
    eq('附件類型不對（exe）', (await api('uploadFile', { atoken, name: 'a.exe', data: 'AAAA' })).code, 'BAD_TYPE');
    eq('附件類型不對（雙副檔名 .pdf.exe）', (await api('uploadFile', { atoken, name: 'a.pdf.exe', data: 'AAAA' })).code, 'BAD_TYPE');
    eq('附件類型不對（沒副檔名）', (await api('uploadFile', { atoken, name: 'pdf', data: 'AAAA' })).code, 'BAD_TYPE');
    eq('附件 0 位元組', (await api('uploadFile', { atoken, name: 'a.pdf', data: '' })).code, 'TOO_BIG');
    const big = 'A'.repeat(Math.ceil((20 * 1024 * 1024 + 1024) * 4 / 3));
    eq('附件超過 20MB', (await api('uploadFile', { atoken, name: 'big.pdf', data: big })).code, 'TOO_BIG');
    const edge = await api('uploadFile', { atoken, name: 'edge.pdf', data: Buffer.alloc(20 * 1024 * 1024, 65).toString('base64') });
    eq('附件剛好 20MB 可上傳', [edge.ok, edge.data && edge.data.size], [true, 20 * 1024 * 1024]);
    const over = await api('uploadFile', { atoken, name: 'over.pdf', data: Buffer.alloc(20 * 1024 * 1024 + 1, 65).toString('base64') });
    if (over.ok) finding('B8', '附件大小上限的邊界多放了幾個位元組：20MB＋1 位元組的檔案後端照收（後端用 base64 長度估算、容許到 20MB＋3）。前端選檔時另有檢查，實務無影響，僅記錄。');
    eq('簽名不是圖', (await api('ack', { token: s.token, postId: p0.id, sig: 'javascript:alert(1)' })).code, 'BAD_REQ');
    eq('已過到期日不能直接重新上架', await (async () => { const x = model.posts.find((p) => p.published && p.expiresOn && p.expiresOn < T); return x ? (await api('setPublished', { atoken, postId: x.id, on: true })).code : 'BAD_REQ'; })(), 'BAD_REQ');
    eq('密碼太好猜不能設', await (async () => { const rs = await api('staffResetPin', { atoken, staffId: staff[6].id }); const a = await api('setPin', { staffId: staff[6].id, pin: '1234', code: rs.data.code }); const b = await api('setPin', { staffId: staff[6].id, pin: staff[6].pin, code: rs.data.code }); staff[6].token = b.data && b.data.token; return [a.code, b.ok]; })(), ['WEAK_PIN', true]);
    eq('沒有啟用碼不能替別人設密碼', await (async () => { await api('staffResetPin', { atoken, staffId: staff[7].id }); const a = await api('setPin', { staffId: staff[7].id, pin: '2580' }); return a.code; })(), 'NEED_CODE');
    { const rs = await api('staffResetPin', { atoken, staffId: staff[7].id }); const b = await api('setPin', { staffId: staff[7].id, pin: staff[7].pin, code: rs.data.code }); staff[7].token = b.data.token; }
    await compareAll('邊界後', atoken);
  }

  // --- 第二階段：刪除同仁（含簽過的）、改公告單位、下架／重新上架、編輯換附件 ---
  {
    const signers = [...new Set(model.reads.map((x) => x.staffId))];
    const del = [];
    for (let i = 0; i < 3 && signers.length; i++) del.push(signers.splice(ri(0, signers.length - 1), 1)[0]);
    const nonSigner = staff.find((s) => s.active && !model.reads.some((x) => x.staffId === s.id) && !del.includes(s.id)); if (nonSigner) del.push(nonSigner.id);
    for (const id of del) {
      const s = staff.find((x) => x.id === id);
      check('刪除同仁 ' + id, (await api('staffDelete', { atoken, staffId: id })).ok); s.active = false;
      eq('離職（已刪除）的人：舊憑證失效', (await api('board', { token: s.token })).code, 'AUTH');
      eq('離職（已刪除）的人：密碼登不進', (await api('login', { staffId: s.id, pin: s.pin })).code, 'NOT_FOUND');
      if (s.lineUid) eq('離職（已刪除）的人：LINE 登不進', (await api('lineLogin', { idToken: 'TEST:' + s.lineUid })).code, 'LINE_NOT_LINKED');
      eq('離職（已刪除）的人：管理系統入場券登不進', (await api('dzyLogin', { ticket: 'e2e0' + '0'.repeat(57) + s.dzy.slice(3) })).code, 'DZY_NOT_LINKED');
    }
    for (let i = 0; i < 5; i++) {
      const p = pick(model.posts.filter((x) => readsOf(x.id).length) .concat(model.posts));
      const units = BRANDS.filter(() => chance(0.5)); if (!units.length) units.push(pick(BRANDS));
      const keep = p.files.filter(() => chance(0.5));
      const d = { id: p.id, title: p.title + '改', body: '改' + i, units, publishOn: p.publishOn, expiresOn: p.expiresOn, pinned: p.pinned, files: keep };
      const sv = await api('savePost', { atoken, post: d, reqId: 'ed-' + SEED + '-' + i });
      check('編輯公告 ' + p.id, sv.ok, JSON.stringify(sv)); if (sv.ok) { p.title = d.title; p.units = units; p.files = keep; }
    }
    for (const p of model.posts.filter((x) => !x.published).slice(0, 3)) {
      const can = !(p.expiresOn && p.expiresOn < T);
      const on = await api('setPublished', { atoken, postId: p.id, on: true });
      eq('重新上架 ' + p.id, on.ok, can); if (on.ok) { p.published = true; p.offOn = ''; }
    }
    for (const p of model.posts.filter((x) => stateOf(x, T).state === 'on').slice(0, 3)) { check('下架 ' + p.id, (await api('setPublished', { atoken, postId: p.id, on: false })).ok); p.published = false; p.offOn = T; }
    await compareAll('變更後', atoken);
  }

  // --- 日期往後跳：今天到期的隔天下架、排定的自動上架、下架後不能簽 ---
  for (const jump of [1, ri(2, 5), 12]) {
    const c = await post('/__clock', { offDays: CLOCK_BASE + jump });
    model.today = c.data.today;
    atoken = (await api('adminLogin', { pass: ADMIN_PASS })).data.atoken;   // 主管憑證有效期有限，跳日後重新登入
    eq(`日期跳 ${jump} 天：伺服器的今天`, model.today, addDays(T, jump));
    await compareAll(`跳 ${jump} 天後`, atoken);
    const gone = model.posts.find((p) => stateOf(p, model.today).state === 'off' && p.published);
    const s = gone && staff.find((x) => x.active && canSee(x, gone) && mustSign(x, gone) && !readsOf(gone.id).some((y) => y.staffId === x.id));
    if (s) eq(`跳 ${jump} 天後：到期的公告不能再簽`, (await api('ack', { token: s.token, postId: gone.id, sig: SIG })).code, 'BAD_REQ');
    const newly = model.posts.find((p) => stateOf(p, model.today).state === 'on' && p.publishOn > T);
    const s2 = newly && staff.find((x) => x.active && canSee(x, newly) && mustSign(x, newly) && !readsOf(newly.id).some((y) => y.staffId === x.id));   // 要挑「還沒簽過這則」的人：第 1 跳簽過的人，第 2 跳不能再簽（ALREADY），那是測試自己的缺陷
    if (s2) { const a = await api('ack', { token: s2.token, postId: newly.id, sig: SIG }); check(`跳 ${jump} 天後：排定的公告上架後可以簽`, a.ok, JSON.stringify(a)); if (a.ok) model.reads.push({ postId: newly.id, staffId: s2.id, name: s2.name, unit: s2.unit }); }
  }
  await compareAll('最終', atoken);
  await post('/__clock', { offDays: CLOCK_BASE }); model.today = T;

  // --- 打卡名單同步（舊模式）：新人加入、離職者只列出 ---
  {
    const base = staff.filter((s) => s.active && ['mala', 'cf'].includes(s.unit)).slice(0, 4);
    // 先讓這幾位「從打卡同步來」：打卡名單有同名同單位在職 → 對應成同一人（不新增）
    const rows = base.map((s, i) => ({ src: s.unit === 'mala' ? 'gf' : 'cf', empId: 'E' + pad(i + 1, 3), name: s.name, unit: s.unit, active: true }));
    const newbies = [{ src: 'gf', empId: 'E901', name: '測新人子' + ri(10, 99), unit: 'mala', active: true }, { src: 'cf', empId: 'E902', name: '測新人丑' + ri(10, 99), unit: 'cf', active: true }];
    const gone = { src: 'gf', empId: 'E903', name: '測已離職寅' + ri(10, 99), unit: 'mala', active: false };
    await post('/__seedClockOnly', {}).catch(() => {});
    const setClock = async (list) => { const cur = app.store.getStaff(); void cur; return post('/__bridge', { op: 'noop' }).catch(() => {}); };
    void setClock;
    // 沒有只換打卡名單的測試入口 → 用 /__clockActive 不夠；改用重新帶入（同仁照現況帶、公告與已讀不在這段驗）
    const snapshot = staff.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, unit: s.unit, store: s.store, pin: s.pin, seeAll: s.seeAll || undefined, dzy: s.dzy }));
    await post('/__seed', { staff: snapshot, posts: [], reads: [], adminPass: ADMIN_PASS, clock: rows.concat(newbies, [gone]) });
    const at2 = (await api('adminLogin', { pass: ADMIN_PASS })).data.atoken;
    const sy = await api('syncClock', { atoken: at2 });
    check('打卡同步', sy.ok, JSON.stringify(sy).slice(0, 300));
    if (sy.ok) {
      eq('打卡同步：只新增名單上沒有的在職者', sy.data.added.length, 2);
      eq('打卡同步：同名同單位的對應成同一人', sy.data.adopted, base.length);
      eq('打卡同步：打卡名單上已離職、佈告欄沒有的人不會被加進來', (await api('adminData', { atoken: at2 })).data.staff.some((x) => x.name === gone.name), false);
      // 之後其中一位在打卡離職：佈告欄只列出、不自動刪除
      await post('/__clockActive', { empId: 'E001', on: false });
      const sy2 = await api('syncClock', { atoken: at2 });
      const leftIds = (sy2.data.left || []).map((x) => x.name);
      eq('打卡同步：打卡已離職者列在「已離職」清單', leftIds, [base[0].name]);
      const still = (await api('adminData', { atoken: at2 })).data.staff.some((x) => x.name === base[0].name);
      const lg = await api('login', { staffId: base[0].id, pin: base[0].pin });
      if (still && lg.ok) finding('B1', `打卡名單上已離職的同仁（舊模式「打卡同步」）在佈告欄不會自動移除：同步後只列在「打卡已離職」清單，本人仍在同仁名單、仍算進每則公告的應簽人數與未簽名單，用原密碼也還登得進去看公告（已實跑）。要主管手動按刪除才失效。這是程式註解寫明的設計（不自動刪），列為規格疑問：正式機目前名單來源是打卡還是管理系統未確認；若已改管理系統同步則不適用。`);
    }
  }

  // =============== 探測（對抗性；只記錄） ===============
  {
    await post('/__seed', { staff: staff.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, unit: s.unit, store: s.store, pin: s.pin, seeAll: s.seeAll || undefined, dzy: s.dzy })), posts: [], reads: [], adminPass: ADMIN_PASS, clock: [] });
    const at = (await api('adminLogin', { pass: ADMIN_PASS })).data.atoken;
    const login = async (s) => (await api('login', { staffId: s.id, pin: s.pin })).data.token;
    // B2：下架後附件連結
    const up = await api('uploadFile', { atoken: at, name: '下架測試.pdf', data: Buffer.from('secret').toString('base64') });
    const sv = await api('savePost', { atoken: at, post: { title: '探測附件', body: '', units: ['mzt'], publishOn: T, expiresOn: '', files: [{ id: up.data.id, name: '下架測試.pdf', size: up.data.size }] }, reqId: 'pb2-' + SEED });
    const c0 = (await (await fetch(BASE + '/__bridgeCalls')).json()).data;
    await api('setPublished', { atoken: at, postId: sv.data.post.id, on: false });
    const c1 = (await (await fetch(BASE + '/__bridgeCalls')).json()).data;
    const blob = (await (await fetch(BASE + '/__blob?id=' + up.data.id)).json()).data;
    if (c1.revoke === c0.revoke && blob) finding('B2', '公告下架（手動或到期）不會收回附件的分享：下架後沒有對雲端硬碟送任何撤銷，附件檔仍維持「上架時開的分享」狀態；只有「編輯公告把附件拿掉」才會撤銷。同仁在歷史區本來就看得到下架公告與附件，所以對有權限的人是一致的；但先前拿到附件連結的人（含之後離職、或被轉貼的對象）在下架後仍打得開。用假橋接實跑（撤銷次數沒有增加、檔案仍在）；真實雲端硬碟的分享範圍未確認。');
    // B3：公告改單位後，原本簽過的人
    const m = staff.find((s) => s.active && s.unit === 'mala' && !s.seeAll), z = staff.find((s) => s.active && s.unit === 'mzt' && !s.seeAll);
    if (m && z) {
      const p = (await api('savePost', { atoken: at, post: { title: '探測改單位', body: '', units: ['mala'], publishOn: T, expiresOn: '', files: [] }, reqId: 'pb3-' + SEED })).data.post;
      const tk = await login(m); await api('ack', { token: tk, postId: p.id, sig: SIG });
      await api('savePost', { atoken: at, post: { id: p.id, title: '探測改單位（內容大改）', body: '全新內容', units: ['mala', 'mzt'], publishOn: T, expiresOn: '', files: [] }, reqId: 'pb3b-' + SEED });
      const again = await api('ack', { token: tk, postId: p.id, sig: SIG });
      const ad = (await api('adminData', { atoken: at })).data.posts.find((x) => x.id === p.id);
      eq('B3 簽名後大改內容：維持免重簽（再簽回 ALREADY、已簽人數不變）', [again.code, ad.readCount], ['ALREADY', 1]);
      const rcp = (await api('receipts', { atoken: at, postId: p.id })).data;
      eq('B3 回條標示「簽名後內容有修改」：簽過的人標、沒簽的不標', [rcp.rows.filter((x) => x.editedAfter).map((x) => x.staffId), !!rcp.contentAt, ad.staleCount], [[m.id], true, 1]);
    }
    // B4：附件只看副檔名
    const fake = await api('uploadFile', { atoken: at, name: '偽裝.pdf', data: Buffer.from('MZ\x90\x00 this is not a pdf <script>alert(1)</script>').toString('base64') });
    if (fake.ok) finding('B4', '附件類型只看副檔名、不看內容：把任意內容改名成 .pdf 就能上傳並掛進公告（主管端才能上傳；同仁端是用雲端硬碟線上預覽開，不會在佈告欄網域執行）。風險低，列入紀錄。');
    // B5：同一份草稿連按兩次但 reqId 不同（例如兩個分頁各開一份新增公告）
    const d = { title: '探測重複上架', body: '', units: ['cf'], publishOn: T, expiresOn: '', files: [] };
    const a1 = await api('savePost', { atoken: at, post: d, reqId: 'pb5a-' + SEED }), a2 = await api('savePost', { atoken: at, post: d, reqId: 'pb5b-' + SEED });
    const nB5 = (await api('adminData', { atoken: at })).data.posts.length;
    eq('B5 同內容不同 reqId 送兩次：第二次被擋（DUPLICATE、指回第一則）、沒有多出一則', [a1.ok, a2.ok, a2.code, a2.dupId === a1.data.post.id, (await api('adminData', { atoken: at })).data.posts.length], [true, false, 'DUPLICATE', true, nB5]);
    const a3 = await api('savePost', { atoken: at, post: d, reqId: 'pb5c-' + SEED, confirmDup: true });
    eq('B5 明確確認（confirmDup）後可以再上一則同內容', [a3.ok, a3.data && a3.data.post.id !== a1.data.post.id, (await api('adminData', { atoken: at })).data.posts.length], [true, true, nB5 + 1]);
    eq('B5 同一份草稿逾時重送（同 reqId）仍回第一次的結果', (await api('savePost', { atoken: at, post: d, reqId: 'pb5a-' + SEED })).data.post.id, a1.data.post.id);
    // B6：同名（遮罩後看起來一樣）
    const u = await api('staffAdd', { atoken: at, name: '測同名甲', unit: 'mala' }), v = await api('staffAdd', { atoken: at, name: '測同名甲', unit: 'mala' }), w = await api('staffAdd', { atoken: at, name: '測異名甲', unit: 'mala' });
    eq('同單位同名不能重複新增', [u.ok, v.code, w.ok], [true, 'BAD_REQ', true]);
    const roAll = (await api('roster', {})).data, ru = roAll.find((x) => x.id === u.data.staff.id), rw = roAll.find((x) => x.id === w.data.staff.id);
    eq('B6 頭尾字相同、字數相同的兩人（測同名甲／測異名甲）：選名字畫面看得出差別、不顯示完整姓名', [ru.name !== rw.name, ru.name.includes('O'), rw.name.includes('O'), ru.name === '測同OO', rw.name === '測異OO'], [true, true, true, true, true]);
    // B7：密碼連錯 → 等待、不鎖死（正確密碼在等待中也不放行；等完可登入；別人不受影響）
    const victim = staff.find((s) => s.active), other = staff.find((s) => s.active && s.id !== victim.id);
    const wrongPin = victim.pin === '0000' ? '1357' : '0000';
    const wr = []; for (let i = 0; i < 3; i++) { const x = await api('login', { staffId: victim.id, pin: wrongPin }); wr.push(x.code); }
    eq('B7 連輸 3 次：前兩次 BAD_PIN、第 3 次 WAIT（等待，不鎖死）', wr, ['BAD_PIN', 'BAD_PIN', 'WAIT']);
    const lk = await api('login', { staffId: victim.id, pin: victim.pin });
    eq('B7 等待中連正確密碼也不放行', [lk.ok, lk.code, lk.until > Date.now() + CLOCK_BASE * 864e5], [false, 'WAIT', true]);
    eq('B7 別的同仁不受影響', (await api('login', { staffId: other.id, pin: other.pin })).ok, true);
    eq('B7 名單標示等待中', (await api('roster', {})).data.find((x) => x.id === victim.id).locked, true);
    await post('/__clock', { offDays: CLOCK_BASE + 1 });
    const after = await api('login', { staffId: victim.id, pin: victim.pin });
    eq('B7 等完（時鐘往後一天）輸入正確密碼可登入', after.ok, true);
    eq('B7 登入成功後連錯次數歸零（再錯一次是 BAD_PIN）', (await api('login', { staffId: victim.id, pin: wrongPin })).code, 'BAD_PIN');
    await post('/__clock', { offDays: CLOCK_BASE });
  }

  await new Promise((r) => server.close(r));
  try { app.store.close && app.store.close(); } catch (e) { /* */ }
  fs.rmSync(DATA, { recursive: true, force: true });
  origLog('\n發現（探測區）' + findings.length + ' 項');
  if (failed) { origLog('\n失敗項目：'); fails.slice(0, 40).forEach((f) => origLog('  - ' + f)); }
  origLog(`\n共 ${total} 項檢查，通過 ${total - failed}，失敗 ${failed}｜引擎 node ${process.version}＋真伺服器程式（E2E 模式、暫存庫、假橋接）｜種子 ${SEED}` + (failed ? `（重現：DD_SEED=${SEED} node e2e/fv1223/dd_bulletin.js）` : ''));
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error('測試本身出錯（種子 ' + SEED + '）', e); try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e2) { /* */ } process.exit(2); });
