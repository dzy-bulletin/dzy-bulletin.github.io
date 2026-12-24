/* 鼎兆元｜電子佈告欄 — 服務層：API 契約（spec 第五節）的唯一實作
 * 本機假後端（js/mock.js）與 GAS（gas/Code.js）都呼叫這一份，只換 store／files／auth／clock。
 * store: getPosts() savePost(p) getStaff() saveStaff(s) getReads() addRead(r) [getSigs(postId)] addLog(e) getAdmin() setAdmin(a) secret()
 * files: upload(name,mime,b64) share(ids) revoke(ids) quota()
 * clock: { nowMs(), today() }
 * clockSrc（選用）: read() → { rows:[{src, unit, empId, name, active, lineHash}], errors:[字串], sources:[來源] }（打卡系統名單，唯讀；
 *   lineHash＝SHA-256('dzyb-line:' + LINE userId)，原始 userId 不離開 Apps Script）
 * opts（選用）: { staffSource: 'clock'|'dzy', dzyRedeem: { redeem(ticket, aud) → 平台兌換結果 {emp_no} ／ {admin:true, emp_no, uid, name}，券無效＝null } }
 *   adminPasscode：只有明確傳 true 才開啟「管理通行碼」登入；沒帶或其他值＝停用（2026-11-18 Eason 指示：adminLogin 一律拒絕、既有 A 種憑證不再被接受，
 *     只剩管理系統換來的 D 憑證）。預設停用＝任何入口忘了傳都是安全的一邊；需要通行碼的地方（單元測試、本機假資料 js/mock.js、開著開關的正式入口）要明確傳 true
 *   dzyRedeem＝管理系統「公告專區」入場券兌換（2026-10-16；Mac mini 用 async 墊片打本機平台 svcSsoRedeem、本機假資料認 'e2e0…###'；GAS 沒有＝DZY_OFF）
 * lineVerify（選用）: verify(idToken) → 驗證過的 LINE userId（sub）或 null（LINE ID token 驗證；Mac mini 用 async 墊片、GAS 用 UrlFetchApp、本機假資料認 'TEST:<uid>'） */
'use strict';

function makeService_(L, store, files, auth, clock, clockSrc, lineVerify, opts) {
  // opts.staffSource（選用）：'clock'（預設，今天行為）｜'dzy'（同仁名單改讀管理系統：沒有打卡同步，由 Mac mini 的 server/staff-dzy.js 同步）
  var staffSource = opts && opts.staffSource === 'dzy' ? 'dzy' : 'clock';
  var dzyRedeem = opts && opts.dzyRedeem ? opts.dzyRedeem : null;
  // clockOffboard：只有明確傳 true 才開「打卡同步時自動停用打卡已離職者」（2026-12-24；預設關＝行為與舊版相同；GAS 端永遠不傳）
  var offboardOn = !!(opts && opts.clockOffboard === true);
  var passcodeOn = !!(opts && opts.adminPasscode === true);                       // 只有明確傳 true 才開；預設停用
  var PASSCODE_OFF_MSG = '通行碼登入已停用，請從管理系統進入';
  var ADMIN_TOKEN_MS = 7 * 24 * 3600e3;
  var DZY_ADMIN_TOKEN_MS = 8 * 3600e3;    // 管理系統公告專區換來的管理憑證：8 小時（2026-10-17）   // 主管登入記住 7 天（2026-09-30 Eason 指定；原 12 小時）
  function err(code, message) { var e = new Error(message || code); e.code = code; return e; }
  function iso() { return new Date(clock.nowMs()).toISOString(); }
  function log(action, target, summary) { store.addLog({ at: iso(), action: action, target: target || '', summary: summary || '' }); }

  function findStaff(id) {
    var s = store.getStaff().filter(function (x) { return x.id === id; })[0];
    if (!s || !s.active) throw err('NOT_FOUND', '找不到這位同仁');
    return s;
  }
  function findPost(id) {
    var p = store.getPosts().filter(function (x) { return x.id === id; })[0];
    if (!p) throw err('NOT_FOUND', '找不到這則公告');
    return p;
  }
  // seeAll（2026-10-25）：總監級以上看全部品牌，只有 true 才帶，前端依此算分頁
  function me(s) { var o = { id: s.id, name: s.name, unit: s.unit }; if (s.seeAll === true) o.seeAll = true; return o; }
  function sees(s, p) { return L.canSee(s.unit, p, s.seeAll === true); }
  function staffOf(req) {
    var id = auth.staffIdOf(req.token);
    var s = store.getStaff().filter(function (x) { return x.id === id; })[0];
    if (!auth.verifyStaffToken(store.secret(), req.token, s)) throw err('AUTH', '請重新選擇你的名字');
    return s;
  }
  // full＝這個動作要通行碼等級（'A'）的憑證；管理系統換來的（'D'）只能管公告（審查 #44-1：同仁名單、打卡同步不給 'D'）
  function requireAdmin(req, full) {
    var a = store.getAdmin();
    // 通行碼更換待生效（ADMIN_INIT）只在通行碼登入開著時才管：停用後通行碼這套不存在，不能反過來卡住管理系統換來的 D 憑證
    if (passcodeOn && a.init) throw err('AUTH', '管理通行碼已更換，請重新登入');     // Eason 填了新 ADMIN_INIT：所有舊登入立即失效
    var kind = auth.verifyAdminToken(store.secret(), req.atoken, a.ver, clock.nowMs());
    if (!kind) throw err('AUTH', passcodeOn ? '請重新輸入管理通行碼' : '登入已失效，請從管理系統重新進入');
    if (kind === 'A' && !passcodeOn) throw err('AUTH', PASSCODE_OFF_MSG);     // 通行碼已停用：舊的 A 種憑證（7 天效期）立即失效
    if (full && kind !== 'A') throw err('FORBIDDEN', '這個功能不能從管理系統使用');
    return a;
  }
  // 啟用碼（2026-10-14 補「外人可替沒設密碼的同仁搶設密碼」）：存在同仁的 act 欄＝'到期毫秒.salt.雜湊.輸錯次數'；
  // 碼本身只在產生當下回給主管一次，資料庫只有雜湊
  function actOf(s) {
    var p = String(s.act || '').split('.');
    if (p.length !== 4 || !(Number(p[0]) > 0) || !isFinite(Number(p[0]))) return null;
    return { exp: Number(p[0]), salt: p[1], hash: p[2], fail: Number(p[3]) || 0 };
  }
  function codeExp(s) { var a = actOf(s); return a && a.exp > clock.nowMs() && a.fail < L.CODE_MAX_FAIL ? new Date(a.exp).toISOString() : ''; }
  function issueCode(s) {
    var code = auth.newCode(), salt = auth.newSalt(), exp = clock.nowMs() + L.CODE_TTL_MS;
    s.act = exp + '.' + salt + '.' + auth.hashPin(salt, code) + '.0';
    return { code: code, exp: new Date(exp).toISOString() };
  }
  // 「等待中」＝密碼連錯太多次、現在還在等（2026-12-24 起取代「鎖死」；等完就不是了）。舊規則鎖住的帳號（沒有 lockUntil）不算
  function isWaiting(s) { return (Number(s.lockUntil) || 0) > clock.nowMs(); }
  function waitText(ms) { var m = Math.max(1, Math.ceil(ms / 60000)); if (m < 60) return m + ' 分鐘'; var h = Math.floor(m / 60), r = m % 60; return h + ' 小時' + (r ? ' ' + r + ' 分鐘' : ''); }   // 上限 24 小時（STAFF_WAIT_MAX_MS），超過 1 小時改用「X 小時 Y 分鐘」
  function adminRow(s) {
    return { id: s.id, name: s.name, unit: s.unit, store: s.store || '', hasPin: !!s.pinHash, locked: isWaiting(s), codeExp: s.pinHash ? '' : codeExp(s) };
  }
  function withStatus(p, td) { var o = Object.assign({}, p); o.status = L.status(p, td); return o; }
  function myReadIds(sid) {
    return store.getReads().filter(function (r) { return r.staffId === sid; }).map(function (r) { return r.postId; });
  }
  // posts：只回這些公告的已讀（#45-12：換單位／降職後不透露看不到的公告編號與簽名時間）；ack 的重複檢查用 myReadIds（完整紀錄）
  function myReadAt(sid, posts) {
    var ok = {}; posts.forEach(function (p) { ok[p.id] = 1; });
    var o = {}; store.getReads().forEach(function (r) { if (r.staffId === sid && ok[r.postId]) o[r.postId] = r.at; }); return o;
  }
  // 這筆回條的簽名時間早於（或同一毫秒＝先後分不出來，寧可標示）公告「最後一次內容修改」＝簽的是修改前的版本
  function signedBeforeEdit(r, p) {
    var a = Date.parse(r && r.at || ''), b = Date.parse(p && p.contentAt || '');
    return isFinite(a) && isFinite(b) && a <= b;
  }
  function targets(p) {
    return store.getStaff().filter(function (s) { return s.active && L.mustSign(s.unit, p); });
  }
  // 公告內容指紋（判斷冪等重送是否為同一份內容）
  function fingerprint(d) {
    var s = JSON.stringify([d.id || '', String(d.title || '').trim(), d.body || '', L.normUnits(d.units), d.publishOn || '', d.expiresOn || '', !!d.pinned,
      (d.files || []).map(function (f) { return f && f.id; })]);
    var h = 5381; for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36) + ':' + s.length;
  }
  // 重複上架比對用的內容指紋：標題、內文、對象、上架日、到期日、置頂、附件（不含編號）
  function dupFingerprint(d) {
    return JSON.stringify([String(d.title || '').trim(), d.body || '', L.normUnits(d.units), d.publishOn || '', d.expiresOn || '', !!d.pinned, (d.files || []).map(function (f) { return f && f.id; })]);
  }
  function nextId(prefix, list, width) {
    var n = 0;
    list.forEach(function (x) { if (x.id.indexOf(prefix) === 0) n = Math.max(n, parseInt(x.id.slice(prefix.length), 10) || 0); });
    var s = String(n + 1); while (s.length < width) s = '0' + s;
    return prefix + s;
  }

  // 打卡名單的 LINE 綁定 → 同仁 lineHash（只動 lineHash；比對規則在 L.lineHashUpdates，與 Mac mini 每小時工作共用）
  function applyLineHash(got) {
    var all = store.getStaff(), n = 0;
    L.lineHashUpdates(all, got).forEach(function (u) {
      var s = all.filter(function (x) { return x.id === u.id; })[0];
      if (s) { s.lineHash = u.lineHash; if (u.bump) s.pinVer = (Number(s.pinVer) || 0) + 1; store.saveStaff(s); n++; }   // 解綁／改綁：pinVer+1 踢掉已登入的手機
    });
    return n;
  }

  function boardFor(s) {
    var td = clock.today();
    var posts = store.getPosts().map(function (p) { return withStatus(p, td); })
      .filter(function (p) { return p.status.state === 'on' && sees(s, p); }).sort(L.sortBoard);
    return { today: td, me: me(s), posts: posts, myReads: myReadAt(s.id, posts) };
  }

  var H = {
    // 不回 hasPin（2026-10-14）：不讓沒登入的人看出誰還沒設密碼
    roster: function () {
      var act = store.getStaff().filter(function (s) { return s.active; }), names = L.maskNames(act);   // 同單位同門市遮罩後一樣的才多露資訊，其他人照舊
      return act.map(function (s) {
        return { id: s.id, name: names[s.id], unit: s.unit, store: s.store || '', locked: isWaiting(s) };
      });
    },
    // 設密碼必須證明是本人（2026-10-14）：①帶登入憑證（沒密碼的人只可能是剛用打卡綁定的 LINE 登入）或 ②主管給的啟用碼
    setPin: function (q) {
      var viaLine = !!q.token, s = viaLine ? staffOf(q) : findStaff(q.staffId);
      if (s.pinHash) throw err('HAS_PIN', '已經設定過密碼');
      var bad = L.pinProblem(q.pin);
      if (bad) throw err(bad, bad === 'WEAK_PIN' ? '太好猜了（如 1111、1234），請換一組' : '請輸入 4 位數字');
      if (!viaLine) {
        var a = actOf(s);
        if (!a || a.exp <= clock.nowMs() || a.fail >= L.CODE_MAX_FAIL || q.code === undefined || q.code === null || q.code === '') throw err('NEED_CODE', '請從 LINE「鼎兆元打卡」選單點佈告欄進來，或請主管到「設定→同仁名單」幫你產生啟用碼');
        if (!auth.safeEq(auth.hashPin(a.salt, String(q.code || '')), a.hash)) {
          a.fail++;
          var dead = a.fail >= L.CODE_MAX_FAIL;
          s.act = dead ? '' : [a.exp, a.salt, a.hash, a.fail].join('.');
          store.saveStaff(s);
          var e = err(dead ? 'CODE_DEAD' : 'BAD_CODE', dead ? '啟用碼輸錯太多次已作廢，請主管重新產生' : '啟用碼不對（還可以試 ' + (L.CODE_MAX_FAIL - a.fail) + ' 次）');
          e.left = L.CODE_MAX_FAIL - a.fail; throw e;
        }
      }
      s.salt = auth.newSalt(); s.pinHash = auth.hashPin(s.salt, q.pin); s.pinVer = (Number(s.pinVer) || 0) + 1; s.fail = 0; s.lockUntil = 0; s.act = '';
      store.saveStaff(s);
      log('設定密碼', s.id, s.name + (viaLine ? '（LINE 登入後設定）' : '（啟用碼）'));   // 留下誰、何時、用哪種方式設的
      return { token: auth.makeStaffToken(store.secret(), s.id, s.pinVer), me: me(s), board: boardFor(s) };
    },
    login: function (q) {
      var s = findStaff(q.staffId);
      if (!s.pinHash) throw err('NO_PIN', '尚未設定密碼');
      var r = auth.staffLogin(s, String(q.pin || ''), clock.nowMs());
      if (r.fail !== (Number(s.fail) || 0) || (Number(r.lockUntil) || 0) !== (Number(s.lockUntil) || 0)) { s.fail = r.fail; s.lockUntil = r.lockUntil || 0; store.saveStaff(s); }
      if (!r.ok) {
        // 輸錯太多次：等待（不鎖死）。等待中連正確的密碼也不放行（見 Auth.staffLogin）；等完就能登入。LINE／管理系統登入不受影響
        var e = err(r.code, r.code === 'WAIT' ? '密碼輸錯太多次，請等 ' + waitText(r.until - clock.nowMs()) + '後再試（也可以從 LINE 或管理系統進入）' : '密碼錯誤（還可以試 ' + r.left + ' 次）');
        e.left = r.left; if (r.until) e.until = r.until; throw e;
      }
      return { token: auth.makeStaffToken(store.secret(), s.id, s.pinVer), me: me(s), board: boardFor(s) };
    },
    // LINE 自動登入（2026-10-09）：從「鼎兆元打卡」選單進來，用打卡系統已綁定的 LINE 帳號直接登入。
    // 刻意不看也不動 PIN 與連錯次數：沒設密碼、或密碼被鎖住的人也能用 LINE 登入——鎖定是保護「4 位數密碼被猜」，
    // LINE ID token 是另一個獨立的身分證明（由 LINE 簽發、後端向 LINE 驗證），猜密碼的人拿不到。
    // 回傳與 login 相同；同一個 LINE 對到多人（例如同一人在兩店各有一筆）時回 choices，讓本人選，再帶 staffId 重送。
    lineLogin: function (q) {
      if (!lineVerify) throw err('LINE_OFF', 'LINE 登入目前無法使用，請選你的名字登入');
      var tok = String(q.idToken || '');
      if (!tok || tok.length > 4096) throw err('BAD_REQ', '缺少 LINE 登入資料');
      var sub = lineVerify.verify(tok);
      if (!sub) throw err('LINE_BAD', 'LINE 登入驗證失敗，請選你的名字登入');
      var h = auth.lineHash(sub);
      var hits = store.getStaff().filter(function (s) { return s.active && s.lineHash && s.lineHash === h; });
      var all = hits;
      if (q.staffId) hits = hits.filter(function (s) { return s.id === String(q.staffId); });
      if (!hits.length) throw err('LINE_NOT_LINKED', '這個 LINE 還沒對到佈告欄名單，請選你的名字登入');
      // 同仁名單改讀管理系統（dzy）時，一個 LINE 不可能合法地對到兩位在職者（同一打卡編號／LINE 雜湊對兩個帳號＝資料有問題）：
      // 一律拒絕、不讓人選，退回選名字＋密碼。舊模式（clock）維持回 choices：同一人在佈告欄有兩筆（跨單位、判定前各同步一次）是既有的合法情境
      if (all.length > 1 && staffSource === 'dzy') throw err('LINE_AMBIGUOUS', 'LINE 登入對到不只一位同仁，請選你的名字登入');
      if (hits.length > 1) { var cn = L.maskNames(store.getStaff().filter(function (x) { return x.active; })); return { choices: hits.map(function (s) { return { id: s.id, name: cn[s.id], unit: s.unit }; }) }; }
      var s = hits[0];
      return { token: auth.makeStaffToken(store.secret(), s.id, s.pinVer), me: me(s), board: boardFor(s), needPin: !s.pinHash };
    },
    // 管理系統自動登入（2026-10-16）：在管理系統「公告專區」打開佈告欄時，管理系統給一張一次性入場券（60 秒），
    // 這裡拿券向管理系統兌換同仁編號（DZY###），對到 staff.dzy 恰好一位在職同仁才登入。跟 LINE 登入一樣不看也不動 PIN 與連錯次數。
    dzyLogin: function (q) {
      if (!dzyRedeem) throw err('DZY_OFF', '管理系統自動登入目前無法使用，請選你的名字登入');
      var t = String(q.ticket || '');
      if (!/^[0-9a-f]{64}$/.test(t)) throw err('BAD_REQ', '缺少管理系統登入資料');
      var got = dzyRedeem.redeem(t, 'bulletin'), emp = got && typeof got.emp_no === 'string' ? got.emp_no : '';
      if (!/^DZY[0-9]{3}$/.test(emp)) throw err('DZY_BAD', '管理系統登入驗證失敗，請選你的名字登入');
      var hits = store.getStaff().filter(function (s) { return s.active && !s.deletedAt && s.dzy && String(s.dzy).trim().toUpperCase() === emp; });
      if (!hits.length) throw err('DZY_NOT_LINKED', '你的管理系統帳號還沒對到佈告欄名單，請選你的名字登入');
      if (hits.length > 1) throw err('DZY_AMBIGUOUS', '管理系統帳號對到不只一位同仁，請選你的名字登入');
      var s = hits[0];
      return { token: auth.makeStaffToken(store.secret(), s.id, s.pinVer), me: me(s), board: boardFor(s), needPin: !s.pinHash };
    },
    // 管理系統「公告管理／新增公告」分頁（2026-10-17）：管理系統給有公告管理權限的人一張 bulletin-admin 入場券，
    // 這裡兌換成功就簽發管理憑證（效期 8 小時，比通行碼登入的 7 天短：取消權限後最晚 8 小時失效），並在操作紀錄留下是誰。
    // 不碰通行碼的連錯鎖定；通行碼登入本身不受影響（正式網址已不顯示入口）。
    dzyAdminLogin: function (q) {
      if (!dzyRedeem) throw err('DZY_OFF', '管理系統登入目前無法使用');
      var t = String(q.ticket || '');
      if (!/^[0-9a-f]{64}$/.test(t)) throw err('BAD_REQ', '缺少管理系統登入資料');
      var got = dzyRedeem.redeem(t, 'bulletin-admin');
      if (!got || got.admin !== true) throw err('DZY_BAD', '管理系統登入驗證失敗，請重新整理再試');
      var a = store.getAdmin();
      // 主管通行碼更換待生效（ADMIN_INIT）時所有管理憑證都無效，換了也用不了：直接說清楚（審查 #44-6；處理見 server/DEPLOY.md）
      if (passcodeOn && a.init) throw err('ADMIN_INIT', '主管通行碼更換還沒完成，暫時不能管理公告，請聯絡資訊部');
      var atoken = auth.makeAdminToken(store.secret(), a.ver, clock.nowMs() + DZY_ADMIN_TOKEN_MS, 'D');
      var who = String(got.emp_no || got.uid || '').slice(0, 40), name = String(got.name || '').slice(0, 40);
      log('管理系統登入', who, name + '（公告專區）');
      return { atoken: atoken, data: H.adminData({ atoken: atoken }) };
    },
    board: function (q) { return boardFor(staffOf(q)); },
    history: function (q) {
      var s = staffOf(q), td = clock.today();
      var posts = store.getPosts().filter(function (p) { return L.status(p, td).state === 'off' && sees(s, p); })
        .sort(function (a, b) { return L.sortHistory(a, b, td); }).map(function (p) { return withStatus(p, td); });
      return { today: td, me: me(s), posts: posts, myReads: myReadAt(s.id, posts) };
    },
    ack: function (q) {
      var s = staffOf(q), p = findPost(q.postId);
      if (L.status(p, clock.today()).state !== 'on') throw err('BAD_REQ', '這則公告已下架');
      if (!sees(s, p) || !L.mustSign(s.unit, p)) throw err('BAD_REQ', '這則公告不需要你簽名');
      var sig = String(q.sig || '');
      if (sig.indexOf('data:image/') !== 0 || sig.length > L.SIG_MAX_CHARS) throw err('BAD_REQ', '簽名格式錯誤');
      if (myReadIds(s.id).indexOf(p.id) >= 0) throw err('ALREADY', '你已經簽過這則公告');
      var at = iso();
      store.addRead({ postId: p.id, staffId: s.id, name: s.name, unit: s.unit, at: at, sig: sig });
      return { at: at };
    },
    adminLogin: function (q) {
      if (!passcodeOn) throw err('PASSCODE_OFF', PASSCODE_OFF_MSG);   // 最先擋：不比對、不累計連錯、不消化待生效的 ADMIN_INIT，資料庫的雜湊原樣保留（要恢復只開開關）
      var a = store.getAdmin();
      // 通行碼只能由 Eason 在 Apps Script「指令碼屬性」填 ADMIN_INIT 設定或更換（網頁沒有變更功能）。
      // 偵測到 ADMIN_INIT：轉成雜湊、刪掉原文；若是更換（原本已有通行碼），版本 +1 讓所有舊的管理登入失效。
      // 有待生效的 ADMIN_INIT 時：只接受新通行碼（舊的立即失效），輸對才轉成雜湊；輸錯不會消化它
      if (a.init) {
        if (Number(a.lockUntil) > clock.nowMs()) { var le = err('ADMIN_LOCKED', '錯誤太多次，請 15 分鐘後再試'); le.until = Number(a.lockUntil); throw le; }   // 鎖定中一律不比對
        if (a.hash && String(a.init).length < 6) throw err('AUTH', '新的管理通行碼至少要 6 碼，請到 Apps Script 指令碼屬性 ADMIN_INIT 修改');   // 更換時才檢查長度
        if (!auth.safeEq(String(q.pass || ''), String(a.init))) {
          var bad = auth.adminLogin({ hash: '-', salt: '', fail: a.fail, lockUntil: a.lockUntil }, '', clock.nowMs());   // 沿用連錯鎖定
          a.fail = bad.st.fail; a.lockUntil = bad.st.lockUntil; store.setAdmin(a);
          var be = err(bad.code === 'ADMIN_LOCKED' ? 'ADMIN_LOCKED' : 'AUTH', bad.code === 'ADMIN_LOCKED' ? '錯誤太多次，請 15 分鐘後再試' : '通行碼錯誤');
          if (bad.until) be.until = bad.until; throw be;
        }
        var replacing = !!a.hash;
        a.salt = auth.newSalt(); a.hash = auth.hashPin(a.salt, String(a.init)); a.init = '';
        a.ver = replacing ? (Number(a.ver) || 1) + 1 : (Number(a.ver) || 1); a.fail = 0; a.lockUntil = 0;
        store.setAdmin(a); if (replacing) log('更換通行碼', '', '由指令碼屬性 ADMIN_INIT 更換');
      }
      if (!a.hash) throw err('AUTH', '管理通行碼尚未設定');
      var r = auth.adminLogin(a, String(q.pass || ''), clock.nowMs());
      a.fail = r.st.fail; a.lockUntil = r.st.lockUntil; store.setAdmin(a);
      if (!r.ok) {
        var e = err(r.code, r.code === 'ADMIN_LOCKED' ? '錯誤太多次，請 15 分鐘後再試' : '通行碼錯誤');
        e.until = r.until; throw e;
      }
      log('通行碼登入', '', '管理通行碼登入成功（A 種憑證）');   // 停用後若有人用退回開關重新開啟，這行是唯一的使用痕跡
      var atoken = auth.makeAdminToken(store.secret(), a.ver, clock.nowMs() + ADMIN_TOKEN_MS);
      return { atoken: atoken, data: H.adminData({ atoken: atoken }) };   // 一併回傳設定頁資料，少一次往返
    },
    adminData: function (q) {
      var t = [clock.nowMs()], mark = function () { t.push(clock.nowMs()); };
      requireAdmin(q); mark();
      var td = clock.today(), reads = store.getReads(); mark();
      var posts = store.getPosts().map(function (p) {
        var o = withStatus(p, td), tg = targets(p);
        var ids = {}; tg.forEach(function (s) { ids[s.id] = 1; });
        o.readCount = reads.filter(function (r) { return r.postId === p.id && ids[r.staffId]; }).length;
        o.targetCount = tg.length;
        if (p.contentAt) o.staleCount = reads.filter(function (r) { return r.postId === p.id && ids[r.staffId] && signedBeforeEdit(r, p); }).length;   // 其中簽名後內容又被修改過的人數
        return o;
      });
      var staff = store.getStaff().filter(function (s) { return s.active; }).map(adminRow);
      // 管理系統換來的憑證（'D'）用不到同仁名單：只留姓名單位（已讀回條要用），不給有沒有密碼、鎖定、啟用碼期限（審查 #44-1）
      if (auth.verifyAdminToken(store.secret(), q.atoken, store.getAdmin().ver, clock.nowMs()) === 'D') {
        staff = staff.map(function (r) { return { id: r.id, name: r.name, unit: r.unit, store: r.store }; });
      }
      mark();
      var quota = null;
      try { quota = files.quota(); } catch (e) { quota = null; }
      mark();
      if (typeof Logger !== 'undefined') console.log('adminData ms=' + JSON.stringify(t.slice(1).map(function (x, i) { return x - t[i]; })));   // 診斷只進紀錄（C12）
      return { today: td, posts: posts, staff: staff, quota: quota, staffSource: staffSource };
    },
    receipts: function (q) {
      requireAdmin(q);
      var p = findPost(q.postId), reads = store.getReads().filter(function (r) { return r.postId === p.id; });
      var sigs = store.getSigs ? store.getSigs(p.id) : null;             // GAS：簽名圖存在 Drive，只在看回條時才讀
      var byId = {}; reads.forEach(function (r) { if (sigs) r.sig = sigs[r.staffId] || null; byId[r.staffId] = r; });
      var rows = targets(p).map(function (s) {
        var r = byId[s.id]; delete byId[s.id];
        return { staffId: s.id, name: s.name, unit: s.unit, active: true, inTarget: true, read: !!r, at: r ? r.at : null, sig: r ? r.sig : null, editedAfter: !!(r && signedBeforeEdit(r, p)) };
      });
      var allStaff = store.getStaff();
      Object.keys(byId).forEach(function (k) {           // 已刪除、或公告改單位後不在對象內但簽過的人：紀錄保留、不計入人數
        var r = byId[k], st = allStaff.filter(function (x) { return x.id === r.staffId; })[0];
        rows.push({ staffId: r.staffId, name: r.name, unit: r.unit, active: !!(st && st.active), inTarget: false, read: true, at: r.at, sig: r.sig, editedAfter: signedBeforeEdit(r, p) });
      });
      return { rows: rows, contentAt: p.contentAt || '' };
    },
    uploadFile: function (q) {
      requireAdmin(q);
      var type = L.fileType(q.name), mime = L.fileMime(q.name);
      if (!type) throw err('BAD_TYPE', '只接受 Word／PDF／Excel');
      var size = Math.floor(String(q.data || '').length * 3 / 4);
      if (!(size > 0) || size > L.MAX_BYTES + 3) throw err('TOO_BIG', '單檔不能超過 20MB');
      return files.upload(String(q.name), mime, String(q.data));
    },
    savePost: function (q) {
      requireAdmin(q);
      var d = q.post || {};
      // 冪等：前端每次按下儲存帶一個 reqId；逾時重送同一個 reqId 時回傳第一次的結果，不重複建立公告
      var bad0 = L.postProblem(d); if (bad0) throw err('BAD_REQ', bad0);   // 先驗證格式，畸形請求不會走到指紋計算
      var rid = String(q.reqId || ''), fp = fingerprint(d), prev = null;
      if (rid && store.getReq) { try { prev = JSON.parse(store.getReq(rid) || 'null'); } catch (e) { prev = null; } }
      if (prev && prev.id && !store.getPosts().some(function (x) { return x.id === prev.id; })) prev = null;   // 紀錄指向的公告不存在就當新請求
      if (prev && prev.id) {
        if (prev.fp === fp && (!d.id || d.id === prev.id)) return { post: withStatus(findPost(prev.id), clock.today()) };   // 真的重送：回第一次結果
        if (!d.id) d.id = prev.id;       // 第一次其實已建立、之後又改了內容：改成編輯那一則，不另建、也不丟掉修改
      }
      var bad = L.postProblem(d); if (bad) throw err('BAD_REQ', bad);
      // 擋重複上架（2026-12-24 B5）：新增公告時，若 DUP_POST_WINDOW_MS 內已有「一模一樣、而且還上架著」的公告（兩個分頁各按一次、重新整理後再按），
      // 後端直接擋下並回 DUPLICATE；主管確認真的要再上一則，前端帶 confirmDup:true 重送就放行。只看新增，編輯不擋；不靠前端按鈕變灰
      if (!d.id && q.confirmDup !== true) {
        var dupKey = dupFingerprint(d), nowT = clock.nowMs();
        var dup = store.getPosts().filter(function (x) {
          var t = Date.parse(x.createdAt || '');
          return x.published !== false && isFinite(t) && nowT - t >= 0 && nowT - t < L.DUP_POST_WINDOW_MS && dupFingerprint(x) === dupKey;
        })[0];
        if (dup) { var de = err('DUPLICATE', '剛剛已經上架過一模一樣的公告（' + dup.id + '），這次沒有重複建立。如果真的要再上一則，請確認後再送出'); de.dupId = dup.id; throw de; }
      }
      var fl = (d.files || []).map(function (f) {
        var t = L.fileType(f && f.name);
        if (!t || !f.id) throw err('BAD_TYPE', '附件格式錯誤');            // 類型一律由副檔名判斷，不信任前端
        return { id: String(f.id), name: String(f.name), type: t, size: Number(f.size) || 0 };
      });
      var now = iso(), p, removed = [];
      if (d.id) {
        p = findPost(d.id);
        var keep = {}; fl.forEach(function (f) { keep[f.id] = 1; });
        removed = (p.files || []).filter(function (f) { return !keep[f.id]; }).map(function (f) { return f.id; });
      } else {
        var day = clock.today().replace(/-/g, '');
        p = { id: nextId('P-' + day + '-', store.getPosts(), 3), published: true, offOn: '', createdAt: now };
      }
      // 簽名後內容有修改（2026-12-24 B3）：編輯時標題、內文、附件任一有變，記下這次修改時間 contentAt（回條拿它跟簽名時間比）。
      // 只記「讀的人看得到的內容」；對象單位、上架／到期日、置頂不算。小改（錯字）與大改不分。沒有這個欄位＝從沒被改過（或是這個功能之前改的，查不到）
      var before = d.id ? L.postContentKey(p) : '';
      p.title = String(d.title).trim(); p.body = String(d.body || ''); p.units = L.normUnits(d.units);
      if (d.id && L.postContentKey({ title: p.title, body: p.body, files: fl }) !== before) p.contentAt = now;
      p.publishOn = d.publishOn; p.expiresOn = d.expiresOn || ''; p.pinned = !!d.pinned; p.files = fl; p.updatedAt = now;
      if (fl.length) files.share(fl.map(function (f) { return f.id; }));   // 先驗證並分享（不合格的 id 在這裡就被擋，公告不會寫入）
      store.savePost(p);                                                  // 再寫試算表
      if (rid && store.putReq) store.putReq(rid, JSON.stringify({ id: p.id, fp: fp }));
      if (removed.length) files.revoke(removed);                          // 最後才撤銷移除的附件
      log(d.id ? '編輯' : '上架', p.id, p.title);
      return { post: withStatus(p, clock.today()) };
    },
    setPublished: function (q) {
      requireAdmin(q);
      var p = findPost(q.postId), td = clock.today();
      if (q.on) {
        if (p.expiresOn && p.expiresOn < td) throw err('BAD_REQ', '已過到期日，請先編輯延後到期日');
        p.published = true; p.offOn = '';
      } else { p.published = false; p.offOn = td; }
      p.updatedAt = iso(); store.savePost(p);
      log(q.on ? '重新上架' : '下架', p.id, p.title);
      return { post: withStatus(p, td) };
    },
    setPinned: function (q) {
      requireAdmin(q);
      var p = findPost(q.postId); p.pinned = !!q.on; p.updatedAt = iso(); store.savePost(p);
      log(q.on ? '置頂' : '取消置頂', p.id, p.title);
      return { post: withStatus(p, clock.today()) };
    },
    staffAdd: function (q) {
      requireAdmin(q, true);
      var name = String(q.name || '').trim();
      if (!name || name.length > 20) throw err('BAD_REQ', '請填姓名（20 字內）');
      if (L.STAFF_UNIT_IDS.indexOf(q.unit) < 0) throw err('BAD_REQ', '單位錯誤');
      var stores = L.STORES[q.unit] || [], st = String(q.store || '');
      if (stores.length && stores.indexOf(st) < 0) throw err('BAD_REQ', '請選擇門市');
      if (!stores.length) st = '';
      var all = store.getStaff();
      if (all.some(function (s) { return s.active && s.name === name && s.unit === q.unit; })) throw err('BAD_REQ', '此單位已有同名同仁');
      var s = { id: nextId('S-', all, 3), name: name, unit: q.unit, pinHash: '', salt: '', pinVer: 0, fail: 0, active: true, createdAt: iso(), deletedAt: '', src: '', store: st, lineHash: '' };
      store.saveStaff(s); log('新增同仁', s.id, name + '（' + L.STAFF_UNIT_NAME[s.unit] + (st ? st : '') + '）');
      return { staff: adminRow(s) };
    },
    staffSetStore: function (q) {
      requireAdmin(q, true);
      var s = findStaff(q.staffId), stores = L.STORES[s.unit] || [], st = String(q.store || '');
      if (!stores.length || stores.indexOf(st) < 0) throw err('BAD_REQ', '門市錯誤');
      s.store = st; store.saveStaff(s); log('變更門市', s.id, s.name + '→' + st);
      return {};
    },
    // 從打卡系統同步：只新增在職且尚未在名單的人；打卡已離職者只列出，不自動刪除
    syncClock: function (q) {
      requireAdmin(q, true);
      if (staffSource === 'dzy') throw err('BAD_REQ', '同仁名單已改由管理系統同步，不再使用打卡同步');
      if (!clockSrc) throw err('BAD_REQ', '未設定打卡系統來源');
      var got = clockSrc.read(), all = store.getStaff(), added = [], adopted = 0, moved = [], notes = [], relinked = [], reactivated = [];
      var liveKeys = {};
      got.rows.forEach(function (r) {
        var key = r.src + ':' + r.empId, name = String(r.name || '').trim();
        if (!r.empId || !name || L.STAFF_UNIT_IDS.indexOf(r.unit) < 0) return;
        if (r.active || r.hold || r.dupOf) liveKeys[key] = 1;              // hold（待判定）與同一人的別店列，不列進「打卡已離職」
        if (!r.active) return;
        // 跨店同名（L.resolveClockRows 標的）：hold＝待 Eason 判定、dupOf＝不是主店那列，都不新增
        if (r.hold || r.dupOf) return;
        var mine = all.filter(function (s) { return s.src === key; }), had = mine.filter(function (s) { return s.active; })[0] || mine[0], migrated = false;   // 同來源有在職的就取在職那筆（#37 N2）
        // 回任（2026-12-24）：這個人先前是被「打卡同步自動停用」（offBy='clock'）的，現在打卡名單又在職 → 恢復（密碼、簽名紀錄都還在；主管手動刪除的沒有 offBy，不會被復活）
        if (had && !had.active && had.offBy === 'clock' && !r.hold && !r.dupOf) {
          had.active = true; had.deletedAt = ''; delete had.offBy; store.saveStaff(had); reactivated.push(had.id);
        }
        if (had && !had.active) {
          // 打卡同步來的那筆已在佈告欄刪除、主管又手動新增同名在職同仁（2026-10-12 實遇：央廚同步來的被刪、改手動加在總部鼎兆元）：
          // 來源改接到手動那筆，LINE 綁定才對得到。單位與門市照主管手動設的（判定過主店的照主店，同下方 decided 分支）；同名手動在職不只一位就不猜
          var man = all.filter(function (s) { return s.active && !s.src && s.name === name; });
          if (man.length > 1) { notes.push('「' + name + '」打卡同步來的那筆已刪除，同仁名單有 ' + man.length + ' 筆手動新增的同名同仁（' + man.map(function (s) { return s.id; }).join('、') + '），無法判斷要接哪一筆，LINE 自動登入暫時對不到；請刪掉多的那筆再同步'); return; }
          if (man.length === 1) {
            had.src = ''; had.lineHash = ''; store.saveStaff(had);              // 已刪除那筆放掉來源與綁定（它不在職，不必 pinVer+1）
            var was = L.STAFF_UNIT_NAME[had.unit] || had.unit;
            had = man[0]; had.src = key; adopted++; relinked.push(name + '（已刪除的' + was + '那筆→' + (L.STAFF_UNIT_NAME[had.unit] || had.unit) + '）');
            if (r.decided) migrated = true;
            else { if (r.store && !had.store && had.unit === r.unit) had.store = r.store; store.saveStaff(had); return; }
          }
        }
        if (!had && r.decided) {
          // 主店已判定：佈告欄裡同名、從打卡同步來的那位就是同一人（判定的意思就是同名＝同一人），改掛到主店，不重複新增。
          // 用名字找（不只 aka）：舊店那份這輪沒讀到、或判定前已在舊店離職，aka 都會少那一筆
          // 也找手動新增（沒有 src）的同名在職同仁：例如從打卡同步來的那筆被刪掉、主管改用手動加在總部（2026-10-10 上線當天實遇）
          var cands = all.filter(function (s) { return s.name === name; });
          var act = cands.filter(function (s) { return s.active; });
          var rank = function (x) { return ((r.aka || []).indexOf(x.src) >= 0 ? 2 : 0) + (x.src ? 1 : 0); };
          act.sort(function (x, y) { return rank(y) - rank(x); });          // 優先掛 aka 裡那筆，其次打卡同步來的，最後手動新增的
          if (act.length) { had = act[0]; if (!had.src) adopted++; had.src = key; migrated = true; }
          else if (cands.length) {                                          // 佈告欄已手動刪除這人：視為刻意刪除，不加回（#33 P10：要說出來）
            notes.push('「' + name + '」在同仁名單已刪除，不自動加回；如果是新來的同名同仁，請在同仁名單手動新增');
            return;
          }
        }
        if (had && r.decided && had.active) {
          var where = function (u, st) { return (L.STAFF_UNIT_NAME[u] || u) + (st ? st : ''); }, was = where(had.unit, had.store);
          var unit = migrated || r.forceUnit ? r.unit : had.unit, st = migrated || r.forceStore ? (r.store || '') : String(had.store || '');
          if (!st && r.store && !r.forceStore) st = r.store;               // #33 P12：門市空白時補上主店門市
          if (unit !== had.unit || st !== String(had.store || '')) { had.unit = unit; had.store = st; moved.push(name + '（' + was + '→' + where(unit, st) + '）'); migrated = true; }
          if (migrated) store.saveStaff(had);
          return;
        }
        if (had) { if (r.store && !had.store && had.active && had.unit === r.unit) { had.store = r.store; store.saveStaff(had); } return; }   // 已同步過（含被手動刪除的，不再加回）；補上門市（別單位的不補，#37 N1）
        var same = all.filter(function (s) { return s.active && !s.src && s.name === name && s.unit === r.unit; })[0];
        if (same) { same.src = key; if (r.store && !same.store) same.store = r.store; store.saveStaff(same); adopted++; return; }   // 手動建過的同一人：補上來源
        var gone = all.filter(function (s) { return !s.active && !s.src && s.name === name && s.unit === r.unit; })[0];
        if (gone) { gone.src = key; store.saveStaff(gone); return; }            // 佈告欄已手動刪除的同一人：視為刻意刪除，不加回
        var s = { id: nextId('S-', all, 3), name: name, unit: r.unit, pinHash: '', salt: '', pinVer: 0, fail: 0, active: true, createdAt: iso(), deletedAt: '', src: key, store: r.store || '', lineHash: '' };
        store.saveStaff(s); all.push(s); added.push(name + '（' + L.STAFF_UNIT_NAME[r.unit] + '）');
      });
      // 自動停用打卡已離職者（2026-12-24，預設關）：開關開著才做。「停用」＝從名單與未簽統計拿掉、不能再登入；已簽的回條、歷史公告的簽名紀錄一筆都不動。
      // 來源讀取失敗／空名單／一次人數異常多（L.offboardPlan）＝這次一個都不停用，並寫進操作紀錄、回傳 offboardBlocked 給管理頁示警
      var removed = [], offboardBlocked = '';
      if (offboardOn) {
        var plan = L.offboardPlan(all, got);
        offboardBlocked = plan.blocked;
        plan.notes.forEach(function (n) { notes.push(n); });
        if (!plan.blocked) plan.ids.forEach(function (id) {
          var s = all.filter(function (x) { return x.id === id; })[0];
          if (!s || !s.active) return;
          s.active = false; s.deletedAt = iso(); s.offBy = 'clock'; s.lineHash = ''; s.pinVer = (Number(s.pinVer) || 0) + 1;   // pinVer+1：之後回任時，離職前發出的舊憑證不會復活
          store.saveStaff(s); removed.push(s.id);
        });
        if (offboardBlocked) log('打卡同步停用被擋', '', offboardBlocked);
        else if (removed.length) log('打卡同步停用', '', '停用打卡已離職 ' + removed.length + ' 人：' + removed.join('、'));
      }
      applyLineHash(got);                                                   // LINE 綁定：在職→打卡名單的 lineHash，離職／沒綁→清空（只在值有變時寫入）
      var left = all.filter(function (s) { return s.active && s.src && !liveKeys[s.src] && got.sources.indexOf(s.src.split(':')[0]) >= 0; })
        .map(function (s) { return { id: s.id, name: s.name, unit: s.unit }; });
      if (reactivated.length) log('打卡同步回任', '', '恢復 ' + reactivated.length + ' 人：' + reactivated.join('、'));
      if (added.length || adopted || moved.length) log('打卡同步', '', '新增 ' + added.length + ' 人、對應 ' + adopted + ' 人' + (moved.length ? '、改主店 ' + moved.join('、') : ''));
      // 同一人在佈告欄有兩筆（判定前已從兩家店各同步一次）：只列出，請主管到同仁名單刪掉多的那筆
      var dup = [];
      got.rows.forEach(function (r) {
        if (!r.decided || !r.active) return;
        var mine = all.filter(function (s) { return s.active && (s.src === r.src + ':' + r.empId || (r.aka || []).indexOf(s.src) >= 0); });
        if (mine.length > 1) dup.push('「' + String(r.name).trim() + '」在同仁名單有 ' + mine.length + ' 筆（' + mine.map(function (s) { return s.id; }).join('、') + '），主店是 ' + L.STAFF_UNIT_NAME[r.unit] + '，請刪掉多的那筆');
      });
      var out = { added: added, adopted: adopted, left: left, counts: got.counts, errors: (got.errors || []).concat(got.messages || [], dup, notes), moved: moved, relinked: relinked };
      if (offboardOn) { out.autoOffboard = true; out.removed = removed; out.reactivated = reactivated; out.offboardBlocked = offboardBlocked; }   // 開關關著時回傳格式與舊版完全相同
      return out;
    },
    staffDelete: function (q) {
      requireAdmin(q, true);
      var s = findStaff(q.staffId); s.active = false; s.deletedAt = iso(); store.saveStaff(s);
      log('刪除同仁', s.id, s.name); return {};
    },
    // 重設密碼＝清掉密碼＋同時產生啟用碼（碼只回這一次）；沒有碼就設不了新密碼，外人搶不走
    staffResetPin: function (q) {
      requireAdmin(q, true);
      var s = findStaff(q.staffId);
      s.pinHash = ''; s.salt = ''; s.pinVer = (Number(s.pinVer) || 0) + 1; s.fail = 0; s.lockUntil = 0;
      var c = issueCode(s); store.saveStaff(s);
      log('重設密碼', s.id, s.name + '（已產生啟用碼）'); return { code: c.code, exp: c.exp, staff: adminRow(s) };
    },
    // 還沒設密碼的同仁（沒綁 LINE 打卡、或剛重設）：主管產生啟用碼；再按一次＝舊碼作廢、換新碼
    staffIssueCode: function (q) {
      requireAdmin(q, true);
      var s = findStaff(q.staffId);
      if (s.pinHash) throw err('HAS_PIN', '這位同仁已經設定過密碼；忘記密碼請按「重設密碼」');
      var c = issueCode(s); store.saveStaff(s);
      log('產生啟用碼', s.id, s.name); return { code: c.code, exp: c.exp, staff: adminRow(s) };
    },
  };

  // 回傳 C12 格式；不讓內部錯誤訊息外洩
  function call(action, req) {
    try {
      return callInner(action, req);
    } finally {
      if (store.endRequest) store.endRequest();   // 成功或失敗（例如連錯被鎖）都要把同仁異動寫進名單快照
    }
  }
  function callInner(action, req) {
    try {
      if (!Object.prototype.hasOwnProperty.call(H, action)) throw err('BAD_REQ', '未知的動作');
      return { ok: true, data: H[action](req || {}) };
    } catch (e) {
      if (e && e.code) {
        var o = { ok: false, code: e.code, message: e.message };
        if (e.left !== undefined) o.left = e.left;
        if (e.until) o.until = e.until;
        if (e.dupId) o.dupId = e.dupId;
        return o;
      }
      if (typeof console !== 'undefined') console.error(action + ': ' + (e && e.stack || e));   // 內部錯誤只進紀錄，不回給前端（C12）
      return { ok: false, code: 'SERVER', message: '系統忙碌，請稍後再試' };
    }
  }
  return { call: call, WRITE_ACTIONS: ['setPin', 'login', 'ack', 'adminLogin', 'savePost', 'setPublished', 'setPinned', 'staffAdd', 'staffDelete', 'staffResetPin', 'staffIssueCode', 'syncClock', 'staffSetStore', 'lineLogin', 'dzyLogin', 'dzyAdminLogin'] };   // uploadFile 不碰試算表，不上鎖
}

if (typeof module !== 'undefined') module.exports = { makeService_: makeService_ };
