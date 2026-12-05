'use strict';
// 字體大小（2026-12-05 第 2 批）：js/fz.js 的純函式、CSS 倍率規則、自動掃描（剩下寫死的字級要 0 處）。期望值手寫，不由程式輸出反推。
// 瀏覽器裡的真實行為（網址參數、postMessage、非法值、非嵌入、列印、版面）在 e2e/fz_compare.py。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FZ = require('../js/fz.js');
const tools = require('../tools/fz-tools.js');
const ROOT = path.join(__dirname, '..');
let n = 0;
function t(name, fn) { fn(); n++; console.log('ok ' + name); }

t('parse：只認 1／2／3（數字或字串），其他一律 1', () => {
  assert.strictEqual(FZ.parse(1), 1); assert.strictEqual(FZ.parse(2), 2); assert.strictEqual(FZ.parse(3), 3);
  assert.strictEqual(FZ.parse('2'), 2); assert.strictEqual(FZ.parse(' 3 '), 3);
  [undefined, null, '', 'abc', 0, 4, -1, 1.15, 2.5, '1.3', '02', '2x', NaN, Infinity, true, {}, [], [2], { fz: 2 }, '３'].forEach((bad) => {
    assert.strictEqual(FZ.parse(bad), 1, 'bad=' + JSON.stringify(bad));
  });
});

t('fromSearch：網址 fz= 參數；沒帶、空、亂碼、別的參數名', () => {
  assert.strictEqual(FZ.fromSearch(''), 1);
  assert.strictEqual(FZ.fromSearch('?embed=dzy'), 1);
  assert.strictEqual(FZ.fromSearch('?embed=dzy&fz=2'), 2);
  assert.strictEqual(FZ.fromSearch('?embed=dzy&view=posts&ui=new&fz=3'), 3);
  assert.strictEqual(FZ.fromSearch('?fz=3&embed=dzy#x'), 3);
  assert.strictEqual(FZ.fromSearch('?fz='), 1);
  assert.strictEqual(FZ.fromSearch('?fz=9'), 1);
  assert.strictEqual(FZ.fromSearch('?fz=%E0%A4%A'), 1);   // 壞掉的百分比編碼不丟例外
  assert.strictEqual(FZ.fromSearch('?xfz=3'), 1);
  assert.strictEqual(FZ.fromSearch(undefined), 1);
});

t('apply：寫 data-fz，回傳實際採用的段數', () => {
  const attrs = {}; const body = { setAttribute: (k, v) => { attrs[k] = v; } };
  assert.strictEqual(FZ.apply(body, 3), 3); assert.strictEqual(attrs['data-fz'], '3');
  assert.strictEqual(FZ.apply(body, 'zzz'), 1); assert.strictEqual(attrs['data-fz'], '1');
  assert.strictEqual(FZ.apply(body, '2'), 2); assert.strictEqual(attrs['data-fz'], '2');
});

t('syncUrl：只改 fz=，其他參數與 # 後面不動；1 就拿掉；replaceState 丟例外不外洩', () => {
  const run = (search, hash, fz) => { const c = []; FZ.syncUrl({ pathname: '/', search, hash }, { state: null, replaceState: (...a) => c.push(a[2]) }, fz); return c[0]; };
  assert.strictEqual(run('?embed=dzy&ui=new', '', 2), '/?embed=dzy&ui=new&fz=2');
  assert.strictEqual(run('?embed=dzy&fz=3&view=posts', '#a', 2), '/?embed=dzy&view=posts&fz=2#a');
  assert.strictEqual(run('?embed=dzy&fz=3', '', 1), '/?embed=dzy');
  assert.strictEqual(run('', '', 1), '/');
  assert.strictEqual(run('?embed=dzy', '', 'bad'), '/?embed=dzy');
  assert.doesNotThrow(() => FZ.syncUrl({ pathname: '/', search: '', hash: '' }, { state: null, replaceState() { throw new Error('x'); } }, 2));
});

t('fromMessage：{type:"dzy-fz",fz}（不帶 v 或 v:1）才收；別的型別、v:2、非物件一律 0', () => {
  assert.strictEqual(FZ.fromMessage({ type: 'dzy-fz', fz: 2 }), 2);
  assert.strictEqual(FZ.fromMessage({ type: 'dzy-fz', fz: 3, v: 1 }), 3);
  assert.strictEqual(FZ.fromMessage({ type: 'dzy-fz', fz: 'x' }), 1);          // 型別對、值壞＝回標準
  assert.strictEqual(FZ.fromMessage({ type: 'dzy-fz', fz: 2, v: 2 }), 0);
  assert.strictEqual(FZ.fromMessage({ type: 'dzy-bulletin-nav', v: 1, p: 'hist' }), 0);
  [null, undefined, 'dzy-fz', 5, []].forEach((x) => assert.strictEqual(FZ.fromMessage(x), 0));
});

t('掃描：css／js／html 沒有剩下寫死的字級（含手動項）', () => {
  const r = tools.scan();
  assert.deepStrictEqual(r.todo, []); assert.deepStrictEqual(r.manual, []);
});

t('掃描器抓得到：寫死 px 字級、line-height px、font 簡寫、JS 行內 style；已乘 --fz 的不報', () => {
  const css = tools.processCss('.a{font-size:13px}.b{line-height:20px}.c{font:12px/1.4 sans-serif}.d{font-size:calc(13px * var(--fz))}.e{font-size:1.2em}@media print{.p{font-size:10px}}');
  assert.strictEqual(css.edits.length, 3);
  assert.strictEqual(tools.scanJs('x.innerHTML = \'<b style="font-size:2.2rem">\'').length, 1);
  assert.strictEqual(tools.scanJs('\'<b style="font-size:calc(2.2rem * var(--fz))">\'').length, 0);
});

t('CSS：倍率變數逐段明寫、只在 body.embed-dzy、列印強制 1、標準段 --fz 為 1', () => {
  const css = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(/body\{--fz:1;--fz-tbl:1\}/.test(css));
  assert.ok(/body\.embed-dzy\[data-fz="2"\]\{--fz:1\.15;--fz-tbl:1\.15\}/.test(css));
  assert.ok(/body\.embed-dzy\[data-fz="3"\]\{--fz:1\.3;--fz-tbl:1\.15\}/.test(css));
  assert.ok(/@media print\{body,body\.embed-dzy\[data-fz\]\{--fz:1!important;--fz-tbl:1!important\}\}/.test(css));
  assert.ok(!/\[data-fz="[23]"\]/.test(css.replace(/body\.embed-dzy\[data-fz="[23]"\]/g, '')), '倍率只能掛在 body.embed-dzy 底下');
});

t('接線：index.html 載入 fz.js（在 staff.js 之前）；staff.js 只在嵌入分支套用並驗來源', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.indexOf('js/fz.js') > 0 && html.indexOf('js/fz.js') < html.indexOf('js/staff.js'));
  const st = fs.readFileSync(path.join(ROOT, 'js/staff.js'), 'utf8');
  assert.strictEqual(st.split('FZ.apply(document.body, FZ.fromSearch').length - 1, 1);
  const lf = /function listenFz\(\)[\s\S]*?\n  }\n/.exec(st)[0];
  assert.ok(/e\.origin !== CFG\.DZY_ORIGIN \|\| e\.source !== window\.parent/.test(lf));
});

console.log('fontsize.test.js：' + n + ' 項通過');
