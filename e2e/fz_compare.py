# -*- coding: utf-8 -*-
"""字體大小（2026-12-05 第 2 批）佈告欄：改前改後截圖逐像素比對、三段量字、版面檢查。一律用 /usr/bin/python3（playwright、PIL 只裝在那支）。
獨立工具，不在 run.py 裡（要兩份靜態檔：改前一份、改後一份）。全部走 E2E 本機伺服器＋示範資料（js/demo-data.js），不連正式；
管理系統（假裝在 https://dzy.mozhuting.com）用一張最小的外框頁，只做「入場券回覆」「換字級時送 {type:'dzy-fz'}」，佈告欄網址假裝在 https://dzy-bulletin.github.io。
  /usr/bin/python3 e2e/fz_compare.py shots <靜態檔目錄> <輸出目錄> [fz]     # 截圖＋量字 json。fz 不給＝網址不帶 fz（改前版本只能這樣）；給 1／2／3＝網址帶 &fz=N
  /usr/bin/python3 e2e/fz_compare.py live  <靜態檔目錄> <輸出目錄> <從>:<到>  # 先用 fz=<從> 開，登入完再由外框送 {type:'dzy-fz',fz:<到>}（驗已開著的畫面即時換）
  /usr/bin/python3 e2e/fz_compare.py diff  <目錄A> <目錄B>                  # 逐像素比對兩個目錄同名 png
  /usr/bin/python3 e2e/fz_compare.py ratio <標準目錄> <放大目錄> <倍率>      # 量字 json 比對：每個字的 font-size／line-height 應為標準 × 倍率
  /usr/bin/python3 e2e/fz_compare.py layout                                # 三段 × 375／390／1280：橫向捲動、文字被截、按鈕重疊（量 DOM，不看圖）
  /usr/bin/python3 e2e/fz_compare.py standalone <靜態檔目錄> <輸出目錄> [fz]  # 單獨開網址（不嵌在管理系統）：網址再怎麼帶 fz= 都不能變（拿改前版本與改後版本帶 fz=3 逐像素比）"""
import json, os, sys, subprocess, socket, time, urllib.request, mimetypes, tempfile, shutil
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
PARENT = 'https://dzy.mozhuting.com'
BUL = 'https://dzy-bulletin.github.io'
API = 'https://dingzhaoyuandemac-mini.tailc27c34.ts.net'
T = lambda n: 'e2e0' + '0' * 57 + n      # 同仁入場券（E2E 伺服器認 e2e0 開頭，後三碼＝管理系統編號）
TA = lambda n: 'e2ea' + '0' * 57 + n     # 公告管理券

HOST_HTML = """<!doctype html><meta charset=utf-8><body style="margin:0"><iframe id=f style="border:0;width:100vw;height:100vh;display:block"></iframe><script>
var q=new URLSearchParams(location.search), f=document.getElementById('f');
var tk=q.get('t')||'';
f.src='%(bul)s/index.html?embed=dzy'+(q.get('view')?'&view='+q.get('view'):'')+(q.get('fz')?'&fz='+q.get('fz'):'');
addEventListener('message',function(e){
  if(e.origin!=='%(bul)s'||e.source!==f.contentWindow)return;
  if(e.data&&e.data.type==='dzyb-sso-ready')f.contentWindow.postMessage({type:'dzy-sso',ticket:tk||null},'%(bul)s');
});
window.sendFz=function(n){f.contentWindow.postMessage({type:'dzy-fz',fz:n},'%(bul)s');};
window.sendNav=function(p){f.contentWindow.postMessage({type:'dzy-bulletin-nav',v:1,p:p},'%(bul)s');};
</script>""" % {'bul': BUL}


def free_port():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); p = s.getsockname()[1]; s.close(); return p


class Env(object):
    def __init__(self, static_dir):
        from playwright.sync_api import sync_playwright
        self.static = static_dir
        self.port = free_port()
        self.data = tempfile.mkdtemp(prefix='fzb-data-'); home = tempfile.mkdtemp(prefix='fzb-home-')
        self._tmp = [self.data, home]
        env = dict(os.environ, DZYB_NO_DOTENV='1', E2E='1', PORT=str(self.port), DATA_DIR=self.data, HOME=home)
        for k in ['BRIDGE_URL', 'BRIDGE_KEY', 'ALLOW_ORIGIN', 'DZY_PLATFORM_URL', 'BULLETIN_SVC_KEY']: env.pop(k, None)
        self.srv = subprocess.Popen(['node', os.path.join(REPO, 'server/index.js')], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try: urllib.request.urlopen('http://127.0.0.1:%d/health' % self.port, timeout=1); break
            except Exception: time.sleep(0.1)
        seed = json.loads(subprocess.check_output(['node', '-e', "const L=require('%s/js/logic.js');console.log(JSON.stringify(require('%s/js/demo-data.js')(L)))" % (REPO, REPO)]))
        for s in seed['staff']:
            if s['id'] == 'S-002': s['dzy'] = 'DZY002'
        seed['adminPass'] = 'adminpass88'
        self.post('/__seed', seed)
        self.post('/', {'action': 'adminLogin', 'pass': 'adminpass88'})
        self.pw = sync_playwright().start()
        self.browser = self.pw.chromium.launch()
        self.errs = []

    def post(self, path, body):
        r = urllib.request.Request('http://127.0.0.1:%d%s' % (self.port, path), data=json.dumps(body).encode(), headers={'Content-Type': 'text/plain'})
        return json.loads(urllib.request.urlopen(r).read())

    def new_page(self, w, h):
        ctx = self.browser.new_context(viewport={'width': w, 'height': h}, timezone_id='Asia/Taipei', locale='zh-TW')
        page = ctx.new_page()
        page.on('pageerror', lambda e: self.errs.append(str(e)))
        page.on('dialog', lambda d: d.dismiss())
        static = self.static
        def serve(route):
            u = urlparse(route.request.url)
            if u.netloc == 'dzy.mozhuting.com':
                return route.fulfill(status=200, body=HOST_HTML, content_type='text/html; charset=utf-8')
            p = u.path
            if p.endswith('/'): p += 'index.html'
            f = os.path.join(static, p.lstrip('/'))
            if not os.path.isfile(f): return route.fulfill(status=404, body='nf')
            route.fulfill(status=200, body=open(f, 'rb').read(), content_type=(mimetypes.guess_type(f)[0] or 'application/octet-stream'), headers={'Cache-Control': 'no-store'})
        self.n = getattr(self, 'n', 0) + 1
        xff = '203.0.113.%d' % (self.n % 250 + 1)   # 每個畫面換一個來源 IP：登入有每分鐘次數上限，不換會被擋
        def api(route):
            u = urlparse(route.request.url)
            if route.request.method == 'OPTIONS':
                return route.fulfill(status=204, headers={'Access-Control-Allow-Origin': BUL, 'Access-Control-Allow-Headers': '*'})
            r = urllib.request.Request('http://127.0.0.1:%d%s' % (self.port, u.path or '/'), data=(route.request.post_data or '').encode() or None,
                                       headers={'Content-Type': 'text/plain', 'X-Forwarded-For': xff}, method=route.request.method)
            body = urllib.request.urlopen(r).read()
            route.fulfill(status=200, body=body, content_type='application/json', headers={'Access-Control-Allow-Origin': BUL})
        page.route(PARENT + '/**', serve)
        page.route(BUL + '/**', serve)
        page.route(API + '/**', api)
        return ctx, page

    def close(self):
        try:
            self.browser.close(); self.pw.stop()
        except Exception:
            pass
        self.srv.terminate()
        for d in self._tmp: shutil.rmtree(d, ignore_errors=True)


FONTS_JS = """() => {
  const out = [];
  const walk = (el, path) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const own = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
    if (own) out.push({ p: path, fs: parseFloat(cs.fontSize), lh: cs.lineHeight === 'normal' ? 'normal' : parseFloat(cs.lineHeight), t: Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join('').slice(0, 12) });
    Array.from(el.children).forEach((c, i) => walk(c, path + '>' + c.tagName.toLowerCase() + (c.id ? '#' + c.id : '') + ':' + i));
  };
  walk(document.body, 'body');
  return out;
}"""


def scenes(w):
    """(名稱, 要開的 view, 入場券, 進頁後的動作, 視窗高度)。list 類用很高的視窗一次看完，彈窗類用一般高度"""
    tall = 2200
    norm = 812 if w < 700 else 900
    def open_first(fr, page):
        fr.locator('.card').first.click(); fr.locator('#ackBtn, .done').first.wait_for(timeout=8000); page.wait_for_timeout(500)
    def sign_pad(fr, page):
        open_first(fr, page); fr.locator('#ackBtn').click(); fr.locator('.sg-pad').wait_for(timeout=8000); page.wait_for_timeout(500)
    def viewer(fr, page):
        fr.locator('body').evaluate("""() => { document.getElementById('vname').textContent = '請假流程說明_v2.pdf'; const b = document.getElementById('vbody');
          b.innerHTML = '<div class="page"><h4>請假流程說明</h4><div>第一頁預覽（示意）</div><div class="ln"></div><div class="ln"></div></div><div class="grid"><table><tr><th>項目</th><th>金額</th></tr><tr><td>勞保</td><td>1,200</td></tr></table></div>'; document.getElementById('viewer').classList.add('show'); }""")
        page.wait_for_timeout(300)
    def mgr_receipts(fr, page):
        fr.locator('.arow button').first.click(); page.wait_for_timeout(1500)
    def picker_pin(fr, page):
        fr.locator('.picklist button').first.click(); page.wait_for_timeout(900)
    return [
        ('board', 'board', T('002'), None, tall),
        ('post-open', 'board', T('002'), open_first, norm),
        ('post-sign', 'board', T('002'), sign_pad, norm),
        ('viewer', 'board', T('002'), viewer, norm),
        ('hist', 'hist', T('002'), None, tall),
        ('manage', 'posts', TA('005'), None, tall),
        ('manage-receipts', 'posts', TA('005'), mgr_receipts, tall),
        ('new', 'new', TA('005'), None, tall),
        ('picker', 'board', '', None, norm),
        ('picker-pin', 'board', '', picker_pin, norm),
    ]


def open_scene(env, w, name, view, ticket, act, h, fz, to_fz=None):
    ctx, page = env.new_page(w, h)
    v = {'board': '', 'hist': '', 'posts': 'posts', 'new': 'new'}[view]
    url = PARENT + '/host.html?t=' + ticket + (('&view=' + v) if v else '') + (('&fz=' + str(fz)) if fz else '')
    page.goto(url)
    fr = page.frame_locator('iframe')
    sel = {'board': '.card, .empty', 'hist': '.card, .empty', 'posts': '.arow, .panel', 'new': '#fTitle'}[view] if ticket else '.picklist button'
    fr.locator(sel).first.wait_for(timeout=15000)
    page.wait_for_timeout(2600)       # 「你好，xxx」提示 2 秒後消失
    if view == 'hist':
        page.evaluate("() => window.sendNav('hist')")      # 管理系統頁頂分頁切換：由外框送 dzy-bulletin-nav
        page.wait_for_timeout(1500)
    if to_fz:
        page.evaluate("n => window.sendFz(n)", to_fz); page.wait_for_timeout(600)
    if act: act(fr, page)
    page.wait_for_timeout(400)
    return ctx, page, fr


def shot_all(static, out, fz, to_fz=None, widths=(375, 1280)):
    os.makedirs(out, exist_ok=True)
    env = Env(static)
    try:
        for w in widths:
            for (name, view, ticket, act, h) in scenes(w):
                ctx, page, fr = open_scene(env, w, name, view, ticket, act, h, fz, to_fz)
                base = os.path.join(out, '%s_%d' % (name, w))
                page.screenshot(path=base + '.png')
                fonts = fr.locator('body').evaluate(FONTS_JS)
                json.dump(fonts, open(base + '.json', 'w'), ensure_ascii=False)
                st = fr.locator('body').evaluate("() => ({fz: document.body.getAttribute('data-fz'), embed: document.body.classList.contains('embed-dzy'), search: location.search})")
                print('%-16s %4d  fonts=%3d  %s' % (name, w, len(fonts), st))
                ctx.close()
        if env.errs: print('pageerror:', env.errs)
    finally:
        env.close()


def standalone(static, out, fz):
    """單獨開（?mode=local 假資料、不在框內）：選名字、輸入密碼、登入後的公告列表、公告內容。網址可帶 &fz=3，倍率應完全不生效"""
    os.makedirs(out, exist_ok=True)
    env = Env(static)
    try:
        for w in (375, 1280):
            ctx, page = env.new_page(w, 900)
            page.goto(BUL + '/index.html?mode=local' + (('&fz=' + str(fz)) if fz else ''))
            page.locator('.picklist button').first.wait_for(timeout=15000); page.wait_for_timeout(600)
            page.screenshot(path=os.path.join(out, 'solo-picker_%d.png' % w))
            page.locator('.picklist button').first.click(); page.wait_for_timeout(600)
            page.screenshot(path=os.path.join(out, 'solo-pin_%d.png' % w))
            page.locator('#pv').fill('0000'); page.locator('#pfGo').click(); page.locator('.card').first.wait_for(timeout=10000); page.wait_for_timeout(2600)
            page.screenshot(path=os.path.join(out, 'solo-board_%d.png' % w))
            page.locator('.card').first.click(); page.locator('#ackBtn, .done').first.wait_for(timeout=8000); page.wait_for_timeout(500)
            page.screenshot(path=os.path.join(out, 'solo-post_%d.png' % w))
            st = page.evaluate("() => ({fz: document.body.getAttribute('data-fz'), embed: document.body.classList.contains('embed-dzy'), bodyFont: getComputedStyle(document.body).fontSize})")
            print('standalone %4d %s' % (w, st))
            ctx.close()
        if env.errs: print('pageerror:', env.errs)
    finally:
        env.close()


def diff_dirs(a, b):
    from PIL import Image, ImageChops
    names = sorted(n for n in os.listdir(a) if n.endswith('.png') and os.path.exists(os.path.join(b, n)))
    same = 0; bad = []
    for n in names:
        A = Image.open(os.path.join(a, n)).convert('RGB'); B = Image.open(os.path.join(b, n)).convert('RGB')
        if A.size != B.size: bad.append((n, 'size %s vs %s' % (A.size, B.size))); continue
        D = ImageChops.difference(A, B)
        if D.getbbox() is None: same += 1
        else: bad.append((n, '%d 像素不同 bbox=%s' % (sum(1 for p in D.getdata() if p != (0, 0, 0)), D.getbbox())))
    print('逐像素相同 %d／%d' % (same, len(names)))
    for n, m in bad: print('  差異', n, m)
    return len(bad)


def ratio(a, b, k):
    k = float(k); bad = 0; total = 0
    for n in sorted(os.listdir(a)):
        if not n.endswith('.json') or not os.path.exists(os.path.join(b, n)): continue
        A = json.load(open(os.path.join(a, n))); B = json.load(open(os.path.join(b, n)))
        if len(A) != len(B): print('  元素數不同', n, len(A), len(B)); bad += 1; continue
        for x, y in zip(A, B):
            total += 1
            ok = abs(y['fs'] - x['fs'] * k) < 0.03 * max(1, k)
            if ok and x['lh'] != 'normal' and y['lh'] != 'normal' and abs(y['lh'] - x['lh'] * k) > 0.35 and abs(y['lh'] / y['fs'] - x['lh'] / x['fs']) > 0.01: ok = False
            if not ok:
                bad += 1; print('  不符', n, x['p'], x['t'], x['fs'], '→', y['fs'], x['lh'], '→', y['lh'])
    print('量字：%d 個有文字的元素，倍率 %s，不符 %d' % (total, k, bad))
    return bad


LAYOUT_JS = """() => {
  const doc = document.documentElement, b = document.body, res = {hscroll: Math.max(doc.scrollWidth - doc.clientWidth, b.scrollWidth - b.clientWidth), clipped: [], overlap: [], offscreen: []};
  const vis = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const nm = el => (el.id || (typeof el.className === 'string' ? el.className : '') || el.tagName) + ':' + (el.textContent || '').trim().slice(0, 10);
  document.querySelectorAll('body *').forEach(el => {
    if (!vis(el)) return;
    const cs = getComputedStyle(el);
    const own = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent.trim());
    if (own && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) res.clipped.push(nm(el));
    const r = el.getBoundingClientRect();
    if (own && (r.right > innerWidth + 1 || r.left < -1)) res.offscreen.push(nm(el));
  });
  // 有彈窗／檢視器蓋著時，只檢查最上層那一塊（底下被遮住的按鈕不算重疊）
  const top = document.getElementById('viewer').classList.contains('show') ? document.getElementById('viewer') : document.getElementById('mask').classList.contains('show') ? document.getElementById('mask') : document.body;
  const btns = Array.from(top.querySelectorAll('button, .btn')).filter(vis);
  for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) {
    if (btns[i].contains(btns[j]) || btns[j].contains(btns[i])) continue;
    const a = btns[i].getBoundingClientRect(), c = btns[j].getBoundingClientRect();
    const w = Math.min(a.right, c.right) - Math.max(a.left, c.left), h = Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top);
    if (w > 2 && h > 2) res.overlap.push(nm(btns[i]) + ' x ' + nm(btns[j]));
  }
  return res;
}"""


def layout():
    env = Env(os.path.abspath(REPO)); bad = 0; n = 0
    try:
        for fz in (1, 2, 3):
            for w in (375, 390, 1280):
                for (name, view, ticket, act, h) in scenes(w):
                    ctx, page, fr = open_scene(env, w, name, view, ticket, act, h, fz)
                    r = fr.locator('body').evaluate(LAYOUT_JS)
                    n += 1
                    flag = r['hscroll'] > 0 or r['clipped'] or r['overlap'] or r['offscreen']
                    if flag: bad += 1
                    print(('fz=%d w=%4d %-16s hscroll=%d clipped=%s overlap=%s offscreen=%s' % (fz, w, name, r['hscroll'], r['clipped'][:4], r['overlap'][:4], r['offscreen'][:4])) if flag else ('fz=%d w=%4d %-16s OK' % (fz, w, name)))
                    ctx.close()
        print('版面檢查 %d 項，有問題 %d 項' % (n, bad))
    finally:
        env.close()
    return bad


if __name__ == '__main__':
    c = sys.argv[1] if len(sys.argv) > 1 else ''
    if c == 'shots': shot_all(os.path.abspath(sys.argv[2]), sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 else None)
    elif c == 'live':
        a, b = sys.argv[4].split(':'); shot_all(os.path.abspath(sys.argv[2]), sys.argv[3], int(a), int(b))
    elif c == 'diff': sys.exit(1 if diff_dirs(sys.argv[2], sys.argv[3]) else 0)
    elif c == 'ratio': sys.exit(1 if ratio(sys.argv[2], sys.argv[3], sys.argv[4]) else 0)
    elif c == 'layout': sys.exit(1 if layout() else 0)
    elif c == 'standalone': standalone(os.path.abspath(sys.argv[2]), sys.argv[3], int(sys.argv[4]) if len(sys.argv) > 4 else None)
    else:
        print(__doc__); sys.exit(2)
