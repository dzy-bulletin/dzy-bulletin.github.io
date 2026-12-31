/* 公告管理兩條性質測試（假 DOM 跑真的前端，後端換成這支裡的假後端；不開埠、不連外、不用伺服器）。
 *
 *   node e2e/admin_embed_prop.js [--seqs 3000] [--seeds 1,2,3] [--only copy|writes]
 *
 * copy  ：隨機排列「按複製／writeText 晚成功／晚失敗／登入逾時／登出／重新登入／另一分頁換人／換公告／關面板／
 *          換成別的畫面／回條晚到／補寫／按知道了／撥快時間／啟用碼複製」。工作階段或公告換掉之後的那次複製：
 *          不可顯示「已複製」、剪貼簿不可留著名單而沒有警告、不可走傳統複製、不可叫出手動複製畫面；
 *          沒換掉的那次照常顯示「已複製」（擋掉「一律當失效」的假修法）。
 * writes：每一種寫入的成功回應做突變（編號換成別則、空、型別錯、缺欄位…）：不可顯示成功、別則公告的標題與附件不可變。 */
'use strict';
const vm = require('vm');
const D = require('./admin_embed_dom.js');

const argv = process.argv.slice(2);
const arg = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const SEQS = Number(arg('--seqs', 3000)), SEEDS = String(arg('--seeds', '11,22,33')).split(',').map(Number), ONLY = arg('--only', '');
const TICKET = 'e2ea' + '0'.repeat(57) + '005', EXPIRED = '未簽名名單已過期，請回公告管理重新複製', CODE_GONE = '啟用碼訊息已清掉，請到同仁名單重新產生';

/* ---------- 假後端 ---------- */
let W = null;
function world() {
  const post = (id, title, files, extra) => Object.assign({ id, title, body: title + ' 內文', units: ['mzt'], publishOn: '2026-01-01', expiresOn: '', pinned: false,
    published: true, offOn: '', files, status: { state: 'on' }, readCount: 0, targetCount: 2 }, extra || {});
  return {
    posts: [post('P-1', '甲公告', []), post('P-2', '乙公告', [{ id: 'F-b', name: '乙附件.pdf', type: 'pdf', size: 10 }]),
      post('P-3', '丙公告', [{ id: 'F-c', name: '丙附件.pdf', type: 'pdf', size: 10 }]),
      post('P-4', '丁公告', [], { published: false, offOn: '2026-02-01', status: { state: 'off', offDate: '2026-02-01', month: '2026-02' } })],
    staff: [{ id: 'S-1', name: '同仁一', unit: 'mzt', store: '' }, { id: 'S-2', name: '同仁二', unit: 'mzt', store: '' }],
    tokens: 0, authNext: false, mutate: null, lostNext: false, adminDown: false, seq: 4, reqs: {}
  };
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const adminData = () => clone({ today: '2026-03-01', posts: W.posts, staff: W.staff });
function backend(req) {
  const ok = (data) => JSON.stringify({ ok: true, data }), no = (code) => JSON.stringify({ ok: false, code, message: '系統忙碌，請稍後再試' });
  const a = req.action;
  if (a === 'dzyAdminLogin' || a === 'adminLogin') return ok({ atoken: 'T' + (++W.tokens), data: adminData() });
  if (W.authNext) { W.authNext = false; return no('AUTH'); }
  if (a === 'adminData') return W.adminDown ? no('SERVER') : ok(adminData());
  if (a === 'receipts') return ok({ rows: [{ staffId: 'S-1', name: '同仁一', unit: 'mzt', read: false, active: true, inTarget: true }] });
  let data;
  const find = (id) => W.posts.find((p) => p.id === id);
  if (a === 'savePost') {
    const d = req.post, known = W.reqs[req.reqId];
    let p = find(d.id || known);
    if (!p) { p = { id: 'P-' + (++W.seq), published: true, offOn: '', status: { state: 'on' } }; W.posts.push(p); }
    Object.assign(p, { title: d.title.trim(), body: d.body, units: d.units, publishOn: d.publishOn, expiresOn: d.expiresOn || '', pinned: !!d.pinned, files: d.files });
    W.reqs[req.reqId] = p.id; data = { post: p };
    if (W.lostNext) { W.lostNext = false; return no('SERVER'); }
  } else if (a === 'setPinned') { const p = find(req.postId); p.pinned = req.on; data = { post: p }; }
  else if (a === 'setPublished') { const p = find(req.postId); p.published = req.on; p.status = req.on ? { state: 'on' } : { state: 'off', offDate: '2026-03-01', month: '2026-03' }; data = { post: p }; }
  else if (a === 'uploadFile') data = { id: 'F-n' + (++W.seq), name: req.name, type: 'pdf', size: 10 };
  else if (a === 'staffIssueCode' || a === 'staffResetPin') data = { code: '135790', exp: '2026-03-08T00:00:00.000Z', staff: clone(W.staff.find((s) => s.id === req.staffId)) };
  else return no('BAD_REQ');
  data = clone(data);
  if (W.mutate && W.mutate.action === a) { data = W.mutate.fn(data); W.mutate = null; }
  return data === undefined ? JSON.stringify({ ok: true }) : ok(data);
}
D.backend(backend);

/* ---------- 共用 ---------- */
const P = () => D.page();
const run = (code) => vm.runInContext(code, P().ctx);
const settle = () => D.idle();
const all = (sel) => P().sheet.querySelectorAll(sel).concat(P().body.querySelectorAll(sel));
const has = (sel) => P().sheet.querySelectorAll(sel).length > 0;
const click = (sel, nth) => D.handle({ op: 'click', sel, nth });
const isOpen = () => run('UI.sheetOpen()');
const warns = () => P().body.querySelectorAll('.copy-warn').length;
async function open(view) {
  W = world();
  await D.handle({ op: 'open', view, ticket: view === 'standalone' ? 'T0' : TICKET });
}
function rng(seed) {          // mulberry32
  let t = seed >>> 0;
  return () => { t = (t + 0x6D2B79F5) >>> 0; let x = Math.imul(t ^ (t >>> 15), t | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}

/* ---------- 性質一：剪貼簿 ---------- */
async function copySequences(seed, n) {
  const rand = rng(seed), pick = (a) => a[Math.floor(rand() * a.length)];
  const bad = {}, cover = { '失效後晚成功': 0, '失效後晚失敗': 0, '有效晚成功': 0, '啟用碼複製': 0, '啟用碼失效後晚成功': 0, '補寫': 0 };
  const rewrite = (t) => t === EXPIRED || t === CODE_GONE, secret = (t) => t[0] === '「' || t.indexOf('啟用碼：') >= 0;   // 改寫用的提示文字／不能留在剪貼簿的內容
  let steps = 0;
  for (let i = 0; i < n; i++) {
    const alone = rand() < 0.6, view = alone ? 'standalone' : 'posts', trace = [view];
    await open(view);
    const page = P();
    page.clipHang = true;
    let sess = 0, shown = 0, stale = false, out = false, aged = false, legacyLog = [], manualSess = 0, copies = 0;
    page.onLegacy = (t) => legacyLog.push(t);
    const violate = (what) => { if (!bad[what]) bad[what] = { n: 0, first: 'seed ' + seed + ' #' + i + ' ' + trace.join(' ') }; bad[what].n++; };
    const expanded = () => {
      if (!alone) { const r = page.sheet.querySelector('.bm-r.is-sel'); return r ? r.dataset.sel : null; }
      const b = page.sheet.querySelectorAll('[data-rx]').find((x) => x.textContent === '收起回條'); return b ? b.dataset.rx : null;
    };
    const tag = () => page.clipWaiting.forEach((w) => { if (w.sess === undefined) { w.sess = sess; w.shown = shown; w.post = expanded(); if (!rewrite(w.text)) w.n = ++copies; } });
    const invalid = (w) => w.sess !== sess || (w.text[0] === '「' && w.shown !== shown);
    // 一次只讓一筆寫入有結果，才分得出畫面上的反應是哪一筆造成的
    async function finish(idx, success, legacy) {
      const w = page.clipWaiting.splice(idx, 1)[0];
      if (!w) return;
      const roster = w.text[0] === '「', code = w.text.indexOf('啟用碼：') >= 0, stalew = invalid(w), manualBefore = has('textarea');
      page.events.toasts.length = 0; legacyLog = []; page.legacyOk = legacy;
      if (success) w.ok(); else w.no(new Error('擋'));
      await settle();
      const said = page.events.toasts.some((t) => t.indexOf('已複製') >= 0);
      if ((roster || code) && stalew) cover[success ? '失效後晚成功' : '失效後晚失敗']++;
      if ((roster || code) && !stalew && success) cover['有效晚成功']++;
      if (rewrite(w.text)) cover['補寫']++;
      if (code && stalew && success) cover['啟用碼失效後晚成功']++;
      if (stalew && said) violate('失效後顯示已複製');
      if (success && (roster || code)) stale = stalew;
      else if (success) stale = false;
      if (success && (roster || code) && stalew && !warns()) violate('失效後晚成功沒有警告');
      if (success && (roster || code) && !stalew && !aged && !said) violate('沒失效卻沒說已複製');
      if (!success && stalew && legacyLog.length) violate('失效後走傳統複製');
      if (!success && stalew && !manualBefore && has('textarea')) violate('失效後叫出手動複製畫面');
      if (!success && !stalew && legacy && legacyLog.length) stale = false;
      if (!manualBefore && has('textarea')) manualSess = sess;
      // 失效的那次回來時人正在同一則：會重抓回條（沿用既有行為；被後來的複製取代的失敗除外），同一則上還沒回來的複製因此一併失效
      if (roster && stalew && w.sess === sess && w.post === expanded() && (success || w.n === copies)) shown++;
      tag();
    }
    const len = 6 + Math.floor(rand() * 22);
    for (let s = 0; s < len; s++) {
      steps++;
      const can = [];
      const add = (name, weight, fn) => { for (let k = 0; k < weight; k++) can.push([name, fn]); };
      const vis = isOpen();
      const before = expanded();
      const moved = (now) => { if (now !== before) shown++; };
      if (vis && has(alone ? '[data-rx]' : '[data-sel]')) add('換公告', 3, async () => {
        const sel = alone ? '[data-rx]' : '[data-sel]', k = Math.floor(rand() * page.sheet.querySelectorAll(sel).length);
        const id = page.sheet.querySelectorAll(sel)[k].dataset[alone ? 'rx' : 'sel'];
        await click(sel, k); if (alone || id !== before) shown++;
      });
      if (vis && before && has(alone ? '[data-rx]' : '[data-xp]')) add('關面板', 2, async () => {
        if (!alone) await click('[data-xp]'); else await click('[data-rx="' + before + '"]');
        moved(expanded());
      });
      if (vis && has('[data-cp]')) add('複製', 8, async () => { await click('[data-cp]'); });
      if (page.clipWaiting.length) {
        add('晚成功', 5, async () => { await finish(Math.floor(rand() * page.clipWaiting.length), true, rand() < 0.5); });
        add('晚失敗', 5, async () => { await finish(Math.floor(rand() * page.clipWaiting.length), false, rand() < 0.6); });
      }
      add('登入逾時', 2, async () => { W.authNext = true; sess++; out = true; run("API.admin('setPinned', { postId: 'P-1', on: true })"); await settle(); });
      add('另一分頁換人', 1, async () => { sess++; run("UI.store.set('atoken', 'other" + s + "')"); });
      add('回條扣住', 1, async () => { await D.handle({ op: 'hold', action: 'receipts', reply: true }); });
      if (page.held.length) add('回條晚到', 3, async () => { await D.handle({ op: 'release' }); });
      if (alone) {
        if (vis && has('#lock')) add('登出', 2, async () => { await click('#lock'); sess++; out = true; });
        if (vis && has('[data-close]')) add('關閉面板', 2, async () => { await click('[data-close]'); sess++; });
        // 晚到的回條可能把管理面板畫回同仁畫面上（主線原有），所以這裡不算「失效畫面」
        add('換成同仁畫面', 2, async () => { sess++; run("UI.sheet('<div class=\"bar foreign\"><b>公告內容</b></div>')"); });
        // 「⚙ 設定」鈕在面板後面：只有面板關著、或畫面是同仁端的時候按得到
        // 重新開啟本身不算失效（關掉或被換掉的當下就算過了）；沒有憑證時換成通行碼畫面才算
        if (!vis || has('.foreign')) add('重新開啟', 3, async () => { const tokened = run("!!UI.store.get('atoken')"); if (!tokened) sess++; run('Admin.open()'); await settle(); if (tokened) out = false; });
        if (vis && has('#pc')) add('重新登入', 4, async () => { await D.handle({ op: 'fill', sel: '#pc', value: '1234' }); await click('#pcGo'); sess++; out = false; });
        if (vis && has('[data-at="staff"]')) add('切同仁名單', 2, async () => { await click('[data-at="staff"]'); shown++; });
        if (vis && has('[data-at="posts"]')) add('切回公告', 1, async () => { await click('[data-at="posts"]'); shown++; });
        if (vis && has('[data-ic]')) add('產生啟用碼', 3, async () => { await click('[data-ic]'); if (has('#cdCopy')) sess++; });   // 啟用碼畫面蓋掉清單＝換了一段
        if (vis && has('#cdBack')) add('啟用碼按完成', 3, async () => { await click('#cdBack'); });
        if (vis && has('#cdCopy')) add('複製啟用碼', 6, async () => { cover['啟用碼複製']++; await click('#cdCopy'); });
      }
      add('叫醒補寫', 1, async () => { await D.handle({ op: pick(['winFocus', 'visible']) }); });
      if (warns()) add('按知道了', 1, async () => { await click('.copy-warn button'); stale = false; });
      if (vis && has('textarea')) add('手動複製', 2, async () => {
        await D.handle({ op: 'copyEvent' });
        if (manualSess !== sess && secret(page.clip) && !warns()) violate('失效後的手動複製畫面仍交出名單或啟用碼');
        if (manualSess === sess) stale = false;
      });
      add('撥快', 1, async () => { const ms = pick([2000, 11000, 2000, 11000, 301000]); if (ms > 300000) aged = true; await D.handle({ op: 'advance', ms }); });
      const [name, fn] = pick(can);
      trace.push(name);
      await fn();
      await settle();
      tag();
      if (stale && !warns()) violate('剪貼簿留著失效名單卻沒有警告');
      if (out && isOpen() && has('[data-cp]')) violate('失效畫面上又出現可複製的名單');
    }
    page.hold = null;
    await D.handle({ op: 'release' });
    for (let k = 0; page.clipWaiting.length && k < 40; k++) await finish(0, rand() < 0.7, rand() < 0.6);
    if (stale && !warns()) violate('剪貼簿留著失效名單卻沒有警告');
    if (page.errors.length) violate('前端例外 ' + page.errors[0]);
  }
  return { bad, cover, steps };
}

/* ---------- 性質二：寫入回應突變 ---------- */
const OTHER = () => clone(W.posts.find((p) => p.id === 'P-3'));
const withPost = (change) => (d) => { const p = d.post; change(p); return d; };
const drop = (k) => withPost((p) => { delete p[k]; });
const set = (k, v) => withPost((p) => { p[k] = typeof v === 'function' ? v(p) : v; });
// bad＝一定要當結果不明；fine＝回應仍認得出是這一則（或只缺選填欄位），可以算成功，但別則不能被動到
const POST_MUTATIONS = [
  ['編號＝乙', 'bad', set('id', 'P-2')], ['編號＝丙', 'bad', set('id', 'P-3')], ['編號空字串', 'bad', set('id', '')], ['編號是數字', 'bad', set('id', 7)],
  ['編號是 null', 'bad', set('id', null)], ['編號是物件', 'bad', set('id', {})], ['編號是陣列', 'bad', set('id', ['P-1'])], ['缺編號', 'bad', drop('id')],
  ['整則換成丙', 'bad', (d) => ({ post: OTHER() })], ['post 是 null', 'bad', () => ({ post: null })], ['post 是陣列', 'bad', (d) => ({ post: [d.post] })],
  ['data 是空物件', 'bad', () => ({})], ['data 是 null', 'bad', () => null], ['沒有 data', 'bad', () => undefined],
  ['缺 title', 'bad', drop('title')], ['缺 body', 'bad', drop('body')], ['缺 units', 'bad', drop('units')], ['缺 files', 'bad', drop('files')],
  ['缺 publishOn', 'bad', drop('publishOn')], ['缺 status', 'bad', drop('status')], ['title 是數字', 'bad', set('title', 5)], ['files 是 null', 'bad', set('files', null)],
  ['status 不認得', 'bad', set('status', { state: 'x' })],
  ['缺 pinned', 'fine', drop('pinned')], ['缺 published', 'fine', drop('published')], ['缺 expiresOn', 'fine', drop('expiresOn')],
  ['編號對、附件換成乙的', 'fine', set('files', () => clone(W.posts[1].files))], ['編號對、附件清空', 'fine', set('files', [])],
  ['編號對、標題換成丙的', 'fine', set('title', '丙公告')]
];
const SUCCESS = /已儲存|已上架|已排定|已置頂|已取消置頂|已下架|已重新上架/;
const titleNow = 'P1改過';

async function editForm(id) {        // 打開編輯表單讀出標題與附件；開不了回 null。讀完按取消
  if (has('#fCancel')) await click('#fCancel');
  if (has('[data-xp]')) await click('[data-xp]');
  if (!has('[data-sel="' + id + '"]')) return null;
  await click('[data-sel="' + id + '"]');
  if (!has('[data-ed="' + id + '"]')) return null;
  await click('[data-ed="' + id + '"]');
  if (all('.ask-box').length) { await click('[data-ask="no"]'); return null; }
  if (!has('#fTitle')) return null;
  const got = { title: P().sheet.querySelector('#fTitle').value, files: P().sheet.querySelectorAll('.file .fn').map((e) => e.textContent) };
  await click('#fCancel');
  return got;
}

// 別則：標題、附件要跟原本一樣。mine＝這次操作的那一則（可以是原本或送出的內容）
async function untouched(before, mine, sent, violate) {
  W.adminDown = true;
  if (has('[data-at="posts"]')) await click('[data-at="posts"]');
  for (const p of before) {
    if (p.status.state !== 'on') continue;
    const f = await editForm(p.id);
    if (!f) { if (p.id !== mine) violate('別則打不開編輯 ' + p.id); continue; }
    const want = [{ title: p.title, files: p.files.map((x) => x.name) }].concat(p.id === mine ? sent : []);
    if (!want.some((w) => JSON.stringify(w) === JSON.stringify(f))) violate((p.id === mine ? '這一則' : '別則 ' + p.id) + '的內容被回應改掉 ' + JSON.stringify(f));
  }
}

async function writeCases() {
  const bad = {}, counts = {};
  const one = async (kind, label, fn) => {
    counts[kind] = (counts[kind] || 0) + 1;
    const violate = (what) => { const k = kind + '｜' + what; if (!bad[k]) bad[k] = { n: 0, first: label }; bad[k].n++; };
    try { await fn(violate); } catch (e) { violate('流程中斷 ' + String(e.message).split('\n')[0]); }
    if (D.page().errors.length) violate('前端例外 ' + D.page().errors[0]);
  };
  const toasts = () => P().events.toasts.splice(0);
  const pending = () => P().session.m.has('dzyb_lost');
  const mutate = (action, fn) => { W.mutate = { action, fn }; };
  const startEdit = async (id) => { await click('[data-sel="' + id + '"]'); await click('[data-ed="' + id + '"]'); };
  const fill = (title) => D.handle({ op: 'fill', sel: '#fTitle', value: title });

  for (const [label, kind, fn] of POST_MUTATIONS) {
    // 這一則清單上可以是什麼：原本的、送出的；認得身分（fine）時清單採用後端回應，所以回應的內容也算
    let reply = null;
    const seen = (d) => { const orig = clone(d), r = fn(d); reply = r && r.post ? clone(Object.assign({}, orig.post, r.post)) : null; return r; };
    const mineMay = () => [{ title: titleNow, files: [] }].concat(kind === 'fine' && reply ? [{ title: reply.title, files: reply.files.map((x) => x.name) }] : []);
    await one('編輯儲存', label, async (violate) => {
      await open('posts'); const before = clone(W.posts);
      await startEdit('P-1'); await fill(titleNow); toasts();
      mutate('savePost', seen); W.adminDown = true; await click('#fSave');
      const said = toasts().filter((t) => SUCCESS.test(t));
      if (kind === 'bad' && said.length) violate('顯示成功');
      if (kind === 'bad' && !pending()) violate('待確認紀錄被清掉');
      await untouched(before, 'P-1', mineMay(), violate);
    });
    await one('確認上一次儲存（重送）', label, async (violate) => {
      await open('posts'); const before = clone(W.posts);
      await startEdit('P-1'); await fill(titleNow); W.lostNext = true; W.adminDown = true; await click('#fSave');
      await click('#fCancel'); toasts();
      mutate('savePost', seen); await click('[data-sel="P-1"]'); await click('[data-ed="P-1"]'); await click('[data-ask="yes"]');
      if (kind === 'bad' && toasts().some((t) => SUCCESS.test(t) || t.indexOf('確認存好') >= 0)) violate('顯示成功');
      if (kind === 'bad' && !pending()) violate('待確認紀錄被清掉');
      await untouched(before, 'P-1', mineMay(), violate);
    });
    await one('新增', label, async (violate) => {
      await open('standalone'); const before = clone(W.posts);
      await click('[data-at="new"]'); await fill('全新一則'); await click('#uAll'); toasts();
      mutate('savePost', fn); W.adminDown = true; await click('#fSave');
      const said = toasts().filter((t) => SUCCESS.test(t));
      // 回應是「新的那個編號」但缺必要欄位或型別錯：一樣要當不明；只缺選填欄位或內容不同算成功
      if (kind === 'bad' && said.length) violate('顯示成功');
      if (kind === 'bad' && !pending()) violate('待確認紀錄被清掉');
      if (has('[data-at="posts"]')) await click('[data-at="posts"]');
      for (const p of before.filter((x) => x.status.state === 'on')) {
        await click('[data-ed="' + p.id + '"]');
        const f = has('#fTitle') ? { title: P().sheet.querySelector('#fTitle').value, files: P().sheet.querySelectorAll('.file .fn').map((e) => e.textContent) } : null;
        if (!f || f.title !== p.title || JSON.stringify(f.files) !== JSON.stringify(p.files.map((x) => x.name))) violate('別則 ' + p.id + ' 被改掉');
        if (f) await click('#fCancel');
      }
    });
    await one('新公告的重送確認', label, async (violate) => {
      await open('standalone'); const before = clone(W.posts);
      await click('[data-at="new"]'); await fill('全新一則'); await click('#uAll'); W.lostNext = true; W.adminDown = true; await click('#fSave');
      await click('[data-at="posts"]'); await click('[data-at="new"]'); await fill('另一張表單'); await click('#uAll'); toasts();
      mutate('savePost', fn); await click('#fSave'); await click('[data-ask="yes"]');
      const err = P().sheet.querySelector('#fErr');
      if (kind === 'bad' && err && err.textContent.indexOf('已確認建立') >= 0) violate('顯示成功');
      if (kind === 'bad' && !pending()) violate('待確認紀錄被清掉');
      if (W.posts.length !== before.length + 1) violate('多建或少建 ' + W.posts.length);
    });
  }

  const ACTS = [['置頂', 'setPinned', 'P-1', 'on', '[data-pin="P-1"]'], ['下架', 'setPublished', 'P-1', 'on', '[data-off="P-1"]'], ['重新上架', 'setPublished', 'P-4', 'off', '[data-re="P-4"]']];
  for (const [name, action, id, filter, sel] of ACTS) {
    for (const [label, kind, fn] of POST_MUTATIONS) {
      // 置頂／上下架回應的內容本來就不寫回清單：fine 的那幾種照樣算成功
      await one(name, label, async (violate) => {
        await open('posts'); const before = clone(W.posts);
        await click('[data-af="' + filter + '"]'); await click('[data-sel="' + id + '"]'); toasts();
        mutate(action, fn); W.adminDown = true; await click(sel);
        const said = toasts().filter((t) => SUCCESS.test(t));
        if (kind === 'bad' && said.length) violate('顯示成功');
        if (has('[data-af="on"]')) await click('[data-af="on"]');
        await untouched(before, id, [], violate);
      });
    }
  }

  const UPLOADS = [['編號是別則的附件', (d) => Object.assign(d, { id: 'F-b' })], ['編號是草稿已有的', (d) => Object.assign(d, { id: 'F-c' })], ['編號空字串', (d) => Object.assign(d, { id: '' })],
    ['編號是數字', (d) => Object.assign(d, { id: 3 })], ['缺編號', (d) => { delete d.id; return d; }], ['檔名不同', (d) => Object.assign(d, { name: '別的.pdf' })],
    ['缺檔名', (d) => { delete d.name; return d; }], ['data 是 null', () => null], ['沒有 data', () => undefined], ['data 是空物件', () => ({})]];
  const tmp = require('path').join(__dirname, 'admin_embed_prop.js');       // 上傳用的檔案內容不重要，拿自己
  for (const [label, fn] of UPLOADS) {
    await one('上傳附件', label, async (violate) => {
      await open('posts');
      await startEdit('P-3');                     // 丙的草稿裡已經有 F-c
      const page = P();
      mutate('uploadFile', fn);
      const input = page.sheet.querySelector('#fFile');
      const fs = require('fs'), os = require('os'), path = require('path');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-prop-')), file = path.join(dir, '新附件.pdf');
      fs.writeFileSync(file, fs.readFileSync(tmp).subarray(0, 64));
      try {
        input.onchange({ target: { files: [{ name: '新附件.pdf', size: 64, path: file }] } });
        await settle();
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
      const names = page.sheet.querySelectorAll('.file .fn').map((e) => e.textContent);
      if (JSON.stringify(names) !== JSON.stringify(['丙附件.pdf'])) violate('收了認不得的上傳回應 ' + JSON.stringify(names));
    });
  }

  const CODES = [['同仁是別人', (d) => { d.staff.id = 'S-2'; return d; }], ['缺 staff', (d) => { delete d.staff; return d; }], ['staff 編號空', (d) => { d.staff.id = ''; return d; }],
    ['缺 code', (d) => { delete d.code; return d; }], ['code 是數字', (d) => Object.assign(d, { code: 1 })], ['缺 exp', (d) => { delete d.exp; return d; }],
    ['data 是 null', () => null], ['沒有 data', () => undefined], ['data 是空物件', () => ({})]];
  for (const [label, fn] of CODES) {
    await one('產生啟用碼', label, async (violate) => {
      await open('standalone'); await click('[data-at="staff"]');
      mutate('staffIssueCode', fn); await click('[data-ic="S-1"]');
      if (has('#codeVal')) violate('認不得的回應仍顯示啟用碼');
    });
  }
  return { bad, counts };
}

(async () => {
  let failed = 0;
  const report = (bad) => Object.keys(bad).sort().forEach((k) => { failed += bad[k].n; console.log('  FAIL ' + k + ' × ' + bad[k].n + '｜例 ' + bad[k].first.slice(0, 300)); });
  if (ONLY !== 'writes') {
    for (const seed of SEEDS) {
      const t0 = Date.now(), r = await copySequences(seed, SEQS);
      const v = Object.values(r.bad).reduce((s, x) => s + x.n, 0);
      console.log('剪貼簿性質｜種子 ' + seed + '｜' + SEQS + ' 序列、' + r.steps + ' 步｜涵蓋 ' + JSON.stringify(r.cover) + '｜違反 ' + v + '｜' + Math.round((Date.now() - t0) / 1000) + ' 秒');
      report(r.bad);
    }
  }
  if (ONLY !== 'copy') {
    const r = await writeCases(), total = Object.values(r.counts).reduce((s, x) => s + x, 0);
    console.log('寫入回應突變｜' + total + ' 組｜' + JSON.stringify(r.counts) + '｜違反 ' + Object.values(r.bad).reduce((s, x) => s + x.n, 0));
    report(r.bad);
  }
  console.log(failed ? '有違反：' + failed : '全部通過');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
