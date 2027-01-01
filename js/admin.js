/* 設定面板：管理通行碼登入、公告管理、新增／編輯（含附件上傳）、已讀回條、同仁名單（通行碼只能由 Eason 在指令碼屬性更換） */
'use strict';
var Admin = (function () {
  var L = DZYB, esc = UI.esc;
  // 以伺服器給的字串（公告編號、單位、錯誤代碼）當鍵的對照表一律不帶原型：叫 constructor、__proto__ 也只是普通的鍵
  function map() { return Object.create(null); }
  function own(table, key) { return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined; }   // 查別人的固定對照表用
  var a = { tab: 'posts', filter: 'on', data: null, expand: null, receipts: map(), rxBusy: map(), rxErr: map(), rxAt: map(), rxSeq: 0, loadSeq: 0, saving: false, edit: null, draft: null, up: null, files: [], upMsg: '', dirty: false, sync: null,
    unsure: map(), seen: 0, reading: map(), lost: map(), lostNew: null, pend: null, savingId: '', out: false };   // out＝登入失效或已登出：晚到的回應不可把管理面板畫回來

  // 「管理工作階段」＝面板沒被換掉或關掉（UI.sheetGen：登入逾時、登入畫面、登出、關閉、載入與錯誤畫面、換成同仁端畫面都會加一），
  // 而且管理憑證還是同一份（別的分頁登出或換人登入）。在複製發起時呼叫，回傳的函式之後隨時問「還是不是同一段」
  function session() {
    var g = UI.sheetGen(), t = UI.store.get('atoken');
    return function () { return UI.sheetGen() === g && UI.store.get('atoken') === t; };
  }

  // 後端明確回絕＝確定沒有寫進去。其他失敗（逾時、斷線、回應讀不懂、SERVER）都算「結果不明」
  var REFUSED = Object.assign(map(), { AUTH: 1, BAD_REQ: 1, BAD_TYPE: 1, TOO_BIG: 1, NOT_FOUND: 1, FORBIDDEN: 1, BUSY: 1, MOVED: 1, BRIDGE: 1, BRIDGE_TIMEOUT: 1 });
  // 畫面會用到的欄位逐一驗型別，不合格整份當讀取失敗、保留手上最後一份可用的（不合格的資料一旦進 a.data，之後每次重畫都可能丟例外）。
  // 後端一定給的欄位要有；後端可能不給的（下架日以外的日期、大小、人數…）可以缺，給了型別就要對。欄位對照 gas/Store.js、gas/Service.js 寫出的形狀
  function str(v) { return typeof v === 'string'; }
  function num(v) { return typeof v === 'number' && isFinite(v); }
  function bool(v) { return typeof v === 'boolean'; }
  function obj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function opt(v, ok) { return v === undefined || v === null || ok(v); }
  function each(v, ok) { return Array.isArray(v) && v.every(ok); }
  function goodFile(f) { return obj(f) && str(f.id) && str(f.name) && opt(f.type, str) && opt(f.size, num); }
  // 公告的內容欄位：清單裡的公告與「那次送出的快照」共用
  function goodFields(p) {
    return obj(p) && str(p.title) && each(p.units, str) && each(p.files, goodFile) && opt(p.pinned, bool);
  }
  function goodPost(p) {
    if (!goodFields(p) || !(str(p.id) && str(p.body) && str(p.publishOn) && opt(p.expiresOn, str) && opt(p.offOn, str) && opt(p.published, bool) &&
      opt(p.readCount, num) && opt(p.targetCount, num))) return false;
    var s = p.status;
    return obj(s) && (s.state === 'on' || s.state === 'plan' || (s.state === 'off' && str(s.offDate) && str(s.month)));
  }
  function goodStaff(s) {
    return obj(s) && str(s.id) && str(s.name) && str(s.unit) && opt(s.store, str) && opt(s.hasPin, bool) && opt(s.locked, bool) &&
      opt(s.codeExp, function (v) { return v === '' || (str(v) && !isNaN(Date.parse(v))); });
  }
  function goodData(d) {
    return obj(d) && str(d.today) && each(d.posts, goodPost) && opt(d.staff, function (v) { return each(v, goodStaff); }) &&
      opt(d.quota, function (q) { return obj(q) && num(q.usage) && num(q.limit); }) && opt(d.staffSource, str);
  }
  function goodRow(r) {
    return obj(r) && str(r.staffId) && str(r.name) && str(r.unit) && opt(r.at, str) && opt(r.sig, str) && opt(r.read, bool) && opt(r.active, bool) && opt(r.inTarget, bool);
  }
  function goodRows(d) { return obj(d) && each(d.rows, goodRow); }
  function goodLogin(d) { return obj(d) && str(d.atoken) && !!d.atoken; }
  // 寫入的成功回應要認得出是「送出去的那一則」，認不出就當結果不明（任何公告都不動）。
  // 有送編號（編輯、置頂、上下架）：回應編號要相同。沒送編號（新增）：要是 had 以外的新編號——
  // had＝這個冪等鍵第一次送出時清單上的編號；同鍵重送拿回第一次建的那則（此時可能已在清單上）因此仍算數
  function postIds() { return a.data ? a.data.posts.map(function (p) { return p.id; }) : []; }
  function sentPost(d, id, had) {
    if (!(obj(d) && goodPost(d.post))) return false;
    var got = d.post.id;
    return id ? got === id : !!got && (had || postIds()).indexOf(got) < 0;
  }
  var hadBy = map();   // 冪等鍵 → 第一次用它送出時清單上的公告編號
  // 上傳回來的要是剛送的那個檔、而且是新的附件編號（不是這份草稿或任何公告已經有的）
  function sentFile(f, name) {
    if (!(goodFile(f) && f.id && f.name === name)) return false;
    var has = function (x) { return x.id === f.id; };
    return !a.files.some(has) && !(a.data && a.data.posts.some(function (p) { return p.files.some(has); }));
  }

  // 結果不明的那次儲存 rec＝{ post: 送出時的快照, reqId, at }。後端對同一個 reqId 冪等（gas/Service.js savePost）：
  // 已寫入→回現況、不重寫；還沒寫入→這次寫，原請求晚到時指紋相同、不再寫。所以同鍵同內容重送回 ok＝確定了，之後不會被那次蓋回去
  var SETTLE_MS = 6 * 60000;   // 前端逾時 120 秒＋後端最長處理（橋接 90 秒×2）都過了：那次請求不是已寫入，就是不會再來
  // 計時用單調時鐘：手機校時、手動改時間不會讓等待提早結束或永遠不結束
  function ticks() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }
  // 「手上這份資料多舊了」取單調時鐘與牆上時鐘的較大者：時間往回調騙不過單調時鐘；裝置睡眠時單調時鐘可能停住，靠牆上時鐘補。
  // 只用在「舊了就重讀」的判斷（寧可多讀）；要「等滿時間才放行」的判斷（6 分鐘鎖）只認單調時鐘
  function stamp() { return { t: ticks(), w: Date.now() }; }
  function age(s) { return s ? Math.max(ticks() - s.t, Date.now() - s.w) : Infinity; }
  var COPY_MS = 5 * 60000, COPY_SLOW_MS = 10000, SPOIL_MS = 10 * 60000, EXPIRED_TEXT = '未簽名名單已過期，請回公告管理重新複製';
  var CODE_GONE_TEXT = '啟用碼訊息已清掉，請到同仁名單重新產生';   // 啟用碼訊息不能用了：改寫剪貼簿用的提示文字
  function newReqId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }

  // 紀錄也放 sessionStorage：管理系統切「公告／公告管理／新增公告」是整頁重載。送出當下就寫、拿到確定結果才清。
  // 只存那次送出的快照（標題、內文、附件編號與檔名）與送出者；存不了或內容壞掉就只靠記憶體
  var LOST_KEY = 'dzyb_lost';
  // 送出者（前端拿不到帳號）：認不出是不是同一次登入的，一律不拿現在的憑證幫他重送。
  // 嵌在管理系統裡每次重載都換憑證，改認「同一個框」：切分頁只換網址、框的 window.name 留著，登出管理系統框就移掉。
  // 獨立網址、或名字寫不進去時認管理憑證末段（重新登入就換一個）
  function frameId() { try { if (!/^dzyb-[a-z0-9]{12,}$/.test(window.name)) window.name = 'dzyb-' + newReqId(); return window.name; } catch (e) { return ''; } }
  function who(){ var t = String(UI.store.get('atoken') || '').slice(-24); return a.embed ? (frameId() || t) : t; }
  function readStore() {
    try {
      var list = JSON.parse(sessionStorage.getItem(LOST_KEY) || '[]');
      return !Array.isArray(list) ? [] : list.filter(function (r) {
        var p = r && r.post;
        return obj(r) && str(r.reqId) && num(r.sent) && opt(r.by, str) && opt(r.no, bool) && opt(r.had, function (v) { return each(v, str); }) && goodFields(p) &&
          opt(p.id, str) && opt(p.body, str) && opt(p.publishOn, str) && opt(p.expiresOn, str);
      });
    } catch (e) { return []; }
  }
  function writeStore(list) {
    try { if (list.length) sessionStorage.setItem(LOST_KEY, JSON.stringify(list)); else sessionStorage.removeItem(LOST_KEY); } catch (e) {}
  }
  function forget(reqId) { writeStore(readStore().filter(function (r) { return r.reqId !== reqId; })); }
  function remember(rec) {
    var list = readStore().filter(function (r) { return r.reqId !== rec.reqId; });
    list.push({ post: rec.post, reqId: rec.reqId, by: rec.by, no: rec.no, had: rec.had, sent: Date.now() - (ticks() - rec.at) });
    writeStore(list);
  }
  // 整頁重載後：還留著的紀錄＝那次的結果沒有人收到
  function loadLost() {
    var list = readStore().map(function (r) { r.sent = Math.min(r.sent, Date.now()); return r; })   // 時鐘被往回調：當成剛送出（寧可多等）
      .filter(function (r) { return Date.now() - r.sent <= SETTLE_MS; });
    writeStore(list);                                       // 順手清掉過期的
    list.forEach(function (r) {
      var rec = { post: r.post, reqId: r.reqId, by: r.by, no: r.no, had: r.had, at: ticks() - (Date.now() - r.sent) };
      if (str(r.post.id)) { a.lost[r.post.id] = rec; a.unsure[r.post.id] = 1; } else a.lostNew = rec;
    });
  }

  function clearRec(rec) {
    if (rec.post.id && a.lost[rec.post.id] === rec) delete a.lost[rec.post.id];
    if (a.lostNew === rec) a.lostNew = null;
    if (a.pend === rec) a.pend = null;
    forget(rec.reqId);
  }
  function over(rec) { return ticks() - rec.at > SETTLE_MS; }
  function minutesLeft(rec) { return Math.max(1, Math.ceil((SETTLE_MS - (ticks() - rec.at)) / 60000)); }
  // 把那次送出的內容確認下來（重送前先問）。ok 且有 data＝後端回了；ok 沒有 data＝等超過上限、之後改看清單；
  // 不 ok＝還沒確定，什麼都不要改（code：DECLINED＝選了先不要，之後不再問、等滿時間改看清單；OTHER＝不是這次登入送的；其他＝重送沒成）
  function settle(rec, note) {
    if (!rec) return Promise.resolve({ ok: true });
    if (rec.busy) return rec.busy;                          // 正在問或重送在路上（連點、編輯後馬上按置頂）：等同一個結果
    if (over(rec)) { clearRec(rec); return Promise.resolve({ ok: true }); }
    if (rec.by !== who()) return Promise.resolve({ ok: false, code: 'OTHER', left: minutesLeft(rec) });
    var declined = function () { return { ok: false, code: 'DECLINED', left: minutesLeft(rec) }; };
    if (rec.no) return Promise.resolve(declined());
    if (asking) return Promise.resolve({ ok: false, code: 'ASKING' });   // 已經有一個確認框開著
    var end = function () { rec.busy = null; };
    rec.busy = ask(rec, note).then(function (yes) {
      if (!yes) { rec.no = true; if (!over(rec)) remember(rec); return declined(); }
      if (over(rec)) { clearRec(rec); UI.toast('已超過 6 分鐘，沒有重送，以清單為準'); return { ok: true }; }   // 確認框放太久
      if (rec.by !== who()) return { ok: false, code: 'OTHER', left: minutesLeft(rec) };
      var was = rec.at, t = ticks();
      rec.at = t; remember(rec);                             // 重送自己也可能晚寫入、也可能送到一半重載：先記
      return API.admin('savePost', { post: rec.post, reqId: rec.reqId }).then(function (r) {
        if (r.ok && !sentPost(r.data, rec.post.id, rec.had)) r = { ok: false, code: 'BAD_DATA' };
        if (r.ok) {
          clearRec(rec); a.dirty = true;
          if (a.data) a.data.posts.forEach(function (x) { if (x.id === r.data.post.id) Object.assign(x, r.data.post); });
        } else if (REFUSED[r.code]) { rec.at = was; remember(rec); }   // 被回絕＝這次沒寫：時間照原本那次算
        return r;
      });
    }).then(function (s) { end(); return s; }, function (e) { end(); throw e; });
    return rec.busy;
  }
  function whyNot(s, other) {
    if (s.code === 'DECLINED') return '先不存入。約 ' + s.left + ' 分鐘後再操作，屆時以清單為準';
    if (s.code === 'OTHER') return '上一次按儲存的結果還沒確定（重新載入或換人登入前送出的），約 ' + s.left + ' 分鐘後再操作';
    return other;
  }
  // 那次的內容和目前清單上那一則差在哪
  function changes(x, cur) {
    var out = [], files = function (p) { return p.files.map(function (f) { return f.id; }); };
    var units = function (p) { return unitText({ units: L.normUnits(p.units) }); };
    var date = function (v) { return v ? L.fmtMD(v) : '不自動下架'; };
    if (String(x.title).trim() !== String(cur.title).trim()) out.push('標題：目前「' + cur.title + '」，那次「' + String(x.title).trim() + '」');
    var b1 = String(x.body || ''), b0 = String(cur.body || '');           // 後端照原樣存內文：空白不同也算不同
    if (b1 !== b0) out.push(b1.trim() === b0.trim() ? '內容文字不同（只差頭尾空白）' : '內容文字不同');
    if (units(x) !== units(cur)) out.push('顯示單位：目前 ' + units(cur) + '，那次 ' + units(x));
    if (x.publishOn !== cur.publishOn) out.push('上架日：目前 ' + L.fmtMD(cur.publishOn) + '，那次 ' + L.fmtMD(x.publishOn));
    if ((x.expiresOn || '') !== (cur.expiresOn || '')) out.push('到期日：目前 ' + date(cur.expiresOn) + '，那次 ' + date(x.expiresOn));
    if (!!x.pinned !== !!cur.pinned) out.push('置頂：目前' + (cur.pinned ? '有' : '沒有') + '，那次' + (x.pinned ? '有' : '沒有'));
    var had = files(cur), got = files(x);
    cur.files.forEach(function (f) { if (got.indexOf(f.id) < 0) out.push('會移除附件：' + f.name); });
    x.files.forEach(function (f) { if (had.indexOf(f.id) < 0) out.push('會新增附件：' + f.name); });
    return out.length ? out : ['和目前清單上的內容相同'];
  }
  // 頁面內的確認框（不用瀏覽器的 confirm）：掛在 body 上，清單在背後重畫也不會把它洗掉
  var asking = null;
  function ask(rec, note) {
    var x = rec.post, cur = x.id && a.data ? a.data.posts.filter(function (p) { return p.id === x.id; })[0] : null;
    var li = function (list) { return '<ul>' + list.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>'; };
    var m = document.createElement('div');
    m.className = 'ask-mask';
    m.innerHTML = '<div class="ask-box" role="dialog" aria-modal="true" aria-label="上一次按儲存的結果還沒確定"><h2>上一次按儲存的結果還沒確定</h2>' +
      '<div>那次要存的內容</div>' +
      li(['標題：' + String(x.title).trim(), '附件：' + x.files.length + ' 個' + (x.files.length ? '（' + x.files.map(function (f) { return f.name; }).join('、') + '）' : '')]) +
      (cur ? '<div>和目前清單的差別</div>' + li(changes(x, cur)) : '<div class="hint">' + (x.id ? '目前清單上找不到這一則' : '這是一則新公告，還不確定有沒有建立') + '</div>') +
      (note ? '<div>' + esc(note) + '</div>' : '') +
      '<div class="ask-acts"><button type="button" class="btn primary" data-ask="yes">確認存入那次內容</button>' +
      '<button type="button" class="btn ghost" data-ask="no">先不要</button></div></div>';
    document.body.appendChild(m);
    return new Promise(function (done) {
      asking = function (yes) { asking = null; m.remove(); done(yes); };
      m.querySelector('[data-ask="yes"]').onclick = function () { if (asking) asking(true); };
      m.querySelector('[data-ask="no"]').onclick = function () { if (asking) asking(false); };
      m.querySelector('[data-ask="no"]').focus();             // 焦點移進框內：按 Enter 不會再觸發背後的鈕
    });
  }
  loadLost();

  // 回條作廢。rxBusy 記的是「在等哪一號請求」，清掉或換號後，舊請求回來對不上就不收
  function dropReceipts() { a.receipts = map(); a.rxBusy = map(); a.rxErr = map(); }
  function forgetReceipts(id) { delete a.receipts[id]; delete a.rxBusy[id]; delete a.rxErr[id]; }   // 重新點開某一則：下一次 render 一定重抓
  // 清單資料換新：手上的回條一律作廢（開著的那則由 render → needReceipts 重抓）
  function setData(data) { a.data = data; a.old = false; dropReceipts(); }
  // 重畫但不跳捲軸：嵌入版捲的是整頁，獨立網址捲的是面板
  function keepY(fn) { var de = document.documentElement, y = de.scrollTop, sh = UI.$('sheet'), t = sh.scrollTop; fn(); de.scrollTop = y; sh.scrollTop = t; }
  // 面板開著、手上沒有回條、也沒有請求在路上 → 抓。畫面上每個「載入回條中」都靠這裡保證有請求在跑
  function needReceipts() {
    var id = a.expand;
    if (a.tab !== 'posts' || !id || a.receipts[id] || a.rxBusy[id] || a.rxErr[id]) return;
    var p = a.data.posts.filter(function (x) { return x.id === id; })[0];
    if (!p || p.status.state === 'plan' || p.status.state !== a.filter) return;
    var seq = a.rxBusy[id] = ++a.rxSeq, sent = stamp();   // 時效從送出請求起算：回應在路上拖多久，都不會讓名單顯得比實際新
    API.admin('receipts', { postId: id }).then(function (r) {
      if (a.rxBusy[id] !== seq) return;
      delete a.rxBusy[id];
      if (r.ok && !goodRows(r.data)) r = { ok: false, code: 'BAD_DATA', message: '回條資料不完整' };
      if (r.ok) {
        a.receipts[id] = r.data.rows; a.rxAt[id] = sent;
        // 清單那一列的「已讀 N／M」改用同一份回條算（算法同後端），才不會跟下面的名單對不上
        var tg = r.data.rows.filter(function (x) { return x.inTarget !== false; });
        p.targetCount = tg.length; p.readCount = tg.filter(function (x) { return x.read; }).length;
      }
      else if (r.code !== 'AUTH') a.rxErr[id] = r.message;
      else return;
      if (a.data && a.tab === 'posts' && a.expand === id && UI.sheetOpen()) keepY(render);   // 已關面板／登出就不把它叫回來
    });
  }
  function receiptsErrText(id) { return '回條讀取失敗：' + esc(a.rxErr[id]); }
  function retryBtn(id) { return '<button type="button" class="btn ghost small" data-rr="' + esc(id) + '">再試一次</button>'; }

  function open() { if (UI.store.get('atoken')) { a.out = false; load(); } else loginForm(); }
  function needLogin(msg) { if (a.embed) denied('登入已逾時，請重新整理這一頁'); else loginForm(msg); }

  /* ---------- 管理系統「公告管理／新增公告」分頁（2026-10-17）----------
   * ?embed=dzy&view=posts|new：整頁就是該分頁（沒有分頁切換、沒有關閉／登出），管理憑證只從管理系統的 bulletin-admin 入場券換來。
   * 每次打開都重新向管理系統確認權限：人資取消勾選後，下次打開就進不來（已開著的畫面最晚 8 小時失效）。
   * 換到新憑證才覆蓋舊的、換不到才刪：同時開兩個公告管理分頁不會互相登出、草稿不會丟（審查 #44-5）。 */
  function title() { return a.embed === 'posts' && a.tab === 'posts' ? '公告管理' : a.edit ? '編輯公告' : '新增公告'; }
  function denied(msg) {
    a.out = true;
    var s = UI.sheet('<div class="bar"><b>' + title() + '</b></div><div class="body"><div class="errbox"></div></div>', true);
    s.querySelector('.errbox').textContent = msg;
  }
  function openEmbedded(view) {
    a.embed = view; a.tab = view; a.edit = null; a.draft = null; a.files = []; a.data = null;
    document.body.classList.add('embed-admin');
    UI.sheet('<div class="bar"><b>' + title() + '</b></div><div class="body"><div class="loading">正在用管理系統帳號登入</div></div>', true);
    Staff.askTicket(function (t) {
      if (!t) { UI.store.del('atoken'); return denied('你沒有公告管理權限，或管理系統暫時連不上。沒有權限請洽人資在「同仁名單」幫你勾選「可管理公告」。'); }
      API.call('dzyAdminLogin', { ticket: t }).then(function (r) {
        if (!r.ok || !goodLogin(r.data)) { if (r.code === 'DZY_BAD') UI.store.del('atoken'); return denied(r.message || '登入失敗，請重新整理再試'); }
        UI.store.set('atoken', r.data.atoken);
        if (UI.store.get('atoken') !== r.data.atoken) return denied('這個瀏覽器擋住了框框裡的登入資料，請改用一般瀏覽器（Chrome／Safari）開管理系統');
        if (!goodData(r.data.data)) return denied('清單資料不完整，請重新整理再試');
        a.out = false; setData(r.data.data); render();
      }).catch(function () { denied('登入失敗，請重新整理再試'); });
    });
  }
  function takeDirty() { var d = a.dirty; a.dirty = false; return d; }

  function loginForm(msg) {
    a.out = true;
    var s = UI.sheet('<div class="bar"><b>設定</b><button data-close>取消</button></div><div class="body">' +
      '<label class="f">請輸入管理通行碼</label><input class="inp" id="pc" type="password" autocomplete="off">' +
      '<div class="err" id="pcErr"></div><div style="height:12px"></div><button class="btn primary" id="pcGo">進入設定</button></div>');
    if (msg) s.querySelector('#pcErr').textContent = msg;
    var go = s.querySelector('#pcGo');
    var submit = function () {
      var done = UI.busy(go, '驗證中…');
      API.call('adminLogin', { pass: s.querySelector('#pc').value }).then(function (r) {
        done();
        if (r.ok && goodLogin(r.data)) { UI.store.set('atoken', r.data.atoken); a.out = false; a.tab = 'posts'; if (goodData(r.data.data)) { setData(r.data.data); render(); } else load(); }   // 登入回應已含設定頁資料
        else s.querySelector('#pcErr').textContent = r.ok ? '登入回應不完整，請再試一次' : r.message;
      });
    };
    go.onclick = submit;
    s.querySelector('#pc').onkeydown = function (e) { if (e.key === 'Enter') submit(); };
    setTimeout(function () { var el = s.querySelector('#pc'); if (el) el.focus(); }, 50);
  }

  function load(keepScroll, quiet) {
    var top = keepScroll ? UI.$('sheet').scrollTop : 0;
    if (!a.data) UI.sheet('<div class="bar"><b>設定</b><button data-close>關閉</button></div><div class="body"><div class="loading">載入中</div></div>');
    var t0 = ticks(), seq = ++a.loadSeq;
    return API.admin('adminData').then(function (r) {
      if (seq !== a.loadSeq) return;                      // 後面又發了一次重抓：這份是舊的，晚到也不能蓋掉新的
      if (r.ok && !goodData(r.data)) r = { ok: false, code: 'BAD_DATA', message: '清單資料不完整，請稍後再試' };   // 保留手上最後一份可用的
      if (!r.ok) {
        if (r.code === 'AUTH') return r;
        if (a.data) { if (!quiet) UI.toast(r.message); return r; }
        var es = UI.sheet('<div class="bar"><b>設定</b><button data-close>關閉</button></div><div class="body"><div class="errbox"></div><button class="btn primary" id="adRetry">重試</button></div>');
        es.querySelector('.errbox').textContent = r.message + '（' + Math.round((ticks() - t0) / 1000) + ' 秒）';
        es.querySelector('#adRetry').onclick = function () { load(); };
        return r;
      }
      setData(r.data); a.loadMs = ticks() - t0;
      if (!typing()) { if (!render()) return { ok: false, code: 'BAD_DATA', message: '清單更新失敗' }; UI.$('sheet').scrollTop = top; }
      return r;
    });
  }
  // 畫面上開著的就是目前這份草稿的表單（使用者可能打到一半）：清單換新就好、不重畫，免得游標、注音組字、手機鍵盤被打掉
  function typing() { var t = UI.$('fTitle'); return !!t && t.formOf === a.draft && UI.sheetOpen(); }
  // 寫入沒收到結果之後悄悄重抓清單（畫面上還是公告管理才抓，免得蓋掉別的面板）
  function refresh() { if (a.data && UI.sheetOpen() && (a.embed || UI.$('lock'))) load(true, true); }
  // 儲存中附件不能動（這次已經送出去了：加了進不去、移除了伺服器上還在）
  function lockFiles(on) {
    var s = UI.$('sheet'), f = s.querySelector('#fFile');
    if (f) f.disabled = on;
    s.querySelectorAll('[data-rmf]').forEach(function (b) { b.disabled = on; });
  }

  // 重畫加一層保護：畫得出來就記下這份資料；畫到一半丟例外（驗型別沒擋到的壞資料）就退回上一份畫得出來的，絕不把會丟例外的資料留在狀態裡
  function render() {
    if (a.out) return true;   // 登入逾時畫面／登入畫面上：晚到的回應只更新資料，不畫
    try { paint(); a.safe = { data: JSON.stringify(a.data), draft: a.draft, files: a.files.slice() }; return true; }
    catch (e) { console.error(e); return recover(); }
  }
  function recover() {
    var had = !!(a.expand && a.receipts[a.expand]), safe = a.safe;
    dropReceipts(); if (had) a.rxErr[a.expand] = '回條資料讀取失敗';   // 回條可能就是壞的那份：不自動重抓，免得一直繞
    a.upMsg = ''; a.sync = null;
    a.data = safe ? JSON.parse(safe.data) : null;
    if (safe && a.draft === safe.draft) a.files = safe.files.slice();
    a.old = true;                                                      // 手上的是舊資料：按「編輯」要先重讀，免得舊附件蓋掉新的
    if (a.data) { try { paint(true); UI.toast('清單更新失敗'); return false; } catch (e) { console.error(e); } }   // true＝整頁退回舊狀態：算換了一段工作階段
    a.expand = null; a.filter = 'on';   // 同一份資料換個畫面狀態才丟（例如點開某一則）：收起面板、回預設分類再畫一次
    if (a.data) { try { paint(true); UI.toast('清單更新失敗'); return false; } catch (e) { console.error(e); } }
    a.data = null; a.safe = null;
    var s = UI.sheet('<div class="bar"><b>' + (a.embed ? title() : '設定') + '</b>' + (a.embed ? '' : '<button data-close>關閉</button>') + '</div><div class="body"><div class="errbox">清單更新失敗</div><button class="btn primary" id="adRetry">重試</button></div>', !!a.embed);
    s.querySelector('#adRetry').onclick = function () { load(); };
    return false;
  }
  function paint(reset) {
    // 同仁名單分頁：2026-10-17 起正式網址不顯示（Eason：同仁名單改由管理系統），只留給本機測試
    var tabs = [['posts', '公告管理'], ['new', a.edit ? '編輯公告' : '新增公告']].concat(CFG.DEV ? [['staff', '同仁名單']] : []);
    if (a.tab === 'staff' && !CFG.DEV) a.tab = 'posts';
    var h = a.embed
      ? '<div class="bar"><b>' + title() + '</b></div><div class="body">'
      : '<div class="bar"><b>設定</b><button id="lock">登出</button><button data-close>關閉</button></div><div class="body">' +
        '<div class="seg">' + tabs.map(function (t) { return '<button data-at="' + t[0] + '" class="' + (a.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('') + '</div>';
    h += a.tab === 'posts' ? (a.embed ? embedPostsHTML() : postsHTML()) : a.tab === 'new' ? (a.embed ? embedFormHTML() : formHTML()) : staffHTML();   // 2026-12-22：嵌入管理系統時用新版面（見下方 embed*），獨立網址照舊
    var s = UI.sheet(h + '</div>', !!a.embed, !reset);               // keep：重畫自己，工作階段不變
    if (s.querySelector('#lock')) s.querySelector('#lock').onclick = function () { UI.store.del('atoken'); a.out = true; a.data = null; a.safe = null; a.edit = null; a.draft = null; a.files = []; UI.closeSheet(); UI.toast('已登出設定'); };   // 登出清草稿：之後同仁端收到 MOVED 才會照常重載
    s.querySelectorAll('[data-at]').forEach(function (b) {
      b.onclick = function () { if (b.dataset.at !== 'new') { a.edit = null; a.draft = null; a.files = []; } a.tab = b.dataset.at; if (a.expand) forgetReceipts(a.expand); render(); };   // 切回來要重抓開著的回條
    });
    bind(s);
    needReceipts();
  }

  /* ---------- 公告管理 ---------- */
  function tags(p) { return L.isAllUnits(p.units) ? '<span class="tag all">全部</span>' : p.units.map(function (u) { return '<span class="tag ' + u + '">' + own(L.UNIT_NAME, u) + '</span>'; }).join(' '); }
  function postsHTML() {
    var names = { on: '上架中', plan: '排定上架', off: '已下架' }, posts = a.data.posts;
    var cnt = function (k) { return posts.filter(function (p) { return p.status.state === k; }).length; };
    var list = posts.filter(function (p) { return p.status.state === a.filter; });
    list.sort(a.filter === 'off' ? function (x, y) { return L.sortHistory(x, y, a.data.today); } : L.sortBoard);
    var q = a.data.quota;
    var h = (q ? '<div class="quota">雲端空間：已用 ' + (q.usage / 1073741824).toFixed(1) + ' GB／' + (q.limit / 1073741824).toFixed(0) + ' GB（與其他系統共用）</div>' : '') +
      '<div class="months">' + Object.keys(names).map(function (k) { return '<button data-af="' + k + '" class="' + (a.filter === k ? 'on' : '') + '">' + names[k] + ' ' + cnt(k) + '</button>'; }).join('') + '</div><div class="panel">';
    if (!list.length) h += '<div class="empty" style="padding:20px 0">沒有資料</div>';
    h += list.map(function (p) {
      var st = p.status, exp = a.expand === p.id, pct = p.targetCount ? Math.round(p.readCount / p.targetCount * 100) : 0;
      var stTag = { on: '<span class="status st-on">上架中</span>', plan: '<span class="status st-plan">排定</span>', off: '<span class="status st-off">已下架</span>' }[st.state];
      return '<div class="arow"><div class="t">' + (p.pinned ? '📌 ' : '') + esc(p.title) + '</div>' +
        '<div class="meta" style="margin-top:3px">' + stTag + tags(p) + '<span>上架 ' + L.fmtMD(p.publishOn) + '</span><span>' +
        (st.state === 'off' ? '下架 ' + L.fmtMD(st.offDate) + '（封存於 ' + L.fmtYM(st.month) + '）' : (p.expiresOn ? '到期 ' + L.fmtMD(p.expiresOn) : '不自動下架')) + '</span>' +
        (p.files.length ? '<span>📎' + p.files.length + '</span>' : '') + '</div>' +
        (st.state !== 'plan' ? '<div class="meta" style="margin-top:6px">已讀 <b style="color:var(--ink)">' + p.readCount + '/' + p.targetCount + '</b> 人</div><div class="prog"><i style="width:' + pct + '%"></i></div>' : '') +
        (exp ? receiptsHTML(p.id) : '') +
        '<div class="acts">' + (st.state !== 'plan' ? '<button class="btn ghost small" data-rx="' + esc(p.id) + '">' + (exp ? '收起回條' : '已讀回條／簽名') + '</button>' : '') +
        (st.state === 'off' ? '<button class="btn ghost small" data-re="' + esc(p.id) + '">重新上架</button>'
          : '<button class="btn ghost small" data-off="' + esc(p.id) + '">下架</button><button class="btn ghost small" data-pin="' + esc(p.id) + '">' + (p.pinned ? '取消置頂' : '置頂') + '</button>') +
        '<button class="btn ghost small" data-ed="' + esc(p.id) + '">編輯</button></div></div>';
    }).join('');
    return h + '</div><div class="hint">公告不提供刪除，下架後依下架月份封存於歷史區，永久留存。</div>';
  }
  /* ---------- 嵌入管理系統：公告管理（2026-12-22 改外觀，只改畫面）----------
   * 一則一列（標題、對象、上架日、已讀 N／M＋小進度條），點一列在右邊（手機＝全螢幕）開面板：已讀回條／簽名、還沒讀的人依單位列出，
   * 下面才是編輯、置頂、下架（或重新上架）。每顆按鈕的 data-* 與動作（含確認視窗、送出的請求）都沿用上面 postsHTML 的那幾顆，只是搬進面板。 */
  function unitText(p) { return L.isAllUnits(p.units) ? '全部' : p.units.map(function (u) { return own(L.UNIT_NAME, u); }).join('、'); }
  function embedPostsHTML() {
    var names = { on: '上架中', plan: '排定', off: '已下架' }, posts = a.data.posts;
    var cnt = function (k) { return posts.filter(function (p) { return p.status.state === k; }).length; };
    var list = posts.filter(function (p) { return p.status.state === a.filter; });
    list.sort(a.filter === 'off' ? function (x, y) { return L.sortHistory(x, y, a.data.today); } : L.sortBoard);
    var sel = list.filter(function (p) { return p.id === a.expand; })[0] || null;
    var q = a.data.quota;
    var h = '<div class="bm" data-role="bm" data-panel="' + (sel ? 1 : 0) + '">' +
      '<div class="bm-bar"><div class="bm-seg" role="group" aria-label="公告狀態">' + Object.keys(names).map(function (k) {
        return '<button type="button" data-af="' + k + '" class="' + (a.filter === k ? 'on' : '') + '">' + names[k] + ' <span>' + cnt(k) + '</span></button>';
      }).join('') + '</div></div>' +
      '<div class="bm-main"><div class="bm-left"><div class="bm-card">';
    if (!list.length) h += '<div class="bm-empty">' + ({ on: '目前沒有上架中的公告', plan: '沒有排定上架的公告', off: '還沒有下架的公告' })[a.filter] + '</div>';
    else {
      h += '<div class="bm-head" aria-hidden="true"><span>公告</span><span>對象</span><span>上架</span><span>已讀</span><span></span></div>';
      h += list.map(function (p) {
        var st = p.status, pct = p.targetCount ? Math.round(p.readCount / p.targetCount * 100) : 0;
        var sub = st.state === 'off' ? '下架 ' + L.fmtMD(st.offDate) + '（封存於 ' + L.fmtYM(st.month) + '）'
          : st.state === 'plan' ? '排定上架' + (p.expiresOn ? '・到期 ' + L.fmtMD(p.expiresOn) : '')
          : (p.expiresOn ? '到期 ' + L.fmtMD(p.expiresOn) : '不自動下架');
        if (p.files.length) sub += '・📎' + p.files.length;
        return '<div class="bm-r' + (sel && sel.id === p.id ? ' is-sel' : '') + '" role="button" tabindex="0" data-role="bm-row" data-sel="' + esc(p.id) + '">' +
          '<div class="bm-t"><b>' + (p.pinned ? '📌 ' : '') + esc(p.title) + '</b><small>' + esc(sub) + '</small></div>' +
          '<div class="bm-u">' + esc(unitText(p)) + '</div><div class="bm-d">' + L.fmtMD(p.publishOn) + '</div>' +
          '<div class="bm-p">' + (st.state !== 'plan' ? '<span class="bm-n">' + p.readCount + ' / ' + p.targetCount + '</span><span class="bm-prog' + (pct >= 100 ? ' full' : '') + '"><i style="width:' + pct + '%"></i></span>' : '<span class="bm-n">—</span>') + '</div>' +
          '<span class="bm-dots" aria-hidden="true">⋯</span></div>';
      }).join('');
    }
    h += '</div>' + (q ? '<div class="quota">雲端空間：已用 ' + (q.usage / 1073741824).toFixed(1) + ' GB／' + (q.limit / 1073741824).toFixed(0) + ' GB（與其他系統共用）</div>' : '') +
      '<div class="hint">公告不提供刪除，下架後依下架月份封存於歷史區，永久留存。</div></div>' +
      (sel ? embedPanelHTML(sel) : '') + '</div></div>';
    return h;
  }
  function embedPanelHTML(p) {
    var st = p.status, pct = p.targetCount ? Math.round(p.readCount / p.targetCount * 100) : 0, id = esc(p.id);
    var meta = [unitText(p), L.fmtMD(p.publishOn) + ' 上架'];
    if (p.pinned) meta.push('置頂');
    meta.push(st.state === 'off' ? '下架 ' + L.fmtMD(st.offDate) : (p.expiresOn ? '到期 ' + L.fmtMD(p.expiresOn) : '不自動下架'));
    var h = '<aside class="bm-panel" data-role="bm-panel" data-open="1" aria-label="公告明細">' +
      '<button type="button" class="bm-back" data-xp>‹ 回公告列表</button>' +
      '<div class="bm-ph"><div class="bm-pn">' + (p.pinned ? '📌 ' : '') + esc(p.title) + '</div><div class="bm-pm">' + esc(meta.join('・')) + '</div>' +
      '<button type="button" class="bm-x" data-xp aria-label="關閉">✕</button></div>';
    if (st.state === 'plan') h += '<div class="bm-sec"><div class="bm-hint">還沒上架，上架後才有已讀名單。</div></div>';
    else {
      h += '<div class="bm-sec"><div class="bm-sum">已讀 <b>' + p.readCount + ' / ' + p.targetCount + '</b> 人</div><span class="bm-prog bm-prog-lg' + (pct >= 100 ? ' full' : '') + '"><i style="width:' + pct + '%"></i></span></div>';
      h += embedReceiptsHTML(p);
    }
    h += '<div class="bm-acts">' + '<button type="button" class="btn ghost small" data-ed="' + id + '">編輯</button>' +
      (st.state === 'off' ? '<button type="button" class="btn ghost small" data-re="' + id + '">重新上架</button>'
        : '<button type="button" class="btn ghost small" data-pin="' + id + '">' + (p.pinned ? '取消置頂' : '置頂') + '</button><span class="bm-sp"></span><button type="button" class="btn ghost small bm-danger" data-off="' + id + '">下架</button>') +
      '</div></aside>';
    return h;
  }
  // 依單位分組：每組一行「單位　N 人」，點開看名字（原生 details，不用額外程式）
  function groupByUnit(rows) {
    var order = L.STAFF_UNITS.map(function (u) { return u.id; }), by = map();
    rows.forEach(function (r) { (by[r.unit] = by[r.unit] || []).push(r); });
    return Object.keys(by).sort(function (x, y) { var i = order.indexOf(x), j = order.indexOf(y); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); }).map(function (u) { return [u, by[u]]; });
  }
  function embedReceiptsHTML(p) {
    var rows = a.receipts[p.id];
    if (!rows && a.rxErr[p.id]) return '<div class="bm-sec"><div class="bm-hint"><span class="err">' + receiptsErrText(p.id) + '</span></div>' + retryBtn(p.id) + '</div>';
    if (!rows) return '<div class="bm-sec"><div class="loading" style="padding:14px 0">載入回條中</div></div>';
    var pend = rows.filter(function (r) { return !r.read && r.active !== false && r.inTarget !== false; });
    var done = rows.filter(function (r) { return r.read; });
    var note = function (r) { return !r.active ? '（已刪除）' : r.inTarget === false ? '（已不在公告單位）' : ''; };
    var grp = function (g, open) {
      return '<details class="bm-g"' + (open ? ' open' : '') + '><summary><span>' + esc(own(L.STAFF_UNIT_NAME, g[0]) || g[0]) + '</span><b>' + g[1].length + ' 人</b></summary><div class="names">' +
        g[1].map(function (r) {
          return '<span class="' + (r.read ? '' : 'no') + '">' + (r.read ? '✓ ' : '') + esc(r.name) + '<small style="opacity:.6">' + note(r) + (r.read ? ' ' + esc(UI.fmtTime(r.at)) : '') + '</small>' +
            (r.sig ? '<br><img src="' + esc(r.sig) + '" alt="簽名" style="height:40px;background:#fff;border-radius:4px;margin-top:3px">' : '') + '</span>';
        }).join('') + '</div></details>';
    };
    var pg = groupByUnit(pend), dg = groupByUnit(done);
    return '<div class="bm-sec"><div class="bm-st"><span>還沒讀 <b>' + pend.length + '</b> 人</span><button type="button" class="btn primary small" data-cp="' + esc(p.id) + '">📋 複製未簽名名單</button></div>' +
      (pg.length ? pg.map(function (g) { return grp(g, pend.length <= 8); }).join('') : '<div class="bm-hint">' + (rows.length ? '全部都讀了 ✅' : '此單位沒有同仁') + '</div>') + '</div>' +
      '<div class="bm-sec"><div class="bm-st"><span>已讀・已簽名 <b>' + done.length + '</b> 人</span></div>' +
      (dg.length ? dg.map(function (g) { return grp(g, false); }).join('') : '<div class="bm-hint">還沒有人讀</div>') + '</div>';
  }
  function receiptsHTML(id) {
    var rows = a.receipts[id];
    if (!rows && a.rxErr[id]) return '<div class="err">' + receiptsErrText(id) + '</div><div class="acts" style="margin-top:8px">' + retryBtn(id) + '</div>';
    if (!rows) return '<div class="loading" style="padding:10px 0">載入回條中</div>';
    var pendN = rows.filter(function (r) { return !r.read && r.active !== false && r.inTarget !== false; }).length;
    var sorted = rows.slice().sort(function (x, y) { return Number(!!x.read) - Number(!!y.read); });   // 未簽名排前面
    return '<div class="acts" style="margin-top:8px"><button class="btn primary small" data-cp="' + esc(id) + '">📋 複製未簽名名單（' + pendN + ' 人）</button></div>' +
      '<div class="names">' + (sorted.map(function (r) {
      return '<span class="' + (r.read ? '' : 'no') + '">' + (r.read ? '✓' : '✗') + ' ' + esc(r.name) + '<small style="opacity:.6"> ' + (own(L.STAFF_UNIT_NAME, r.unit) || '') +
        (!r.active ? '（已刪除）' : r.inTarget === false ? '（已不在公告單位）' : '') + (r.read ? ' ' + esc(UI.fmtTime(r.at)) : '') + '</small>' +
        (r.sig ? '<br><img src="' + esc(r.sig) + '" style="height:40px;background:#fff;border-radius:4px;margin-top:3px">' : '') + '</span>';
    }).join('') || '<span>此單位沒有同仁</span>') + '</div>';
  }

  /* ---------- 新增／編輯 ---------- */
  function startEdit(p) {
    a.edit = p ? p.id : null;
    a.draft = p ? { title: p.title, body: p.body, units: p.units.slice(), publishOn: p.publishOn, expiresOn: p.expiresOn || '', pinned: !!p.pinned }
      : { title: '', body: '', units: [], publishOn: a.data.today, expiresOn: '', pinned: false };
    a.files = p ? p.files.slice() : []; a.upMsg = ''; a.tab = 'new';
    a.pend = null; a.seen = p ? a.unsure[p.id] || 0 : 0;   // pend＝這張表單送過、還沒確定的那次；seen＝開表單時這則有過幾次結果不明的寫入
    a.up = { n: 0 };   // 這份草稿還有幾批附件在上傳；跟著草稿換新，舊草稿的上傳回來也扣不到這裡
    a.reqId = newReqId();                                                          // 冪等鍵綁這份草稿：換草稿就換新
  }
  function formHTML() {
    if (!a.draft) startEdit(null);
    var d = a.draft, all = d.units.length === 3;
    return '<div class="panel"><div class="fcols"><div class="fc1">' +   // fcols／fc1／fc2：只有嵌入管理系統的寬螢幕才用 css 排成兩欄，其他情況照原本由上往下
      '<label class="f">標題 *</label><input class="inp" id="fTitle" maxlength="60">' +
      '<label class="f">內容</label><textarea class="inp" id="fBody" maxlength="' + L.BODY_MAX + '"></textarea></div><div class="fc2">' +
      '<label class="f">顯示單位 *</label><div class="chk"><label><input type="checkbox" id="uAll"' + (all ? ' checked' : '') + '> 全部</label>' +
      L.UNITS.map(function (u) { return '<label><input type="checkbox" class="uOne" value="' + u.id + '"' + (d.units.indexOf(u.id) >= 0 ? ' checked' : '') + '> ' + u.name + '</label>'; }).join('') + '</div>' +
      '<div class="row dates"><div><label class="f">上架日 *</label><input class="inp" type="date" id="fPub"></div>' +
      '<div><label class="f">到期日（到期自動下架）</label><input class="inp" type="date" id="fExp"></div></div>' +
      '<div class="hint" style="margin:4px 0 0">到期日留空＝不自動下架，需手動下架。</div>' +
      '<label class="f">置頂</label><div class="chk"><label><input type="checkbox" id="fPin"' + (d.pinned ? ' checked' : '') + '> 置頂顯示在最上方</label></div>' +
      '<label class="f">附件（Word／PDF／Excel，最多 ' + L.MAX_FILES + ' 個，單檔 20MB 以內）</label>' +
      '<div class="files" style="margin:4px 0">' + a.files.map(function (f, i) {
        return '<div class="file">' + UI.ficon(f.type) + '<span class="fn">' + esc(f.name) + '</span><span class="fs">' + L.fmtSize(f.size) + '</span><button class="btn ghost small" data-rmf="' + i + '">移除</button></div>';
      }).join('') + '</div>' +
      (a.files.length < L.MAX_FILES ? '<input type="file" id="fFile" multiple accept=".pdf,.doc,.docx,.xls,.xlsx">' : '') +
      (a.upMsg ? '<div class="upbar" id="upMsg"></div>' : '') + '</div></div>' +
      '<div class="err" id="fErr"></div><div style="height:14px"></div>' +
      '<button class="btn primary" id="fSave">' + (a.edit ? '儲存修改' : '上架公告') + '</button>' +
      (a.edit ? '<div style="height:8px"></div><button class="btn ghost" id="fCancel">取消編輯</button>' : '') + '</div>';
  }
  /* ---------- 嵌入管理系統：新增／編輯公告（2026-12-22 改外觀，只改畫面）----------
   * 左：標題、內容、附件；右：對象（可複選，同原本）、置頂、上架日、到期日。「上架公告」（編輯時「儲存修改」）在右上，手機固定在底部。
   * 欄位 id、限制與錯誤提示都沿用 formHTML／bindForm；原生選檔鈕藏起來（同一個 input#fFile、同一個 onchange），改用「＋ 加檔案」的標籤。
   * 沒有「要簽名」開關：要不要簽是依同仁單位算的（logic.js mustSign），公告本身沒有這個欄位。 */
  function formSummary(d) {
    var n = d.units.length;
    return (d.publishOn ? L.fmtMD(d.publishOn) : '未填日期') + ' 上架・' + (n === 0 ? '還沒選對象' : n === 3 ? '發給全部' : '發給' + d.units.map(function (u) { return own(L.UNIT_NAME, u); }).join('、'));
  }
  function embedFormHTML() {
    if (!a.draft) startEdit(null);
    var d = a.draft, all = d.units.length === 3;
    return '<div class="bf" data-role="bf">' +
      '<div class="bf-bar"><div class="bf-msg"><div class="bf-hint">' + (a.edit ? '修改後按「儲存修改」；不想改了按「取消編輯」。' : '寫好後按上架，選了未來的上架日會先排定。') + '</div>' +
      '<div class="bf-sum" id="fSum"></div><div class="err" id="fErr"></div></div>' +
      '<div class="bf-btns">' + (a.edit ? '<button type="button" class="btn ghost" id="fCancel">取消編輯</button>' : '') +
      '<button type="button" class="btn primary" id="fSave">' + (a.edit ? '儲存修改' : '上架公告') + '</button></div></div>' +
      '<div class="bf-cols"><div class="bf-card bf-main">' +
      '<label class="f" for="fTitle">標題 *</label><input class="inp" id="fTitle" maxlength="60">' +
      '<label class="f" for="fBody">內容</label><textarea class="inp" id="fBody" maxlength="' + L.BODY_MAX + '"></textarea>' +
      '<label class="f">附件<small>Word／PDF／Excel，最多 ' + L.MAX_FILES + ' 個，單檔 20MB 以內</small></label>' +
      '<div class="files" style="margin:4px 0">' + a.files.map(function (f, i) {
        return '<div class="file">' + UI.ficon(f.type) + '<span class="fn">' + esc(f.name) + '</span><span class="fs">' + L.fmtSize(f.size) + '</span><button type="button" class="btn ghost small" data-rmf="' + i + '">移除</button></div>';
      }).join('') + '</div>' +
      (a.files.length < L.MAX_FILES ? '<div class="bf-addrow"><input type="file" id="fFile" class="bf-file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx"><label class="bf-add" for="fFile">＋ 加檔案</label></div>' : '<div class="hint" style="margin:4px 0 0">已達 ' + L.MAX_FILES + ' 個附件上限</div>') +
      (a.upMsg ? '<div class="upbar" id="upMsg"></div>' : '') + '</div>' +
      '<div class="bf-card bf-side"><h4>發給誰、怎麼發</h4>' +
      '<label class="f">對象 *<small>顯示給哪些單位，可複選</small></label><div class="chk"><label><input type="checkbox" id="uAll"' + (all ? ' checked' : '') + '> 全部</label>' +
      L.UNITS.map(function (u) { return '<label><input type="checkbox" class="uOne" value="' + u.id + '"' + (d.units.indexOf(u.id) >= 0 ? ' checked' : '') + '> ' + u.name + '</label>'; }).join('') + '</div>' +
      '<label class="bf-tg" for="fPin"><span><b>置頂</b><small>固定在公告列表最上面</small></span><input type="checkbox" id="fPin"' + (d.pinned ? ' checked' : '') + '></label>' +
      '<div class="row dates"><div><label class="f" for="fPub">上架日 *</label><input class="inp" type="date" id="fPub"></div>' +
      '<div><label class="f" for="fExp">到期日（自動下架）</label><input class="inp" type="date" id="fExp"></div></div>' +
      '<div class="hint" style="margin:6px 0 0">到期日留空＝不自動下架，需手動下架。</div></div>' +
      '</div></div>';
  }
  function bindFormSummary(s) {
    var box = s.querySelector('[data-role="bf"]'), d = a.draft;
    if (!box) return;
    var upd = function () { var el = box.querySelector('#fSum'); if (el) el.textContent = formSummary(d); };
    upd();
    box.addEventListener('input', upd); box.addEventListener('change', upd);
  }
  function bindForm(s) {
    var d = a.draft, q = function (id) { return s.querySelector('#' + id); };
    q('fTitle').value = d.title; q('fBody').value = d.body; q('fPub').value = d.publishOn; q('fExp').value = d.expiresOn;
    q('fTitle').formOf = d;   // 記下這張表單是哪一份草稿的（typing() 用）
    if (a.upMsg) q('upMsg').textContent = a.upMsg;
    q('fTitle').oninput = function () { d.title = this.value; };
    q('fBody').oninput = function () { d.body = this.value; };
    q('fPub').oninput = function () { d.publishOn = this.value; };
    q('fExp').oninput = function () { d.expiresOn = this.value; };
    q('fPin').onchange = function () { d.pinned = this.checked; };
    var ones = Array.prototype.slice.call(s.querySelectorAll('.uOne'));
    var sync = function () { d.units = ones.filter(function (c) { return c.checked; }).map(function (c) { return c.value; }); q('uAll').checked = d.units.length === 3; };
    q('uAll').onchange = function () { var on = this.checked; ones.forEach(function (c) { c.checked = on; }); sync(); };
    ones.forEach(function (c) { c.onchange = sync; });
    s.querySelectorAll('[data-rmf]').forEach(function (b) { b.onclick = function () { if (a.saving) return; a.files.splice(+b.dataset.rmf, 1); render(); }; });
    // a.draft !== d＝這張表單的草稿已經存掉或換掉（a.files 不再是它的）：什麼都不送，改畫成現在的狀態
    var stale = function () { if (a.draft === d) return false; if (a.data) render(); return true; };
    if (q('fFile')) q('fFile').onchange = function (e) { if (!stale()) upload(Array.prototype.slice.call(e.target.files)); };
    if (q('fCancel')) q('fCancel').onclick = function () { a.edit = null; a.draft = null; a.files = []; a.tab = 'posts'; if (a.expand) forgetReceipts(a.expand); render(); };
    if (a.embed) bindFormSummary(s);
    // 儲存途中重畫表單：新畫的鈕一樣停用
    if (a.saving) { q('fSave').disabled = true; q('fSave').textContent = '儲存中…'; lockFiles(true); }
    q('fSave').onclick = function () {
      if (a.saving || stale()) return;                    // 儲存中（含存完重抓清單）不重送
      // 表單開著的時候，這則才傳回「結果不明」：表單內容可能比後端舊，不送
      if (a.edit && (a.unsure[a.edit] || 0) !== a.seen) { q('fErr').textContent = '這則上一次寫入沒有收到結果，這張表單可能是舊內容。請按「取消」後重新點「編輯」'; return; }
      if (a.up.n) { q('fErr').textContent = '附件還在上傳，傳完再按一次'; return; }
      var post = Object.assign({ id: a.edit || undefined, files: a.files.slice() }, d);
      var bad = L.postProblem(post); if (bad) { q('fErr').textContent = bad; return; }
      a.saving = true; a.savingId = post.id || '';
      var done = UI.busy(q('fSave'), '儲存中…'), wasEdit = !!post.id, rid = a.reqId;
      lockFiles(true);
      var finish = function () {
        done(); a.saving = false;
        var b = UI.$('fSave');                                  // 途中重畫過的話，畫面上是另一顆鈕
        if (b) { b.disabled = false; b.textContent = a.edit ? '儲存修改' : '上架公告'; }
        lockFiles(false);
      };
      var send = function () {
      var t0 = ticks(), snap = JSON.parse(JSON.stringify(post));   // 重送要逐字相同：送出當下留快照
      var had = post.id ? undefined : hadBy[rid] || (hadBy[rid] = postIds());   // 新增：認回應編號用（見 sentPost）
      var mine0 = { post: snap, reqId: rid, by: who(), at: t0, had: had };
      var earlier = [a.lost[post.id], a.lostNew, a.pend].filter(function (x) { return x && x.reqId === rid; })[0];   // 同一個 reqId 之前送過、還沒確定的那次
      remember(mine0);                                        // 送出當下就記：回應回來前整頁重載也救得到
      API.admin('savePost', { post: post, reqId: rid }).then(function (r) {
        a.savingId = '';   // 回應到了（不論成敗）：之後只剩重抓清單，不用再擋置頂／上下架
        if (r.ok && !sentPost(r.data, post.id, had)) r = { ok: false, code: 'BAD_DATA' };
        if (!r.ok) {
          var lost = !REFUSED[r.code];
          if (lost) {
            if (post.id) a.lost[post.id] = mine0; else a.lostNew = mine0;
            if (a.draft === d) a.pend = mine0;
          } else if (earlier) remember(earlier);              // 這次被回絕，不代表之前那次沒寫：留著
          else forget(rid);                                   // 明確回絕＝確定沒寫
          if (lost && post.id) {
            a.unsure[post.id] = (a.unsure[post.id] || 0) + 1;
            if (a.draft === d) a.seen = a.unsure[post.id];   // 原表單再按一次是安全的：內容沒改就是同一份、同一個 reqId
          }
          finish();
          if (r.code !== 'AUTH') {
            var er = UI.$('fErr');
            if (er && a.draft === d) er.textContent = lost ? '沒有收到儲存結果，可能已經存好了。留在這一頁直接再按一次就好，不會重複' : r.message;
            else UI.toast(lost ? '剛才那則沒有收到儲存結果，可能已經存好了，請看清單確認' : '剛才那則沒有存成功：' + r.message);   // 已經離開那張表單（取消、改編輯別則）
          }
          if (lost) { a.dirty = true; refresh(); }
          return;
        }
        [a.lost[r.data.post.id], a.lostNew, a.pend].forEach(function (rec) { if (rec && rec.reqId === rid) clearRec(rec); });
        forget(rid);
        // 先把存好的內容（含附件）寫回手上的清單：清單重抓失敗時，再點「編輯」帶到的也不會是舊附件
        if (a.data) a.data.posts.forEach(function (x) { if (x.id === r.data.post.id) Object.assign(x, r.data.post); });
        var st = r.data.post.status.state;
        // 回應回來時人可能已經離開那張表單：提示要講是「剛才那則」；畫面上若是別則的草稿，不清、不跳頁。
        // 同一則（含取消後又點開它）照舊清掉：那份草稿是存檔前的內容，再存會把剛存的附件蓋掉
        var left = a.draft !== d, mine = !left || a.edit === r.data.post.id;
        var savedMsg = (left ? '剛才那則' : '') + (st === 'off' ? '已儲存（這則目前是下架狀態）' : wasEdit ? '已儲存' : st === 'plan' ? '已排定，' + L.fmtMD(r.data.post.publishOn) + ' 上架' : '已上架');
        UI.toast(savedMsg);
        if (mine) {   // 管理系統「新增公告」分頁：存完留在空白表單；其他（含從公告管理點編輯）回公告管理
          a.edit = null; a.draft = null; a.files = []; a.tab = a.embed === 'new' ? 'new' : 'posts'; a.filter = st;
          if (a.embed) a.expand = null;                      // 嵌入的公告管理：面板收起來
        }
        a.dirty = true;
        dropReceipts();                                      // 改了對象，名單可能變：清單重抓失敗也不能留存檔前的
        load().then(function (got) {
          finish();
          if (got && !got.ok && got.code !== 'AUTH') {
            UI.toast(savedMsg + '，但清單沒有更新成功，請重新整理');   // 清單的錯誤訊息不能蓋掉「已經存好」
            if (a.data && UI.sheetOpen() && !typing()) render();   // 舊表單還留在畫面上：改畫成現在的狀態
          }
        }, function (e) { finish(); console.error(e); });      // 畫清單時出錯也要解鎖，否則之後都存不了
      });
      };
      // 結果還沒確定的那次：這張表單自己的；新公告換了一張表單重打時，是上一張的
      var pend = a.pend || (!post.id && a.lostNew) || null, own = pend === a.pend;
      if (!pend || (own && JSON.stringify(pend.post) === JSON.stringify(post))) return send();
      var stop = function (msg) { finish(); var er = UI.$('fErr'); if (er && a.draft === d) er.textContent = msg; else UI.toast(msg); };
      // 內容改過就不能拿同一個 reqId 直接送（原請求晚到會蓋回去）：先把上一次確認下來
      settle(pend, own ? '確認後會先存入上一次的內容，再存這次的修改。' : '確認後只存入上一次那則，這次打的內容先不送。').then(function (s) {
        if (!s.ok) { if (s.code === 'AUTH') return finish(); return stop(whyNot(s, '上一次儲存的結果還沒確定，這次先不送。請稍後再按一次')); }
        if (!own) {                                             // 別張表單送過的新公告：先讓主管看清單，免得同一則建兩次
          refresh();
          return stop(s.data ? '上一次按上架的公告已確認建立。請先到清單確認，還要再新增一則就再按一次' : '上一次按上架的結果一直沒有確定。請先到清單確認有沒有那一則，要新增就再按一次');
        }
        if (s.data && !post.id) { post.id = s.data.post.id; a.savingId = post.id; if (a.draft === d) a.edit = post.id; }   // 上一次已建立：這次改成編輯那一則
        if (post.id) { rid = newReqId(); if (a.draft === d) a.reqId = rid; }   // 換新 reqId；還是新公告（等超過上限、不知道建了沒）就沿用，後端才擋得住重複
        send();
      }).then(null, function (e) { finish(); console.error(e); });
    };
  }
  function readB64(file) {
    return new Promise(function (ok, no) {
      var fr = new FileReader();
      fr.onload = function () { ok(String(fr.result).split(',')[1] || ''); };
      fr.onerror = function () { no(fr.error); };
      fr.readAsDataURL(file);
    });
  }
  function upload(picked) {
    var d = a.draft, up = a.up, errs = [], queue = [];   // 這批附件屬於選檔當下的草稿
    picked.forEach(function (f) {
      // L.fileType 查表沒有擋原型鍵：副檔名叫 constructor、__proto__ 會拿到物件而不是型別字串
      var e = typeof L.fileType(f.name) !== 'string' ? { code: 'BAD_TYPE' } :
        L.checkFiles(a.files.concat(queue).concat([{ name: f.name, size: f.size }])).filter(function (x) { return x.name === f.name; })[0];
      if (e) errs.push(f.name + '：' + ({ BAD_TYPE: '只接受 Word／PDF／Excel', TOO_BIG: '超過 20MB（' + L.fmtSize(f.size) + '）', TOO_MANY: '最多 ' + L.MAX_FILES + ' 個附件，未加入' })[e.code]);
      else queue.push(f);
    });
    var total = queue.length, i = 0;
    function next() {
      if (a.draft !== d) return;                           // 草稿換掉了（取消、改編輯別則…）：晚到的不進現在的表單，也不重畫
      if (i >= total) { up.n--; if (!up.n) a.upMsg = ''; render(); showErrs(); return; }
      var f = queue[i];
      a.upMsg = '上傳中 ' + (i + 1) + '/' + total + '：' + f.name + '（請勿關閉頁面）'; render();
      readB64(f).then(function (b64) { return API.admin('uploadFile', { name: f.name, data: b64 }); })
        .then(function (r) {
          if (a.draft !== d) return;
          if (r.ok && !sentFile(r.data, f.name)) r = { ok: false, message: '上傳結果不完整，請再傳一次' };
          if (r.ok) a.files.push(r.data); else if (r.code !== 'AUTH') errs.push(f.name + '：' + r.message);
          i++; next();
        },
          function () { errs.push(f.name + '：讀取檔案失敗'); i++; next(); });
    }
    function showErrs() { var el = UI.$('fErr'); if (el && errs.length) el.innerHTML = errs.map(esc).join('<br>'); }
    if (!total) showErrs(); else { up.n++; next(); }
  }

  /* ---------- 同仁名單 ---------- */
  function staffHTML() {
    var st = a.data.staff;
    var sy = a.sync, syHTML = '';
    if (sy) {
      syHTML = '<div class="upbar" style="margin-top:10px">' +
        '各來源在職人數：' + Object.keys(sy.counts || {}).map(function (k) { return esc(k) + ' ' + sy.counts[k] + ' 人'; }).join('、') + '<br>' +
        '新增 ' + sy.added.length + ' 人' + (sy.added.length ? '：' + sy.added.map(esc).join('、') : '') +
        (sy.adopted ? '<br>已對應既有名單 ' + sy.adopted + ' 人' : '') +
        (sy.relinked && sy.relinked.length ? '<br>打卡同步來的那筆已刪除，改接到手動新增的同名同仁（之後可用打卡綁定的 LINE 自動登入）：' + sy.relinked.map(esc).join('、') + '<br>　如果其實是不同人：先刪掉這位，只手動加回舊同仁（用他原本的單位）並按一次同步，之後再新增這位新同仁' : '') +
        (sy.moved && sy.moved.length ? '<br>依主店判定調整：' + sy.moved.map(esc).join('、') : '') +
        (sy.left.length ? '<br>⚠️ 打卡系統已離職、但仍在佈告欄名單（請自行決定是否刪除）：' + sy.left.map(function (x) { return esc(x.name) + '（' + own(L.STAFF_UNIT_NAME, x.unit) + '）'; }).join('、') : '') +
        (sy.errors.length ? '<br>❌ ' + sy.errors.map(esc).join('<br>❌ ') : '') + '</div>';
    }
    // G3：STAFF_SOURCE=dzy（同仁名單改讀管理系統）時沒有「打卡同步」按鈕，也沒有主店判定說明；名單由管理系統每小時同步
    var top = a.data.staffSource === 'dzy'
      ? '<div class="panel"><h4>同仁名單來源：管理系統</h4><div class="hint" style="margin:0">新人、離職、改名、單位調整都在「管理系統 → 同仁名單」處理，這裡每小時自動同步（不需要也沒有手動同步按鈕）。要新增管理系統以外的同仁，用下面的「新增同仁」。</div></div>'
      : '<div class="panel"><h4>從打卡系統同步</h4><div class="hint" style="margin:0 0 8px">讀取小辛辣光復店、央廚、墨竹亭金山店、墨竹亭光復店、墨竹亭六張犁店、總部打卡系統的在職名單，自動加入缺少的同仁（只讀取，不會改動打卡系統）。同一人在兩家以上時，依 Eason 判定的主店只留一筆；總部同仁要先由 Eason 判定歸哪一組才會同步。小辛辣美村、南昌請手動新增。</div>' +
      '<button class="btn ghost" id="syncBtn">↻ 從打卡系統同步</button>' + syHTML + '</div>';
    return top +
      '<div class="panel"><h4>新增同仁</h4><div class="row"><input class="inp" id="sName" placeholder="姓名（全名）" maxlength="20">' +
      '<select class="inp" id="sUnit">' + L.STAFF_UNITS.map(function (u) { return '<option value="' + u.id + '">' + u.name + '</option>'; }).join('') + '</select>' +
      '<select class="inp" id="sStore"' + (L.STORES[L.STAFF_UNITS[0].id] ? '' : ' hidden') + '><option value="">選門市</option>' + L.STORES.mzt.map(function (x) { return '<option>' + x + '</option>'; }).join('') + '</select></div>' +
      '<div class="err" id="sErr"></div><div style="height:10px"></div><button class="btn primary" id="sAdd">新增</button></div>' +
      L.STAFF_UNITS.map(function (u) {
        var ppl = st.filter(function (s) { return s.unit === u.id; });
        return '<div class="panel"><h4><span class="tag ' + (u.id.indexOf('hq-') === 0 ? 'hq' : u.id) + '">' + u.name + '</span> ' + ppl.length + ' 人</h4>' + (ppl.map(function (s) {
          var stores = own(L.STORES, s.unit);
          var stSel = stores ? '<select class="inp stSel" data-st="' + esc(s.id) + '" style="width:auto;padding:4px 6px">' + (stores.indexOf(s.store) < 0 ? '<option value="" disabled selected>未分店</option>' : '') +
            stores.map(function (x) { return '<option' + (x === s.store ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select>' : '';
          return '<div class="arow" style="display:flex;align-items:center;gap:8px;padding:8px 0;flex-wrap:wrap"><span style="flex:1">' + esc(s.name) + ' <small style="color:var(--sub)">' +
            (s.locked ? '<span class="lockmark">🔒 已鎖定</span>' : s.hasPin ? '已設密碼' : s.codeExp ? '啟用碼 ' + L.fmtMD(L.today(new Date(s.codeExp))) + ' 前有效' : '未設密碼') + '</small></span>' +
            stSel + (s.hasPin ? '<button class="btn ghost small" data-rp="' + esc(s.id) + '">重設密碼</button>' :
              '<button class="btn ghost small" data-ic="' + esc(s.id) + '">' + (s.codeExp ? '重新產生啟用碼' : '產生啟用碼') + '</button>') +
            '<button class="btn ghost small" data-del="' + esc(s.id) + '">刪除</button></div>';
        }).join('') || '<div class="hint">尚無同仁</div>') + '</div>';
      }).join('') +
      '<div class="hint">總部三組都看得到全部公告；總部鼎兆元只簽「全部」，總部墨竹亭／小辛辣只簽自己品牌的公告。名單頁只顯示遮罩姓名（例：陳O安）。應讀人數＝公告單位內目前名單上的同仁；刪除同仁後，他的簽名紀錄保留，但不再計入人數。</div>';
  }

  /* ---------- 複製文字（clipboard 不可用時退回手動複製） ---------- */
  // still：非同步失敗後走退路前再問一次「這份文字還能用嗎」，不能用回 null（不複製、不顯示）
  /* 複製相關的訊息分兩樣、分開放、互不蓋掉。
   * (i) 剪貼簿警告（變數 spoil、元素 .copy-warn）：不能用的名單或啟用碼訊息寫進了剪貼簿（下表的「名單」兩者都算；
   *     啟用碼只換提示文字與訊息代號 code*，狀態怎麼走完全相同）。
   *     無＝沒有這回事；待補寫＝舊名單可能還在，之後點畫面／回到這一頁會再寫一次提示文字；
   *     過期＝同樣可能還在，但補寫額度用完不再補寫；已清掉＝已換成提示文字，訊息留到按「知道了」。
   *
   *     事件 ＼ 目前狀態                     無        待補寫            過期      已清掉
   *     名單寫進去了但已不能用               待補寫    待補寫（重新算）  待補寫    待補寫
   *     之後一次複製確認成功                 無        無                無        無
   *     補寫成功                             —         已清掉            —         —
   *     改寫卡超過 10 分鐘後才成功           —         —                 已清掉    —
   *     手動複製畫面到期後按複製（寫提示）   無        已清掉            已清掉    已清掉
   *     補寫被拒                             —         待補寫            —         —
   *     改寫／補寫的寫入被拒當下（能不能走   不寫      額度還有且沒有另  不寫      不寫
   *     傳統複製）                                     一次複製在路上、
   *                                                    工作階段沒換才寫
   *     另一次複製還在路上時發現舊名單       —         先不送改寫；那次沒成才補寫，成了就回到「無」
   *     補寫額度用完（left 歸零；left 只減   —         過期              —         —
   *     不增）
   *     有複製正在寫的時候點畫面／回到頁面   無        待補寫（略過）    過期      已清掉
   *     整頁重載（切管理系統分頁、後端搬家） 無        待補寫（逾期→過期） 過期    已清掉
   *     按「知道了」                         —         無                無        無
   *     複製沒成／還沒結果、超過 10 秒、切換公告、清單重抓、面板開關、重畫     一律不變
   *     分頁儲存區不能用時，整頁重載後一律回到「無」。
   *
   * (ii) 短暫提示（.copy-note）：只有「超過 10 秒還沒完成」。該次複製一有結果（或按它的「知道了」）就收，不影響 (i)。 */
  var MAYBE_OLD = '剪貼簿裡可能是舊名單，請不要貼上。請回到公告再按一次複製。';
  // 訊息一律用代號查這張表（儲存區只放代號，讀回來的字串不會上畫面）
  var SPOIL_TEXT = Object.assign(map(), {
    maybe: MAYBE_OLD,
    late: '剛才那次複製太晚完成，名單已經不能用：剪貼簿已換成提示文字。請回到公告再按一次複製。',
    done: '已清掉剪貼簿裡的舊名單',
    codeMaybe: '剪貼簿裡可能是啟用碼訊息，請不要貼到別處。要給同仁請到同仁名單重新產生一組。',
    codeLate: '剛才那次複製太晚完成：剪貼簿已換成提示文字。要給同仁請到同仁名單重新產生啟用碼。',
    codeDone: '已清掉剪貼簿裡的啟用碼訊息'
  });
  function codeSpoil(msg) { return msg.indexOf('code') === 0; }
  var copying = 0, copySeq = 0, spoil = null, watching = false;   // copying＝正在寫進剪貼簿的正常內容筆數；copySeq＝第幾次按複製
  /* 所有由程式寫剪貼簿的路都走這裡。writeText 送出後收不回來；被拒後要改走傳統複製的那一刻，一律用 still 再問一次，
   * 正常內容另外要求「之後沒有又按別的複製」。回 null＝這份不能用了、沒寫；回 undefined＝被後來的複製取代、不用再提 */
  function copyText(t, still) {
    if (t === EXPIRED_TEXT || t === CODE_GONE_TEXT) return writeClip(t, still);
    var n = ++copySeq;
    var latest = function () { return n === copySeq && (!still || still()); };
    copying++;
    return writeClip(t, latest).then(function (ok) {
      copying--;
      if (ok) endSpoil();                                        // 寫成功＝舊的已被蓋掉
      else if (!copying && spoil && spoil.deferred) { spoil.deferred = false; retrySpoil(); }   // 讓路的補寫現在補上
      return !ok && n !== copySeq ? undefined : ok;
    });
  }
  function writeClip(t, still) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t).then(function () { return true; }, function () { return still && !still() ? null : legacyCopy(t); });
    return Promise.resolve(legacyCopy(t));
  }
  function legacyCopy(t) {
    try {
      var had = document.activeElement, ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); ta.remove();
      if (had && had.focus) had.focus();                     // 晚到的改寫可能發生在打字中：焦點還回去
      return ok;
    } catch (e) { return false; }
  }
  // at＝這份名單讀回來的時間；有給就代表會過期：停在這個畫面超過 5 分鐘就把文字收掉，複製當下也再查一次
  function showText(t, at) {
    var s = UI.sheet('<div class="bar act"><b>請手動複製</b><button id="stBack">返回</button></div><div class="body"><div class="hint" style="margin:0 0 8px">這支手機不支援自動複製，請長按下方文字全選後複製。</div><textarea class="inp" style="min-height:180px" readonly></textarea></div>', false, true);   // keep：同一次複製的延續
    var ta = s.querySelector('textarea'), live = session();
    ta.value = t; ta.select();
    s.querySelector('#stBack').onclick = function () { render(); };
    if (!at) {                                               // 啟用碼訊息（沒有時效）：工作階段換掉後按複製，交出去的是提示文字
      ta.oncopy = function (e) {
        if (live()) {                                        // 自己按出來的新內容（沒選到字就沒寫進去，不算）
          if (typeof ta.selectionStart !== 'number' || ta.selectionStart !== ta.selectionEnd) endSpoil();
          return;
        }
        e.preventDefault(); if (e.clipboardData) { e.clipboardData.setData('text/plain', CODE_GONE_TEXT); if (spoil) cleared(spoil, codeSpoil(spoil.msg) ? 'codeDone' : 'done'); }
        ta.value = CODE_GONE_TEXT;
      };
      return;
    }
    var expire = function () { ta.value = EXPIRED_TEXT; s.querySelector('.hint').textContent = '名單超過 5 分鐘，已經收起來。請按「返回」，重新讀取後再複製。'; };
    var timer = setTimeout(expire, Math.max(0, COPY_MS - age(at)) + 1000);
    ta.oncopy = function (e) {
      if (age(at) <= COPY_MS && live()) {                    // 自己按出來的新名單（沒選到字就沒寫進去，不算）
        if (typeof ta.selectionStart !== 'number' || ta.selectionStart !== ta.selectionEnd) endSpoil();
        return;
      }
      e.preventDefault(); if (e.clipboardData) { e.clipboardData.setData('text/plain', EXPIRED_TEXT); if (spoil) cleared(spoil, codeSpoil(spoil.msg) ? 'codeDone' : 'done'); }
      expire();
    };
    UI.onLeave(function () { clearTimeout(timer); });
  }
  // 兩種訊息掛在 body 上（清單重畫洗不掉），同一個容器往上疊；各有各的元素與「知道了」
  var msgs = null, warnBox = null, noteBox = null, slowCopies = 0;
  function msgBox(cls, role, onOk) {
    if (!msgs) { msgs = document.createElement('div'); msgs.className = 'copy-msgs'; document.body.appendChild(msgs); }
    var box = document.createElement('div'); box.className = cls; box.setAttribute('role', role);
    box.innerHTML = '<span></span><button type="button" class="btn ghost small">知道了</button>';
    msgs.appendChild(box);
    box.querySelector('button').onclick = onOk;
    return box;
  }
  // (i) 只有下面幾個函式動它
  function showSpoil() {
    if (!warnBox) warnBox = msgBox('copy-warn', 'alert', endSpoil);      // 按「知道了」＝不要再補寫
    warnBox.querySelector('span').textContent = SPOIL_TEXT[spoil.msg];
  }
  function cleared(job, code) { job.state = 'cleared'; job.msg = code; showSpoil(); saveSpoil(); }
  function endSpoil() { spoil = null; if (warnBox) { warnBox.remove(); warnBox = null; } saveSpoil(); }
  /* 補寫的額度 spoil.left（毫秒）只減不增：有事件寫回時扣掉活著的時間（age() 取大），重載後再跟牆上期限 until 取小。
   * 時鐘沒被往回調時，補寫最多到頁面活著累計 10 分。時鐘被往回調時可能更久（沒寫回就沒了、裝置睡眠、頁面沒開著） */
  function charge() {
    if (!spoil || spoil.state !== 'pending') return;
    spoil.left -= age(spoil.seen); spoil.seen = stamp();
    if (!(spoil.left > 0)) { spoil.left = 0; spoil.state = 'expired'; }
  }
  /* (i) 另存分頁儲存區：管理系統切分頁是整頁重載（只換框的網址），警告與待補寫要留著。
   * 只存狀態、訊息代號、起算、牆上期限、剩餘額度，不存名單或任何姓名。
   * 嵌入版的鍵帶框代號（window.name），獨立網址用固定鍵。存不了就只靠記憶體 */
  var CLIP_KEY = 'dzyb_clip';
  function clipKey() {
    try { if (window.parent === window) return CLIP_KEY; var id = frameId(); return id ? CLIP_KEY + '_' + id : ''; } catch (e) { return ''; }
  }
  // 每次狀態變動、補寫事件、頁面要收掉或藏起來時呼叫：先扣額度再寫回
  function saveSpoil() {
    charge();
    var key = clipKey();
    if (!key) return;
    try {
      if (!spoil) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify({ state: spoil.state, msg: spoil.msg, at: spoil.at, until: spoil.until, left: Math.floor(spoil.left) }));
    } catch (e) {
      // 清不掉就改寫成「已結束」（沒有訊息代號，還原時丟掉）；寫不進去就刪掉舊的（留著會把額度帶回來）。兩個都失敗才放棄
      try { if (!spoil) sessionStorage.setItem(key, '{"state":"ended"}'); else sessionStorage.removeItem(key); } catch (e2) {}
    }
  }
  // 頁面載入時還原。讀回來的當不可信輸入：不認得的訊息代號整筆丟掉；欄位型別或組合不對、起算時間在未來（時鐘往回調）
  // 一律當期限已過＝只留警告、不補寫。判完一律寫回，寫得進去的話下次重載沿用過期
  function restoreSpoil() {
    var key = clipKey(), r = null;
    if (!key) return;
    try { var raw = sessionStorage.getItem(key); if (raw === null) return; r = JSON.parse(raw); } catch (e) {}
    if (!obj(r) || !str(r.msg) || !SPOIL_TEXT[r.msg]) return saveSpoil();   // spoil 是 null＝清掉這筆
    var sane = num(r.at) && num(r.until) && num(r.left) && r.left >= 0 && r.left <= SPOIL_MS && r.until - r.at <= SPOIL_MS &&
      (r.msg === 'maybe' || r.msg === 'codeMaybe' ? r.state === 'pending' || r.state === 'expired' : r.state === 'cleared');
    var state = sane ? r.state : 'expired', left = 0;
    if (state === 'pending') {
      var now = Date.now();
      left = r.at <= now ? Math.min(r.left, r.until - now) : 0;   // 頁面沒活著的那段以牆上時間為準；往回調也加不回 left
      if (!(left > 0)) { state = 'expired'; left = 0; }
    }
    spoil = { state: state, msg: sane ? r.msg : codeSpoil(r.msg) ? 'codeMaybe' : 'maybe', at: sane ? r.at : 0, until: sane ? r.until : 0, left: left, seen: stamp() };
    showSpoil();
    watchSpoil();
    saveSpoil();
  }
  // (ii)
  function hideNote() { if (noteBox) { noteBox.remove(); noteBox = null; } }
  function slowCopy(n) {
    slowCopies += n;
    if (!slowCopies) return hideNote();
    if (n < 0) return;
    if (!noteBox) noteBox = msgBox('copy-note', 'status', hideNote);
    noteBox.querySelector('span').textContent = '複製還沒完成，請先不要貼上；完成後這裡會告訴你。';
  }
  // 不能用的名單已經寫進剪貼簿、收不回來：再寫一次蓋掉。改寫沒成就留著「請不要貼上」，
  // 之後使用者點畫面或回到這一頁時再補寫（頁面失焦時瀏覽器會拒絕寫剪貼簿）。
  // 補寫額度 10 分鐘（從發現舊名單寫進去那一刻起算）：更久以後剪貼簿多半是使用者別處複製的東西，不該蓋。上限的條件見 charge 上方
  function spoilCopy(code) {                                 // code＝寫進去的是啟用碼訊息（不是名單）
    var now = Date.now(), job = spoil = { state: 'pending', msg: code ? 'codeMaybe' : 'maybe', at: now, until: now + SPOIL_MS, left: SPOIL_MS, seen: stamp() };
    showSpoil();
    saveSpoil();
    watchSpoil();
    // 另一次複製還在路上：現在送改寫會排在它後面、把新內容蓋掉。等它：成功就沒事了，沒成再補寫
    if (copying) job.deferred = true; else writeSpoil(job, 'late');
  }
  function writeSpoil(job, done) {
    // 寫入被拒、要改走傳統複製的那一刻：還是這次發寫入時的工作階段、同一份工作、沒按知道了或補寫成功、額度還有、沒有另一次複製在路上
    var live = session(), code = codeSpoil(job.msg);
    var still = function () {
      charge();
      if (copying) job.deferred = true;
      return live() && spoil === job && job.state === 'pending' && !copying;
    };
    copyText(code ? CODE_GONE_TEXT : EXPIRED_TEXT, still).then(function (ok) {
      if (spoil !== job || job.state === 'cleared') return;  // 期間有新的成功複製、按了「知道了」、又有新的舊名單，或別次已經補寫成功
      if (ok) return cleared(job, !code ? done : done === 'late' ? 'codeLate' : 'codeDone');
      saveSpoil();
    });
  }
  function retrySpoil() {
    if (!spoil || spoil.state !== 'pending') return;
    saveSpoil();                                             // 扣額度、寫回；用完就變過期，警告照舊留著
    if (spoil.state === 'pending' && !copying && document.visibilityState !== 'hidden') writeSpoil(spoil, 'done');
  }
  // click 用冒泡階段：複製鈕自己的處理先跑，有新的複製在寫就不補寫
  function watchSpoil() {
    if (watching) return;
    watching = true;
    document.addEventListener('click', retrySpoil);
    document.addEventListener('visibilitychange', retrySpoil);
    window.addEventListener('focus', retrySpoil);
    window.addEventListener('pagehide', saveSpoil);        // 整頁重載／換掉之前把活著的時間扣進去
  }

  // 啟用碼只顯示這一次（後端只存雜湊）：主管當面告訴同仁、或複製貼到私訊
  function showCode(name, d) {
    var until = L.fmtMD(L.today(new Date(d.exp)));
    var msg = name + ' 你好，你的「鼎兆元電子佈告欄」啟用碼：' + d.code + '（' + until + ' 前有效，只能用一次）。\n打開 https://dzy-bulletin.github.io → 選你的名字 →「第一次使用／主管給了啟用碼」→ 輸入啟用碼並設定自己的 4 位數密碼。';
    var s = UI.sheet('<div class="bar act"><b>' + esc(name) + ' 的啟用碼</b><button id="cdBack">完成</button></div><div class="body">' +
      '<div id="codeVal" style="font-size:calc(2.2rem * var(--fz));font-weight:700;letter-spacing:.3em;text-align:center;margin:8px 0">' + esc(d.code) + '</div>' +
      '<div class="hint" style="margin:0 0 10px">' + until + ' 前有效、只能用一次，輸錯 3 次作廢。<b>這組碼只顯示這一次</b>，關掉就看不到了（忘了就再產生一組，舊的會作廢）。請只告訴本人。</div>' +
      '<button class="btn primary" id="cdCopy">複製給同仁的訊息</button></div>');
    s.querySelector('#cdCopy').onclick = function () {
      var live = session();
      copyText(msg, live).then(function (ok) {
        if (ok === undefined) return;
        // 工作階段已經換掉：同名單那條路——不說已複製、不叫出手動畫面；寫成了就改寫成提示文字並警告
        if (!live()) { if (ok) spoilCopy(true); else UI.toast('剛才沒有複製成功'); return; }
        if (ok) UI.toast('已複製，請私訊給本人'); else showText(msg);
      });
    };
    s.querySelector('#cdBack').onclick = function () { a.dirty = true; load(true); };
  }

  /* ---------- 事件 ---------- */
  function act(btn, action, payload, okMsg, confirmMsg) {
    var id = payload.postId;
    // 下架一律放行（緊急下架不能等；後端儲存不動上下架欄位，晚寫入蓋不回去）。
    // 置頂會被晚寫入蓋掉、重新上架會把還沒確定的舊內容推給同仁：這兩個照擋
    var hold = !(action === 'setPublished' && payload.on === false);
    // 這則的儲存還在送：現在改，會被那次儲存稍後的寫入蓋掉
    if (hold && id && a.saving && a.savingId === id) { UI.toast('這則還在儲存中，請等結果出來再按一次'); return; }
    var rec = hold && id && a.lost[id];
    // 正在確認上一次儲存（多半是剛按了編輯）：這時改置頂，接著開出來的表單會帶舊的置頂狀態蓋回去
    if (rec && rec.busy) { UI.toast('這則上一次儲存的結果還沒確定，請稍後再按一次'); return; }
    if (confirmMsg && !confirm(confirmMsg)) return;
    var done = UI.busy(btn, '…');
    var go = function () { API.admin(action, payload).then(function (r) {
      done();
      if (r.ok && payload.postId && !sentPost(r.data, payload.postId)) r = { ok: false, code: 'BAD_DATA' };   // 置頂／上下架回的不是這一則
      if (!r.ok) {
        if (r.code === 'AUTH') return;
        if (!payload.postId || REFUSED[r.code]) { UI.toast(r.message); return; }
        a.unsure[payload.postId] = (a.unsure[payload.postId] || 0) + 1;   // 置頂／上下架可能已經改了：編輯前要重讀
        UI.toast('沒有收到結果，可能已經改好了，請看清單確認');
        a.dirty = true; refresh(); return;
      }
      if (okMsg) UI.toast(okMsg);
      a.dirty = true;
      if (a.embed && action === 'setPublished') a.expand = null;   // 嵌入的面板：上下架後這則離開目前分類，面板一起收
      load(true);                                                  // 回條在 setData 一起作廢、開著的面板重抓
    }); };
    if (!rec) return go();
    // 這則有結果不明的儲存：先確認下來再改，否則那次晚寫入會把置頂蓋回去
    settle(rec).then(function (s) {
      if (!s.ok) { done(); if (s.code !== 'AUTH') UI.toast(whyNot(s, '這則上一次儲存的結果還沒確定，請稍後再按一次')); return; }
      if (s.data) okMsg = '上一次按儲存的內容已確認存好；' + okMsg;
      go();
    }).then(null, function (e) { done(); console.error(e); });
  }
  function codeAct(btn, action, st) {
    var done = UI.busy(btn, '…');
    API.admin(action, { staffId: st.id }).then(function (r) {
      done();
      if (!r.ok) { if (r.code !== 'AUTH') UI.toast(r.message); return; }
      var d = r.data;   // 回的要是這一位的啟用碼，不然會把別人的碼交給他
      if (!(obj(d) && obj(d.staff) && d.staff.id === st.id && str(d.code) && str(d.exp))) { UI.toast('沒有收到結果，可能已經改好了，請看清單確認'); a.dirty = true; refresh(); return; }
      showCode(st.name, d);
    });
  }
  function find(id) { return a.data.posts.filter(function (p) { return p.id === id; })[0]; }
  // 開編輯表單。這則有過結果不明的寫入時，手上的清單不能信：先把沒確定的儲存確認下來、讀到最新的，任何一步沒成就不開
  function editPost(btn, id) {
    var rec = a.lost[id];
    if (!a.unsure[id] && !rec && !a.old) { startEdit(find(id)); render(); return; }
    if (a.reading[id]) return;
    a.reading[id] = true;
    var done = UI.busy(btn, rec ? '確認上一次儲存…' : '讀取最新內容…'), from = a.draft, tab = a.tab;
    var end = function () { delete a.reading[id]; done(); };
    // 等待中人已經走到別的地方（開別則、換分頁、關面板）：不把他拉回來
    var gone = function () { return a.draft !== from || a.tab !== tab || (a.embed && a.expand !== id) || !UI.sheetOpen(); };
    settle(rec).then(function (s) {
      if (!s.ok) { end(); if (s.code !== 'AUTH') UI.toast(whyNot(s, '這則上一次儲存的結果還沒確定，先不開放編輯。請稍後再按「編輯」')); return; }
      if (s.data) UI.toast('上一次按儲存的內容已確認存好');
      if (gone()) return end();                             // 重讀會重畫，關掉的面板會被叫回來
      return load(true, true).then(function (r) {
        end();
        if (gone()) return;
        var p = r && r.ok && find(id);
        if (p) { startEdit(p); render(); }
        else if (!r || r.code !== 'AUTH') UI.toast('讀不到這則的最新內容，先不開放編輯。請重新整理清單後再按「編輯」');
      });
    }).then(null, function (e) { end(); console.error(e); });
  }
  function bind(s) {
    s.querySelectorAll('[data-af]').forEach(function (b) { b.onclick = function () { a.filter = b.dataset.af; a.expand = null; render(); }; });
    s.querySelectorAll('[data-cp]').forEach(function (b) {
      b.onclick = function () {
        var p = find(b.dataset.cp), rows = a.receipts[p.id];
        if (!rows) return render();                              // 回條剛作廢、畫面還是舊的：不拿空名單去複製
        var at = a.rxAt[p.id];
        var young = function () { return age(at) <= COPY_MS; };
        var live = session();
        var here = function () { return live() && a.tab === 'posts' && a.expand === p.id && UI.sheetOpen(); };
        // 寫剪貼簿的前後都要成立：還是按下時的工作階段、名單沒超過 5 分鐘、還是同一份、人還在這一則
        var valid = function () { return young() && here() && a.receipts[p.id] === rows; };
        var again = function () {
          var old = !young() && here();
          if (here()) { forgetReceipts(p.id); keepY(render); }
          UI.toast(old ? '名單超過 5 分鐘，已重新讀取，請再按一次複製' : '剛才沒有複製成功，請再按一次複製');
        };
        // 面板一直開著名單會舊：超過 5 分鐘先重讀，這次不複製
        if (!young()) return again();
        var text = L.unsignedText(p.title, rows);
        // 剪貼簿可能拖很久：超過 10 秒先講還沒完成；完成（不論成敗）當下一律再查一次 valid
        var noted = false, slow = setTimeout(function () { noted = true; slowCopy(1); }, COPY_SLOW_MS);
        copyText(text, valid).then(function (ok) {
          clearTimeout(slow);
          if (noted) slowCopy(-1);
          if (ok === undefined) return;                         // 之後又按了別的複製：讓那一次說話
          if (ok && !valid()) {                                 // 已寫進剪貼簿但不能用了
            spoilCopy();
            if (here()) { forgetReceipts(p.id); keepY(render); }
            return;
          }
          if (ok === null) return again();
          if (!ok) return valid() ? showText(text, at) : again();
          UI.toast('已複製，可以貼到 LINE 群組');
        });
      };
    });
    s.querySelectorAll('[data-rx]').forEach(function (b) {
      b.onclick = function () {
        var id = b.dataset.rx; forgetReceipts(id); a.expand = a.expand === id ? null : id; render();   // 每次點開都重抓（render → needReceipts）
      };
    });
    s.querySelectorAll('[data-rr]').forEach(function (b) { b.onclick = function () { delete a.rxErr[b.dataset.rr]; keepY(render); }; });
    // 嵌入的公告管理（2026-12-22）：點一列開右邊面板，看名單用的還是同一個 receipts 請求；✕／回列表只關面板
    s.querySelectorAll('[data-sel]').forEach(function (b) {
      var open = function () {
        var id = b.dataset.sel;
        if (a.expand === id) return;
        forgetReceipts(id);                                     // 每次點開都重抓：上次看過之後可能有人簽了
        keepY(function () { a.expand = id; render(); });
      };
      b.onclick = open;
      b.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
    });
    s.querySelectorAll('[data-xp]').forEach(function (b) { b.onclick = function () { keepY(function () { a.expand = null; render(); }); }; });
    s.querySelectorAll('[data-off]').forEach(function (b) { var p = find(b.dataset.off); b.onclick = function () { act(b, 'setPublished', { postId: p.id, on: false }, '已下架並封存', '確定下架「' + p.title + '」？\n下架後會封存到 ' + L.fmtYM(a.data.today.slice(0, 7)) + ' 的歷史區。'); }; });
    s.querySelectorAll('[data-re]').forEach(function (b) {
      var p = find(b.dataset.re);
      b.onclick = function () {
        if (p.expiresOn && p.expiresOn < a.data.today) { UI.toast('已過到期日，請先延後到期日'); editPost(b, p.id); return; }
        act(b, 'setPublished', { postId: p.id, on: true }, '已重新上架');
      };
    });
    s.querySelectorAll('[data-pin]').forEach(function (b) { var p = find(b.dataset.pin); b.onclick = function () { act(b, 'setPinned', { postId: p.id, on: !p.pinned }, p.pinned ? '已取消置頂' : '已置頂'); }; });
    s.querySelectorAll('[data-ed]').forEach(function (b) { b.onclick = function () { editPost(b, b.dataset.ed); }; });
    if (a.tab === 'new') bindForm(s);
    var q = function (id) { return s.querySelector('#' + id); };
    if (q('sUnit')) q('sUnit').onchange = function () { q('sStore').hidden = !L.STORES[q('sUnit').value]; };
    s.querySelectorAll('[data-st]').forEach(function (sel) {
      sel.onchange = function () {
        var st = a.data.staff.filter(function (x) { return x.id === sel.dataset.st; })[0];
        API.admin('staffSetStore', { staffId: st.id, store: sel.value }).then(function (r) {
          if (!r.ok) { if (r.code !== 'AUTH') UI.toast(r.message); return; }
          UI.toast(st.name + ' 改到 ' + sel.value); a.dirty = true; load(true);
        });
      };
    });
    if (q('sAdd')) q('sAdd').onclick = function () {
      var name = q('sName').value.trim(); if (!name) { q('sErr').textContent = '請填姓名'; return; }
      if (L.STORES[q('sUnit').value] && !q('sStore').value) { q('sErr').textContent = '請選擇門市'; return; }
      var done = UI.busy(q('sAdd'), '新增中…');
      API.admin('staffAdd', { name: name, unit: q('sUnit').value, store: q('sStore').value }).then(function (r) {
        done(); if (!r.ok) { if (r.code !== 'AUTH') q('sErr').textContent = r.message; return; }
        UI.toast('已新增 ' + name); a.dirty = true; load(true);
      });
    };
    s.querySelectorAll('[data-rp]').forEach(function (b) {
      var st = a.data.staff.filter(function (x) { return x.id === b.dataset.rp; })[0];
      b.onclick = function () {
        if (!confirm('重設「' + st.name + '」的密碼？\n舊密碼立即失效，他已登入的手機也會被登出。接著會產生一組啟用碼，請交給本人設定新密碼。')) return;
        codeAct(b, 'staffResetPin', st);
      };
    });
    s.querySelectorAll('[data-ic]').forEach(function (b) {
      var st = a.data.staff.filter(function (x) { return x.id === b.dataset.ic; })[0];
      b.onclick = function () {
        if (st.codeExp && !confirm('「' + st.name + '」已經有一組還沒用的啟用碼，重新產生會讓舊的作廢。繼續？')) return;
        codeAct(b, 'staffIssueCode', st);
      };
    });
    s.querySelectorAll('[data-del]').forEach(function (b) {
      var st = a.data.staff.filter(function (x) { return x.id === b.dataset.del; })[0];
      b.onclick = function () { act(b, 'staffDelete', { staffId: st.id }, '已刪除', '確定從名單刪除「' + st.name + '」？\n他的簽名紀錄會保留。'); };
    });
    if (q('syncBtn')) q('syncBtn').onclick = function () {
      var done = UI.busy(q('syncBtn'), '同步中…');
      API.admin('syncClock', {}).then(function (r) {
        done(); if (!r.ok) { if (r.code !== 'AUTH') UI.toast(r.message); return; }
        a.sync = r.data; UI.toast('同步完成，新增 ' + r.data.added.length + ' 人'); a.dirty = true; load(true);
      });
    };
  }

  function hasDraft() { return !!a.draft && !!UI.store.get('atoken'); }   // api.js：收到 MOVED 時，登入中且有草稿就不自動重載
  restoreSpoil();   // 每一頁都還原（不只公告管理）：放在最後，上面的變數都設好了
  return { open: open, openEmbedded: openEmbedded, needLogin: needLogin, takeDirty: takeDirty, hasDraft: hasDraft };
})();
