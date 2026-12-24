/* 鼎兆元｜電子佈告欄 — 密碼雜湊、憑證、鎖定（契約 C6、C7、C8、C14）
 * 加密原語由外部注入：GAS 用 gasCrypto_()，node 測試用 crypto 模組，兩邊輸出必須一致。 */
'use strict';

function makeAuth_(c, rules) {
  // c = { sha256Hex(str), hmacB64url(key, msg), randomHex(bytes) }
  var STAFF_MAX_FAIL = rules.STAFF_MAX_FAIL, ADMIN_MAX_FAIL = rules.ADMIN_MAX_FAIL, ADMIN_LOCK_MS = rules.ADMIN_LOCK_MS;

  function safeEq(a, b) {
    a = String(a); b = String(b);
    if (a.length !== b.length) return false;
    var r = 0;
    for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }
  function newSalt() { return c.randomHex(16); }
  // 啟用碼：6 位數字（4 bytes 取餘數，偏差可忽略）
  function newCode() { var n = parseInt(c.randomHex(4), 16) % 1000000; return ('00000' + n).slice(-6); }
  // LINE userId（verify 回來的 sub）→ 同仁表的 lineHash；三個後端輸出必須相同（test/line.test.js 測試向量）
  function lineHash(sub) { return c.sha256Hex((rules.LINE_HASH_PREFIX || 'dzyb-line:') + String(sub)); }
  function hashPin(salt, pin) { return c.sha256Hex(salt + pin); }            // C8

  // C6
  function makeStaffToken(secret, id, ver) {
    return id + '.' + ver + '.' + c.hmacB64url(secret, id + '|' + ver);
  }
  // row = {id, pinVer, active}；回傳 true／false
  // 2026-10-09（LINE 自動登入）起不再要求 row.pinHash：沒設密碼的同仁也能用打卡綁定的 LINE 登入。
  // 安全性仍靠 pinVer：清掉密碼的唯一途徑（重設密碼）一定讓 pinVer +1，舊憑證照樣全部失效；設定密碼（setPin）也 +1。
  function verifyStaffToken(secret, token, row) {
    var p = String(token || '').split('.');
    if (p.length !== 3 || !row || !row.active) return false;
    if (p[0] !== row.id || String(p[1]) !== String(row.pinVer)) return false;
    return safeEq(p[2], c.hmacB64url(secret, p[0] + '|' + p[1]));
  }
  function staffIdOf(token) { return String(token || '').split('.')[0] || null; }

  // C7
  // 憑證種類（2026-10-17 審查 #44-1）：'A'＝管理通行碼登入（全部權限）；'D'＝管理系統公告專區換來的（只能管公告，不能動同仁名單）。
  // 種類寫進簽章內容，改字首就驗不過
  function makeAdminToken(secret, ver, expMs, kind) {
    var k = kind === 'D' ? 'D' : 'A';
    return k + '.' + ver + '.' + expMs + '.' + c.hmacB64url(secret, k + '|' + ver + '|' + expMs);
  }
  // 回傳憑證種類（'A'／'D'），無效＝false
  function verifyAdminToken(secret, token, ver, nowMs) {
    var p = String(token || '').split('.');
    if (p.length !== 4 || (p[0] !== 'A' && p[0] !== 'D')) return false;
    if (String(p[1]) !== String(ver) || !(Number(p[2]) > nowMs)) return false;
    return safeEq(p[3], c.hmacB64url(secret, p[0] + '|' + p[1] + '|' + p[2])) ? p[0] : false;
  }

  // C14 同仁登入（2026-12-24 改成「等待、不鎖死」）：row = {pinHash, salt, fail, lockUntil}；回傳 {ok, code, fail, lockUntil, until, left}。
  //   fail＝連續輸錯次數、lockUntil＝等到什麼時候（毫秒，0＝沒在等）；兩個都是要寫回的新值。
  //   等待中（lockUntil > now）：一律回 WAIT，不比對密碼（連正確的也不放行）、不累計、不延長——這樣猜的人拿不到「對／錯」的回饋，等待也不能被拖長。
  //   沒在等：對→歸零放行；錯→fail+1，達 STAFF_MAX_FAIL 次起開始等（staffWaitMs：1 分鐘起、每多錯一次加倍、上限 24 小時）。
  //   舊規則鎖住的帳號（fail ≥ 3、lockUntil 沒有）：視為等完了，輸入正確密碼就能登入；再輸錯照新規則等（fail 已是 3，下一次錯就等 2 分鐘）
  function staffLogin(row, pin, nowMs) {
    var now = Number(nowMs) || Date.now();
    var fail = Number(row.fail) || 0, lockUntil = Number(row.lockUntil) || 0;
    if (lockUntil > now) return { ok: false, code: 'WAIT', fail: fail, lockUntil: lockUntil, until: lockUntil, left: 0 };
    if (row.pinHash && safeEq(hashPin(row.salt, String(pin)), row.pinHash)) return { ok: true, fail: 0, lockUntil: 0 };
    fail++;
    var wait = rules.staffWaitMs(fail);
    if (wait > 0) return { ok: false, code: 'WAIT', fail: fail, lockUntil: now + wait, until: now + wait, left: 0 };
    return { ok: false, code: 'BAD_PIN', fail: fail, lockUntil: 0, left: STAFF_MAX_FAIL - fail };
  }

  // 管理通行碼：st = {hash, salt, fail, lockUntil}；回傳 {ok, code, st}（st 是要寫回的新狀態）
  function adminLogin(st, pass, nowMs) {
    var s = { hash: st.hash, salt: st.salt, fail: Number(st.fail) || 0, lockUntil: Number(st.lockUntil) || 0 };
    if (s.lockUntil > nowMs) return { ok: false, code: 'ADMIN_LOCKED', st: s, until: s.lockUntil };
    if (s.hash && safeEq(hashPin(s.salt, String(pass)), s.hash)) { s.fail = 0; s.lockUntil = 0; return { ok: true, st: s }; }
    s.fail++;
    if (s.fail >= ADMIN_MAX_FAIL) { s.fail = 0; s.lockUntil = nowMs + ADMIN_LOCK_MS; return { ok: false, code: 'ADMIN_LOCKED', st: s, until: s.lockUntil }; }
    return { ok: false, code: 'AUTH', st: s, left: ADMIN_MAX_FAIL - s.fail };
  }

  return {
    newSalt: newSalt, newCode: newCode, hashPin: hashPin, safeEq: safeEq, lineHash: lineHash,
    makeStaffToken: makeStaffToken, verifyStaffToken: verifyStaffToken, staffIdOf: staffIdOf,
    makeAdminToken: makeAdminToken, verifyAdminToken: verifyAdminToken,
    staffLogin: staffLogin, adminLogin: adminLogin
  };
}

// ---- GAS 端的加密原語 ----
function gasCrypto_() {
  function hex(bytes) {
    return bytes.map(function (b) { var v = (b < 0 ? b + 256 : b).toString(16); return v.length < 2 ? '0' + v : v; }).join('');
  }
  return {
    sha256Hex: function (s) {
      return hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8));
    },
    hmacB64url: function (key, msg) {
      return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(msg, key, Utilities.Charset.UTF_8)).replace(/=+$/, '');
    },
    randomHex: function (bytes) {
      var s = '';
      while (s.length < bytes * 2) s += Utilities.getUuid().replace(/-/g, '');
      return s.slice(0, bytes * 2);
    }
  };
}

if (typeof module !== 'undefined') module.exports = { makeAuth_: makeAuth_ };
