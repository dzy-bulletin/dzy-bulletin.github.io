#!/usr/bin/env node
'use strict';
// 字體大小（2026-12-04）：佈告欄前端字級改成「原本 px × 倍率 --fz」的轉換與掃描工具。
//   node tools/fz-tools.js convert [--write]   把還是寫死 px／rem 的字級（font-size、font 簡寫的大小、line-height px）改成 calc(原值 * var(--fz))；沒加 --write 只列清單
//   node tools/fz-tools.js scan                 掃描：剩下沒乘 --fz、也不在列印專用清單的寫死字級；有就列出並以代碼 1 結束（test/fontsize.test.js 也呼叫它）
// 標準段 --fz 為 1：calc(13px * 1) 與 13px 相同，畫面逐像素不變。倍率只在 body.embed-dzy（嵌在管理系統）且網址帶 fz 或收到 {dzy-fz} 時才變（css/app.css 開頭、js/fz.js）。
// 不轉的：@media print 區塊裡的、pt／em／% 等相對或列印用單位、手冊頁（guide.html／line.html／preview，獨立網址）、示範模式假頁面與假資料（js/mock*.js、js/demo-data.js）、第三方（js/sha256.js）。
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..');
// 掃描範圍：css/app.css、js/*.js、index.html（line.html、guide.html、preview/ 是獨立網址，不在管理系統嵌入的範圍）
const EXCLUDE = [
  /^js\/(mock[^/]*|demo-data|sha256)\.js$/,   // 示範模式假後端與假資料、第三方雜湊
];
function walkFiles() {
  const out = [path.join(WEB, 'css/app.css'), path.join(WEB, 'index.html')];
  for (const n of fs.readdirSync(path.join(WEB, 'js'))) if (/\.js$/.test(n)) out.push(path.join(WEB, 'js', n));
  return out;
}
// 列印專用（不乘倍率、列清單）：寫在 @media print 區塊裡的一律算；區塊外但只給列印用的選擇器放這裡（目前沒有）
const PRINT_ONLY_SEL = [];
const rel = p => path.relative(WEB, p).split(path.sep).join('/');
const files = () => walkFiles().filter(p => !EXCLUDE.some(r => r.test(rel(p)))).sort();

const blank = s => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '));

// 單純的 CSS 走訪：每條規則給 {sel, bodyStart, bodyEnd, ctx}（ctx＝外層 @ 規則的前言）
function cssRules(css) {
  const t = blank(css), out = [], stack = [];
  let last = 0, q = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '{') {
      const pre = t.slice(last, i).trim();
      if (/^@(media|supports|container|layer|document)/i.test(pre)) stack.push({ at: pre });
      else if (/^@/.test(pre)) stack.push({ at: pre, leaf: true });
      else stack.push({ sel: pre, bodyStart: i + 1 });
      last = i + 1;
    } else if (c === '}') {
      const top = stack.pop();
      if (top && top.sel !== undefined) out.push({ sel: top.sel, bodyStart: top.bodyStart, bodyEnd: i, ctx: stack.map(x => x.at) });
      last = i + 1;
    } else if (c === ';' && stack.length === 0) last = i + 1;
  }
  return { text: t, rules: out };
}
const inPrint = r => r.ctx.some(c => /print/i.test(c)) || PRINT_ONLY_SEL.some(re => re.test(r.sel));

const NUM = '(-?\\d*\\.?\\d+)';
const calc = (n, u) => `calc(${n}${u} * var(--fz))`;
// 回 {kind:'convert', out} | {kind:'skip'} | {kind:'manual'}
function convValue(prop, v) {
  const imp = /\s*!important\s*$/i.exec(v);
  const core = imp ? v.slice(0, imp.index) : v;
  const tail = imp ? imp[0].replace(/^\s+/, '') : '';
  if (/var\(--fz/.test(core)) return { kind: 'done' };
  if (prop === 'font-size') {
    const m = new RegExp('^\\s*' + NUM + '(px|rem)\\s*$').exec(core);
    if (m) return { kind: 'convert', out: calc(m[1], m[2]) + tail };
    if (/\d(px|rem)\b/.test(core)) return { kind: 'manual' };   // clamp(…px…) 之類
    return { kind: 'skip' };                                     // pt、em、%、關鍵字、inherit
  }
  if (prop === 'line-height') {
    const m = new RegExp('^\\s*' + NUM + 'px\\s*$').exec(core);
    if (m) return { kind: 'convert', out: calc(m[1], 'px') + tail };
    return { kind: 'skip' };
  }
  if (prop === 'font') {
    // font: [style/weight] SIZE[/LINE] family。大小是第一個「數字＋px／rem」且前面是空白或開頭
    const re = new RegExp('(^|\\s)' + NUM + '(px|rem)(?:/' + NUM + '(px)?)?(?=\\s|$)');
    const m = re.exec(core);
    if (!m) return { kind: 'skip' };
    let rep = m[1] + calc(m[2], m[3]);
    if (m[4] !== undefined) rep += '/' + (m[5] ? calc(m[4], 'px') : m[4]);
    return { kind: 'convert', out: core.slice(0, m.index) + rep + core.slice(m.index + m[0].length) + tail };
  }
  return { kind: 'skip' };
}

const DECL = /(^|[;{\s])(font-size|line-height|font)(\s*:\s*)([^;}]*)/g;
function processCss(src) {
  const { text, rules } = cssRules(src);
  const edits = [], manual = [], left = [];
  for (const r of rules) {
    const body = text.slice(r.bodyStart, r.bodyEnd);
    const print = inPrint(r);
    DECL.lastIndex = 0;
    let m;
    while ((m = DECL.exec(body))) {
      const prop = m[2], val = m[4];
      const start = r.bodyStart + m.index + m[1].length + prop.length + m[3].length;
      const line = src.slice(0, start).split('\n').length;
      const cv = convValue(prop, val);
      if (cv.kind === 'convert') {
        if (print) left.push({ line, sel: r.sel, prop, val: val.trim(), print: true });
        else { edits.push({ start, end: start + val.length, text: cv.out, line, sel: r.sel, prop, val: val.trim() }); left.push({ line, sel: r.sel, prop, val: val.trim(), print: false, converted: true }); }
      } else if (cv.kind === 'manual') manual.push({ line, sel: r.sel, prop, val: val.trim() });
    }
  }
  return { edits, manual, left };
}
function applyEdits(src, edits) {
  let out = src;
  for (const e of edits.slice().sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

// JS／HTML：行內 style 與字串裡的 font-size／font 簡寫（只掃，不自動改；數量少，人工改）
const JS_PAT = /font-size\s*:\s*(-?\d*\.?\d+)(px|rem)\b(?![^;'"`}]*var\(--fz)|font\s*:\s*[^;'"`}]*?\d(px|rem)\b|\bfontSize\s*[=:]\s*['"`]?\d*\.?\d+(px|rem)\b|\bfont-size=['"]?\d/g;      // 最後兩項：el.style.fontSize = '12px'、SVG font-size="12" 屬性
function scanJs(src) {
  const out = [];
  const lines = src.split('\n');
  lines.forEach((ln, i) => {
    const code = ln.replace(/\/\/.*$/, '');
    JS_PAT.lastIndex = 0;
    let m;
    while ((m = JS_PAT.exec(code))) {
      // 已經是 calc(Npx * var(--fz)) 的不算
      const seg = code.slice(m.index, m.index + m[0].length + 40);
      if (/font-size\s*:\s*calc\([^)]*var\(--fz/.test(seg)) continue;
      out.push({ line: i + 1, text: m[0].trim() });
    }
  });
  return out;
}

function scan() {
  const todo = [], printList = [], manual = [];
  for (const p of files()) {
    const src = fs.readFileSync(p, 'utf8');
    const r0 = rel(p);
    if (p.endsWith('.css')) {
      const { edits, manual: mn, left } = processCss(src);
      edits.forEach(e => todo.push(`${r0}:${e.line} ${e.sel} { ${e.prop}: ${e.val} }`));
      mn.forEach(e => manual.push(`${r0}:${e.line} ${e.sel} { ${e.prop}: ${e.val} }`));
      left.filter(x => x.print).forEach(e => printList.push(`${r0}:${e.line} ${e.sel} { ${e.prop}: ${e.val} }`));
    } else {
      for (const h of scanJs(src)) todo.push(`${r0}:${h.line} ${h.text}`);
    }
  }
  return { todo, printList, manual };
}

function convert(write) {
  let n = 0, nm = 0;
  const per = {};
  for (const p of files().filter(f => f.endsWith('.css'))) {
    const src = fs.readFileSync(p, 'utf8');
    const { edits, manual } = processCss(src);
    if (!edits.length && !manual.length) continue;
    per[rel(p)] = edits.length; n += edits.length; nm += manual.length;
    manual.forEach(e => console.log(`手動：${rel(p)}:${e.line} ${e.sel} { ${e.prop}: ${e.val} }`));
    if (write) fs.writeFileSync(p, applyEdits(src, edits));
  }
  console.log(JSON.stringify(per, null, 1));
  console.log(`${write ? '已改' : '會改'} ${n} 處 CSS 字級／行高；需手動 ${nm} 處（JS 內拼的 style 另外用 scan 找）`);
}

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'convert') convert(process.argv.includes('--write'));
  else if (cmd === 'scan') {
    const { todo, printList, manual } = scan();
    console.log(`列印專用（不乘倍率）${printList.length} 處：`); printList.forEach(x => console.log('  P ' + x));
    console.log(`需要手動處理 ${manual.length} 處：`); manual.forEach(x => console.log('  M ' + x));
    console.log(`剩下沒乘 --fz 的寫死字級 ${todo.length} 處：`); todo.forEach(x => console.log('  X ' + x));
    process.exit(todo.length + manual.length ? 1 : 0);
  } else { console.log('用法：node tools/fz-tools.js convert [--write] | scan'); process.exit(2); }
}
module.exports = { scan, scanJs, cssRules, processCss, convValue, files };
