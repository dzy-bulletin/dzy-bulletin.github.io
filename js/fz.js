/* 字體大小（2026-12-05，管理系統「字體」設定第 2 批；約定見營運系統 docs/font-size/progress.md）。只在「嵌在管理系統裡」（body.embed-dzy）才用，單獨開網址永遠是標準。
   段數代號 fz：1＝標準、2＝大、3＝特大。倍率（--fz＝1／1.15／1.3）寫在 css/app.css 開頭：body.embed-dzy[data-fz="2"|"3"]。
   來源有兩個：開頁時網址帶 fz=<1|2|3>（管理系統開嵌入頁時跟 ui=new 帶在同一處）；已經開著的畫面收管理系統的 postMessage {type:'dzy-fz', fz}（只認 CFG.DZY_ORIGIN 的上層視窗，見 staff.js listenFz）。
   不是 1／2／3（含沒帶、空字串、小數、1.15、物件、陣列…）一律當 1。純函式、可在 node 測。 */
'use strict';
var FZ = (function () {
  function parse(v) {
    var s = typeof v === 'number' ? String(v) : typeof v === 'string' ? v.trim() : '';
    return s === '2' ? 2 : s === '3' ? 3 : 1;
  }
  function fromSearch(search) {
    var m = /(?:^|[?&])fz=([^&#]*)/.exec(search || ''), v = '';
    if (m) { try { v = decodeURIComponent(m[1]); } catch (e) { v = ''; } }
    return parse(v);
  }
  // 套到 body：data-fz 一律寫（1 也寫，方便看出目前是第幾段）；CSS 只認 body.embed-dzy 加 2／3。回實際採用的段數
  function apply(body, fz) {
    var n = parse(fz);
    body.setAttribute('data-fz', String(n));
    return n;
  }
  // 把網址的 fz= 同步成目前這段（整頁重載時不會跳回開頁時的舊大小）；1 就拿掉參數。其他參數與 # 後面照舊
  function syncUrl(loc, hist, fz) {
    try {
      var n = parse(fz);
      var rest = String(loc.search || '').replace(/^\?/, '').split('&').filter(function (x) { return x && !/^fz=/.test(x); });
      if (n !== 1) rest.push('fz=' + n);
      hist.replaceState(hist.state, '', loc.pathname + (rest.length ? '?' + rest.join('&') : '') + (loc.hash || ''));
    } catch (e) { /* 不能改網址就算了，管理系統下次還會再送 */ }
  }
  // 上層訊息 {type:'dzy-fz', fz}：約定不帶 v；帶 v:1 也收，其他版本不收。回 1／2／3，不是這種訊息回 0
  function fromMessage(data) {
    if (!data || typeof data !== 'object' || data.type !== 'dzy-fz') return 0;
    if (data.v !== undefined && data.v !== 1) return 0;
    return parse(data.fz);
  }
  return { parse: parse, fromSearch: fromSearch, apply: apply, syncUrl: syncUrl, fromMessage: fromMessage };
})();
if (typeof module !== 'undefined') module.exports = FZ;
