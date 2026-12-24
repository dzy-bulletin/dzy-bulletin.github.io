// node test/bul-fix.test.js — 2026-12-24 佈告欄五件修正（fx1223-bul）
//   ①密碼連錯改「等待、不鎖死」 ②擋重複上架 ③選名字遮罩同名可分辨 ④簽名後內容有修改的回條標示 ⑤打卡同步自動停用離職者（開關預設關）
// 人名全部是代號（測甲、測乙…），不含真實姓名。
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), crypto = require('crypto');
const L = require('../js/logic.js');
const { makeAuth_ } = require('../gas/Auth.js');
const mkSvc = require('../gas/Service.js').makeService_;
const makeService_ = (l, st, f, a, c, cs, lv, o) => mkSvc(l, st, f, a, c, cs, lv, Object.assign({ adminPasscode: true }, o));
const { makeSqliteStore } = require('../server/store-sqlite.js');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++; else { fail++; console.log('✗', name, '\n   got ', g, '\n   want', w); }
}
const ok = (name, cond, detail) => eq(name, !!cond, true) || (cond ? 0 : console.log('   ', detail || ''));
const tmps = [];
const tmp = (p) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p || 'dzyb-bulfix-')); tmps.push(d); return d; };
const nodeCrypto = { sha256Hex: (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex'),
  hmacB64url: (k, m) => crypto.createHmac('sha256', Buffer.from(k, 'utf8')).update(m, 'utf8').digest('base64url'), randomHex: (n) => crypto.randomBytes(n).toString('hex') };
const A = makeAuth_(nodeCrypto, L);
const MIN = 60e3;
const M = (l) => { const o = L.maskNames(l); return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]])); };   // 鍵排序，方便比對

// ---------- 假資料層（可注入時鐘；通行碼 adminpass） ----------
const T = { now: Date.UTC(2026, 11, 24, 3, 0, 0) };
const clock = { nowMs: () => T.now, today: () => L.today(new Date(T.now)) };
function memStore(staff, posts, reads) {
  const d = { posts: posts || [], staff: staff, reads: reads || [], log: [], reqs: {} };
  const cl = (o) => JSON.parse(JSON.stringify(o));
  return { d, getPosts: () => cl(d.posts), savePost: (p) => { const i = d.posts.findIndex((x) => x.id === p.id); if (i >= 0) d.posts[i] = cl(p); else d.posts.push(cl(p)); },
    getStaff: () => cl(d.staff), saveStaff: (s) => { const i = d.staff.findIndex((x) => x.id === s.id); if (i >= 0) d.staff[i] = cl(s); else d.staff.push(cl(s)); },
    getReads: () => cl(d.reads), addRead: (r) => { d.reads.push(cl(Object.assign({}, r, { sig: undefined }))); }, addLog: (e) => d.log.push(e),
    getAdmin: () => ({ hash: A.hashPin('s', 'adminpass'), salt: 's', ver: 1, fail: 0, lockUntil: 0, init: '' }), setAdmin: () => {}, secret: () => 'SECRET',
    getReq: (k) => d.reqs[k] || null, putReq: (k, v) => { d.reqs[k] = v; } };
}
const S0 = (id, name, unit, extra) => Object.assign({ id, name, unit, pinHash: '', salt: '', pinVer: 0, fail: 0, active: true, createdAt: '', deletedAt: '', src: '', store: '', lineHash: '' }, extra || {});
const withPin = (id, name, unit, pin, extra) => S0(id, name, unit, Object.assign({ pinHash: A.hashPin('s' + id, pin), salt: 's' + id, pinVer: 1 }, extra || {}));
const P0 = (id, extra) => Object.assign({ id, title: '公告' + id, body: '內文', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', pinned: false, published: true, offOn: '', files: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }, extra || {});
const SIG = 'data:image/png;base64,AA';
const FILES = { quota: () => null, share: () => {}, revoke: () => {}, upload: () => ({ id: 'F-1', name: 'a.pdf', type: 'pdf', size: 1 }) };
const adminTok = () => A.makeAdminToken('SECRET', 1, T.now + 3600e3);

// ======================================================================
// ① 密碼連錯：等待、不鎖死
// ======================================================================
{
  const st = memStore([withPin('S-001', '測甲', 'mala', '2580'), withPin('S-002', '測乙', 'mala', '1357')]);
  const sv = makeService_(L, st, FILES, A, clock);
  const by = (id) => st.d.staff.find((s) => s.id === id);
  const login = (id, pin) => sv.call('login', { staffId: id, pin });
  const t0 = T.now;
  eq('①門檻常數集中在 js/logic.js：連錯 3 次起等、1 分鐘起、上限 24 小時（第 2 輪審查：15 分鐘＝每帳號每天可猜約 96 次）', [L.STAFF_MAX_FAIL, L.STAFF_WAIT_BASE_MS, L.STAFF_WAIT_MAX_MS], [3, 60e3, 24 * 60 * 60e3]);
  // 自己算：第 n 次錯（n≥3）等 2^(n-3) 分鐘，封頂 1440 分鐘（24 小時）：1、2、4、8、16、32、64、128、256、512、1024（第 13 次）、2048→1440（第 14 次起）
  eq('①等待時間表（錯第 1～14 次，分鐘；第 14 次起封頂 24 小時）', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 40].map((n) => L.staffWaitMs(n) / MIN), [0, 0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 1440, 1440, 1440]);
  eq('①前兩次錯：BAD_PIN 並告知剩幾次', [login('S-001', '0000').code, login('S-001', '0000').left], ['BAD_PIN', 1]);
  const r3 = login('S-001', '0000');
  eq('①第 3 次錯：WAIT、等 1 分鐘、訊息說等幾分鐘', [r3.code, r3.until - T.now, /等 1 分鐘/.test(r3.message)], ['WAIT', MIN, true]);
  eq('①名單與管理頁都標「等待中」', [sv.call('roster').data.find((x) => x.id === 'S-001').locked, sv.call('adminData', { atoken: adminTok() }).data.staff.find((x) => x.id === 'S-001').locked], [true, true]);
  T.now = t0 + 30e3;
  const rw = login('S-001', '2580');
  eq('①等待中輸入「正確」密碼：不放行（WAIT），也不累計、不延長', [rw.code, by('S-001').fail, by('S-001').lockUntil], ['WAIT', 3, t0 + MIN]);
  eq('①等待中輸入錯誤密碼：同樣 WAIT、不累計、不延長', [login('S-001', '0000').code, by('S-001').fail, by('S-001').lockUntil], ['WAIT', 3, t0 + MIN]);
  eq('①別的帳號不受影響', [login('S-002', '1357').ok, by('S-002').fail], [true, 0]);
  eq('①LINE／管理系統登入路徑不看這個等待（同仁憑證照樣可以用）', (() => { const tk = A.makeStaffToken('SECRET', 'S-001', 1); return sv.call('board', { token: tk }).ok; })(), true);
  T.now = t0 + MIN + 1;
  eq('①名單：等完就不再標等待', sv.call('roster').data.find((x) => x.id === 'S-001').locked, false);
  const ok1 = login('S-001', '2580');
  eq('①等完輸入正確密碼可登入，連錯次數與等待歸零', [ok1.ok, by('S-001').fail, by('S-001').lockUntil], [true, 0, 0]);

  // 一路猜下去：每次都在剛好等完的那一刻再猜，連猜 20 次的總耗時
  const st2 = memStore([withPin('S-001', '測甲', 'mala', '2580')]), sv2 = makeService_(L, st2, FILES, A, clock);
  T.now = t0; const times = [], early = [];
  for (let i = 1; i <= 20; i++) {
    const r = sv2.call('login', { staffId: 'S-001', pin: '0000' });
    times.push((T.now - t0) / MIN);
    if (r.until) { T.now = r.until - 1; early.push(sv2.call('login', { staffId: 'S-001', pin: '2580' }).code); T.now = r.until; }   // 差 1 毫秒再試（連正確的也不行）
  }
  // 自己算：第 k 次猜的時刻＝前面各次等待加總：第 4～13 次＝2^(k-3)-1 分鐘（1、3、7、…、1023），第 14 次＝1023+1024＝2047，之後每次再加 1440：第 20 次＝2047+6×1440＝10687 分鐘（約 7.4 天）
  eq('①連續猜 20 次：第 20 次落在第 10687 分鐘（約 7.4 天；前 3 次不用等）', [times[19], times], [10687, [0, 0, 0, 1, 3, 7, 15, 31, 63, 127, 255, 511, 1023, 2047, 3487, 4927, 6367, 7807, 9247, 10687]]);
  ok('①每次差 1 毫秒再試都被擋', early.length === 18 && early.every((c) => c === 'WAIT'));
  // 全部猜完 4 位數（約 9 千種）的下限：用同一張表算
  let tot = 0; for (let k = 3; k < 9976; k++) tot += L.staffWaitMs(k) / MIN; console.log('   （參考）把 9976 組有效 4 位數全部猜完的總耗時下限約 ' + Math.round(tot / 60 / 24 / 365) + ' 年');

  // 舊規則鎖住的帳號（fail ≥ 3、沒有 lockUntil）：上線後等同「等完了」
  T.now = t0;
  const st3 = memStore([withPin('S-001', '測甲', 'mala', '2580', { fail: 3 }), withPin('S-002', '測乙', 'mala', '2580', { fail: 3 })]), sv3 = makeService_(L, st3, FILES, A, clock);
  eq('①舊式鎖住的帳號：名單不再標鎖', sv3.call('roster').data.map((x) => x.locked), [false, false]);
  eq('①舊式鎖住的帳號：輸入正確密碼就能登入並歸零', [sv3.call('login', { staffId: 'S-001', pin: '2580' }).ok, st3.d.staff[0].fail], [true, 0]);
  const w3 = sv3.call('login', { staffId: 'S-002', pin: '0000' });
  eq('①舊式鎖住的帳號：再輸錯照新規則等（第 4 次錯＝2 分鐘）', [w3.code, w3.until - T.now], ['WAIT', 2 * MIN]);
  // 重設密碼、設新密碼會清掉等待
  sv3.call('staffResetPin', { atoken: adminTok(), staffId: 'S-002' });
  eq('①管理者重設密碼：等待與連錯次數清掉', [st3.d.staff[1].fail, st3.d.staff[1].lockUntil], [0, 0]);

  // ---- 第 2 輪（審查擋項）：單一帳號 30 天內最多能試幾次 ----
  // 自己照規則算（不 import 被測模組）：第 n 次錯後等 min(1440, 2^(n-3)) 分鐘；前 2 次不用等。每次都剛好等完才猜＝攻擊者的最快速度
  const calc = (days) => { let t = 0, n = 0; while (true) { n++; if (t > days * 1440) return n - 1; t += n >= 3 ? Math.min(1440, Math.pow(2, n - 3)) : 0; } };
  eq('①自己算：單一帳號 1 天／7 天／30 天最多試 13／19／42 次', [calc(1), calc(7), calc(30)], [13, 19, 42]);
  ok('①自己算：30 天最多試 ≤ 45 次（第 1 輪 15 分鐘上限＝約 2886 次）', calc(30) <= 45);
  // 實跑真的登入流程：連猜 31 天，每次都選在能試的最早時刻（等待結束的那一毫秒），數「真的比對了密碼」的次數（回 BAD_PIN 或 WAIT 以外）
  {
    const stp = memStore([withPin('S-001', '測甲', 'mala', '2580')]), svp = makeService_(L, stp, FILES, A, clock);
    T.now = t0; let tried = 0, nextAt = T.now; const cnt = { 1: 0, 7: 0, 30: 0 }; const end = t0 + 31 * 864e5;
    while (nextAt <= end) {
      T.now = nextAt; const f0 = stp.d.staff[0].fail, r = svp.call('login', { staffId: 'S-001', pin: '0000' });
      if (stp.d.staff[0].fail > f0) { tried++; const d = (T.now - t0) / 864e5; [1, 7, 30].forEach((x) => { if (d <= x) cnt[x]++; }); }   // 連錯次數有增加＝這一次真的比對了密碼（等待中被擋的不會增加）
      if (r.until) nextAt = r.until; else if (r.code === 'BAD_PIN') nextAt = T.now; else break;      // 第 1、2 次錯沒有等待；第 3 次錯起 r.until＝要等到哪
    }
    eq('①實跑登入流程：單一帳號 1 天／7 天／30 天內真的被比對密碼的次數＝13／19／42', [cnt[1], cnt[7], cnt[30]], [13, 19, 42]);
    ok('①實跑：30 天內 ≤ 45 次', cnt[30] <= 45);
    T.now = t0; const stq = memStore([withPin('S-001', '測甲', 'mala', '2580')]), svq = makeService_(L, stq, FILES, A, clock);
    for (let i = 0; i < 14; i++) { const r = svq.call('login', { staffId: 'S-001', pin: '0000' }); if (r.until) T.now = r.until; }
    const r15 = svq.call('login', { staffId: 'S-001', pin: '0000' });
    eq('①第 14 次錯：等 24 小時、訊息寫「24 小時」（不是 1440 分鐘）', [r15.code, r15.until - T.now, /等 24 小時後/.test(r15.message)], ['WAIT', 24 * 60 * MIN, true]);
    T.now = r15.until - 1; eq('①24 小時等待中（差 1 毫秒）輸入正確密碼仍不放行', svq.call('login', { staffId: 'S-001', pin: '2580' }).code, 'WAIT');
    T.now = r15.until; const rk = svq.call('login', { staffId: 'S-001', pin: '2580' });
    eq('①24 小時等完輸入正確密碼可登入、連錯次數與等待歸零', [rk.ok, stq.d.staff[0].fail, stq.d.staff[0].lockUntil], [true, 0, 0]);
    const r13 = (() => { T.now = t0; const s2 = memStore([withPin('S-001', '測甲', 'mala', '2580')]), v2 = makeService_(L, s2, FILES, A, clock); let r; for (let i = 0; i < 13; i++) { r = v2.call('login', { staffId: 'S-001', pin: '0000' }); if (r.until) T.now = r.until; } return r; })();
    eq('①一般人連錯 3、4、5 次仍只等 1、2、4 分鐘（不受上限影響）', [3, 4, 5].map((n) => L.staffWaitMs(n) / MIN), [1, 2, 4]);
    eq('①第 13 次錯：等 1024 分鐘（訊息「17 小時 4 分鐘」）', /等 17 小時 4 分鐘後/.test(r13.message), true);
  }
}

// ======================================================================
// ② 擋重複上架
// ======================================================================
{
  const st = memStore([withPin('S-001', '測甲', 'mala', '2580')]), sv = makeService_(L, st, FILES, A, clock);
  T.now = Date.UTC(2026, 11, 24, 3, 0, 0);
  const at = () => adminTok();
  const draft = (x) => Object.assign({ title: '重複測試', body: '內文', units: ['mala'], publishOn: '2026-12-24', expiresOn: '', files: [] }, x || {});
  const save = (post, extra) => sv.call('savePost', Object.assign({ atoken: at(), post }, extra || {}));
  const a1 = save(draft(), { reqId: 'ra' });
  eq('②第一次上架成功', a1.ok, true);
  const a2 = save(draft(), { reqId: 'rb' });
  eq('②同內容、不同 reqId（兩個分頁各按一次／重新整理後再按）：被擋，回 DUPLICATE 與原公告編號', [a2.ok, a2.code, a2.dupId], [false, 'DUPLICATE', a1.data.post.id]);
  eq('②被擋後沒有多出一則', st.d.posts.length, 1);
  eq('②同一份草稿逾時重送（同 reqId）：照舊回第一次的結果、不報重複', [save(draft(), { reqId: 'ra' }).data.post.id, st.d.posts.length], [a1.data.post.id, 1]);
  eq('②標題前後空白、單位順序不同仍算同一份', save(draft({ title: ' 重複測試 ', units: ['mala'] }), { reqId: 'rc' }).code, 'DUPLICATE');
  eq('②只要標題、內文、單位、日期、置頂、附件有一樣不同就不算重複', [draft({ title: '重複測試2' }), draft({ body: '別的' }), draft({ units: ['mala', 'mzt'] }), draft({ publishOn: '2026-12-25' }), draft({ expiresOn: '2026-12-30' }), draft({ pinned: true }), draft({ files: [{ id: 'F-1', name: 'a.pdf', size: 1 }] })].map((d, i) => save(d, { reqId: 'v' + i }).ok), [true, true, true, true, true, true, true]);
  const n0 = st.d.posts.length;
  const c1 = save(draft(), { reqId: 'rd', confirmDup: true });
  eq('②明確確認（confirmDup）後可以再上一則同內容', [c1.ok, st.d.posts.length], [true, n0 + 1]);
  eq('②confirmDup 只有 true 才算（字串 "true" 不算）', save(draft(), { reqId: 're', confirmDup: 'true' }).code, 'DUPLICATE');
  T.now += L.DUP_POST_WINDOW_MS - 1; eq('②視窗內（差 1 毫秒）還是擋', save(draft(), { reqId: 'rf' }).code, 'DUPLICATE');
  T.now += 1; eq('②隔過視窗（' + L.DUP_POST_WINDOW_MS / MIN + ' 分鐘）後同內容可再上一則', save(draft(), { reqId: 'rg' }).ok, true);
  // 第一則已下架：不算重複
  const st2 = memStore([]), sv2 = makeService_(L, st2, FILES, A, clock);
  const f1 = sv2.call('savePost', { atoken: at(), post: draft(), reqId: 'x1' }); sv2.call('setPublished', { atoken: at(), postId: f1.data.post.id, on: false });
  eq('②第一則已手動下架：再上同內容不算重複', sv2.call('savePost', { atoken: at(), post: draft(), reqId: 'x2' }).ok, true);
  // 編輯不擋（把 B 改成跟 A 一樣）
  const st3 = memStore([]), sv3 = makeService_(L, st3, FILES, A, clock);
  const g1 = sv3.call('savePost', { atoken: at(), post: draft(), reqId: 'y1' }), g2 = sv3.call('savePost', { atoken: at(), post: draft({ title: '別則' }), reqId: 'y2' });
  eq('②編輯既有公告（即使改得跟另一則一樣）不擋', sv3.call('savePost', { atoken: at(), post: draft({ id: g2.data.post.id }), reqId: 'y3' }).ok, true);
  void g1;
}

// ======================================================================
// ③ 遮罩同名可分辨
// ======================================================================
{
  const P = (id, name, unit, store, dzy) => ({ id, name, unit, store: store || '', dzy: dzy || '' });
  eq('③沒撞名的人完全照舊', M([P('S-1', '測甲乙', 'mala'), P('S-2', '測丙', 'mala'), P('S-3', '測丁戊己庚', 'mala')]), { 'S-1': '測O乙', 'S-2': '測O', 'S-3': '測OOO庚' });
  eq('③3 字名撞名：多露第二個字、把最後一字遮起來（只動撞名的兩個人）', M([P('S-1', '測甲丙', 'mala'), P('S-2', '測乙丙', 'mala'), P('S-3', '林某人', 'mala')]), { 'S-1': '測甲O', 'S-2': '測乙O', 'S-3': '林O人' });
  eq('③4 字名撞名：露的字數剛好分得開就停（只露前兩字）', M([P('S-1', '測甲丙丁', 'cf'), P('S-2', '測乙丙丁', 'cf')]), { 'S-1': '測甲OO', 'S-2': '測乙OO' });
  eq('③5 字名撞名：前面幾字相同就再多露一字，最後一字永遠遮起來', M([P('S-1', '歐陽甲甲娜', 'cf'), P('S-2', '歐陽甲乙娜', 'cf')]), { 'S-1': '歐陽甲甲O', 'S-2': '歐陽甲乙O' });
  eq('③不同組的變形剛好撞到（測甲丙丙／測甲丁丙 撞名→變「測甲OO」；測甲乙乙／測甲戊乙 撞名→也變「測甲OO」）：再加序號分開', M([P('S-1', '測甲丙丙', 'cf'), P('S-2', '測丁丙丙', 'cf'), P('S-3', '測甲乙乙', 'cf'), P('S-4', '測戊乙乙', 'cf')]), { 'S-1': '測甲OO (1)', 'S-2': '測丁OO', 'S-3': '測甲OO (2)', 'S-4': '測戊OO' });
  eq('③2 字名撞名：加員編末兩碼（不顯示全碼）', M([P('S-1', '測甲', 'mala', '', 'DZY012'), P('S-2', '測乙', 'mala', '', 'DZY034')]), { 'S-1': '測O #12', 'S-2': '測O #34' });
  eq('③2 字名撞名、沒有員編：加序號 (1)(2)', M([P('S-2', '測乙', 'mala'), P('S-1', '測甲', 'mala')]), { 'S-1': '測O (1)', 'S-2': '測O (2)' });
  eq('③員編末兩碼相同或缺：改用序號', M([P('S-1', '測甲', 'mala', '', 'DZY012'), P('S-2', '測乙', 'mala', '', 'DZY112')]), { 'S-1': '測O (1)', 'S-2': '測O (2)' });
  eq('③兩人姓名完全相同（不同員編）：不露更多字、加員編末兩碼', M([P('S-1', '測甲丙', 'mala', '', 'DZY005'), P('S-2', '測甲丙', 'mala', '', 'DZY006')]), { 'S-1': '測甲O #05', 'S-2': '測甲O #06' });
  eq('③不同門市（墨竹亭分店）、不同單位撞名：不算撞（選名字畫面本來就分開）', M([P('S-1', '測甲丙', 'mzt', '光復'), P('S-2', '測乙丙', 'mzt', '金山'), P('S-3', '測丁丙', 'mala')]), { 'S-1': '測O丙', 'S-2': '測O丙', 'S-3': '測O丙' });
  eq('③同門市撞名才多露', M([P('S-1', '測甲丙', 'mzt', '光復'), P('S-2', '測乙丙', 'mzt', '光復'), P('S-3', '測丁丙', 'mzt', '金山')]), { 'S-1': '測甲O', 'S-2': '測乙O', 'S-3': '測O丙' });
  // 透過 Service.roster：撞名的人看得到差別、沒撞名的不變、roster 的欄位集合不變、不含完整姓名／員編全碼
  const st = memStore([S0('S-001', '測甲丙', 'mala', { dzy: 'DZY001' }), S0('S-002', '測乙丙', 'mala', { dzy: 'DZY002' }), S0('S-003', '測丁', 'mala', { dzy: 'DZY003' })]);
  const rr = makeService_(L, st, FILES, A, clock).call('roster').data;
  eq('③roster：撞名的人名字不同、沒撞名的照舊、欄位集合不變', [rr.map((x) => x.name), Object.keys(rr[0]).sort()], [['測甲O', '測乙O', '測O'], ['id', 'locked', 'name', 'store', 'unit']]);
  ok('③roster 不含完整姓名與員編', !/測甲丙|測乙丙|DZY00/.test(JSON.stringify(rr)));
  // 亂數：不同種子，照規則獨立檢查
  [11, 222, 3333].forEach((seed) => {
    let x = seed; const rnd = () => { x = (x * 1103515245 + 12345) & 0x7fffffff; return x / 0x7fffffff; };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const list = []; let n = 0, collide = 0;
    for (let i = 0; i < 400; i++) {
      const len = pick([2, 3, 3, 3, 4, 4, 5]), nm = '測' + Array.from({ length: len - 1 }, () => pick(['甲', '乙', '丙'])).join('');
      list.push(P('S-' + String(i + 1).padStart(3, '0'), nm, pick(['mala', 'mala', 'mzt', 'cf']), pick(['', '光復', '金山']), rnd() < 0.7 ? 'DZY' + String(i + 1).padStart(3, '0') : ''));
    }
    list.forEach((s) => { if (s.unit !== 'mzt') s.store = ''; });
    const out = L.maskNames(list), scope = (s) => s.unit + '|' + s.store;
    const byMask = {}; list.forEach((s) => { const k = scope(s) + '|' + L.maskName(s.name); (byMask[k] = byMask[k] || []).push(s); });
    let uniq = true, noFull = true, same = true, noCode = true;
    list.forEach((s) => {
      n++; const g = byMask[scope(s) + '|' + L.maskName(s.name)];
      if (g.length === 1) { if (out[s.id] !== L.maskName(s.name)) same = false; } else collide++;
      if (out[s.id] === s.name || out[s.id].indexOf(s.name) >= 0) noFull = false;
      if (/DZY\d{3}/.test(out[s.id])) noCode = false;
    });
    const seen = {}; list.forEach((s) => { const k = scope(s) + '|' + out[s.id]; if (seen[k]) uniq = false; seen[k] = 1; });
    eq('③亂數種子 ' + seed + '：共 ' + n + ' 人（其中撞名 ' + collide + ' 人）→ 同單位同門市顯示名全部不重複、沒撞名的人與舊版完全相同、不顯示完整姓名與員編全碼', [uniq, same, noFull, noCode], [true, true, true, true]);
  });
}

// ======================================================================
// ④ 簽名後內容有修改
// ======================================================================
{
  const t0 = Date.UTC(2026, 11, 24, 3, 0, 0); T.now = t0;
  const st = memStore([withPin('S-001', '測甲', 'mala', '2580'), withPin('S-002', '測乙', 'mala', '1357'), withPin('S-003', '測丙', 'mala', '2468')], [P0('P-1', { units: ['mala'] })]);
  const sv = makeService_(L, st, FILES, A, clock);
  const tok = (id) => A.makeStaffToken('SECRET', id, 1);
  const at = () => adminTok();
  const edit = (x) => sv.call('savePost', { atoken: at(), post: Object.assign({ id: 'P-1', title: '公告P-1', body: '內文', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', files: [] }, x || {}), reqId: 'e' + Math.random() });
  const rc = () => sv.call('receipts', { atoken: at(), postId: 'P-1' }).data;
  eq('④簽名（甲）', sv.call('ack', { token: tok('S-001'), postId: 'P-1', sig: SIG }).ok, true);
  T.now = t0 + 5 * MIN;
  eq('④沒改過：沒有任何人被標、沒有 contentAt', [rc().rows.filter((r) => r.editedAfter).length, rc().contentAt, 'staleCount' in sv.call('adminData', { atoken: at() }).data.posts[0]], [0, '', false]);
  eq('④簽名後只改上架日／到期日／置頂／對象單位：不算內容修改', [edit({ expiresOn: '2026-12-31' }).ok, edit({ pinned: true }).ok, edit({ units: ['mala', 'mzt'] }).ok, rc().rows.filter((r) => r.editedAfter).length], [true, true, true, 0]);
  eq('④沒改任何東西重存一次：不算修改', [edit({ units: ['mala', 'mzt'], pinned: true, expiresOn: '2026-12-31' }).ok, rc().contentAt], [true, '']);
  eq('④改一個錯字（小改）也標示', [edit({ body: '內文。' }).ok, rc().contentAt, rc().rows.filter((r) => r.editedAfter).map((r) => r.staffId)], [true, new Date(T.now).toISOString(), ['S-001']]);
  eq('④沒簽的人不標', rc().rows.find((r) => r.staffId === 'S-002').editedAfter, false);
  T.now = t0 + 10 * MIN;
  eq('④修改之後才簽的人不標、之前簽的人仍標', [sv.call('ack', { token: tok('S-002'), postId: 'P-1', sig: SIG }).ok, rc().rows.filter((r) => r.editedAfter).map((r) => r.staffId)], [true, ['S-001']]);
  const ad = sv.call('adminData', { atoken: at() }).data.posts[0];
  eq('④管理頁：已簽 2、其中簽名後內容有修改 1', [ad.readCount, ad.staleCount], [2, 1]);
  T.now = t0 + 20 * MIN; edit({ title: '新標題' });
  eq('④標題大改：兩人都標', rc().rows.filter((r) => r.editedAfter).map((r) => r.staffId).sort(), ['S-001', 'S-002']);
  eq('④換附件也算', [edit({ title: '新標題', files: [{ id: 'F-1', name: 'a.pdf', size: 1 }] }).ok, rc().contentAt], [true, new Date(T.now).toISOString()]);
  eq('④已簽回條一筆不少、簽名時間不變', [st.d.reads.length, st.d.reads.map((r) => r.at).sort()], [2, [new Date(t0).toISOString(), new Date(t0 + 10 * MIN).toISOString()].sort()]);
  // 簽名與修改落在同一毫秒＝先後分不出來，寧可標示
  { const st9 = memStore([withPin('S-001', '測甲', 'mala', '2580')], [P0('P-9')]), sv9 = makeService_(L, st9, FILES, A, clock);
    sv9.call('ack', { token: A.makeStaffToken('SECRET', 'S-001', 1), postId: 'P-9', sig: SIG });
    sv9.call('savePost', { atoken: adminTok(), post: { id: 'P-9', title: '改了', body: '內文', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', files: [] }, reqId: 'same-ms' });
    eq('④簽名與修改同一毫秒：標示（寧可多標）', sv9.call('receipts', { atoken: adminTok(), postId: 'P-9' }).data.rows[0].editedAfter, true); }
  eq('④修改後簽過的人不能重簽（仍是「簽一次」）', sv.call('ack', { token: tok('S-001'), postId: 'P-1', sig: SIG }).code, 'ALREADY');
}

// ======================================================================
// ⑤ 打卡同步自動停用離職者（開關預設關）
// ======================================================================
{
  const t0 = Date.UTC(2026, 11, 24, 3, 0, 0); T.now = t0;
  const N = 30;                                                                      // 在職 30 人 → 上限 min(5, 6) = 5
  const names = (i) => '測' + String.fromCharCode(0x4e00 + i) + String.fromCharCode(0x5000 + i);
  const mkStaff = () => Array.from({ length: N }, (_, i) => withPin('S-' + String(i + 1).padStart(3, '0'), names(i), 'mala', '2580', { src: 'gf:E' + (i + 1) }));
  const row = (i, active) => ({ src: 'gf', unit: 'mala', empId: 'E' + (i + 1), name: names(i), active: active !== false, lineHash: '' });
  const rowsFor = (offs) => Array.from({ length: N }, (_, i) => row(i, !(offs || []).includes(i)));
  const posts = [P0('P-1', { units: ['mala'] }), P0('P-2', { units: ['mala'], publishOn: '2026-12-10' })];
  const mkReads = () => { const r = []; for (let i = 0; i < N; i += 2) { r.push({ postId: 'P-1', staffId: 'S-' + String(i + 1).padStart(3, '0'), name: names(i), unit: 'mala', at: '2026-12-02T00:00:00.000Z' }); r.push({ postId: 'P-2', staffId: 'S-' + String(i + 1).padStart(3, '0'), name: names(i), unit: 'mala', at: '2026-12-11T00:00:00.000Z' }); } return r; };
  let got = { rows: rowsFor([]), errors: [], sources: ['gf'], counts: {} };
  const run = (opts) => {
    const st = memStore(mkStaff(), posts.map((p) => Object.assign({}, p)), mkReads());
    const sv = makeService_(L, st, FILES, A, clock, { read: () => JSON.parse(JSON.stringify(got)) }, null, opts);
    return { st, sv, sync: () => sv.call('syncClock', { atoken: adminTok() }), active: () => st.d.staff.filter((s) => s.active).length, readsKey: () => JSON.stringify(st.d.reads) };
  };

  // --- 開關關著：與舊版相同 ---
  got = { rows: rowsFor([0, 1]), errors: [], sources: ['gf'], counts: {} };
  const off = run(), offBefore = JSON.stringify(off.st.d.staff), r0 = off.sync();
  eq('⑤開關關（預設）：回傳格式與舊版相同（沒有新欄位）、只列出離職者、不停用任何人', [Object.keys(r0.data).sort(), r0.data.left.map((x) => x.id), off.active()], [['added', 'adopted', 'counts', 'errors', 'left', 'moved', 'relinked'], ['S-001', 'S-002'], N]);
  eq('⑤開關關：同仁資料（除舊版本來就會做的 lineHash 對齊外）一筆不動', JSON.stringify(off.st.d.staff) === offBefore, true);
  // 與舊版（test/fixtures/v087）逐項比對：同樣的資料、同樣的呼叫，回傳與資料完全一樣
  {
    const OL = require('./fixtures/v087/logic.js'), OA = require('./fixtures/v087/Auth.js').makeAuth_(nodeCrypto, OL), OS = require('./fixtures/v087/Service.js').makeService_;
    const stOld = memStore(mkStaff(), posts.map((p) => Object.assign({}, p)), mkReads());
    const svOld = OS(OL, stOld, FILES, OA, clock, { read: () => JSON.parse(JSON.stringify(got)) }, null, { adminPasscode: true });
    const o = svOld.call('syncClock', { atoken: adminTok() });
    eq('⑤開關關：syncClock 回傳與舊版（v0.8.7）逐字相同', JSON.stringify(r0), JSON.stringify(o));
    eq('⑤開關關：同仁、已簽回條與舊版逐筆相同', [JSON.stringify(off.st.d.staff) === JSON.stringify(stOld.d.staff), JSON.stringify(off.st.d.reads) === JSON.stringify(stOld.d.reads)], [true, true]);
  }

  // --- 開關開：正常停用 ---
  const on = run({ clockOffboard: true }), readsBefore = on.readsKey();
  const adBefore = on.sv.call('adminData', { atoken: adminTok() }).data;
  const countsBefore = adBefore.posts.map((p) => [p.id, p.readCount, p.targetCount]);
  const r1 = on.sync();
  eq('⑤開關開、2 人離職（在 1 位數上限內）：停用這 2 人', [r1.ok, r1.data.removed, r1.data.offboardBlocked, on.active()], [true, ['S-001', 'S-002'], '', N - 2]);
  eq('⑤停用＝標記 offBy=clock、從名單與未簽統計拿掉、不能再登入', [on.st.d.staff[0].offBy, on.st.d.staff[0].deletedAt !== '', on.sv.call('roster').data.some((x) => x.id === 'S-001'), on.sv.call('login', { staffId: 'S-001', pin: '2580' }).ok === true], ['clock', true, false, false]);
  eq('⑤已簽回條一筆不少、內容逐筆相同（移除前後比）', on.readsKey() === readsBefore, true);
  const rc = on.sv.call('receipts', { atoken: adminTok(), postId: 'P-1' }).data.rows;
  eq('⑤離職者的已簽紀錄仍在回條裡（不計入應簽）', [rc.find((x) => x.staffId === 'S-001').read, rc.find((x) => x.staffId === 'S-001').inTarget, rc.find((x) => x.staffId === 'S-001').active], [true, false, false]);
  const adAfter = on.sv.call('adminData', { atoken: adminTok() }).data;
  eq('⑤應簽人數少 2（已簽的 S-001 不再計入已簽）、其他人不變', adAfter.posts.map((p, i) => [p.id, p.targetCount - countsBefore[i][2], p.readCount - countsBefore[i][1]]), [['P-1', -2, -1], ['P-2', -2, -1]]);
  ok('⑤操作紀錄有留「打卡同步停用」', on.st.d.log.some((e) => e.action === '打卡同步停用' && /S-001/.test(e.summary)));
  // 回任
  got = { rows: rowsFor([1]), errors: [], sources: ['gf'], counts: {} };
  const r2 = on.sync();
  eq('⑤回任：打卡名單又在職→恢復在職、offBy 清掉、密碼與簽名都還在', [r2.data.reactivated, on.st.d.staff[0].active, 'offBy' in on.st.d.staff[0], !!on.st.d.staff[0].pinHash, on.readsKey() === readsBefore], [['S-001'], true, false, true, true]);
  eq('⑤回任後能用原密碼登入、舊的登入憑證仍然失效（停用時 pinVer+1）', [on.sv.call('login', { staffId: 'S-001', pin: '2580' }).ok, on.sv.call('board', { token: A.makeStaffToken('SECRET', 'S-001', 1) }).code], [true, 'AUTH']);
  eq('⑤回任後簽名紀錄與應簽接得回來（S-001 又算已簽：已簽人數與停用前相同；S-002 還沒回任，應簽少 1）', on.sv.call('adminData', { atoken: adminTok() }).data.posts.map((p, i) => [p.id, p.targetCount - countsBefore[i][2], p.readCount - countsBefore[i][1]]), [['P-1', -1, 0], ['P-2', -1, 0]]);
  // 主管手動刪除的人不會被復活
  on.sv.call('staffDelete', { atoken: adminTok(), staffId: 'S-005' });
  on.sync();
  eq('⑤主管手動刪除的人（沒有 offBy）不會被同步復活', [on.st.d.staff.find((s) => s.id === 'S-005').active, 'offBy' in on.st.d.staff.find((s) => s.id === 'S-005')], [false, false]);

  // --- 三種保護：一個都不停用 ---
  const blockedCase = (name, gotX, want) => {
    got = gotX; const x = run({ clockOffboard: true }), before = JSON.stringify(x.st.d.staff.map((s) => [s.id, s.active])), r = x.sync();
    eq('⑤保護：' + name + '→一個都不停用、示警', [r.ok, r.data.removed, x.active(), JSON.stringify(x.st.d.staff.map((s) => [s.id, s.active])) === before, want.test(r.data.offboardBlocked), x.st.d.log.some((e) => e.action === '打卡同步停用被擋')], [true, [], N, true, true, true]);
    return r;
  };
  blockedCase('來源讀取失敗（errors 有內容）', { rows: rowsFor([0, 1]), errors: ['央廚：讀取失敗'], sources: ['gf'], counts: {} }, /讀取失敗/);
  blockedCase('空名單（rows 是空的）', { rows: [], errors: [], sources: ['gf'], counts: {} }, /空的/);
  blockedCase('有來源讀到、卻回空名單', { rows: [], errors: [], sources: ['gf', 'cf'], counts: {} }, /空的/);
  blockedCase('兩個來源其中一個回空（另一個正常）', { rows: rowsFor([0, 1]), errors: [], sources: ['gf', 'cf'], counts: {} }, /cf.*空名單/);
  // 第 2 輪（審查）：缺欄訊息要寫明來源與欄名；任一來源在職 0 人＝整批不停用
  blockedCase('名冊缺 line_user_id 欄（訊息寫明哪個來源、缺哪一欄，不再說成「讀取失敗」）', { rows: rowsFor([0, 1]), errors: ['甲店：名冊沒有 line_user_id 欄，這家店的 LINE 綁定先不更新'], sources: ['gf'], counts: {} }, /甲店：名冊沒有 line_user_id 欄/);
  { got = { rows: rowsFor([0, 1]), errors: ['甲店：名冊沒有 line_user_id 欄，這家店的 LINE 綁定先不更新'], sources: ['gf'], counts: {} };
    const x = run({ clockOffboard: true }), r = x.sync(); ok('⑤缺欄訊息不含「讀取失敗」四個字（那是另一種問題）', !/讀取失敗/.test(r.data.offboardBlocked), r.data.offboardBlocked); }
  blockedCase('兩種來源問題並存（缺欄＋讀取失敗）→ 兩項都寫出來', { rows: rowsFor([0, 1]), errors: ['甲店：名冊沒有 line_user_id 欄，這家店的 LINE 綁定先不更新', '乙店：讀取失敗，請確認打卡試算表還在、名單分頁叫 roster'], sources: ['gf'], counts: {} }, /甲店：名冊沒有 line_user_id 欄.*乙店：讀取失敗/);
  // 小店整店變成不在職：上限算全體（30＋3 人→5），修正前 3 人會被一次停用；現在「cf 來源在職 0 人」整批不動
  { const small = () => { const x = run({ clockOffboard: true }); ['A', 'B', 'C'].forEach((c, i) => x.st.d.staff.push(withPin('S-90' + i, '測小' + c, 'mala', '2580', { src: 'cf:K' + i, store: '小店' }))); return x; };
    const cfRows = (act) => ['A', 'B', 'C'].map((c, i) => ({ src: 'cf', unit: 'mala', empId: 'K' + i, name: '測小' + c, active: act, lineHash: '' }));
    got = { rows: rowsFor([]).concat(cfRows(false)), errors: [], sources: ['gf', 'cf'], counts: {} };
    const sm = small(), rs = sm.sync();
    eq('⑤保護：小店整店（3 人）全變不在職、全體在職 33 人（上限 5）→ cf 在職 0 人，整批一個都不停用', [rs.ok, rs.data.removed, sm.active(), /cf 的在職人數是 0/.test(rs.data.offboardBlocked)], [true, [], N + 3, true]);
    ok('⑤保護：在職 0 人被擋時，另一個正常來源（gf）有人離職也不停（整批不動）', (() => { got = { rows: rowsFor([0]).concat(cfRows(false)), errors: [], sources: ['gf', 'cf'], counts: {} }; const y = small(), ry = y.sync(); return ry.data.removed.length === 0 && y.active() === N + 3; })());
    // 對照：同一份資料，小店還有 1 人在職（不是 0）時，離職的 2 人照常停用（保護只針對「在職 0 人」）
    got = { rows: rowsFor([]).concat(cfRows(false).slice(0, 2), [Object.assign(cfRows(true)[2])]), errors: [], sources: ['gf', 'cf'], counts: {} };
    const sm2 = small(), rs2 = sm2.sync();
    eq('⑤小店還有 1 人在職：離職的 2 人照常停用', [rs2.data.removed, rs2.data.offboardBlocked], [['S-900', 'S-901'], '']);
    // offboardPlan 直接驗：在職 0 人的來源
    const pl = L.offboardPlan([{ id: 'S-1', active: true, src: 'gf:E1' }, { id: 'S-2', active: true, src: 'gf:E2' }].concat(Array.from({ length: 20 }, (_, i) => ({ id: 'S-x' + i, active: true, src: '' }))), { rows: [{ src: 'gf', empId: 'E1', active: false }, { src: 'gf', empId: 'E2', active: false }], sources: ['gf'], errors: [] });
    eq('⑤offboardPlan：唯一來源在職 0 人→blocked、ids 空', [pl.ids, /gf 的在職人數是 0/.test(pl.blocked)], [[], true]);
  }
  eq('⑤保護：格式不符（沒有 sources）→ offboardPlan 擋下', [L.offboardPlan([{ id: 'S-1', active: true, src: 'gf:E1' }], { rows: [{ src: 'gf', empId: 'E1', active: false }] }).blocked.length > 0, L.offboardPlan([{ id: 'S-1', active: true, src: 'gf:E1' }], null).blocked.length > 0], [true, true]);
  blockedCase('異常多人（一次 6 人，上限 5）', { rows: rowsFor([0, 1, 2, 3, 4, 5]), errors: [], sources: ['gf'], counts: {} }, /超過上限 5 人/);
  // 剛好等於上限放行
  got = { rows: rowsFor([0, 1, 2, 3, 4]), errors: [], sources: ['gf'], counts: {} };
  const e5 = run({ clockOffboard: true }), re5 = e5.sync();
  eq('⑤剛好 5 人（＝上限）放行', [re5.data.removed.length, e5.active()], [5, N - 5]);
  // 人數少的名單：min(5, 20%)
  eq('⑤上限＝min(5, 在職×20%)：在職 12 人→2、在職 100 人→5、在職 4 人→0', [12, 100, 4].map((n) => L.offboardPlan(Array.from({ length: n }, (_, i) => ({ id: 'S-' + i, active: true, src: '' })), { rows: [{ src: 'gf', empId: 'x', active: true }], sources: ['gf'], errors: [] }).limit), [2, 5, 0]);
  // 同名換編號不停用
  got = { rows: rowsFor([0]).concat([{ src: 'gf', unit: 'mala', empId: 'NEW1', name: names(0), active: true, lineHash: '' }]), errors: [], sources: ['gf'], counts: {} };
  const rk = run({ clockOffboard: true }), rrk = rk.sync();
  eq('⑤同單位同名的人換了打卡編號：舊帳號不停用（免得多出新帳號、簽名接不上），訊息說出來', [rrk.data.removed, rrk.data.errors.some((m) => /S-001.*可能換了編號/.test(m))], [[], true]);
  // dzy 模式不能用
  eq('⑤STAFF_SOURCE=dzy 時 syncClock 仍拒絕（舊行為）', run({ clockOffboard: true, staffSource: 'dzy' }).sync().code, 'BAD_REQ');
  // 手動新增（沒有 src）的人不會被停用
  got = { rows: rowsFor([]).slice(0, 5), errors: [], sources: ['gf'], counts: {} };
  const mn = run({ clockOffboard: true }); mn.st.d.staff.push(S0('S-900', '測手動', 'mala'));
  mn.sync(); eq('⑤沒有打卡來源的手動同仁不會被停用', mn.st.d.staff.find((s) => s.id === 'S-900').active, true);
}

// ======================================================================
// 對照：修正前（v0.8.7，test/fixtures/v087）的行為——證明上面每一項在修正前確實是壞的
// ======================================================================
{
  const OL = require('./fixtures/v087/logic.js'), OA = require('./fixtures/v087/Auth.js').makeAuth_(nodeCrypto, OL), OS = require('./fixtures/v087/Service.js').makeService_;
  const t0 = Date.UTC(2026, 11, 24, 3, 0, 0); T.now = t0;
  const st = memStore([withPin('S-001', '測甲', 'mala', '2580'), S0('S-002', '測甲丙', 'mala'), S0('S-003', '測乙丙', 'mala')], [P0('P-1')]);
  const old = OS(OL, st, FILES, OA, clock, null, null, { adminPasscode: true });
  for (let i = 0; i < 3; i++) old.call('login', { staffId: 'S-001', pin: '0000' });
  T.now = t0 + 365 * 24 * 60 * MIN;
  eq('舊版①：連錯 3 次就鎖死，一年後輸入正確密碼也進不去', old.call('login', { staffId: 'S-001', pin: '2580' }).code, 'LOCKED');
  const d = { title: '舊版重複', body: '', units: ['mala'], publishOn: '2026-12-24', expiresOn: '', files: [] };
  old.call('savePost', { atoken: adminTok(), post: d, reqId: 'o1' }); old.call('savePost', { atoken: adminTok(), post: d, reqId: 'o2' });
  eq('舊版②：同內容不同 reqId 送兩次＝兩則', st.d.posts.filter((p) => p.title === '舊版重複').length, 2);
  eq('舊版③：撞名的兩人選名字畫面長得一樣', old.call('roster').data.filter((x) => x.id !== 'S-001').map((x) => x.name), ['測O丙', '測O丙']);
  old.call('ack', { token: A.makeStaffToken('SECRET', 'S-001', 1), postId: 'P-1', sig: SIG });
  old.call('savePost', { atoken: adminTok(), post: { id: 'P-1', title: '被大改', body: '全新內容', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', files: [] }, reqId: 'o3' });
  eq('舊版④：簽名後大改內容，回條沒有任何標示', old.call('receipts', { atoken: adminTok(), postId: 'P-1' }).data.rows.some((r) => 'editedAfter' in r) || 'contentAt' in st.d.posts.find((p) => p.id === 'P-1'), false);
}

// ======================================================================
// 舊版程式能照開新庫（真的 SQLite；舊版＝test/fixtures/v087＝origin/main d22df22 的檔案）
// ======================================================================
{
  const OL = require('./fixtures/v087/logic.js'), OA = require('./fixtures/v087/Auth.js').makeAuth_(nodeCrypto, OL), OS = require('./fixtures/v087/Service.js').makeService_;
  const dir = tmp(); const store = makeSqliteStore(dir);
  const t0 = Date.UTC(2026, 11, 24, 3, 0, 0); T.now = t0;
  const sv = makeService_(L, store, FILES, A, clock, { read: () => ({ rows: [{ src: 'gf', unit: 'mala', empId: 'E1', name: '測甲', active: true, lineHash: '' }, { src: 'gf', unit: 'mala', empId: 'E2', name: '測乙', active: false, lineHash: '' }, { src: 'gf', unit: 'mala', empId: 'E3', name: '測丙', active: true, lineHash: '' }, { src: 'gf', unit: 'mala', empId: 'E4', name: '測丁', active: true, lineHash: '' }, { src: 'gf', unit: 'mala', empId: 'E5', name: '測戊', active: true, lineHash: '' }, { src: 'gf', unit: 'mala', empId: 'E6', name: '測己', active: true, lineHash: '' }], errors: [], sources: ['gf'], counts: {} }) }, null, { clockOffboard: true });
  const sec = store.secret();
  const adm = A.makeAdminToken(sec, 1, T.now + 3600e3);
  // 新版寫進庫的東西：等待中帳號、有 contentAt 的公告、offBy=clock 的離職者
  store.saveStaff(withPin('S-001', '測甲', 'mala', '2580', { src: 'gf:E1' })); store.saveStaff(withPin('S-002', '測乙', 'mala', '1357', { src: 'gf:E2' }));
  store.saveStaff(withPin('S-003', '測丙', 'mala', '2468', { src: 'gf:E3' })); store.saveStaff(withPin('S-004', '測丁', 'mala', '8642', { src: 'gf:E4' }));
  store.saveStaff(withPin('S-005', '測戊', 'mala', '8642', { src: 'gf:E5' })); store.saveStaff(withPin('S-006', '測己', 'mala', '8642', { src: 'gf:E6' }));
  const post = sv.call('savePost', { atoken: adm, post: { title: '相容測試', body: 'a', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', files: [] }, reqId: 'c1' }).data.post;
  sv.call('ack', { token: A.makeStaffToken(sec, 'S-001', 1), postId: post.id, sig: SIG });
  T.now += MIN; sv.call('savePost', { atoken: adm, post: { id: post.id, title: '相容測試', body: 'b', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', files: [] }, reqId: 'c2' });
  sv.call('syncClock', { atoken: adm });
  for (let i = 0; i < 3; i++) sv.call('login', { staffId: 'S-003', pin: '0000' });
  const raw = JSON.parse(JSON.stringify({ posts: store.getPosts(), staff: store.getStaff() }));
  eq('相容：新庫裡確實有新欄位（contentAt、lockUntil、offBy）', [!!raw.posts[0].contentAt, raw.staff.find((s) => s.id === 'S-003').lockUntil > T.now, raw.staff.find((s) => s.id === 'S-002').offBy], [true, true, 'clock']);
  // 舊版程式讀這個庫
  const old = OS(OL, store, FILES, OA, clock, null, null, { adminPasscode: true });
  eq('相容：舊版 board／history／roster／adminData／receipts 都讀得開（不報錯）', ['roster', 'adminData', 'receipts'].map((a) => old.call(a, { atoken: adm, postId: post.id }).ok), [true, true, true]);
  eq('相容：舊版 board（有效憑證）讀得開', old.call('board', { token: A.makeStaffToken(sec, 'S-004', 1) }).ok, true);
  eq('相容：舊版對 fail=0 的帳號登入正常', old.call('login', { staffId: 'S-004', pin: '8642' }).ok, true);
  eq('相容：舊版看到「正在等待」的帳號（fail=3）＝舊式鎖定（退回後需管理者重設，文件有寫）', old.call('login', { staffId: 'S-003', pin: '2468' }).code, 'LOCKED');
  const oe = old.call('savePost', { atoken: adm, post: { id: post.id, title: '相容測試', body: 'c', units: ['mala'], publishOn: '2026-12-01', expiresOn: '', files: [] }, reqId: 'c3' });
  eq('相容：舊版編輯公告成功、新欄位 contentAt 原樣保留（不報錯、不遺失）', [oe.ok, store.getPosts()[0].contentAt === raw.posts[0].contentAt], [true, true]);
  eq('相容：舊版看得到被自動停用的人是「已停用」（不在名單、不能登入），已簽回條還在', [old.call('roster').data.some((x) => x.id === 'S-002'), old.call('login', { staffId: 'S-002', pin: '1357' }).code, store.getReads().length], [false, 'NOT_FOUND', 1]);
  // 新版再接手舊版改過的庫
  eq('相容：舊版改過之後，新版照樣讀得開、offBy 還在', [sv.call('adminData', { atoken: adm }).ok, store.getStaff().find((s) => s.id === 'S-002').offBy], [true, 'clock']);
  store.close();
}

// 名單來源之後改成管理系統（dzy）：以前被打卡同步自動停用（offBy='clock'）的人，管理系統說在職就恢復；手動刪除的（沒有 offBy）不恢復
{
  const SD = require('../server/staff-dzy.js');
  const dirN = SD.normalizeDirectory([{ emp_no: 'DZY001', name: '測甲', unit: 'mala-gf', active: true, clocks: [] }, { emp_no: 'DZY002', name: '測乙', unit: 'mala-gf', active: true, clocks: [] }], { total: 2, generated_at: '' });
  const staff = [S0('S-001', '測甲', 'mala', { dzy: 'DZY001', active: false, offBy: 'clock', deletedAt: 'x' }), S0('S-002', '測乙', 'mala', { dzy: 'DZY002', active: false, deletedAt: 'y' })];
  const r = SD.dzyApply(staff, dirN, null, '2026-12-24T00:00:00.000Z');
  eq('換成管理系統同步：offBy=clock 的人恢復、手動刪除的不恢復', [r.ch.reactivated, r.staff.find((s) => s.id === 'S-001').active, r.staff.find((s) => s.id === 'S-002').active], [['S-001'], true, false]);
}

// ======================================================================
// 伺服器：開關預設關、server/index.js 的設定與種子欄位、offboard-check 只讀不寫
// ======================================================================
(async () => {
  const idx = require('../server/index.js');
  const realLog = console.log; console.log = (...a) => { if (!/^\d{4}-\d\d-\d\dT.* \d+ms /.test(String(a[0]))) realLog(...a); };   // 伺服器每請求一行的紀錄不印
  eq('伺服器設定：CLOCK_AUTO_OFFBOARD 沒設＝關；=1 才開；其他值不算', [idx.config({}).CLOCK_OFFBOARD, idx.config({ CLOCK_AUTO_OFFBOARD: '1' }).CLOCK_OFFBOARD, idx.config({ CLOCK_AUTO_OFFBOARD: 'true' }).CLOCK_OFFBOARD, idx.config({ CLOCK_AUTO_OFFBOARD: '0' }).CLOCK_OFFBOARD], [false, true, false, false]);

  // offboard-check：只讀不動資料
  const { checkOffboard } = require('../server/offboard-check.js');
  const dir = tmp();
  { const s = makeSqliteStore(dir);
    for (let i = 0; i < 30; i++) s.saveStaff(S0('S-' + String(i + 1).padStart(3, '0'), '測' + String.fromCharCode(0x4e00 + i), 'mala', { src: 'gf:E' + (i + 1), store: '' }));
    s.close(); }
  const dbBytes = () => fs.readFileSync(path.join(dir, 'bulletin.db')).length;
  const snap = () => { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(path.join(dir, 'bulletin.db'), { readOnly: true }); try { return JSON.stringify(db.prepare('SELECT id, json FROM staff ORDER BY id').all()); } finally { db.close(); } };
  const before = snap(), bytes0 = dbBytes();
  const rows = (offs) => Array.from({ length: 30 }, (_, i) => ({ src: 'gf', unit: 'mala', empId: 'E' + (i + 1), name: '測' + String.fromCharCode(0x4e00 + i), active: !offs.includes(i) }));
  const bridge = (got) => ({ call: async (op) => { if (op !== 'clock') throw new Error('只准讀 clock：' + op); return got; } });
  let r = await checkOffboard({ dir, bridge: bridge({ rows: rows([0, 1, 2]), errors: [], sources: ['gf'] }), env: {} });
  eq('檢查指令：開關關、會停用 3 人（S-001～S-003）、沒被擋', [r.ok, r.switchOn, r.mode, r.active, r.limit, r.wouldRemove.map((x) => x.id), r.blocked], [true, false, 'clock', 30, 5, ['S-001', 'S-002', 'S-003'], '']);
  ok('檢查指令：輸出裡沒有姓名', !/測[一-鿿]/.test(JSON.stringify(r)));
  r = await checkOffboard({ dir, bridge: bridge({ rows: rows([0, 1, 2, 3, 4, 5, 6]), errors: [], sources: ['gf'] }), env: { CLOCK_AUTO_OFFBOARD: '1' } });
  eq('檢查指令：異常多人→被擋，仍列出「若沒被擋會停用」的 7 人', [r.switchOn, r.blocked.length > 0, r.wouldRemove.length], [true, true, 7]);
  r = await checkOffboard({ dir, bridge: { call: async () => { throw new Error('boom'); } }, env: {} });
  eq('檢查指令：讀打卡名單失敗→回錯誤、不當成沒人離職', [r.ok, /讀打卡名單失敗/.test(r.error)], [false, true]);
  r = await checkOffboard({ dir, bridge: bridge({ rows: [], errors: [], sources: ['gf'] }), env: {} });
  eq('檢查指令：空名單→被擋', [r.ok, /空的/.test(r.blocked), r.wouldRemove.length], [true, true, 0]);
  eq('檢查指令：全程沒有改到資料庫（同仁資料逐筆相同、檔案大小不變）', [snap() === before, dbBytes() === bytes0], [true, true]);

  // 真伺服器（E2E 模式）：開關開著時 syncClock 會停用；關著不會
  for (const sw of [false, true]) {
    const d2 = tmp(); process.env.DZYB_NO_DOTENV = '1';
    const env = { E2E: '1', DATA_DIR: d2, HOME: d2, PORT: '0', PIN_PER_MIN: '100000', PIN_PER_HOUR: '1000000' }; if (sw) env.CLOCK_AUTO_OFFBOARD = '1';
    const app = idx.makeApp(idx.config(env)), srv = http.createServer(app.onRequest);
    await new Promise((ok2) => srv.listen(0, '127.0.0.1', ok2));
    const base = 'http://127.0.0.1:' + srv.address().port;
    const post = async (p, b) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(b) })).json();
    const api = (a, q) => post('/', Object.assign({ action: a }, q || {}));
    const staff = Array.from({ length: 12 }, (_, i) => ({ id: 'S-' + String(i + 1).padStart(3, '0'), name: '測' + String.fromCharCode(0x4e00 + i) + '甲', unit: 'mala', pin: '2580', src: 'gf:E' + (i + 1), lockUntil: i === 11 ? 4102444800000 : 0, fail: i === 11 ? 3 : 0 }));
    const clockRows = staff.map((s, i) => ({ src: 'gf', unit: 'mala', empId: 'E' + (i + 1), name: s.name, active: i !== 0 }))
      .concat([{ src: 'cf', unit: 'cf', empId: 'C1', name: '測外甲', active: true }, { src: 'js', unit: 'mzt', empId: 'J1', name: '測外乙', active: true, store: '金山' }]);   // 假橋接固定列 gf／cf／js 三個來源，空的來源會被當成「回空名單」而擋下
    await post('/__seed', { staff, posts: [], reads: [], adminPass: 'adm-' + sw, clock: clockRows });
    const at = (await api('adminLogin', { pass: 'adm-' + sw })).data.atoken;
    const sy = await api('syncClock', { atoken: at });
    eq('伺服器：CLOCK_AUTO_OFFBOARD=' + (sw ? '1' : '未設') + '，12 人在職、1 人在打卡離職 → ' + (sw ? '上限 min(5,2)=2，停用 S-001' : '照舊只列出'), sw ? [sy.data.removed, sy.data.left.length] : [undefined, 1], sw ? [['S-001'], 0] : [undefined, 1]);
    eq('伺服器：種子的 lockUntil 生效（S-012 等待中、名單標鎖、等待中連正確密碼也進不去）', [(await api('roster')).data.find((x) => x.id === 'S-012').locked, (await api('login', { staffId: 'S-012', pin: '2580' })).code], [true, 'WAIT']);
    await new Promise((ok2) => srv.close(ok2)); try { app.store.close(); } catch (e) {}
  }

  tmps.forEach((d) => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} });
  console.log(`bul-fix: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('測試本身出錯', e); process.exit(2); });
