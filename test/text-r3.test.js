// node test/text-r3.test.js — 第三輪（2026-12-24）：說明文字要跟實際做法一致。
// 正式機沒有「請主管重設密碼」這個入口，等待最長 24 小時（js/logic.js STAFF_WAIT_MAX_MS）。
// 只檢查文字檔內容，不跑任何邏輯、不連外部網址。
'use strict';
const fs = require('fs');
const path = require('path');
global.DZYB = require('../js/logic.js');
const L = global.DZYB, ROOT = path.join(__dirname, '..');
const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) pass++; else { fail++; console.log('✗', name, '\n   got ', g, '\n   want', w); }
}

const guide = rd('guide.html'), staff = rd('js/staff.js');
const maxHours = L.STAFF_WAIT_MAX_MS / 3600000;
eq('等待上限是 24 小時（文字要跟它一致）', maxHours, 24);

// 同仁看的說明：不得叫同仁去找主管重設密碼／按重設密碼
const staffSide = guide.split('<!-- ================= 主管篇')[0] + '\n' + guide.split('<h2 id="faq">')[1];
eq('同仁篇與常見問題沒有「請主管…重設密碼」', /請主管[^。<]*重設密碼/.test(staffSide), false);
eq('同仁篇與常見問題沒有「幫你重設」', /幫你(按|重)?[「]?重設/.test(staffSide), false);
eq('忘記密碼說明（js/staff.js FORGOT）沒有叫人找主管重設', /var FORGOT = '[^']*(請主管[^']*重設|按「重設密碼」)/.test(staff), false);
eq('忘記密碼說明指向 LINE／管理系統', /var FORGOT = '[^']*LINE[^']*管理系統/.test(staff), true);
eq('guide 忘記密碼一節指向 LINE／管理系統', /忘記密碼怎麼辦[\s\S]*?LINE「鼎兆元打卡」選單[\s\S]*?<\/section>/.test(guide), true);
eq('guide 常見問題「密碼輸錯太多次」說最久 24 小時且不承諾主管解除', /密碼輸錯太多次、要等？<\/dt>\s*<dd>[^<]*24 小時[^<]*<\/dd>/.test(guide) && !/密碼輸錯太多次、要等？<\/dt>\s*<dd>[^<]*主管[^<]*<\/dd>/.test(guide), true);
eq('guide 主管篇「重設密碼」按鈕說明註明正式網址沒有入口', /<kbd>重設密碼<\/kbd>[\s\S]{0,200}正式網址沒有這個入口/.test(guide), true);

// 名單頁等待提示（#pfWait）：不能再說「幾分鐘」，要說最長 24 小時
const m = staff.match(/id="pfWait">([^<]*)</);
eq('名單頁有等待提示', !!m, true);
const note = m ? m[1] : '';
eq('名單頁等待提示不說「幾分鐘」', /幾分鐘/.test(note), false);
eq('名單頁等待提示寫最長 24 小時', note.indexOf('最長 ' + maxHours + ' 小時') >= 0, true);

console.log('text-r3: ' + pass + ' 項通過，' + fail + ' 項失敗');
process.exit(fail ? 1 : 0);
