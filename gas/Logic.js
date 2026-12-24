/* 自動產生：來源 js/logic.js，請勿手改（執行 tools/build.sh 重建） */
/* 鼎兆元｜電子佈告欄 — 共用純函式（正本）
 * 前端 <script> 載入、後端由 tools/build.sh 複製成 gas/Logic.js、node 測試 require。
 * 契約見 docs/task.md 共用契約 C1–C14，改這裡前先改契約。 */
'use strict';

var DZYB = (function () {
  // C1
  var UNITS = [
    { id: 'mzt', name: '墨竹亭' },
    { id: 'mala', name: '小辛辣' },
    { id: 'cf', name: '央廚' }
  ];
  var UNIT_IDS = UNITS.map(function (u) { return u.id; });
  var UNIT_NAME = {};
  UNITS.forEach(function (u) { UNIT_NAME[u.id] = u.name; });

  // C15 同仁所屬（名單用）：三個門市單位＋總部三組
  var STAFF_UNITS = UNITS.concat([
    { id: 'hq-dzy', name: '總部鼎兆元' },
    { id: 'hq-mzt', name: '總部墨竹亭' },
    { id: 'hq-mala', name: '總部小辛辣' }
  ]);
  var STAFF_UNIT_IDS = STAFF_UNITS.map(function (u) { return u.id; });
  var STAFF_UNIT_NAME = {};
  STAFF_UNITS.forEach(function (u) { STAFF_UNIT_NAME[u.id] = u.name; });
  var HQ_BRAND = { 'hq-mzt': 'mzt', 'hq-mala': 'mala' };
  // C16 門市（選名字時先選門市再出名字；2026-09-30 Eason 指定只有墨竹亭分門市）
  var STORES = { mzt: ['光復', '金山', '六張犁', '瑞光', '文心'] };

  var MAX_FILES = 5;
  var MAX_BYTES = 20 * 1024 * 1024;
  var STAFF_MAX_FAIL = 3;           // C14：同一人連續輸錯幾次後開始「等待」（前 3 次不等；2026-12-24 起不再鎖死，見 staffWaitMs）
  // 同仁密碼登入的等待規則（2026-12-24，取代「連錯 3 次鎖到主管重設」）：第 3 次錯起等 STAFF_WAIT_BASE_MS，之後每多錯一次加倍，上限 STAFF_WAIT_MAX_MS。
  // 上限定 24 小時（第 1 輪是 15 分鐘，審查發現每個帳號每天可被猜約 96 次、等於擋不住）：單一帳號 30 天內最多能試 42 次（第 3 次錯後依序等 1、2、4…分鐘，錯第 14 次起每次等 24 小時）。一般人輸錯 3、4、5 次仍只等 1、2、4 分鐘
  // 等待中一律不比對密碼（連正確的也不放行，不累計、不延長）；等完輸入正確密碼即可登入並歸零。數字只在這裡改
  var STAFF_WAIT_BASE_MS = 60 * 1000;
  var STAFF_WAIT_MAX_MS = 24 * 60 * 60 * 1000;
  // 打卡同步自動停用離職者（預設關，由伺服器開關 CLOCK_AUTO_OFFBOARD 決定）的煞車：一次要停用的人數超過 min(OFFBOARD_MAX_COUNT, 在職人數 × OFFBOARD_MAX_RATIO) 就一個都不停用
  var OFFBOARD_MAX_COUNT = 5;
  var OFFBOARD_MAX_RATIO = 0.2;
  // 公告上架後「同一份內容」短時間內再上架一次視為重複（兩個分頁各按一次、重新整理後再按）；視窗過了、或明確確認（confirmDup）就放行
  var DUP_POST_WINDOW_MS = 10 * 60 * 1000;
  // 啟用碼（2026-10-14）：第一次設密碼／重設後要主管給的一次性 6 位數碼（或從打卡綁定的 LINE 進來）；7 天失效、輸錯 3 次作廢
  var CODE_TTL_MS = 7 * 24 * 3600e3;
  var CODE_MAX_FAIL = 3;
  var ADMIN_MAX_FAIL = 5;
  var ADMIN_LOCK_MS = 15 * 60 * 1000;
  var SIG_MAX_CHARS = 45000;
  var BODY_MAX = 5000;              // 試算表單格上限 50,000 字，留足空間

  // C2
  function today(now) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(now || new Date());
  }
  function isDate(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function addDays(d, n) {
    var t = new Date(d + 'T00:00:00Z');
    t.setUTCDate(t.getUTCDate() + n);
    return t.toISOString().slice(0, 10);
  }

  // 依 C1 順序整理單位陣列，過濾未知代號
  function normUnits(list) {
    return UNIT_IDS.filter(function (id) { return (list || []).indexOf(id) >= 0; });
  }
  function isAllUnits(list) { return normUnits(list).length === UNIT_IDS.length; }

  // C15 看得到哪些分頁（2026-10-25 v0.8.0 Eason 改，docs/brand-visibility.md）：只看自己品牌；總部鼎兆元部門同仁＝墨竹亭（目前只為墨竹亭服務）；
  // 總監級以上（seeAll，由管理系統職稱同步）三個分頁都看。後端 board／history／ack 用 canSee 擋，不是只藏分頁
  var VIEW_OF = { mzt: 'mzt', mala: 'mala', cf: 'cf', 'hq-mzt': 'mzt', 'hq-mala': 'mala', 'hq-dzy': 'mzt' };
  function viewTabs(staffUnit, seeAll) {
    if (seeAll === true) return UNIT_IDS.slice();
    return VIEW_OF.hasOwnProperty(staffUnit) ? [VIEW_OF[staffUnit]] : [];
  }
  function canSee(staffUnit, p, seeAll) {
    var tabs = viewTabs(staffUnit, seeAll);
    return normUnits(p && p.units).some(function (u) { return tabs.indexOf(u) >= 0; });
  }
  // C15 要不要簽：門市＝公告含自己單位；總部墨竹亭／小辛辣＝公告含該品牌；總部鼎兆元＝只簽「全部」
  function mustSign(staffUnit, p) {
    if (staffUnit === 'hq-dzy') return isAllUnits(p.units);
    var b = HQ_BRAND[staffUnit] || staffUnit;
    return (p.units || []).indexOf(b) >= 0;
  }
  // 未讀紅點掛在哪個分頁
  function homeTab(staffUnit) { return HQ_BRAND[staffUnit] || (UNIT_IDS.indexOf(staffUnit) >= 0 ? staffUnit : UNIT_IDS[0]); }

  // C10：p = {published, offOn, expiresOn, publishOn}
  function status(p, td) {
    td = td || today();
    if (!p.published) {
      var off = p.offOn || td;
      return { state: 'off', offDate: off, month: off.slice(0, 7) };
    }
    if (p.expiresOn && p.expiresOn < td) {
      return { state: 'off', offDate: p.expiresOn, month: p.expiresOn.slice(0, 7) };
    }
    if (p.publishOn > td) return { state: 'plan', offDate: null, month: null };
    return { state: 'on', offDate: null, month: null };
  }

  // 置頂優先，其次上架日新到舊，再以 id 新到舊
  function sortBoard(a, b) {
    return (Number(!!b.pinned) - Number(!!a.pinned)) ||
      String(b.publishOn).localeCompare(String(a.publishOn)) ||
      String(b.id).localeCompare(String(a.id));
  }
  // 歷史區：下架日新到舊
  function sortHistory(a, b, td) {
    return String(status(b, td).offDate).localeCompare(String(status(a, td).offDate)) ||
      String(b.id).localeCompare(String(a.id));
  }

  // C3
  function maskName(n) {
    var c = Array.from(String(n || '').trim());
    if (c.length <= 1) return c.join('');
    if (c.length === 2) return c[0] + 'O';
    return c[0] + new Array(c.length - 1).join('O') + c[c.length - 1];
  }

  // 密碼連錯 fail 次（已含這一次）之後要等多久（毫秒）：fail 未達門檻＝0；第 STAFF_MAX_FAIL 次＝BASE，之後每次加倍，封頂 MAX
  function staffWaitMs(fail) {
    var n = Number(fail) || 0;
    if (n < STAFF_MAX_FAIL) return 0;
    return Math.min(STAFF_WAIT_MAX_MS, STAFF_WAIT_BASE_MS * Math.pow(2, Math.min(n - STAFF_MAX_FAIL, 30)));
  }

  // 選名字名單的顯示名：一般都是 maskName；只有「同單位、同門市、遮罩後一模一樣」的人才多露資訊（其他人完全不變）。
  // list＝[{id, name, unit, store, dzy?}]（只放在職者）；回傳 { id: 顯示名 }。多露的順序：
  //   ①名字 3 字以上：多露前面的字、把最後一字也遮起來（例「測甲丙」「測乙丙」→「測甲O」「測乙O」），從露 2 字起試，剛好分得開就停；永遠不顯示完整姓名
  //   ②還是同一個樣子（2 字名、兩人名字完全相同、或不同組的變形剛好撞到）：後面加「 #員編末兩碼」（同一組每人都有、而且不重複才用），否則加「 (1)」「 (2)」（依編號排序）。不顯示員編全碼
  function maskNames(list) {
    var out = {}, scopes = {}, scopeOrder = [];
    (list || []).forEach(function (s) {
      var k = String(s.unit || '') + '|' + String(s.store || '');
      out[s.id] = maskName(s.name);
      if (!scopes[k]) { scopes[k] = []; scopeOrder.push(k); }
      scopes[k].push(s);
    });
    var distinctN = function (arr) { var o = {}; arr.forEach(function (x) { o[x] = 1; }); return Object.keys(o).length; };
    scopeOrder.forEach(function (k) {
      var members = scopes[k], groups = {}, gOrder = [];
      members.forEach(function (s) { var m = out[s.id]; if (!groups[m]) { groups[m] = []; gOrder.push(m); } groups[m].push(s); });
      // 第一步：遮罩一樣的人，多露前面的字
      gOrder.forEach(function (m) {
        var g = groups[m]; if (g.length < 2) return;
        var chars = g.map(function (s) { return Array.from(String(s.name || '').trim()); }), n = chars[0].length;
        if (n < 3) return;
        var variantOf = function (keep) { return chars.map(function (c) { return c.slice(0, keep).join('') + new Array(n - keep + 1).join('O'); }); };
        var best = distinctN(variantOf(n - 1));
        for (var keep = 2; keep <= n - 1; keep++) { var v = variantOf(keep); if (distinctN(v) === best) { g.forEach(function (s, i) { out[s.id] = v[i]; }); break; } }
      });
      // 第二步：現在還是長得一樣的（含不同組的變形剛好撞到）→ 加尾碼
      var shown = {}, sOrder = [];
      members.forEach(function (s) { var d = out[s.id]; if (!shown[d]) { shown[d] = []; sOrder.push(d); } shown[d].push(s); });
      sOrder.forEach(function (d) {
        var g = shown[d]; if (g.length < 2) return;
        var tails = g.map(function (s) { var m = /(\d{2})$/.exec(String(s.dzy || '')); return m ? m[1] : ''; });
        var useTail = tails.every(function (t) { return t; }) && distinctN(tails) === tails.length;
        var ids = g.map(function (s) { return String(s.id); }).sort();
        g.forEach(function (s, i) { out[s.id] = d + (useTail ? ' #' + tails[i] : ' (' + (ids.indexOf(String(s.id)) + 1) + ')'); });
      });
    });
    return out;
  }

  // 公告「內容」指紋：只含讀的人看得到的東西（標題、內文、附件編號）。上架後這個指紋變了＝簽名後內容有修改
  function postContentKey(p) {
    return JSON.stringify([String((p && p.title) || '').trim(), String((p && p.body) || ''), ((p && p.files) || []).map(function (f) { return f && f.id; })]);
  }

  // 打卡同步自動停用離職者的計畫（只算、不寫）。staff＝目前整份同仁名單；got＝打卡名單 { rows, sources, errors }。
  // 回傳 { ids:[要停用的同仁編號], candidates:[打卡已離職的在職同仁編號], blocked:'' 或原因, limit, active, notes:[] }。
  // blocked 有值＝這一輪一個都不停用：來源讀不到或缺欄（訊息帶出打卡端回報的原文）／格式不符／有來源回空名單或在職人數 0／整份空／一次人數超過上限（min(OFFBOARD_MAX_COUNT, 在職 × OFFBOARD_MAX_RATIO)）
  function offboardPlan(staff, got) {
    var list = staff || [], active = list.filter(function (s) { return s && s.active; });
    var res = { ids: [], candidates: [], blocked: '', limit: Math.floor(Math.min(OFFBOARD_MAX_COUNT, active.length * OFFBOARD_MAX_RATIO)), active: active.length, notes: [] };
    var rows = got && Array.isArray(got.rows) ? got.rows : null, srcs = got && Array.isArray(got.sources) ? got.sources : null;
    if (!rows || !srcs) { res.blocked = '打卡名單格式不符，這次不停用任何人'; return res; }
    if (!rows.length || !srcs.length) { res.blocked = '打卡名單是空的，這次不停用任何人'; return res; }
    if (Array.isArray(got.errors) && got.errors.length) {
      // 來源回報的每一項（打卡端已寫成「<店名>：名冊沒有 line_user_id 欄…」或「<店名>：讀取失敗…」）原文帶出來，不再一律說成「讀取失敗」。LINE 欄缺也算（行為不變：整批不停用）
      res.blocked = '有打卡來源回報問題（' + got.errors.length + ' 項），這次不停用任何人：' + got.errors.slice(0, 5).map(function (e) { return String(e); }).join('；') + (got.errors.length > 5 ? '…（還有 ' + (got.errors.length - 5) + ' 項）' : '');
      return res;
    }
    var per = {}, live = {}, liveNames = {};
    rows.forEach(function (r) {
      if (!r) return;
      per[r.src] = (per[r.src] || 0) + 1;
      if (r.active || r.hold || r.dupOf) live[r.src + ':' + r.empId] = 1;
      if (r.active) liveNames[String(r.unit) + '|' + String(r.name || '').trim()] = 1;
    });
    var empty = srcs.filter(function (c) { return !per[c]; });
    if (empty.length) { res.blocked = '打卡來源 ' + empty.join('、') + ' 回空名單，這次不停用任何人'; return res; }
    // 任一來源「在職人數 0」（整份名冊都標離職／離職欄被誤填）當成來源異常：整批不停用。上限是算全體、不是分店算，小店整店變不在職時不加這條會被一次全停
    var act = {}; rows.forEach(function (r) { if (r && r.active) act[r.src] = (act[r.src] || 0) + 1; });
    var zero = srcs.filter(function (c) { return !act[c]; });
    if (zero.length) { res.blocked = '打卡來源 ' + zero.join('、') + ' 的在職人數是 0（可能是名單異常），這次不停用任何人'; return res; }
    active.forEach(function (s) {
      if (!s.src || live[s.src] || srcs.indexOf(String(s.src).split(':')[0]) < 0) return;
      res.candidates.push(s.id);
      // 同一人換了打卡編號（舊編號離職、新編號在職、同單位同名）：不停用，免得多出一個新帳號、舊的簽名接不上
      if (liveNames[String(s.unit) + '|' + String(s.name || '').trim()]) { res.notes.push(s.id + ' 的打卡編號已離職，但打卡名單有同單位同名的在職者（可能換了編號），不自動停用'); return; }
      res.ids.push(s.id);
    });
    if (res.ids.length > res.limit) { res.blocked = '一次要停用 ' + res.ids.length + ' 人，超過上限 ' + res.limit + ' 人（在職 ' + res.active + ' 人的 ' + Math.round(OFFBOARD_MAX_RATIO * 100) + '%，且最多 ' + OFFBOARD_MAX_COUNT + ' 人），這次不停用任何人'; res.ids = []; }
    return res;
  }

  // C9：回傳 null（可用）、'BAD_REQ'（格式錯）、'WEAK_PIN'（太好猜）
  // LINE 自動登入（2026-10-09）：同仁表只存 lineHash＝SHA-256('dzyb-line:' + LINE userId) 的小寫 hex，原始 userId 不離開 Apps Script
  var LINE_HASH_PREFIX = 'dzyb-line:';
  // 打卡名單 → 同仁 lineHash 應有的值（syncClock 與 Mac mini 每小時工作共用這一段）。
  // 只看 src 有值、而且這次有讀到該來源（got.sources）的同仁：名單裡在職 → 該列的 lineHash；離職、沒綁 LINE、名單裡找不到 → ''。
  // 讀取失敗的來源一律不動。回傳有變動的 [{id, lineHash, bump}]；只動 lineHash（與 bump 時的 pinVer），不新增、不刪除同仁。
  // bump＝原本有綁定、現在清空或換成別的 LINE（#32-2）：呼叫端要把 pinVer +1，讓用舊 LINE 登入的手機憑證失效（密碼本身不變）。
  // 從沒綁 → 綁上（'' → 值）不 bump。
  function lineHashUpdates(staff, got) {
    var rows = (got && got.rows) || [], srcs = (got && got.sources) || [], want = {}, has = {};
    // 某來源的列完全沒有 lineHash 欄位（橋接退回舊版、名冊少了 line_user_id 欄）＝不知道綁定狀態，那店整店不動，
    // 否則會被當成全員解除綁定、全部 pinVer+1 被登出（2026-10-09 上線前補）
    var held = {}, dup = {};
    rows.forEach(function (r) { if (r && Object.prototype.hasOwnProperty.call(r, 'lineHash')) has[r.src] = 1; });
    rows.forEach(function (r) {
      if (!r || !r.empId) return;
      var k = r.src + ':' + r.empId, h = String(r.lineHash || '');
      if (r.hold) { held[k] = 1; return; }                             // 跨店同名待判定：這人的綁定這輪不動（resolveClockRows）
      if (r.dupOf) { dup[k] = 1; want[k] = /^[0-9a-f]{64}$/.test(h) ? h : ''; return; }   // 同一人的非主店列：帶主店合併後的值，不看在職
      if (dup[k]) return;
      h = r.active && /^[0-9a-f]{64}$/.test(h) ? h : '';
      if (!(k in want) || h) want[k] = h;                              // 同一工號重複出現：在職且有綁定的那列優先
    });
    var out = [];
    (staff || []).forEach(function (s) {
      if (!s || !s.src) return;
      var src0 = String(s.src).split(':')[0];
      if (srcs.indexOf(src0) < 0 || !has[src0] || held[s.src]) return;
      var h = want[s.src] || '';
      var old = s.lineHash || '';
      if (old !== h) out.push({ id: s.id, lineHash: h, bump: !!old });
    });
    return out;
  }

  // 打卡名單跨店重複（2026-10-10 Eason：各店名單以該店打卡試算表為準；同名出現在兩家以上，由 Eason 判定主店）。
  // primary＝{ 姓名: { src, unit?, store? } }（只放在 gas/Config.local.js，不進 git）；labels＝{ src: 店名 }。
  // 標記（不刪任何列、不改傳入的列）：
  //   hold   ＝這個人這輪不動：不新增、LINE 綁定不刷新（lineHashUpdates 跳過）。用於：沒判定的跨店同名、判定的主店沒這人或沒讀到、
  //            主店有兩位在職同名（分不出是誰）、主店已離職但別店仍在職（要 Eason 重新判定）。
  //   decided＋aka（主店那列）／dupOf（同名其他列，含已離職的）：只有主店那列會成為佈告欄同仁；
  //            同一人各列的 lineHash 合併成一個（主店優先），dupOf 列不論在職與否都帶這個值，改掛前的舊同仁不會被誤清而登出。
  //   forceUnit／forceStore：判定有明寫 unit／store 才每次套用；只寫 src 的人不覆蓋主管手動改的門市。
  function resolveClockRows(rows, primary, labels) {
    primary = primary || {}; labels = labels || {};
    var out = (rows || []).map(function (r) { return Object.assign({}, r); });
    var byName = {}, messages = [];
    out.forEach(function (r) {
      if (!r || !r.empId) return;
      var n = String(r.name || '').trim(); if (!n) return;
      (byName[n] = byName[n] || []).push(r);
    });
    var key = function (r) { return r.src + ':' + r.empId; };
    var lab = function (r) { return (labels[r.src] || r.src) + '（' + r.empId + '）'; };
    var hash = function (r) { return r && /^[0-9a-f]{64}$/.test(String(r.lineHash || '')) ? r.lineHash : ''; };
    var hold = function (list, msg) { list.forEach(function (r) { r.hold = true; }); if (msg) messages.push(msg); };
    Object.keys(byName).forEach(function (n) {
      var list = byName[n], p = primary[n];
      var act = list.filter(function (r) { return r.active; }), srcs = {};
      act.forEach(function (r) { srcs[r.src] = 1; });
      if (!p) {
        if (Object.keys(srcs).length > 1) hold(list, '「' + n + '」同時在 ' + act.map(lab).join('、') + '，請 Eason 判定以哪家店為主（判定前不同步這個人）');
        return;
      }
      if (!p.src) { hold(list, '「' + n + '」的主店判定缺少 src，暫不同步'); return; }
      var mains = list.filter(function (r) { return r.src === p.src; }), mainAct = mains.filter(function (r) { return r.active; });
      if (!mains.length) { hold(list, act.length ? '「' + n + '」的主店（' + (labels[p.src] || p.src) + '）名單裡沒有這個人或這次沒讀到，暫不同步' : ''); return; }
      if (mainAct.length > 1) { hold(list, '「' + n + '」在主店（' + (labels[p.src] || p.src) + '）有 ' + mainAct.length + ' 位在職同名，分不出是哪一位，暫不同步'); return; }
      var main = mainAct[0] || mains[0];
      var others = list.filter(function (r) { return r !== main; });
      if (!main.active) {
        var still = others.filter(function (r) { return r.active; });
        if (still.length) hold(list, '「' + n + '」在主店（' + (labels[p.src] || p.src) + '）已離職，但 ' + still.map(lab).join('、') + ' 仍在職，請 Eason 重新判定主店（暫不同步）');
        return;                                                              // 各店都離職：照一般離職流程
      }
      if (p.unit && STAFF_UNIT_IDS.indexOf(p.unit) >= 0) main.unit = p.unit;
      if (p.store !== undefined) main.store = p.store;
      main.decided = true; main.forceUnit = !!(p.unit && STAFF_UNIT_IDS.indexOf(p.unit) >= 0); main.forceStore = p.store !== undefined;
      main.aka = others.map(key);
      var h = hash(main);
      others.forEach(function (r) { if (!h && r.active) h = hash(r); });
      [main].concat(others).forEach(function (r) { if (Object.prototype.hasOwnProperty.call(r, 'lineHash')) r.lineHash = h; });
      others.forEach(function (r) { r.dupOf = key(main); });
    });
    Object.keys(primary).forEach(function (n) {
      if (!byName[n]) messages.push('主店判定表裡的「' + n + '」在讀到的名冊裡都找不到（名字打錯、已移除，或那家店這次沒讀到）');
    });
    return { rows: out, messages: messages };
  }

  function pinProblem(pin) {
    if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) return 'BAD_REQ';
    if (/^(\d)\1{3}$/.test(pin)) return 'WEAK_PIN';
    if ('0123456789'.indexOf(pin) >= 0 || '9876543210'.indexOf(pin) >= 0) return 'WEAK_PIN';
    return null;
  }

  // C11
  var EXT_TYPE = { pdf: 'pdf', doc: 'docx', docx: 'docx', xls: 'xlsx', xlsx: 'xlsx' };
  var TYPE_MIME = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  };
  function fileExt(name) {
    var m = /\.([^.]+)$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }
  function fileType(name) { return EXT_TYPE[fileExt(name)] || null; }
  function fileMime(name) { return TYPE_MIME[fileExt(name)] || null; }

  // list = [{name,size}]；回傳 [{name, code}]，空陣列＝全部通過
  function checkFiles(list) {
    var errs = [];
    (list || []).forEach(function (f, i) {
      if (!fileType(f.name)) errs.push({ name: f.name, code: 'BAD_TYPE' });
      else if (!(f.size > 0) || f.size > MAX_BYTES) errs.push({ name: f.name, code: 'TOO_BIG' });
      else if (i >= MAX_FILES) errs.push({ name: f.name, code: 'TOO_MANY' });
    });
    return errs;
  }

  // 公告表單驗證：回傳 null 或錯誤訊息（中文，給前端直接顯示）
  function postProblem(d) {
    if (!d || !String(d.title || '').trim()) return '請填標題';
    if (String(d.title).trim().length > 60) return '標題最多 60 字';
    if (String(d.body || '').length > BODY_MAX) return '內容最多 ' + BODY_MAX + ' 字（較長的內容請做成附件）';
    if (!normUnits(d.units).length) return '請選擇顯示單位';
    if (!isDate(d.publishOn)) return '請填上架日';
    if (d.expiresOn && !isDate(d.expiresOn)) return '到期日格式錯誤';
    if (d.expiresOn && d.expiresOn < d.publishOn) return '到期日不能早於上架日';
    if ((d.files || []).length > MAX_FILES) return '附件最多 ' + MAX_FILES + ' 個';
    return null;
  }

  // 未簽名名單文字（主管複製貼到 LINE 催簽）：只列在職且屬於公告對象、還沒簽的人，依單位分組
  function unsignedText(title, rows) {
    var pend = (rows || []).filter(function (r) { return !r.read && r.active !== false && r.inTarget !== false; });
    if (!pend.length) return '「' + title + '」全部已簽名 ✅';
    var parts = STAFF_UNIT_IDS.map(function (u) {
      var ns = pend.filter(function (r) { return r.unit === u; }).map(function (r) { return r.name; });
      return ns.length ? STAFF_UNIT_NAME[u] + '：' + ns.join('、') : null;
    }).filter(Boolean);
    return '「' + title + '」尚未簽名（' + pend.length + ' 人）\n' + parts.join('\n') + '\n請盡快到電子佈告欄閱讀並簽名，謝謝！';
  }

  function fmtMD(d) { if (!d) return ''; var p = d.split('-'); return (+p[1]) + '/' + (+p[2]); }
  function fmtYM(m) { var p = m.split('-'); return p[0] + ' 年 ' + (+p[1]) + ' 月'; }
  function fmtSize(b) { return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }

  return {
    UNITS: UNITS, UNIT_IDS: UNIT_IDS, UNIT_NAME: UNIT_NAME,
    STAFF_UNITS: STAFF_UNITS, STAFF_UNIT_IDS: STAFF_UNIT_IDS, STAFF_UNIT_NAME: STAFF_UNIT_NAME, STORES: STORES,
    viewTabs: viewTabs, canSee: canSee, mustSign: mustSign, homeTab: homeTab,
    MAX_FILES: MAX_FILES, MAX_BYTES: MAX_BYTES, SIG_MAX_CHARS: SIG_MAX_CHARS, BODY_MAX: BODY_MAX,
    STAFF_MAX_FAIL: STAFF_MAX_FAIL, CODE_TTL_MS: CODE_TTL_MS, CODE_MAX_FAIL: CODE_MAX_FAIL, ADMIN_MAX_FAIL: ADMIN_MAX_FAIL, ADMIN_LOCK_MS: ADMIN_LOCK_MS,
    today: today, isDate: isDate, addDays: addDays, normUnits: normUnits, isAllUnits: isAllUnits,
    status: status, sortBoard: sortBoard, sortHistory: sortHistory,
    STAFF_WAIT_BASE_MS: STAFF_WAIT_BASE_MS, STAFF_WAIT_MAX_MS: STAFF_WAIT_MAX_MS, staffWaitMs: staffWaitMs,
    OFFBOARD_MAX_COUNT: OFFBOARD_MAX_COUNT, OFFBOARD_MAX_RATIO: OFFBOARD_MAX_RATIO, DUP_POST_WINDOW_MS: DUP_POST_WINDOW_MS,
    maskNames: maskNames, postContentKey: postContentKey, offboardPlan: offboardPlan,
    maskName: maskName, pinProblem: pinProblem, LINE_HASH_PREFIX: LINE_HASH_PREFIX, lineHashUpdates: lineHashUpdates, resolveClockRows: resolveClockRows,
    fileExt: fileExt, fileType: fileType, fileMime: fileMime, checkFiles: checkFiles, postProblem: postProblem,
    fmtMD: fmtMD, fmtYM: fmtYM, fmtSize: fmtSize, unsignedText: unsignedText
  };
})();

if (typeof module !== 'undefined') module.exports = DZYB;
