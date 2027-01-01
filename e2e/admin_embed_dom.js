/* 公告管理新版的「非瀏覽器」驅動：用最小的假 DOM 在 Node 裡跑真的前端（js/config、logic、ui、api、admin），
 * 打本機 E2E 伺服器（server/index.js E2E=1）。由 e2e/admin_embed.py 以一行一個 JSON 指令操作。
 * 只驗內容與行為，不管 CSS／版面（版面要瀏覽器那一支）。用法：node e2e/admin_embed_dom.js <API 網址> */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const readline = require('readline');

const ROOT = path.join(__dirname, '..');
// 也可以被 require（e2e/admin_embed_prop.js：同一個行程裡跑，後端換成假的，不開任何埠）
const MAIN = require.main === module;
const API = MAIN ? process.argv[2] : 'http://127.0.0.1:1';
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(API || '')) { console.error('要給本機 E2E 伺服器網址 http://127.0.0.1:埠'); process.exit(2); }
let BACKEND = null;      // 有給就不走網路：(請求物件) => 回應的文字

const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link']);
const unesc = (s) => String(s).replace(/&(amp|lt|gt|quot|#39);/g, (m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[k]));

class El {
  constructor(tag, attrs) {
    this.tagName = tag.toUpperCase(); this.attrs = attrs || {}; this.childNodes = []; this.parentNode = null; this.listeners = {};
    this.value = this.attrs.value !== undefined ? this.attrs.value : '';
    this.checked = this.attrs.checked !== undefined; this.disabled = this.attrs.disabled !== undefined; this.hidden = this.attrs.hidden !== undefined;
    this.scrollTop = 0; this.style = {}; this.files = [];
  }
  get id() { return this.attrs.id || ''; }
  get className() { return this.attrs.class || ''; }
  set className(v) { this.attrs.class = String(v); }
  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c) => list().includes(c),
      add: (c) => { if (!list().includes(c)) this.attrs.class = list().concat(c).join(' '); },
      remove: (c) => { this.attrs.class = list().filter((x) => x !== c).join(' '); }
    };
  }
  get dataset() { const o = {}; Object.keys(this.attrs).forEach((k) => { if (k.startsWith('data-')) o[k.slice(5)] = this.attrs[k]; }); return o; }
  getAttribute(n) { return this.attrs[n] === undefined ? null : this.attrs[n]; }
  hasAttribute(n) { return this.attrs[n] !== undefined; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  get textContent() { return this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
  set textContent(v) { this.childNodes = [String(v)]; if (this.onText) this.onText(String(v)); }
  get firstChild() { return this.childNodes[0] || null; }
  set innerHTML(h) { this.childNodes = parse(String(h), this); }
  get innerHTML() { return ''; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
  appendChild(c) { c.parentNode = this; this.childNodes.push(c); return c; }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this); }
  focus() {}
  select() {}
  elements() { const out = []; const walk = (e) => e.childNodes.forEach((c) => { if (typeof c !== 'string') { out.push(c); walk(c); } }); walk(this); return out; }
  querySelectorAll(sel) {
    const parts = sel.trim().split(/\s+/).map(compile);
    return this.elements().filter((e) => {
      if (!parts[parts.length - 1](e)) return false;
      let i = parts.length - 2;
      for (let p = e.parentNode; p && p !== this && i >= 0; p = p.parentNode) if (parts[i](p)) i--;
      return i < 0;
    });
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function compile(part) {
  const tag = /^[a-zA-Z0-9]+/.exec(part);
  const rest = part.slice(tag ? tag[0].length : 0);
  const bits = rest.match(/#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g) || [];
  if (bits.join('') !== rest) throw new Error('假 DOM 不支援的選擇器：' + part);
  return (e) => (!tag || e.tagName === tag[0].toUpperCase()) && bits.every((b) => {
    if (b[0] === '#') return e.id === b.slice(1);
    if (b[0] === '.') return e.classList.contains(b.slice(1));
    const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(b);
    return e.attrs[m[1]] !== undefined && (m[2] === undefined || e.attrs[m[1]] === m[2]);
  });
}

function parse(html, root) {
  const top = new El('template', {});
  let cur = top;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+|<)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) {
      const t = m[1].toUpperCase();
      let p = cur; while (p !== top && p.tagName !== t) p = p.parentNode;
      if (p !== top) cur = p.parentNode;
    } else if (m[2]) {
      const attrs = {};
      (m[3].match(/[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g) || []).forEach((a) => {
        const kv = /^([^\s=]+)(?:\s*=\s*(.*))?$/.exec(a);
        attrs[kv[1]] = kv[2] === undefined ? '' : unesc(kv[2].replace(/^["']|["']$/g, ''));
      });
      const el = new El(m[2], attrs);
      cur.appendChild(el);
      if (!VOID.has(m[2].toLowerCase())) cur = el;
    } else if (m[4]) cur.childNodes.push(unesc(m[4]));
  }
  top.childNodes.forEach((c) => { if (typeof c !== 'string') c.parentNode = root; });
  return top.childNodes;
}

/* ---------- 一個「分頁」＝一個 vm context ---------- */
let S = null;       // 目前分頁
let inflight = 0;

// 分頁的 sessionStorage：整頁重載（op reload）沿用同一個；broken＝每個操作都丟例外
function sessionStore() {
  const m = new Map();
  const s = { broken: false, m };
  // broken＝true 全部丟例外；'set'／'remove' 只有那一種操作丟
  const guard = (op) => { if (s.broken === true || s.broken === op) throw new Error('儲存區不能用'); };
  s.api = {
    getItem: (k) => { guard('get'); return m.has(k) ? m.get(k) : null; },
    setItem: (k, v) => { guard('set'); m.set(k, String(v)); },
    removeItem: (k) => { guard('remove'); m.delete(k); },
    clear: () => { guard('clear'); m.clear(); }
  };
  return s;
}

// carry＝重載時帶到新分頁的東西：分頁儲存區、時鐘偏移、還卡在後端路上的請求（舊分頁等回應的那些 promise 就此作廢）
function newPage(view, ticket, carry, poison) {
  const events = { toasts: [], confirms: [] };
  const page = { events, confirm: true, clip: '', clipFail: false, clipHang: false, clipWaiting: [], legacyOk: false, lastTa: null, mono: 0, hold: null, held: [], late: [], fail: null, requests: [] };
  page.session = carry ? carry.session : sessionStore();
  page.errors = [];                 // 前端 console.error 與沒接住的例外（op errors 取走）
  page.timers = []; page.timerSeq = 0;
  if (carry) { page.late = carry.late; page.mono = carry.mono; page.clip = carry.clip; }   // 剪貼簿是手機的，重載不會清
  const fixed = {};
  ['sheet', 'mask', 'viewer', 'vbody', 'vname', 'vclose', 'toast', 'app', 'meBar', 'foot'].forEach((id) => { fixed[id] = new El('div', { id }); });
  fixed.toast.onText = (t) => events.toasts.push(t);
  const body = new El('body', {});
  const listen = (table) => ({
    addEventListener: (t, f) => { (table[t] = table[t] || []).push(f); },
    removeEventListener: (t, f) => { table[t] = (table[t] || []).filter((x) => x !== f); }
  });
  page.docListeners = {}; page.winListeners = {};
  const document = {
    body, documentElement: new El('html', {}), visibilityState: 'visible', ...listen(page.docListeners),
    getElementById: (id) => fixed[id] || fixed.sheet.querySelector('#' + id),
    createElement: (t) => { const e = new El(t, {}); if (t === 'textarea') page.lastTa = e; return e; },
    execCommand: () => { if (page.onLegacy) page.onLegacy(page.lastTa.value); if (!page.legacyOk) return false; page.clip = page.lastTa.value; return true; }
  };
  const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() }; };

  function doFetch(url, opts) {
    inflight++;
    const got = BACKEND ? Promise.resolve().then(() => BACKEND(JSON.parse(opts.body))) : fetch(url, opts).then((r) => r.text());
    return got.then((t) => ({ text: () => Promise.resolve(t) })).finally(() => { inflight--; });
  }
  const fakeFetch = (url, opts) => {
    if (!String(url).startsWith(API)) return Promise.reject(new Error('測試只准打本機伺服器：' + url));
    const action = JSON.parse(opts.body).action;
    page.requests.push(action);
    const failed = (code) => ({ text: () => Promise.resolve(JSON.stringify({ ok: false, code: code || 'SERVER', message: '系統忙碌，請稍後再試' })) });
    if (page.fail === action) return Promise.resolve(failed(page.failCode));
    // poison：下一個這種請求回一份指定的 data（用來讓畫面在重畫時出錯）
    if (page.poison && page.poison.action === action) {
      const data = page.poison.data, raw = page.poison.raw; page.poison = null;
      return Promise.resolve({ text: () => Promise.resolve(raw !== undefined && raw !== null ? raw : JSON.stringify({ ok: true, data })) });
    }
    if (page.hold === action) {
      // holdFail：扣著，放行時回失敗（用來重現「人已經離開表單，失敗才回來」）
      if (page.holdFail) { const code = page.holdCode; return new Promise((ok) => page.held.push(() => ok(failed(code)))); }
      // holdLate：放行時前端先拿到逾時，這個請求「卡在後端」，之後 op land 才真的送到（第一次晚寫入）
      if (page.holdLate) {
        page.late.push(() => doFetch(url, opts).then((r) => r.text()));
        return new Promise((ok, no) => page.held.push(() => no(Object.assign(new Error('逾時'), { name: 'AbortError' }))));
      }
      // holdLost：請求照送、伺服器寫完，放行時前端拿到的是逾時（回應弄丟）
      if (page.holdLost) { const sent = doFetch(url, opts); return new Promise((ok, no) => page.held.push(() => sent.then(() => no(Object.assign(new Error('逾時'), { name: 'AbortError' })), no))); }
      // holdReply：請求照送（伺服器用「現在」的資料回），只是回應扣著不交給畫面，用來重現「舊回應晚到」
      if (page.holdReply) { const sent = doFetch(url, opts); return new Promise((ok, no) => page.held.push(() => sent.then(ok, no))); }
      return new Promise((ok, no) => page.held.push(() => doFetch(url, opts).then(ok, no)));
    }
    return doFetch(url, opts);
  };

  class FileReader {
    readAsDataURL(f) {
      inflight++;
      setImmediate(() => { this.result = 'data:application/octet-stream;base64,' + fs.readFileSync(f.path).toString('base64'); inflight--; this.onload(); });
    }
  }

  const ctx = {
    console: { log: console.error, warn: console.error, error: (e) => { page.errors.push(String((e && e.message) || e).slice(0, 200)); } },
    // 5 秒以上的計時器走假時間（op advance 到了才觸發），短的照真的走
    setTimeout: (fn, ms) => { if (!(ms >= 5000)) return setTimeout(fn, ms); const id = -(++page.timerSeq); page.timers.push({ id, due: page.mono + ms, fn }); return id; },
    clearTimeout: (id) => { if (typeof id === 'number' && id < 0) page.timers = page.timers.filter((t) => t.id !== id); else clearTimeout(id); },
setInterval, clearInterval, setImmediate, URL, URLSearchParams, AbortController, FileReader,
    fetch: fakeFetch, document, localStorage: storage(), sessionStorage: page.session.api, isSecureContext: true,
    performance: { now: () => Number(process.hrtime.bigint() / 1000000n) + page.mono },
    navigator: { clipboard: { writeText: (t) => { if (page.clipHang) return new Promise((ok, no) => page.clipWaiting.push({ no, text: t, ok: () => { page.clip = t; ok(); } })); if (page.clipFail) return Promise.reject(new Error('擋')); page.clip = t; return Promise.resolve(); } } },
    location: { hostname: 'localhost', search: '?mode=cloud&api=' + API + '/' + (view === 'standalone' ? '' : '&embed=dzy&view=' + view), pathname: '/index.html', origin: 'http://localhost', reload() {} },
    confirm: (msg) => { events.confirms.push(msg); return page.confirm; },
    Staff: {
      askTicket: (cb) => { inflight++; setImmediate(() => { inflight--; cb(ticket); }); },
      embedDzy: () => true, logout() {}, onSheetClosed() {}, loadBoard() {}
    }
  };
  ctx.window = ctx;
  ctx.parent = view === 'standalone' ? ctx : {};    // 嵌入版＝有上層框；獨立網址＝自己就是最上層
  Object.assign(ctx, listen(page.winListeners));
  ctx.name =carry ? carry.name : '';       // window.name：同一個框重載會留著，框重建（newFrame）就沒了
  vm.createContext(ctx);
  // 撥快時間（op advance）：只影響這個分頁裡的 Date.now
  vm.runInContext('(function () { var n = Date.now; window.__skew = 0; Date.now = function () { return n() + window.__skew; }; })()', ctx);
  if (carry) ctx.__skew = carry.skew;
  ['js/config.js', 'js/logic.js', 'js/ui.js', 'js/api.js', 'js/admin.js'].forEach((f) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), ctx, { filename: path.join(ROOT, f) });
  });
  page.ctx = ctx; page.sheet = fixed.sheet; page.body = body;
  if (poison) page.poison = poison;
  S = page;
  // standalone＝獨立網址的舊版面：ticket 放的是通行碼登入拿到的管理憑證
  if (view === 'standalone') vm.runInContext('UI.store.set("atoken", ' + JSON.stringify(ticket) + '); Admin.open()', ctx);
  else if (view !== 'board')vm.runInContext('Admin.openEmbedded(' + JSON.stringify(view) + ')', ctx);
}

const tick = () => new Promise((ok) => setImmediate(ok));
async function idle() {
  const end = Date.now() + 15000;
  let quiet = 0;
  while (quiet < 3) {
    await tick();
    if (inflight) { quiet = 0; await new Promise((ok) => setTimeout(ok, 1)); } else quiet++;
    if (Date.now() > end) throw new Error('等不到請求結束');
  }
}

function fire(el, type) {
  const ev = { target: el, key: '', preventDefault() {} };
  if (typeof el['on' + type] === 'function') el['on' + type].call(el, ev);
  for (let p = el; p; p = p.parentNode) (p.listeners[type] || []).forEach((f) => f.call(p, ev));
  emit(S.docListeners, type, ev);
}
function emit(table, type, ev) { (table[type] || []).slice().forEach((f) => f(ev || { type })); }

function find(sel, nth) {
  const e = S.sheet.querySelectorAll(sel)[nth || 0] || S.body.querySelectorAll(sel)[nth || 0];   // body＝掛在面板外的確認框
  if (!e) throw new Error('畫面上找不到 ' + sel);
  return e;
}

async function handle(c) {
  if (c.op === 'open') newPage(c.view, c.ticket, null, c.poison);
  else if (c.op === 'errors') { await idle(); return S.errors.splice(0); }
  else if (c.op === 'winFocus') emit(S.winListeners, 'focus');
  else if (c.op === 'visible') { S.ctx.document.visibilityState = 'visible'; emit(S.docListeners, 'visibilitychange'); }
  else if (c.op === 'hidden') { S.ctx.document.visibilityState = 'hidden'; emit(S.docListeners, 'visibilitychange'); }
  else if (c.op === 'sabotage') {       // 讓畫面用到的日期格式函式遇到這個值就丟例外（模擬驗型別沒擋到的壞資料）
    // only＝呼叫堆疊裡有這個函式名才丟（模擬「只有某個畫面狀態才丟」）
    vm.runInContext('(function () { var f = DZYB.fmtMD; DZYB.fmtMD = function (d) { if (d === ' + JSON.stringify(c.mark) + ' && new Error().stack.indexOf(' + JSON.stringify(c.only || '') + ') >= 0) throw new TypeError("sabotage"); return f(d); }; })()', S.ctx);
  } else if (c.op === 'copyEvent') {    // 使用者在手動複製畫面長按複製
    const ta = find('textarea'); let data = null, stopped = false;
    if (c.collapsed) ta.selectionStart = ta.selectionEnd = 0;   // 沒選到字：瀏覽器不會寫剪貼簿
    else { delete ta.selectionStart; delete ta.selectionEnd; }
    if (typeof ta.oncopy === 'function') ta.oncopy({ preventDefault() { stopped = true; }, clipboardData: { setData: (t, v) => { data = v; } } });
    if (stopped) { if (data !== null) S.clip = data; } else if (!c.collapsed) S.clip = ta.value;
  }
  else if (c.op === 'reload') { if (!c.kill) emit(S.winListeners, 'pagehide'); newPage(c.view, c.ticket, { session: S.session, late: S.late, mono: S.mono, skew: S.ctx.__skew, name: c.newFrame ? '' : S.ctx.name, clip: S.clip }); }
  else if (c.op === 'clipStore') { await idle(); return Array.from(S.session.m.entries()).filter((e) => e[0].indexOf('dzyb_clip') === 0); }
  else if (c.op === 'clipStoreSet') S.session.m.set(c.key, c.value);
  else if (c.op === 'token') vm.runInContext('UI.store.set("atoken", ' + JSON.stringify(c.value) + ')', S.ctx);
  else if (c.op === 'storageBreak') S.session.broken = c.on;
  else if (c.op === 'storageSet') S.session.m.set('dzyb_lost', c.text);
  else if (c.op === 'stored') { await idle(); return S.session.m.has('dzyb_lost') ? S.session.m.get('dzyb_lost') : null; }
  else if (c.op === 'click') {
    const e = find(c.sel, c.nth);
    if (!e.disabled) {
      if (e.tagName === 'INPUT' && e.attrs.type === 'checkbox') { e.checked = !e.checked; fire(e, 'change'); }
      else if (e.tagName === 'SUMMARY') { const d = e.parentNode; if (d.attrs.open === undefined) d.attrs.open = ''; else delete d.attrs.open; }
      else fire(e, 'click');
    }
  } else if (c.op === 'force') {
    fire(find(c.sel, c.nth), 'click');          // 不管停用與否硬觸發：驗處理函式自己會不會忽略重複觸發
  } else if (c.op === 'disabled') {
    await idle();
    return !!find(c.sel).disabled;
  } else if (c.op === 'advance') {
    S.ctx.__skew += c.ms; S.mono += c.ms;       // 時間真的過去：牆上時鐘與單調時鐘一起走
    const due = S.timers.filter((t) => t.due <= S.mono);
    S.timers = S.timers.filter((t) => t.due > S.mono);
    due.forEach((t) => t.fn());
  } else if (c.op === 'wall') {
    S.ctx.__skew += c.ms;                       // 只有牆上時鐘被調整（手機校時、改時間）
  } else if (c.op === 'land') {
    const texts = await Promise.all(S.late.splice(0).map((f) => f()));
    return texts.map((t) => JSON.parse(t).ok);
  } else if (c.op === 'log') {
    await idle();
    return S.requests.slice();
  } else if (c.op === 'mark') {
    find(c.sel).probeMark = true;            // 記號掛在元素物件上：畫面重畫就換了一個元素，記號跟著不見
  } else if (c.op === 'value') {
    await idle();
    return find(c.sel).value;
  } else if (c.op === 'marked') {
    await idle();
    return !!find(c.sel).probeMark;
  } else if (c.op === 'texts') {
    await idle();
    const hit = S.sheet.querySelectorAll(c.sel);
    return (hit.length ? hit : S.body.querySelectorAll(c.sel)).map((e) => e.textContent);
  } else if (c.op === 'press') {
    const e = find(c.sel, c.nth);
    if (typeof e.onkeydown === 'function') e.onkeydown({ key: c.key === 'Space' ? ' ' : c.key, preventDefault() {} });
  } else if (c.op === 'fill') {
    const e = find(c.sel);
    e.value = c.value; fire(e, 'input');
  } else if (c.op === 'files') {
    const e = find('#fFile');
    const files = c.paths.map((p) => ({ name: path.basename(p), size: fs.statSync(p).size, path: p }));
    e.onchange({ target: { files } });
  } else if (c.op === 'observe') {
    await idle();
    return new Function('return (' + c.js + ')')()(S.sheet);
  } else if (c.op === 'events') {
    await idle();
    const out = { toasts: S.events.toasts.splice(0), confirms: S.events.confirms.splice(0) };
    return out;
  } else if (c.op === 'confirm') S.confirm = c.accept;
  else if (c.op === 'clipSet') { S.clip = c.text; }
  else if (c.op === 'clipGet') { await idle(); return S.clip; }
  else if (c.op === 'clipFail') S.clipFail = c.on;
  else if (c.op === 'clipHang') { S.clipHang = c.on; S.legacyOk = c.on && c.legacy; }
  // first＝只讓最早送出、還在等的那一筆有結果
  else if (c.op === 'clipReject') S.clipWaiting.splice(0, c.first ? 1 : Infinity).forEach((w) => w.no(new Error('擋')));
  else if (c.op === 'clipAccept') S.clipWaiting.splice(0, c.first ? 1 : Infinity).forEach((w) => w.ok());
  else if (c.op === 'fail') { S.fail = c.action; S.failCode = c.code; }
  else if (c.op === 'hold') { S.hold = c.action; S.holdReply = !!c.reply; S.holdFail = !!c.fail; S.holdCode = c.code; S.holdLost = !!c.lost; S.holdLate = !!c.late; }
  else if (c.op === 'poison') S.poison = { action: c.action, data: c.data, raw: c.raw };
  else if (c.op === 'release') { S.hold = null; S.held.splice(0).forEach((f) => f()); }
  else if (c.op === 'requests') { await idle(); return S.requests.filter((a) => a === c.action).length; }
  else throw new Error('不認得的指令 ' + c.op);
  await idle();
  return null;
}

process.on('unhandledRejection', (e) => { if (S) S.errors.push('unhandledRejection ' + String((e && e.message) || e).slice(0, 200)); });   // 瀏覽器只會記在主控台；不能讓這支驅動整個結束
module.exports = { handle, idle, page: () => S, backend: (f) => { BACKEND = f; } };
if (MAIN) {
  const rl = readline.createInterface({ input: process.stdin });
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    chain = chain.then(async () => {
      let out;
      try { out = { ok: true, data: await handle(JSON.parse(line)) }; }
      catch (e) { out = { ok: false, error: String((e && e.stack) || e) }; }
      process.stdout.write(JSON.stringify(out) + '\n');
    });
  });
  rl.on('close', () => { chain.then(() => process.exit(0)); });
}
