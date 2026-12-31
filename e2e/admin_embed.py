#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""電子佈告欄「公告管理新版」（嵌入管理系統 ?embed=dzy&view=posts|new，PR #58）資料帶入測試。

  /usr/bin/python3 e2e/admin_embed.py                    # 瀏覽器：隨機種子，完整型資料（桌機＋手機＋中間寬度、按鈕稽核、截圖）
  E2E_SEED=12345 /usr/bin/python3 e2e/admin_embed.py     # 重現同一組資料
  /usr/bin/python3 e2e/admin_embed.py --no-browser [--seeds 300] [--flows 300]
      # 不開瀏覽器：N 個種子做「資料產生器自洽＋對照後端 API 回傳」，再用假 DOM（e2e/admin_embed_dom.js）跑真的前端走同一套操作流程

自己起本機 E2E 伺服器（server/index.js E2E=1，暫存資料夾、空閒埠）與靜態站；不讀 server/.env、不連任何外部網址。
假管理系統＝同一個靜態站用 127.0.0.1 開的外框頁（佈告欄用 localhost 開，兩者不同來源），比照正式 iframe 不加 allow 屬性。
"""
import json, os, random, re, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.request
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import dataset as D
import admin_embed_data as X
from admin_embed_flow import Flow, OBSERVE_JS, TICKET, first_diff

ART = os.path.join(HERE, 'artifacts', 'admin_embed')
TODAY = (datetime.now(timezone.utc) + timedelta(hours=8)).date()
results, knowns = [], {}
QUIET = False


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    if not ok:
        print('  FAIL ' + name + '  ← ' + str(detail)[:500])
    elif not QUIET:
        print('  PASS ' + name)


def known(name, evidence):
    if name not in knowns:
        knowns[name] = evidence


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Server(object):
    """本機 E2E 後端（真的 server/index.js＋gas/Service.js＋SQLite，Google 一律假的）。"""

    def __enter__(self):
        self.tmp = tempfile.mkdtemp(prefix='bm-e2e-')
        data, home = os.path.join(self.tmp, 'data'), os.path.join(self.tmp, 'home')
        os.makedirs(data)
        os.makedirs(home)
        port = free_port()
        self.base = 'http://127.0.0.1:%d' % port
        env = dict(os.environ, DZYB_NO_DOTENV='1', E2E='1', PORT=str(port), DATA_DIR=data, HOME=home,
                   DZY_LOGIN_PER_MIN='1000000', DZY_LOGIN_GLOBAL_PER_MIN='1000000')
        for k in ['BRIDGE_URL', 'BRIDGE_KEY', 'ALLOW_ORIGIN', 'DZY_PLATFORM_URL', 'BULLETIN_SVC_KEY', 'STAFF_SOURCE', 'ADMIN_PASSCODE_LOGIN']:
            env.pop(k, None)
        node = shutil.which('node') or os.path.expanduser('~/.local/node/bin/node')
        self.node = node
        self.log = open(os.path.join(self.tmp, 'server.err'), 'w')
        self.proc = subprocess.Popen([node, os.path.join(ROOT, 'server', 'index.js')], env=env, stdout=subprocess.DEVNULL, stderr=self.log)
        for _ in range(100):
            try:
                urllib.request.urlopen(self.base + '/health', timeout=1)
                return self
            except Exception:
                if self.proc.poll() is not None:
                    break
                time.sleep(0.1)
        self.__exit__(None, None, None)
        raise RuntimeError('E2E 伺服器起不來')

    def api(self, path, body):
        req = urllib.request.Request(self.base + path, data=json.dumps(body, ensure_ascii=False).encode(), headers={'Content-Type': 'text/plain'})
        return json.loads(urllib.request.urlopen(req, timeout=60).read())

    def __exit__(self, *a):
        self.proc.terminate()          # 只停自己起的這一支
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        self.log.close()
        shutil.rmtree(self.tmp, ignore_errors=True)


# ---------- 非瀏覽器驅動 ----------
class DomDriver(object):
    standalone = True      # 只有這支驅動能開獨立網址的舊版面

    def __init__(self, server):
        self.p = subprocess.Popen([server.node, os.path.join(HERE, 'admin_embed_dom.js'), server.base],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, universal_newlines=True, encoding='utf-8')

    def cmd(self, **c):
        self.p.stdin.write(json.dumps(c, ensure_ascii=False) + '\n')
        self.p.stdin.flush()
        r = json.loads(self.p.stdout.readline())
        if not r['ok']:
            raise RuntimeError(r['error'])
        return r['data']

    def open(self, view, ticket): self.cmd(op='open', view=view, ticket=ticket)
    def click(self, sel, nth=0): self.cmd(op='click', sel=sel, nth=nth)
    def press(self, sel, key): self.cmd(op='press', sel=sel, key=key)
    def fill(self, sel, value): self.cmd(op='fill', sel=sel, value=value)
    def upload(self, paths, via_label=False): self.cmd(op='files', paths=paths)
    def observe(self): return self.cmd(op='observe', js=OBSERVE_JS)
    def events(self): return self.cmd(op='events')
    def set_confirm(self, v): self.cmd(op='confirm', accept=v)
    def clip_set(self, t): self.cmd(op='clipSet', text=t)
    def clip_get(self): return self.cmd(op='clipGet')
    def clip_fail(self, v): self.cmd(op='clipFail', on=v)
    # code＝回的錯誤碼（預設 SERVER＝結果不明）；lost＝請求照送、伺服器寫了，回應當成逾時弄丟
    def fail(self, action, code=None): self.cmd(op='fail', action=action, code=code)
    # late＝前端先拿到逾時，請求之後 land() 才送到後端（第一次晚寫入）
    def hold(self, action, reply=False, fail=False, code=None, lost=False, late=False):
        self.cmd(op='hold', action=action, reply=reply, fail=fail, code=code, lost=lost, late=late)

    # 整頁重載：新的分頁實例、同一個 sessionStorage；預設同一個框（window.name 留著），new_frame＝框重建
    # kill＝舊頁面沒收到 pagehide 就沒了
    def reload(self, view, ticket, new_frame=False, kill=False): self.cmd(op='reload', view=view, ticket=ticket, newFrame=new_frame, kill=kill)
    def storage_break(self, on): self.cmd(op='storageBreak', on=on)
    def storage_set(self, text): self.cmd(op='storageSet', text=text)
    def stored(self): return self.cmd(op='stored')
    def clip_store(self): return self.cmd(op='clipStore')            # 分頁儲存區裡剪貼簿警告的紀錄 [[鍵, 值]]
    def clip_store_set(self, key, value): self.cmd(op='clipStoreSet', key=key, value=value)
    def set_token(self, t): self.cmd(op='token', value=t)   # 同一頁換了一次登入（localStorage 的管理憑證被覆蓋）

    def land(self): return self.cmd(op='land')
    def wall(self, ms): self.cmd(op='wall', ms=ms)
    def log(self): return self.cmd(op='log')
    def clip_accept(self, first=False): self.cmd(op='clipAccept', first=first)
    def poison(self, action, data, raw=None): self.cmd(op='poison', action=action, data=data, raw=raw)
    def open_poisoned(self, view, ticket, action, data): self.cmd(op='open', view=view, ticket=ticket, poison={'action': action, 'data': data})
    def errors(self): return self.cmd(op='errors')
    def sabotage(self, mark, only=''): self.cmd(op='sabotage', mark=mark, only=only)
    def copy_event(self, collapsed=False): self.cmd(op='copyEvent', collapsed=collapsed)
    def win_focus(self): self.cmd(op='winFocus')
    def visible(self): self.cmd(op='visible')
    def hidden(self): self.cmd(op='hidden')
    def clip_hang(self, on, legacy_ok=False): self.cmd(op='clipHang', on=on, legacy=legacy_ok)
    def clip_reject(self, first=False): self.cmd(op='clipReject', first=first)
    def advance(self, ms): self.cmd(op='advance', ms=ms)
    def mark(self, sel): self.cmd(op='mark', sel=sel)
    def marked(self, sel): return self.cmd(op='marked', sel=sel)
    def value(self, sel): return self.cmd(op='value', sel=sel)
    def release(self): self.cmd(op='release')
    def force(self, sel): self.cmd(op='force', sel=sel)
    def disabled(self, sel): return self.cmd(op='disabled', sel=sel)
    def texts(self, sel): return self.cmd(op='texts', sel=sel)
    def requests(self, action): return self.cmd(op='requests', action=action)
    def wait_toast(self): pass
    def scan(self, screen): pass

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=10)


def api_compare(server, data, W):
    """後端 adminData／receipts 對照測試自己算的預期值。回傳問題清單。"""
    bad = []
    tok = server.api('/', {'action': 'dzyAdminLogin', 'ticket': TICKET})['data']['atoken']
    got = server.api('/', {'action': 'adminData', 'atoken': tok})['data']
    have = dict((p['id'], p) for p in got['posts'])
    if sorted(have) != sorted(W.posts):
        bad.append('公告清單不同')
    for pid, p in W.posts.items():
        g = have.get(pid)
        if not g:
            continue
        r, t = W.counts(p)
        st, off, month = D.status(p, W.today)
        exp = [st, off, month, r, t, p['pinned'], [u for u in D.UNITS if u in p['units']]]
        act = [g['status']['state'], g['status']['offDate'], g['status']['month'], g['readCount'], g['targetCount'], g['pinned'], g['units']]
        if exp != act:
            bad.append('%s adminData %s' % (pid, first_diff(act, exp)))
        rc = server.api('/', {'action': 'receipts', 'atoken': tok, 'postId': pid})['data']['rows']
        act = [[x['name'], x['unit'], x['read'], x['active'], x['inTarget'], x['at'], bool(x['sig'])] for x in rc]
        exp = [[x['name'], x['unit'], x['read'], x['active'], x['inTarget'], x['at'], x['sig']] for x in W.rows(p)]
        if exp != act:
            bad.append('%s receipts %s' % (pid, first_diff(act, exp)))
    return bad


def run_no_browser(seed0, seeds, flows):
    global QUIET
    QUIET = True
    print('非瀏覽器驗證｜起始種子 %d｜資料＋API 對照 %d 個種子、假 DOM 操作流程 %d 個種子｜今天 %s' % (seed0, seeds, flows, TODAY))
    shapes, t0, bad_seeds = {}, time.time(), []
    with open(os.path.join(ROOT, 'css', 'app.css'), encoding='utf-8') as f:      # 假 DOM 不算版面，停用樣式直接查 CSS
        check('「＋ 加檔案」停用時有變灰的樣式', re.search(r'\.bf-file:disabled\s*\+\s*\.bf-add\s*\{[^}]*opacity', f.read()), 'css/app.css 找不到')
    with Server() as server:
        drv = DomDriver(server)
        try:
            for i in range(seeds):
                seed = seed0 + i
                shape = 'full' if i == 0 else None
                data = X.make(seed, TODAY, shape)
                shapes[data['shape']] = shapes.get(data['shape'], 0) + 1
                before = sum(1 for r in results if not r[1])
                for msg in X.self_check(data, TODAY):
                    check('種子 %d 資料自洽' % seed, False, msg)
                full = X.self_check(X.make(seed, TODAY, 'full'), TODAY)      # 瀏覽器那支只用完整型：每個種子都要湊得齊邊界
                check('種子 %d 完整型邊界齊全' % seed, not full, full[:3])
                flow = Flow(drv, server.api, check, known, seed, TODAY)
                flow.load(data)
                diff = api_compare(server, data, flow.W)
                check('種子 %d 後端回傳與預期一致' % seed, not diff, diff[:3])
                if i < flows:
                    try:
                        flow.run(big=i % 25 == 0)
                        if i % 10 == 0:
                            flow.load(X.make(seed, TODAY, 'full'))
                            flow.probes()
                        if i == 0:
                            flow.empty_states(X.make(seed, TODAY, 'empty'))
                    except Exception as e:
                        check('種子 %d 流程中斷' % seed, False, repr(e)[:1500])
                        drv.close()
                        drv = DomDriver(server)
                    finally:
                        if flow.tmp:
                            shutil.rmtree(flow.tmp, ignore_errors=True)
                if sum(1 for r in results if not r[1]) > before:
                    bad_seeds.append(seed)
                    if len(bad_seeds) >= 3:
                        print('已有 3 個種子失敗，停止')
                        break
        finally:
            drv.close()
    print('資料型態分布：%s' % json.dumps(shapes, ensure_ascii=False))
    finish(seed0, '耗時 %.0f 秒' % (time.time() - t0) + ('｜失敗種子 %s' % bad_seeds if bad_seeds else ''), '--no-browser ')


def finish(seed, extra='', mode=''):
    for name, ev in knowns.items():
        print('  已知問題（重現到，不算失敗）：%s\n      證據：%s' % (name, ev))
    bad = [r for r in results if not r[1]]
    print('\n共 %d 項檢查，通過 %d，失敗 %d｜種子 %d｜%s' % (len(results), len(results) - len(bad), len(bad), seed, extra))
    if bad:
        print('重現：E2E_SEED=%d /usr/bin/python3 e2e/admin_embed.py %s' % (seed, mode))
    sys.exit(1 if bad else 0)


# ---------- 瀏覽器 ----------
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        SimpleHTTPRequestHandler.end_headers(self)

    def do_GET(self):
        if self.path.split('?')[0] != '/__host.html':
            return SimpleHTTPRequestHandler.do_GET(self)
        body = HOST_HTML.encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


# 外框頁：只做「回入場券」；iframe 不加任何屬性（比照 dzy modules/bulletin/index.js）
HOST_HTML = """<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe id="f" style="border:0;width:100vw;height:100vh;display:block"></iframe><script>
var q = new URLSearchParams(location.search), f = document.getElementById('f'), bul = 'http://localhost:' + location.port;
var tk = q.get('t') || null;
f.src = bul + '/index.html?mode=cloud&embed=dzy&view=' + q.get('view') + '&api=' + encodeURIComponent(q.get('api')) + '&dzy=' + encodeURIComponent(location.origin);
addEventListener('message', function (e) {
  if (e.origin !== bul || e.source !== f.contentWindow) return;
  if (e.data && e.data.type === 'dzyb-sso-ready') f.contentWindow.postMessage({ type: 'dzy-sso', ticket: tk }, bul);
});
</script>"""

TOAST_JS = """(() => { window.__toasts = []; document.addEventListener('DOMContentLoaded', () => {
  const t = document.getElementById('toast'); if (!t) return;
  new MutationObserver(() => window.__toasts.push(t.textContent)).observe(t, { childList: true, characterData: true, subtree: true }); }); })();"""


class PwDriver(object):
    standalone = False

    def __init__(self, ctx, page, static_port, api_base, cm, key_of):
        self.ctx, self.pg, self.port, self.api_base, self.cm, self.key_of = ctx, page, static_port, api_base, cm, key_of
        self.pending, self.held, self.counts = set(), [], {}
        self.hold_action = self.fail_action = None
        self.hold_reply = self.hold_fail = False
        self.hold_code = self.fail_code = 'SERVER'
        self.confirms, self.accept, self.errors = [], True, []
        self.shots = 0
        page.on('dialog', self._dialog)
        page.on('pageerror', lambda e: self.errors.append(str(e)))
        page.on('requestfinished', lambda r: self.pending.discard(r))
        page.on('requestfailed', lambda r: self.pending.discard(r))
        ctx.route(api_base + '/**', self._api)

    def _dialog(self, d):
        self.confirms.append(d.message)
        if self.accept:
            d.accept()
        else:
            d.dismiss()

    def _api(self, route):
        req = route.request
        try:
            action = json.loads(req.post_data or '{}').get('action')
        except ValueError:
            action = None
        self.counts[action] = self.counts.get(action, 0) + 1
        if action and action == self.fail_action:
            origin = req.headers.get('origin', '*')
            return route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': origin},
                                 body=json.dumps({'ok': False, 'code': self.fail_code, 'message': '系統忙碌，請稍後再試'}, ensure_ascii=False))
        if action and action == self.hold_action:
            # hold_reply：請求先送出拿到回應，扣著不交給畫面（重現「舊回應晚到」）；hold_fail：放行時回失敗
            self.held.append((route, route.fetch() if self.hold_reply else None, self.hold_fail))
            return None
        self.pending.add(req)
        return route.continue_()

    @property
    def frame(self):
        return self.pg.frame_locator('#f')

    def real_frame(self):
        return self.pg.frames[1]

    def idle(self):
        end, quiet = time.time() + 30, 0
        while quiet < 3:
            self.pg.wait_for_timeout(40)
            uploading_held = any('"uploadFile"' in (h[0].request.post_data or '') for h in self.held)   # 故意扣著的上傳不用等
            busy = bool(self.pending) or (not uploading_held and self.real_frame().locator('#upMsg').count() > 0)
            quiet = 0 if busy else quiet + 1
            if time.time() > end:
                raise RuntimeError('等不到請求結束')

    def open(self, view, ticket):
        url = 'http://127.0.0.1:%d/__host.html?view=%s&api=%s' % (self.port, view, self.api_base + '/')
        if ticket:
            url += '&t=' + ticket
        self.hold_action = self.fail_action = None
        self.held = []
        self.pending.clear()
        self.pg.goto(url)
        self.frame.locator('.bm-card, [data-role="bf"], .errbox:not(:empty)').first.wait_for(timeout=20000)
        self.idle()

    def _loc(self, sel, nth=0):
        return self.frame.locator(sel).nth(nth)

    def click(self, sel, nth=0):
        loc = self._loc(sel, nth)
        key = loc.evaluate(self.key_of)
        loc.click()
        self.cm.mark(key, sel)
        self.idle()

    def press(self, sel, key):
        loc = self._loc(sel)
        k = loc.evaluate(self.key_of)
        loc.press(key)
        self.cm.mark(k, sel + ' ' + key)
        self.idle()

    def fill(self, sel, value):
        loc = self._loc(sel)
        if loc.get_attribute('type') == 'date':
            loc.evaluate("(e, v) => { e.value = v; e.dispatchEvent(new Event('input', {bubbles: true})); e.dispatchEvent(new Event('change', {bubbles: true})); }", value)
        else:
            loc.fill(value)
        self.idle()

    def upload(self, paths, via_label=False):
        inp = self._loc('#fFile')
        self.cm.mark(inp.evaluate(self.key_of), '選附件')
        if via_label:
            lab = self._loc('.bf-add')
            key = lab.evaluate(self.key_of)
            with self.pg.expect_file_chooser(timeout=10000) as fc:
                lab.click()
            fc.value.set_files(paths)
            self.cm.mark(key, '＋ 加檔案開啟選檔視窗')
        else:
            inp.set_input_files(paths)
        self.pg.wait_for_timeout(150)
        self.idle()

    def observe(self):
        self.idle()
        return self.real_frame().evaluate("js => eval('(' + js + ')')(document.getElementById('sheet'))", OBSERVE_JS)

    def events(self):
        self.idle()
        toasts = self.real_frame().evaluate('window.__toasts.splice(0)')
        confirms, self.confirms = self.confirms, []
        return {'toasts': toasts, 'confirms': confirms}

    def set_confirm(self, v): self.accept = v
    def clip_set(self, t): self.pg.evaluate('t => navigator.clipboard.writeText(t)', t)

    def clip_get(self):
        self.idle()
        return self.pg.evaluate('navigator.clipboard.readText()')

    def clip_fail(self, v):
        self.real_frame().evaluate("""on => {
          if (on) { window.__w = navigator.clipboard.writeText; window.__x = document.execCommand;
            navigator.clipboard.writeText = () => Promise.reject(new Error('擋')); document.execCommand = () => false; }
          else { navigator.clipboard.writeText = window.__w; document.execCommand = window.__x; } }""", v)

    def fail(self, action, code=None): self.fail_action, self.fail_code = action, code or 'SERVER'
    def hold(self, action, reply=False, fail=False, code=None):
        self.hold_action, self.hold_reply, self.hold_fail, self.hold_code = action, reply, fail, code or 'SERVER'

    def release(self):
        self.hold_action = None
        held, self.held = self.held, []
        for r, resp, fail in held:
            self.pending.add(r.request)
            if fail:
                r.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': r.request.headers.get('origin', '*')},
                          body=json.dumps({'ok': False, 'code': self.hold_code, 'message': '系統忙碌，請稍後再試'}, ensure_ascii=False))
            elif resp:
                r.fulfill(response=resp)
            else:
                r.continue_()
        self.idle()

    def force(self, sel):
        self._loc(sel).evaluate('e => { if (e.onclick) e.onclick(); }')     # 不管停用與否硬觸發
        self.idle()

    def disabled(self, sel):
        self.idle()
        return self._loc(sel).evaluate('e => !!e.disabled')

    def blocked(self, sel):
        """按鈕中心點最上層就是它＝回 None；看不到或被蓋住＝回原因（is_visible 抓不到被裁成 1px、再被內容蓋住的鈕）。"""
        self.idle()
        return self._loc(sel).evaluate("""e => {
          e.scrollIntoView({ block: 'nearest' });
          const r = e.getBoundingClientRect();
          if (getComputedStyle(e).visibility !== 'visible' || r.width < 2 || r.height < 2) return '按鈕沒有畫出來';
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          if (top && e.contains(top)) return null;
          return top ? '按鈕被 <' + top.tagName.toLowerCase() + ' class="' + top.className + '"> 蓋住，使用者看不到也按不到' : '按鈕在畫面外'; }""")

    def advance(self, ms):
        self.real_frame().evaluate("""ms => { if (window.__skew === undefined) { const n = Date.now.bind(Date); window.__skew = 0; Date.now = () => n() + window.__skew; }
          window.__skew += ms; }""", ms)

    def mark(self, sel): self._loc(sel).evaluate('e => { e.probeMark = true; }')

    def value(self, sel):
        self.idle()
        return self._loc(sel).evaluate('e => e.value')

    def marked(self, sel):
        self.idle()
        return self._loc(sel).evaluate('e => !!e.probeMark')

    def opacity(self, sel): return float(self._loc(sel).evaluate('e => getComputedStyle(e).opacity'))

    def requests(self, action):
        self.idle()
        return self.counts.get(action, 0)

    def wait_toast(self):
        self.real_frame().wait_for_function('window.__toasts.length > 0', timeout=20000)

    def scan(self, screen):
        self.idle()
        self.cm.scan(self.real_frame(), screen)
        name = screen.split('-')[0]
        if name not in getattr(self, 'shot_names', set()):
            self.shot_names = getattr(self, 'shot_names', set()) | {name}
            self.shots += 1
            self.pg.screenshot(path=os.path.join(ART, '%02d-%s%s.png' % (self.shots, name, '-手機' if self.pg.viewport_size['width'] < 700 else '')))


def run_browser(seed):
    from playwright.sync_api import sync_playwright
    from clickmap import ClickMap, _KEY_LOGIC
    os.makedirs(ART, exist_ok=True)
    cm = ClickMap(extra='[role=button], summary, label.bf-add')
    key_of = 'e => {' + _KEY_LOGIC + '}'
    static_port = free_port()
    httpd = ThreadingHTTPServer(('127.0.0.1', static_port), partial(Quiet, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    hits = []
    data = X.make(seed, TODAY, 'full')
    print('公告管理新版（瀏覽器）｜種子 %d｜今天 %s｜同仁 %d 人、公告 %d 則、已讀 %d 筆｜靜態站埠 %d'
          % (seed, TODAY, len(data['staff']), len(data['posts']), len(data['reads']) + len(data['sigReads']), static_port))
    for msg in X.self_check(data, TODAY):
        check('資料自洽', False, msg)
    errors = []
    try:
        with Server() as server, sync_playwright() as p:
            browser = p.chromium.launch()

            def session(width, height):
                ctx = browser.new_context(viewport={'width': width, 'height': height}, locale='zh-TW', timezone_id='Asia/Taipei')
                ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin='http://127.0.0.1:%d' % static_port)
                ctx.add_init_script(TOAST_JS)

                def guard(route):
                    host = route.request.url.split('/')[2].split(':')[0]
                    if host in ('127.0.0.1', 'localhost'):
                        return route.continue_()
                    hits.append(route.request.url[:120])
                    return route.abort()
                ctx.route('**/*', guard)
                page = ctx.new_page()
                return ctx, PwDriver(ctx, page, static_port, server.base, cm, key_of)

            def guarded(label, fn):
                try:
                    fn()
                except Exception as e:
                    check(label + ' 中斷', False, repr(e)[:800])

            # 桌機
            print('— 桌機 1280 —')
            ctx, drv = session(1280, 900)
            flow = Flow(drv, server.api, check, known, seed, TODAY)
            flow.load(data)
            diff = api_compare(server, data, flow.W)
            check('後端回傳與預期一致', not diff, diff[:3])
            guarded('桌機流程', flow.run)

            def empties():
                flow.empty_states(X.make(seed + 1, TODAY, 'empty'))
            guarded('沒有公告', empties)

            def probes():
                flow.load(X.make(seed + 2, TODAY, 'full'))
                flow.probes()
            guarded('回條重抓與重複送出', probes)
            errors.extend(drv.errors)
            if flow.tmp:
                shutil.rmtree(flow.tmp, ignore_errors=True)
            ctx.close()

            # 手機（全螢幕面板、回列表鈕）與中間寬度（右側滑出）
            for width, height, mobile, label in ((390, 844, True, '手機 390'), (920, 800, False, '中間寬度 920')):
                print('— %s —' % label)
                ctx, drv = session(width, height)
                flow = Flow(drv, server.api, check, known, seed + 3 + width, TODAY, mobile=mobile)

                def narrow():
                    flow.load(X.make(seed + 3 + width, TODAY, 'full'))
                    flow.browse()
                    flow.keyboard_and_groups()
                    flow.pin()
                    flow.take_down()
                    vis = drv.real_frame().evaluate("() => [...document.querySelectorAll('.bm-back')].length")
                    check(label + ' 沒開面板時沒有回列表鈕', vis == 0, vis)
                    flow.to_filter('on')
                    flow.open_row(flow.W.listing('on')[0]['id'])
                    back, x = drv.frame.locator('.bm-back').is_visible(), drv.frame.locator('.bm-x').is_visible()
                    check(label + ' 面板的關閉方式', (back, x) == ((True, False) if mobile else (False, True)), (back, x))
                    over = drv.real_frame().evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
                    check(label + ' 開著面板沒有左右捲動', over <= 0, over)
                    drv.pg.screenshot(path=os.path.join(ART, '面板-%d.png' % width))
                    flow.close_panel()
                    # 窄畫面的新增公告：上架鈕（手機固定在底部）要在畫面內、按得下去
                    drv.open('new', TICKET)
                    title = '窄畫面新增 %d' % width
                    drv.fill('#fTitle', title)
                    drv.click('#uAll')
                    box = drv.frame.locator('#fSave').bounding_box()
                    inside = bool(box) and box['y'] >= 0 and box['y'] + box['height'] <= height and box['x'] >= 0 and box['x'] + box['width'] <= width
                    check(label + ' 上架鈕在畫面內', inside, box)
                    drv.pg.screenshot(path=os.path.join(ART, '新增-%d.png' % width))
                    drv.click('#fSave')
                    check(label + ' 新增後提示', drv.events()['toasts'][-1:] == ['已上架'], '沒有看到「已上架」')
                    pid = 'P-%s-001' % TODAY.strftime('%Y%m%d')
                    flow.W.posts[pid] = {'id': pid, 'title': title, 'units': D.UNITS[:], 'publishOn': flow.W.today, 'expiresOn': '', 'pinned': False,
                                         'published': True, 'offOn': '', 'body': '', 'files': []}
                    drv.open('posts', TICKET)
                    flow.cur = 'on'
                    flow.verify_list(label + ' 新增後的上架中')
                guarded(label, narrow)
                errors.extend(drv.errors)
                ctx.close()

            # 第三方儲存被擋：登不進時的「在新分頁開啟公告」
            def blocked():
                ctx, drv = session(390, 844)
                ctx.add_init_script("if (location.hostname === 'localhost') Storage.prototype.setItem = function () {};")
                # 「在新分頁開啟」開出來的網址不帶 ?api=，頁面會去打 js/config.js 裡的正式後端 → 這裡直接用假回應接掉，請求不出本機
                ctx.route(re.compile(r'^https://[^/]+\.ts\.net(:\d+)?/'), lambda route: route.fulfill(
                    status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'}, body='{"ok":true,"data":[]}'))
                server.api('/__seed', dict(data, staff=[dict(s, dzy='DZY002') if i == 0 else s for i, s in enumerate(data['staff'])]))
                pg = drv.pg
                host = HOST_HTML_URL % (static_port, server.base + '/')
                pg.goto(host + '&t=' + 'e2e0' + '0' * 57 + '002')
                link = drv.frame.locator('#pkOpen')
                link.wait_for(timeout=20000)
                check('儲存被擋：提示附「在新分頁開啟公告」', link.inner_text() == '在新分頁開啟公告', link.inner_text())
                with ctx.expect_page() as info:
                    link.click()
                new = info.value
                new.wait_for_load_state('domcontentloaded')
                want = 'http://localhost:%d/index.html' % static_port
                check('新分頁是不帶參數的佈告欄網址', new.url == want, new.url)
                ctx.close()
            guarded('儲存被擋', blocked)
            browser.close()
    finally:
        httpd.shutdown()
    check('全程沒有頁面錯誤（pageerror）', not errors, errors[:3])
    check('沒有任何請求打到本機以外（已攔截）', not hits, hits[:5])
    rep = cm.report()
    print('\n按鈕稽核：畫面上出現 %d 種可點元素，已點過 %d 種' % (rep['total'], rep['clicked']))
    check('每一顆按鈕都點過（clickmap 稽核）', not rep['missed'] and not rep['extra'], rep['missed'] or rep['extra'])
    finish(seed, '截圖 ' + ART)


# 儲存被擋那一段：走公告頁（不是公告管理），view 給空字串
HOST_HTML_URL = 'http://127.0.0.1:%d/__host.html?view=&api=%s'


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('--no-browser', action='store_true')
    ap.add_argument('--seeds', type=int, default=300)
    ap.add_argument('--flows', type=int, default=300)
    a = ap.parse_args()
    seed = int(os.environ.get('E2E_SEED') or random.randrange(1, 10 ** 9))
    if a.no_browser:
        run_no_browser(seed, a.seeds, min(a.flows, a.seeds))
    else:
        run_browser(seed)


if __name__ == '__main__':
    main()
