# -*- coding: utf-8 -*-
"""公告管理新版的操作流程與比對。非瀏覽器（假 DOM）與瀏覽器兩種驅動跑同一份。

驅動介面：open(view, ticket) click(sel, nth) press(sel, key) fill(sel, value) upload(paths, via_label) observe()
events() set_confirm(bool) clip_set(text) clip_get() clip_fail(bool) fail(action) hold(action) release() requests(action)
scan(screen)
"""
import json, os, random, tempfile
from datetime import timedelta

import dataset as D
import admin_embed_data as X

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE = os.path.join(ROOT, 'spike', 'sample')
TICKET = 'e2ea' + '0' * 57 + '005'      # E2E 伺服器認的公告管理入場券（server/index.js）
NO_PERM = '你沒有公告管理權限，或管理系統暫時連不上。沒有權限請洽人資在「同仁名單」幫你勾選「可管理公告」。'

# 兩種驅動共用的取值程式（只用 querySelector／textContent／getAttribute／classList／value／checked）
LOST_FORM = '沒有收到儲存結果，可能已經存好了。留在這一頁直接再按一次就好，不會重複'
LOST_ACT = '沒有收到結果，可能已經改好了，請看清單確認'
STALE_FORM = '這則上一次寫入沒有收到結果，這張表單可能是舊內容。請按「取消」後重新點「編輯」'
UNREADABLE = '讀不到這則的最新內容，先不開放編輯。請重新整理清單後再按「編輯」'
CONFIRMED = '上一次按儲存的內容已確認存好'
WAIT_EDIT = '這則上一次儲存的結果還沒確定，先不開放編輯。請稍後再按「編輯」'
WAIT_ACT = '這則上一次儲存的結果還沒確定，請稍後再按一次'
IN_FLIGHT = '這則還在儲存中，請等結果出來再按一次'
NEW_CONFIRMED = '上一次按上架的公告已確認建立。請先到清單確認，還要再新增一則就再按一次'
EXPIRED_TEXT = '未簽名名單已過期，請回公告管理重新複製'
SLOW_NOTE = '複製還沒完成，請先不要貼上；完成後這裡會告訴你。'
NEW_EXPIRED = '上一次按上架的結果一直沒有確定。請先到清單確認有沒有那一則，要新增就再按一次'
OTHER_LOGIN = '上一次按儲存的結果還沒確定（重新載入或換人登入前送出的），約 %d 分鐘後再操作'
DECLINED = '先不存入。約 %d 分鐘後再操作，屆時以清單為準'

OBSERVE_JS = r"""(root) => {
  const txt = (e) => (e ? e.textContent : null);
  const all = (s, r) => Array.from((r || root).querySelectorAll(s));
  const one = (s, r) => (r || root).querySelector(s);
  const o = { title: txt(one('.bar b')), errbox: txt(one('.errbox')), kind: null };
  const bm = one('[data-role="bm"]');
  if (bm) {
    o.kind = 'posts';
    o.panelFlag = bm.getAttribute('data-panel');
    o.tabs = all('.bm-seg button').map((b) => [b.getAttribute('data-af'), b.textContent, b.classList.contains('on')]);
    o.empty = txt(one('.bm-empty'));
    o.rows = all('[data-role="bm-row"]').map((r) => {
      const pr = one('.bm-prog', r), bar = pr && one('i', pr);
      return { id: r.getAttribute('data-sel'), sel: r.classList.contains('is-sel'), title: txt(one('.bm-t b', r)), sub: txt(one('.bm-t small', r)),
        unit: txt(one('.bm-u', r)), date: txt(one('.bm-d', r)), n: txt(one('.bm-n', r)),
        pct: bar ? bar.getAttribute('style') : null, full: pr ? pr.classList.contains('full') : null };
    });
    const p = one('[data-role="bm-panel"]');
    o.panel = p ? {
      title: txt(one('.bm-pn', p)), meta: txt(one('.bm-pm', p)),
      secs: all('.bm-sec', p).map((s) => ({
        head: txt(one('.bm-st span', s)), sum: txt(one('.bm-sum', s)), hints: all('.bm-hint', s).map(txt), loading: !!one('.loading', s),
        btns: all('button', s).map(txt),
        groups: all('details.bm-g', s).map((d) => ({ unit: txt(one('summary span', d)), count: txt(one('summary b', d)), open: d.hasAttribute('open'),
          names: all('.names span', d).map((x) => [x.textContent.replace(/\s+/g, ' '), x.classList.contains('no'), !!one('img', x)]) }))   // 日期與時間中間 ICU 會放細空格
      })),
      acts: all('.bm-acts button', p).map(txt)
    } : null;
  }
  const bf = one('[data-role="bf"]');
  if (bf) {
    o.kind = 'form';
    const v = (s) => { const e = one(s); return e ? e.value : null; };
    o.form = { title: v('#fTitle'), body: v('#fBody'), units: all('input.uOne').filter((c) => c.checked).map((c) => c.getAttribute('value')),
      all: !!(one('#uAll') && one('#uAll').checked), pinned: !!(one('#fPin') && one('#fPin').checked), pub: v('#fPub'), exp: v('#fExp'),
      files: all('.file .fn').map(txt), save: txt(one('#fSave')), cancel: !!one('#fCancel') };
    o.sum = txt(one('#fSum')); o.err = txt(one('#fErr')); o.fileInput = !!one('#fFile'); o.add = txt(one('.bf-add'));
    o.limit = all('.bf-main .hint').map(txt); o.uploading = !!one('#upMsg');
  }
  const ta = one('textarea[readonly]');
  o.manual = ta ? ta.value : null;
  return o;
}"""


class Flow(object):
    def __init__(self, drv, api, check, known, seed, today, mobile=False):
        self.d, self.api, self.check, self.known = drv, api, check, known
        self.seed, self.today, self.mobile = seed, today, mobile
        self.rng = random.Random(seed * 31 + 7)
        self.ran = set()
        self.tmp = None

    # ---------- 共用 ----------
    def load(self, data):
        """把資料灌進 E2E 伺服器：重設、刪掉要刪的同仁、補帶簽名圖的回條。"""
        self.api('/__seed', data)
        self.data = data
        self.W = X.World(data, self.today)
        # 一定要登一次：__seed 寫的是「待生效」的通行碼，不消化掉的話管理系統入場券登入會被擋（沒有要刪同仁的種子會整支中斷）
        tok = self.api('/', {'action': 'adminLogin', 'pass': data['adminPass']})['data']['atoken']
        for sid in data['deleted']:
            r = self.api('/', {'action': 'staffDelete', 'atoken': tok, 'staffId': sid})
            if not r['ok']:
                raise RuntimeError('刪除同仁失敗 %r' % r)
        for r in data['sigReads']:
            self.api('/__addRead', {'postId': r['postId'], 'staffId': r['staffId']})

    def eq(self, name, got, exp):
        ok = got == exp
        detail = ''
        if not ok:
            detail = first_diff(got, exp)
        self.check(name, ok, detail)
        return ok

    def obs(self):
        return self.d.observe()

    def toasts(self):
        return self.d.events()['toasts']

    def to_filter(self, k):
        self.d.click('[data-af="%s"]' % k)
        self.cur = k
        self.d.scan('公告管理-' + k)

    def verify_list(self, label, sel=None):
        o, W, k = self.obs(), self.W, self.cur
        lst = W.listing(k)
        self.eq(label + ' 三個分類的數字與目前分類', o.get('tabs'), W.tabs(k))
        self.eq(label + ' 清單逐筆', o.get('rows'), [W.row(p, sel) for p in lst])
        self.eq(label + ' 空清單文字', o.get('empty'), None if lst else W.empty_text(k))
        shown = sel if any(p['id'] == sel for p in lst) else None
        self.eq(label + ' 面板開關狀態', [o.get('panelFlag'), bool(o.get('panel'))], ['1' if shown else '0', bool(shown)])
        if shown:
            self.eq(label + ' 面板內容', o.get('panel'), W.panel(W.posts[shown]))

    def open_row(self, pid):
        self.d.click('[data-sel="%s"]' % pid)
        self.d.scan('面板')

    def close_panel(self):
        self.d.click('.bm-back' if self.mobile else '.bm-x')

    def state_of(self, pid):
        return self.W.state(self.W.posts[pid])

    def goto(self, pid):
        """切到這則公告所在分類、打開它的面板。"""
        self.to_filter(self.state_of(pid))
        self.open_row(pid)

    def copy_check(self, label, p):
        self.d.clip_set('（剪貼簿原本的東西）')
        self.d.click('[data-cp="%s"]' % p['id'])
        self.eq(label + ' 複製的未簽名名單逐字', self.d.clip_get(), self.W.copy_text(p))
        self.eq(label + ' 複製後提示', self.toasts()[-1:], ['已複製，可以貼到 LINE 群組'])
        self.ran.add('copy')

    # ---------- 1. 篩選、列面板、複製 ----------
    def browse(self):
        W = self.W
        self.d.open('posts', TICKET)
        self.cur = 'on'
        self.d.scan('公告管理-on')
        self.eq('開啟公告管理的標題列', self.obs().get('title'), '公告管理')
        self.verify_list('剛進來')
        order = ['on', 'plan', 'off']
        self.rng.shuffle(order)
        closes = 0
        for k in order:
            self.to_filter(k)
            self.verify_list('篩選 ' + k)
            self.ran.add('filter-' + k)
            lst = W.listing(k)
            for i, p in enumerate(lst):
                self.open_row(p['id'])
                self.eq('面板 %s %s' % (k, p['id']), self.obs().get('panel'), W.panel(p))
                self.eq('面板 %s 選到的列有標示' % p['id'], [r['id'] for r in self.obs()['rows'] if r['sel']], [p['id']])
                self.ran.add('panel')
                if k != 'plan':
                    self.copy_check('面板 %s' % p['id'], p)
                if self.mobile or i % 2 == 0 or i == len(lst) - 1:
                    self.close_panel()
                    closes += 1
                    self.eq('關掉面板 %s' % p['id'], [self.obs().get('panel'), self.obs().get('panelFlag')], [None, '0'])
                    self.ran.add('close')
            if lst and not self.mobile:          # 手機面板是全螢幕，蓋住篩選鈕
                self.open_row(lst[0]['id'])
                other = self.rng.choice([x for x in order if x != k])
                self.to_filter(other)
                self.check('切換篩選 %s→%s 面板收起來' % (k, other), self.obs().get('panel') is None, self.obs().get('panel'))

    def keyboard_and_groups(self):
        W = self.W
        lst = W.listing('on')
        self.to_filter('on')
        for key, p in zip(['Enter', 'Space'], lst[:2]):
            self.d.press('[data-sel="%s"]' % p['id'], key)
            self.eq('鍵盤 %s 打開面板' % key, self.obs().get('panel'), W.panel(p))
            self.close_panel()
            self.ran.add('key-' + key)
        for p in lst:
            r, t = W.counts(p)
            if not t:
                continue
            self.open_row(p['id'])
            before = [g['open'] for s in self.obs()['panel']['secs'] for g in s['groups']]
            if before:
                self.d.click('[data-role="bm-panel"] summary')
                after = [g['open'] for s in self.obs()['panel']['secs'] for g in s['groups']]
                self.eq('點單位那一行：收合／展開切換', after, [not before[0]] + before[1:])
                self.ran.add('group')
            self.close_panel()
            break

    def check_back(self, label):
        """嵌入版手動複製畫面看得到返回鈕。假 DOM 不算版面（standalone），只有瀏覽器驗。"""
        if not self.d.standalone:
            why = self.d.blocked('#stBack')
            self.check('嵌入版%s看得到返回鈕' % label, why is None, why)

    def manual_copy(self):
        """剪貼簿兩條路都失敗 → 請手動複製畫面，內容一字不差；返回回到原面板。"""
        W = self.W
        lst = W.listing('on')
        if not lst:
            return
        self.to_filter('on')
        p = lst[0]
        self.open_row(p['id'])
        self.d.clip_fail(True)
        self.d.click('[data-cp="%s"]' % p['id'])
        o = self.obs()
        self.d.scan('手動複製')
        self.eq('不能自動複製時顯示的文字', o.get('manual'), W.copy_text(p))
        self.eq('手動複製畫面標題', o.get('title'), '請手動複製')
        self.check_back('手動複製畫面')
        self.d.click('#stBack')
        self.d.clip_fail(False)
        self.verify_list('手動複製返回', sel=p['id'])
        self.close_panel()
        self.ran.add('manual-copy')

    # ---------- 2. 置頂 ----------
    def pin(self):
        W = self.W
        for k in ('on', 'plan'):
            lst = W.listing(k)
            if not lst:
                continue
            p = self.rng.choice(lst)
            self.goto(p['id'])
            for _ in range(2):                     # 切過去再切回來
                was = p['pinned']
                self.d.click('[data-pin="%s"]' % p['id'])
                self.eq('%s %s 提示' % ('取消置頂' if was else '置頂', p['id']), self.toasts()[-1:], ['已取消置頂' if was else '已置頂'])
                p['pinned'] = not was
                self.verify_list('%s後（%s）' % ('取消置頂' if was else '置頂', k), sel=p['id'])
                self.ran.add('unpin' if was else 'pin')
            self.close_panel()

    # ---------- 3. 下架 ----------
    def take_down(self):
        W = self.W
        ym = D.fmt_ym(W.today[:7])
        for k in ('on', 'plan'):
            lst = W.listing(k)
            if not lst:
                continue
            p = self.rng.choice(lst)
            self.goto(p['id'])
            msg = '確定下架「%s」？\n下架後會封存到 %s 的歷史區。' % (p['title'], ym)
            n0 = self.d.requests('setPublished')
            self.d.set_confirm(False)
            self.d.click('[data-off="%s"]' % p['id'])
            self.eq('下架確認視窗文字（按取消）', self.d.events()['confirms'], [msg])
            self.eq('按取消不送出', self.d.requests('setPublished'), n0)
            self.verify_list('按取消後', sel=p['id'])
            self.d.set_confirm(True)
            self.d.click('[data-off="%s"]' % p['id'])
            ev = self.d.events()
            self.eq('下架確認視窗文字（按確定）', ev['confirms'], [msg])
            self.eq('下架提示', ev['toasts'][-1:], ['已下架並封存'])
            p['published'] = False
            p['offOn'] = W.today
            self.verify_list('下架後原分類（%s）' % k)
            self.check('下架後不在%s區' % ('上架' if k == 'on' else '排定'), p['id'] not in [r['id'] for r in self.obs()['rows']], p['id'])
            self.to_filter('off')
            self.verify_list('下架後已下架區')
            self.ran.add('off-' + k)
            if k == 'plan':
                self.note_history(p)

    def note_history(self, p):
        """排定中（從沒上架）的公告按下架 → 同仁歷史區看不看得到（既有行為，只記錄不判失敗）。"""
        for s in self.W.staff:
            if s['active'] and D.can_see(s['unit'], p):
                r = self.api('/', {'action': 'login', 'staffId': s['id'], 'pin': s['pin']})
                h = self.api('/', {'action': 'history', 'token': r['data']['token']})
                seen = [x for x in h['data']['posts'] if x['id'] == p['id']]
                if seen:
                    self.known('排定未上架的公告按「下架」後，同仁歷史區立刻看得到（含內文與附件；上架日仍是未來）',
                               '公告 %s 上架日 %s、今天 %s，%s 同仁的歷史區回傳含這則' % (p['id'], p['publishOn'], self.W.today, D.STAFF_UNIT_NAME[s['unit']]))
                return

    # ---------- 4. 重新上架 ----------
    def republish(self):
        W = self.W

        def expired(p):
            return bool(p['expiresOn'] and p['expiresOn'] < W.today)

        ok_list = [p for p in W.listing('off') if not p['published'] and not expired(p) and p['publishOn'] <= W.today]
        if ok_list:
            p = self.rng.choice(ok_list)
            self.goto(p['id'])
            self.d.click('[data-re="%s"]' % p['id'])
            self.eq('重新上架提示', self.toasts()[-1:], ['已重新上架'])
            p['published'] = True
            p['offOn'] = ''
            self.verify_list('重新上架後的已下架區')
            self.to_filter(W.state(p))
            self.verify_list('重新上架後回到 ' + W.state(p))
            self.ran.add('republish')
        for published, tag in ((True, '到期自動下架的'), (False, '手動下架且已過期的')):
            lst = [p for p in W.listing('off') if p['published'] == published and expired(p)]
            if not lst:
                continue
            p = self.rng.choice(lst)
            self.goto(p['id'])
            n0 = self.d.requests('setPublished')
            self.d.click('[data-re="%s"]' % p['id'])
            self.eq(tag + '按重新上架：提示要先延期', self.toasts()[-1:], ['已過到期日，請先延後到期日'])
            self.eq(tag + '不送出重新上架', self.d.requests('setPublished'), n0)
            self.check_edit_form(tag + '直接進編輯', p)
            self.d.click('#fCancel')
            self.verify_list(tag + '取消編輯回原處', sel=p['id'])
            self.d.click('[data-re="%s"]' % p['id'])
            self.toasts()
            p_exp = D.iso(self.today + timedelta(days=self.rng.randint(1, 30)))
            self.d.fill('#fExp', p_exp)
            self.d.click('#fSave')
            p['expiresOn'] = p_exp
            st = W.state(p)
            self.eq(tag + '延期存檔提示', self.toasts()[-1:], ['已儲存（這則目前是下架狀態）' if st == 'off' else '已儲存'])
            self.cur = st
            self.verify_list(tag + '延期存檔後')
            self.ran.add('republish-expired')

    def check_edit_form(self, label, p):
        o = self.obs()
        self.d.scan('編輯公告')
        self.eq(label + '：標題列', o.get('title'), '編輯公告')
        self.eq(label + '：表單帶入原值', o.get('form'), self.W.form(p, True))
        self.eq(label + '：摘要', o.get('sum'), self.W.summary(p['publishOn'], p['units']))

    # ---------- 5. 編輯 ----------
    def edit(self):
        W = self.W
        with_files = [p for p in W.listing('on') if len(p['files']) >= 2]
        lst = with_files or W.listing('on')
        if not lst:
            return
        p = self.rng.choice(lst)
        self.goto(p['id'])
        self.d.click('[data-ed="%s"]' % p['id'])
        self.check_edit_form('編輯', p)
        self.d.fill('#fTitle', '不會存的標題')
        self.d.click('#fCancel')
        self.verify_list('改了又取消編輯', sel=p['id'])
        self.ran.add('cancel-edit')
        self.d.click('[data-ed="%s"]' % p['id'])
        self.d.fill('#fTitle', '   ')
        self.d.click('#fSave')
        self.eq('編輯清空標題被擋', self.obs().get('err'), '請填標題')
        others = [x['title'] for x in W.posts.values() if x['id'] != p['id']]
        title = self.rng.choice(others) if others else '改過的標題 %d' % self.seed      # 改成跟別則同名
        body = '改過的內容 %d\n<script>不是程式</script>' % self.seed
        units = sorted(self.rng.sample(D.UNITS, self.rng.randint(1, 3)), key=D.UNITS.index)
        self.d.fill('#fTitle', title)
        self.d.fill('#fBody', body)
        self.set_units(p['units'], units)
        self.d.click('#fPin')
        files = list(p['files'])
        if files:
            i = self.rng.randrange(len(files))
            self.d.click('[data-rmf="%d"]' % i)
            files.pop(i)
            self.ran.add('remove-file')
        o = self.obs()
        self.eq('移除附件後表單', o['form']['files'], [f['name'] for f in files])
        self.eq('移除附件後其他欄位不掉', [o['form']['title'], o['form']['body'], o['form']['units'], o['form']['pinned']], [title, body, units, not p['pinned']])
        self.d.click('#fSave')
        self.eq('編輯存檔提示', self.toasts()[-1:], ['已儲存'])
        p.update(title=title, body=body, units=units, pinned=not p['pinned'], files=files)
        self.cur = 'on'
        self.verify_list('編輯存檔後（面板收起）')
        self.open_row(p['id'])
        self.eq('改過對象後重開面板（名單重抓）', self.obs().get('panel'), W.panel(p))
        self.copy_check('改過對象後', p)
        self.close_panel()
        self.ran.add('edit')

    def set_units(self, have, want):
        for u in D.UNITS:
            if (u in have) != (u in want):
                self.d.click('input.uOne[value="%s"]' % u)

    # ---------- 6. 新增 ----------
    def files_tmp(self):
        if not self.tmp:
            self.tmp = tempfile.mkdtemp(prefix='bm-files-')

            def mk(name, size):
                path = os.path.join(self.tmp, name)
                with open(path, 'wb') as f:
                    f.write(b'%PDF-1.4\n')
                    f.truncate(size)
                return path
            self.pdfs = [mk('附件%d_%d.pdf' % (i, self.seed % 1000), 2048 + i * 1024) for i in range(1, 7)]
            self.bad_type = mk('不是文件.txt', 100)
            self.too_big = mk('太大.pdf', 21 * 1024 * 1024)
        return self.tmp

    def create(self, big=True):
        W, rng = self.W, self.rng
        self.files_tmp()
        self.d.open('new', TICKET)
        o = self.obs()
        self.d.scan('新增公告')
        self.eq('新增公告標題列', o.get('title'), '新增公告')
        blank = {'title': '', 'body': '', 'units': [], 'all': False, 'pinned': False, 'pub': W.today, 'exp': '', 'files': [], 'save': '上架公告', 'cancel': False}
        self.eq('空白表單', o.get('form'), blank)
        self.eq('空白摘要', o.get('sum'), W.summary(W.today, []))
        self.d.click('#fSave')
        self.eq('沒標題被擋', self.obs().get('err'), '請填標題')
        self.d.fill('#fTitle', '新公告甲 %d' % self.seed)
        self.d.click('#fSave')
        self.eq('沒選對象被擋', self.obs().get('err'), '請選擇顯示單位')
        self.d.click('#uAll')
        o = self.obs()
        self.eq('勾全部', [o['form']['units'], o['form']['all'], o['sum']], [D.UNITS, True, W.summary(W.today, D.UNITS)])
        self.d.click('#uAll')
        o = self.obs()
        self.eq('取消全部', [o['form']['units'], o['form']['all'], o['sum']], [[], False, W.summary(W.today, [])])
        units = sorted(rng.sample(D.UNITS, rng.randint(1, 3)), key=D.UNITS.index)
        self.set_units([], units)
        o = self.obs()
        self.eq('逐一勾單位', [o['form']['units'], o['form']['all'], o['sum']], [units, len(units) == 3, W.summary(W.today, units)])
        self.d.fill('#fPub', '')
        self.d.click('#fSave')
        self.eq('沒上架日被擋', self.obs().get('err'), '請填上架日')
        self.d.fill('#fPub', W.today)
        self.d.fill('#fExp', D.iso(self.today - timedelta(days=1)))
        self.d.click('#fSave')
        self.eq('到期早於上架被擋', self.obs().get('err'), '到期日不能早於上架日')
        self.d.fill('#fExp', '')
        body = '新公告內容 %d\n第二行' % self.seed
        self.d.fill('#fBody', body)

        # 附件
        self.d.upload([self.bad_type])
        o = self.obs()
        self.eq('不收的檔案類型', [o['err'], o['form']['files']], ['不是文件.txt：只接受 Word／PDF／Excel', []])
        if big:
            self.d.upload([self.too_big])
            o = self.obs()
            self.eq('超過 20MB', [o['err'], o['form']['files']], ['太大.pdf：超過 20MB（21.0 MB）', []])
        names = [os.path.basename(x) for x in self.pdfs]
        self.d.upload(self.pdfs[:1], via_label=True)
        o = self.obs()
        self.eq('用「＋ 加檔案」上傳一個', [o['form']['files'], o['add'], o['fileInput']], [names[:1], '＋ 加檔案', True])
        self.d.upload(self.pdfs[1:6])
        o = self.obs()
        self.eq('超過 5 個：第 6 個不收', [o['form']['files'], o['err']], [names[:5], names[5] + '：最多 5 個附件，未加入'])
        self.eq('滿 5 個：選檔鈕收起來並說明', [o['fileInput'], o['add'], o['limit']], [False, None, ['已達 5 個附件上限']])
        self.d.scan('新增公告-有附件')
        self.d.click('[data-rmf="0"]')
        o = self.obs()
        self.eq('移除一個後又能加', [o['form']['files'], o['fileInput']], [names[1:5], True])
        self.eq('上傳過程不掉欄位', [o['form']['title'], o['form']['body'], o['form']['units']], ['新公告甲 %d' % self.seed, body, units])
        self.ran.add('upload')

        day = self.today.strftime('%Y%m%d')
        self.d.click('#fSave')
        self.eq('上架提示', self.toasts()[-1:], ['已上架'])
        o = self.obs()
        self.eq('新增分頁存完留在空白表單', [o.get('form'), o.get('title')], [blank, '新增公告'])
        a = {'id': 'P-%s-001' % day, 'title': '新公告甲 %d' % self.seed, 'body': body, 'units': units, 'publishOn': W.today, 'expiresOn': '',
             'pinned': False, 'published': True, 'offOn': '', 'files': [{'name': n} for n in names[1:5]]}
        W.posts[a['id']] = a

        # 第二則：排定＋置頂＋到期日，標題跟甲相同
        pub = D.iso(self.today + timedelta(days=rng.randint(1, 9)))
        exp = D.iso(self.today + timedelta(days=rng.randint(10, 30)))
        self.d.fill('#fTitle', '  ' + a['title'] + '  ')
        self.d.click('#uAll')
        self.d.click('#fPin')
        self.d.fill('#fPub', pub)
        self.d.fill('#fExp', exp)
        self.d.click('#fSave')
        self.eq('排定提示', self.toasts()[-1:], ['已排定，%s 上架' % X.fmt_md(pub)])
        b = {'id': 'P-%s-002' % day, 'title': a['title'], 'body': '', 'units': D.UNITS[:], 'publishOn': pub, 'expiresOn': exp,
             'pinned': True, 'published': True, 'offOn': '', 'files': []}
        W.posts[b['id']] = b
        self.ran.add('create')

        self.d.open('posts', TICKET)
        self.cur = 'on'
        self.verify_list('新增後的上架中')
        self.to_filter('plan')
        self.verify_list('新增後的排定')

    # ---------- 7. 沒權限 ----------
    def denied(self):
        for ticket, msg, label in ((None, NO_PERM, '拿不到入場券'), ('f' * 64, '管理系統登入驗證失敗，請重新整理再試', '券無效')):
            for view in ('posts', 'new'):
                self.d.open(view, ticket)
                o = self.obs()
                self.eq('%s（%s）：只顯示原因、沒有任何公告或表單' % (label, view), [o['errbox'], o['kind']], [msg, None])
        self.ran.add('denied')

    # ---------- 8. 回條重抓、讀取失敗、重複送出（2026-12-30 隨機測試找到的三項，現在是斷言） ----------
    def admin_token(self):
        return self.api('/', {'action': 'adminLogin', 'pass': self.data['adminPass']})['data']['atoken']

    def server_posts(self):
        return self.api('/', {'action': 'adminData', 'atoken': self.admin_token()})['data']['posts']

    def server_files(self, pid):
        return [f['name'] for p in self.server_posts() if p['id'] == pid for f in p['files']]

    def open_posts(self):
        self.d.open('posts', TICKET)
        self.cur = 'on'

    def unsigned_post(self):
        """上架中、還有人沒簽的公告，和其中一位沒簽的人。"""
        W = self.W
        for p in W.listing('on'):
            ids = set(r['staffId'] for r in W.reads if r['postId'] == p['id'])
            for s in W.targets(p):
                if s['id'] not in ids:
                    return p, s
        raise RuntimeError('這組資料沒有「上架中且有人沒簽」的公告')

    def sign(self, p, who):
        self.api('/__addRead', {'postId': p['id'], 'staffId': who['id']})
        self.W.reads.append({'postId': p['id'], 'staffId': who['id'], 'at': X.SIG_AT, 'sig': True})

    def listed_post(self):
        """伺服器上現在上架中的公告（前面的項目可能改過資料，不靠測試端的應有狀態）；沒有就回 None。"""
        return next(iter(self.server_on()), None)

    def copy_now(self, p):
        """按一次複製（名單還新、剪貼簿正常），回傳複製到的文字。"""
        self.d.clip_set('')
        self.d.click('[data-cp="%s"]' % p['id'])
        text = self.d.clip_get()
        self.toasts()
        return text

    def sign_if_any(self, p):
        """還有沒簽的人就讓一位簽掉（名單因此跟手上的不同）。"""
        ids = set(r['staffId'] for r in self.W.reads if r['postId'] == p['id'])
        who = next((s for s in self.W.targets(p) if s['id'] not in ids), None)
        if who:
            self.sign(p, who)

    def toggle_pin(self, p):
        self.d.click('[data-pin="%s"]' % p['id'])
        self.toasts()
        p['pinned'] = not p['pinned']

    def check_latest(self, label, p):
        self.eq(label + '：面板名單是最新的', self.obs().get('panel'), self.W.panel(p))
        self.copy_check(label, p)

    def probe_stale_receipts(self):
        p, who = self.unsigned_post()
        self.open_posts()
        self.open_row(p['id'])
        self.sign(p, who)
        self.toggle_pin(p)
        self.check_latest('面板開著、有人簽名後按置頂', p)

    def probe_late_reply(self):
        """回條請求還在路上、清單已重抓：晚到的舊回條不能蓋掉新的。"""
        p, who = self.unsigned_post()
        self.open_posts()
        self.d.hold('receipts', reply=True)
        self.open_row(p['id'])
        self.d.hold(None)
        self.sign(p, who)
        self.toggle_pin(p)
        self.d.release()
        self.check_latest('舊回條晚到', p)

    def probe_receipts_fail(self):
        p = self.W.listing('on')[0]
        failed = [False, ['回條讀取失敗：系統忙碌，請稍後再試'], ['再試一次']]

        def state():
            sec = self.obs()['panel']['secs'][1]
            return [sec['loading'], sec['hints'], sec['btns']]
        self.open_posts()
        self.d.fail('receipts')
        self.open_row(p['id'])
        if not self.eq('回條讀取失敗：有說明、有「再試一次」，不停在載入中', state(), failed):
            return
        n0 = self.d.requests('receipts')
        self.d.click('[data-rr]')
        self.eq('再試一次（仍失敗）：真的重抓、仍顯示原因', [self.d.requests('receipts') - n0, state()], [1, failed])
        self.d.fail(None)
        self.d.click('[data-rr]')
        self.eq('再試一次成功：名單出來', self.obs().get('panel'), self.W.panel(p))
        self.open_posts()
        self.d.fail('receipts')
        self.open_row(p['id'])
        self.d.fail(None)
        self.close_panel()
        self.open_row(p['id'])
        self.eq('失敗後關掉再開：也會重抓', self.obs().get('panel'), self.W.panel(p))

    def on_posts(self):
        """兩則上架中的公告；第一則附件還沒滿（才有加檔案的鈕）。"""
        lst = self.W.listing('on')
        a = next(x for x in lst if len(x['files']) < 5)
        return a, next(x for x in lst if x['id'] != a['id'])

    def edit_row(self, p):
        self.open_row(p['id'])
        self.d.click('[data-ed="%s"]' % p['id'])

    def probe_reopen_receipts(self):
        """同一則第二次點開一定重抓（名單、複製內容、清單人數三個都要是最新的）。"""
        def check(label, p):
            self.check_latest(label, p)
            self.verify_list(label + '（清單人數）', sel=p['id'])

        p, who = self.unsigned_post()
        self.open_posts()
        self.open_row(p['id'])
        self.close_panel()
        self.sign(p, who)
        self.open_row(p['id'])
        check('關掉面板、有人簽名後再點開', p)

        p, who = self.unsigned_post()
        other = next(x for x in self.W.listing('on') if x['id'] != p['id'])
        self.open_posts()
        self.open_row(p['id'])
        self.open_row(other['id'])
        self.sign(p, who)
        self.open_row(p['id'])
        check('切到別則、有人簽名後切回來', p)

        p, who = self.unsigned_post()
        self.open_posts()
        self.d.hold('receipts', reply=True)
        self.open_row(p['id'])
        self.d.hold(None)
        self.close_panel()
        self.sign(p, who)
        self.open_row(p['id'])
        self.d.release()
        check('上一次點開的回條還沒回來就再點開', p)

        p, who = self.unsigned_post()
        self.open_posts()
        self.edit_row(p)
        self.sign(p, who)
        self.d.click('#fCancel')
        check('進編輯又取消、回到面板', p)

    def probe_reload_order(self):
        """兩次清單重抓、舊的晚到：不能蓋掉新的。"""
        p = next(x for x in self.W.listing('on') if x['files'])
        names = [f['name'] for f in p['files']][1:]
        self.open_posts()
        self.open_row(p['id'])
        self.d.hold('adminData', reply=True)
        self.toggle_pin(p)                              # 置頂後那次重抓的回應扣著
        self.d.hold(None)
        self.d.click('[data-ed="%s"]' % p['id'])
        self.d.click('[data-rmf="0"]')
        self.d.click('#fSave')
        self.toasts()
        self.d.release()                                # 舊回應現在才到
        self.edit_row(p)
        self.eq('舊的清單回應晚到：再編輯不會帶回剛拿掉的附件', self.obs()['form']['files'], names)
        self.d.click('#fSave')
        self.toasts()
        self.eq('舊的清單回應晚到後再存：附件沒有被加回來', self.server_files(p['id']), names)
        p['files'] = p['files'][1:]
        p['pinned'] = next(x for x in self.server_posts() if x['id'] == p['id'])['pinned']

    def probe_upload_pending_new(self):
        """上傳中不給存；下一張空白表單不能帶到上一則的附件。"""
        self.files_tmp()
        name = os.path.basename(self.pdfs[0])
        title = '上傳中按上架 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', title)
        self.d.click('#uAll')
        n0 = self.d.requests('savePost')
        self.d.hold('uploadFile')
        self.d.upload(self.pdfs[:1])
        self.d.click('#fSave')
        self.eq('附件上傳中按上架：不送出、說明原因', [self.d.requests('savePost') - n0, self.obs().get('err')], [0, '附件還在上傳，傳完再按一次'])
        self.d.release()
        form = self.obs()['form']
        self.eq('傳完後附件在原本那張表單', [form['title'], form['files']], [title, [name]])
        self.d.click('#fSave')
        self.toasts()
        self.eq('傳完再按上架：公告帶著附件', [[f['name'] for f in p['files']] for p in self.server_posts() if p['title'] == title], [[name]])
        self.eq('下一張空白表單沒有附件', self.obs()['form']['files'], [])

    def probe_upload_switch(self):
        """上傳中換掉草稿：晚到的附件不能進別的表單。"""
        self.files_tmp()
        pa, pb = self.on_posts()
        names_a, names_b = [f['name'] for f in pa['files']], [f['name'] for f in pb['files']]
        for other in (False, True):
            self.open_posts()
            self.edit_row(pa)
            self.d.hold('uploadFile')
            self.d.upload(self.pdfs[:1])
            self.d.hold(None)
            self.d.click('#fCancel')
            if other:
                self.edit_row(pb)
            self.d.release()
            if not other:
                self.eq('上傳中取消編輯：傳完不會跳出表單', self.obs().get('kind'), 'posts')
                continue
            self.eq('上傳中改編輯別則：晚到的附件不進這張表單', self.obs()['form']['files'], names_b)
            self.d.click('#fSave')
            self.toasts()
            self.eq('上傳中改編輯別則：兩則的附件都沒被改到', [self.server_files(pa['id']), self.server_files(pb['id'])], [names_a, names_b])

    def probe_leave_error(self):
        """按了儲存、回應前離開表單，存檔失敗要講。"""
        pa, pb = self.on_posts()
        for other, label in ((False, '取消編輯'), (True, '改編輯別則')):
            self.open_posts()
            self.edit_row(pa)
            self.d.hold('savePost', fail=True, code='BAD_REQ')      # 後端明確回絕；結果不明的在 probe_lost_*
            self.d.click('#fSave')
            self.d.click('#fCancel')
            if other:
                self.edit_row(pb)
            self.d.release()
            self.eq('存檔途中%s、結果失敗：有提示' % label, self.toasts()[-1:], ['剛才那則沒有存成功：系統忙碌，請稍後再試'])
            if other:
                self.eq('失敗訊息不寫進別則的表單、那張表單可以存', [self.obs().get('err'), self.d.disabled('#fSave')], ['', False])

    def probe_reload_fail_new(self):
        """新公告存成功、清單重抓失敗：「已上架」不能被錯誤訊息蓋掉。"""
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', '重抓失敗的新公告 %d' % self.seed)
        self.d.click('#uAll')
        self.d.fail('adminData')
        self.d.click('#fSave')
        self.eq('新增後清單重抓失敗：仍看得到「已上架」', self.toasts()[-1:], ['已上架，但清單沒有更新成功，請重新整理'])

    def row_names(self):
        """獨立版回條的（姓名, 有沒有簽）。"""
        return sorted((t[2:].split(' ')[0], t[0] == '✓') for t in self.d.texts('.names span'))

    def expect_names(self, p):
        return sorted((r['name'], r['read']) for r in self.W.rows(p))

    def probe_standalone_reopen(self):
        p, who = self.unsigned_post()
        self.d.open('standalone', self.admin_token())
        rx = '[data-rx="%s"]' % p['id']
        self.d.click(rx)
        self.d.click(rx)
        self.sign(p, who)
        self.d.click(rx)
        self.eq('獨立版・收起再展開：重抓', self.row_names(), self.expect_names(p))

    def probe_stale_form(self):
        """獨立版：存成功、重抓失敗時面板剛好關著，舊表單的鈕不能按了沒反應。"""
        p = self.on_posts()[0]
        self.d.open('standalone', self.admin_token())
        self.d.click('[data-ed="%s"]' % p['id'])
        self.d.fail('adminData')
        self.d.hold('savePost')
        self.d.click('#fSave')
        self.d.click('[data-close]')
        self.d.release()
        self.toasts()
        n0 = self.d.requests('savePost')
        self.d.click('#fSave')
        self.eq('舊表單再按：改畫成清單、不送出', [len(self.d.texts('#fTitle')), self.d.requests('savePost') - n0], [0, 0])

    def probe_bad_list(self):
        """清單重抓回壞資料：不能進畫面的狀態，解鎖後要真的能繼續取消、再編輯、再儲存。"""
        bad = {'today': self.W.today, 'posts': [None], 'staff': [], 'quota': None}
        pa = self.server_on()[0]
        t1, t2 = '壞清單一 %d' % self.seed, '壞清單二 %d' % self.seed
        self.open_posts()
        self.edit_row(pa)
        self.d.fill('#fTitle', t1)
        self.d.poison('adminData', bad)
        self.d.click('#fSave')
        self.eq('存完清單是壞的：提示已存好、清單沒更新', self.toasts()[-1:], ['已儲存，但清單沒有更新成功，請重新整理'])
        self.eq('存完清單是壞的：保留可用的清單、看得到剛存的標題', [self.obs()['kind'], any(t1 in r['title'] for r in self.obs()['rows'])], ['posts', True])
        self.edit_row(pa)
        self.d.click('#fCancel')
        self.eq('存完清單是壞的：之後編輯、取消都能用', self.obs()['kind'], 'posts')
        self.edit_row(pa)
        self.d.fill('#fTitle', t2)
        self.d.click('#fSave')
        self.eq('存完清單是壞的：之後再存也能用', [self.post_by_id(pa['id'])['title'], self.toasts()[-1:]], [t2, ['已儲存']])
        self.open_posts()
        self.open_row(pa['id'])
        self.d.poison('adminData', bad)
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.eq('置頂後清單是壞的：提示', self.toasts()[-1:], ['清單資料不完整，請稍後再試'])
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq('置頂後清單是壞的：面板照常可以操作', self.obs()['kind'], 'form')

    def probe_bad_save_reply(self):
        """儲存回應缺內容：當成結果不明，鈕不能卡死。"""
        pa = self.server_on()[0]
        title = '回應缺內容 %d' % self.seed
        self.open_posts()
        self.edit_row(pa)
        self.d.fill('#fTitle', title)
        self.d.poison('savePost', {'post': {}})
        self.d.click('#fSave')
        self.eq('儲存回應缺內容：鈕可按、提示結果不明', [self.d.disabled('#fSave'), self.obs()['err']], [False, LOST_FORM])
        self.d.click('#fSave')
        self.eq('儲存回應缺內容：原表單再按一次存得進去', [self.post_by_id(pa['id'])['title'], self.toasts()[-1:]], [title, ['已儲存']])

    def probe_bad_receipts(self):
        p = self.unsigned_post()[0]
        self.open_posts()
        self.d.poison('receipts', {'rows': [None]})
        self.open_row(p['id'])
        hints = lambda: [h for s in self.obs()['panel']['secs'] for h in s['hints']]
        self.eq('回條是壞資料：面板講讀取失敗', hints(), ['回條讀取失敗：回條資料不完整'])
        self.d.click('[data-rr="%s"]' % p['id'])
        self.check('回條是壞資料：按再試一次就好了', not any('失敗' in h for h in hints()) and not any(s['loading'] for s in self.obs()['panel']['secs'])
                   and len(self.obs()['panel']['secs']) == 3, self.obs()['panel']['secs'])

    def probe_bad_upload(self):
        self.files_tmp()
        pa = self.lost_target()
        names = []
        self.open_posts()
        self.edit_row(pa)
        self.d.poison('uploadFile', None)
        self.d.upload(self.pdfs[:1])
        self.eq('上傳回應缺內容：提示、附件不變', [self.obs()['err'], self.obs()['form']['files']],
                [os.path.basename(self.pdfs[0]) + '：上傳結果不完整，請再傳一次', names])
        self.d.click('#fSave')
        self.eq('上傳回應缺內容：之後照常可以存', [self.server_files(pa['id']), self.toasts()[-1:]], [names, ['已儲存']])

    # ----- 寫入結果不明（逾時、回應弄丟） -----
    def server_on(self):
        return [p for p in self.server_posts() if p['status']['state'] == 'on']

    def lost_save(self, pa, reopen=False, fail_refresh=False):
        """開 pa、加一個附件、按儲存；伺服器寫了但回應弄丟。回傳伺服器上應有的附件名單。"""
        self.files_tmp()
        names = [f['name'] for f in pa['files']] + [os.path.basename(self.pdfs[0])]
        self.open_posts()
        self.edit_row(pa)
        self.d.upload(self.pdfs[:1])
        self.d.hold('savePost', lost=True)
        self.d.click('#fSave')
        if reopen:
            self.d.click('#fCancel')
            self.edit_row(pa)
        if fail_refresh:
            self.d.fail('adminData')
        self.d.release()
        return names

    def lost_target(self):
        """一則上架中、原本沒有附件的公告（有附件就先清掉）。"""
        p = self.server_on()[0]
        if p['files']:
            self.api('/', {'action': 'savePost', 'atoken': self.admin_token(), 'post': dict(p, files=[])})
            p = self.post_by_id(p['id'])
        return p

    def probe_lost_reedit(self):
        """回應弄丟 → 取消 → 再編輯只改標題：附件不能被舊清單蓋掉。"""
        pa = self.lost_target()
        names = self.lost_save(pa)
        self.eq('回應弄丟：伺服器其實寫進去了、表單講明可能已存好', [self.server_files(pa['id']), self.obs()['err']], [names, LOST_FORM])
        self.d.click('#fCancel')
        self.edit_row(pa)
        self.answer()
        self.eq('回應弄丟後再編輯：表單帶到剛寫進去的附件', self.obs()['form']['files'], names)
        self.d.fill('#fTitle', '只改標題 %d' % self.seed)
        self.d.click('#fSave')
        self.eq('回應弄丟後只改標題儲存：附件還在', [self.server_files(pa['id']), self.post_by_id(pa['id'])['title']], [names, '只改標題 %d' % self.seed])

    def probe_lost_unreadable(self):
        """回應弄丟而且清單也讀不到：不開放編輯那一則。"""
        pa = self.lost_target()
        names = self.lost_save(pa, fail_refresh=True)
        self.d.click('#fCancel')
        self.toasts()
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.answer()
        self.eq('讀不到最新內容：不開放編輯、有提示', [self.obs()['kind'], self.toasts()[-1:]], ['posts', [UNREADABLE]])
        self.d.fail(None)
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq('讀得到之後再按編輯：帶最新附件開表單', self.obs()['form']['files'], names)

    def probe_lost_resend(self):
        """回應弄丟後不取消、原表單直接再按一次：安全（同一份內容、同一個冪等鍵）。"""
        pa = self.lost_target()
        n0 = len(self.server_posts())
        names = self.lost_save(pa)
        self.toasts()
        self.d.click('#fSave')
        self.eq('原表單內容沒改直接再按：不跳確認框', self.d.texts('.ask-box'), [])
        self.eq('原表單再按一次：附件在、沒多一則、提示已儲存',[self.server_files(pa['id']), len(self.server_posts()), self.toasts()[-1:]], [names, n0, ['已儲存']])

    def probe_lost_new(self):
        self.files_tmp()
        n0, title = len(self.server_posts()), '回應弄丟的新公告 %d' % self.seed
        name = [os.path.basename(self.pdfs[0])]
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', title)
        self.d.click('#uAll')
        self.d.upload(self.pdfs[:1])
        self.d.hold('savePost', lost=True)
        self.d.click('#fSave')
        self.d.release()
        made = [p for p in self.server_posts() if p['title'] == title]
        self.eq('新公告回應弄丟：已建立一則', [len(self.server_posts()), len(made)], [n0 + 1, 1])
        self.d.click('#fSave')
        self.toasts()
        self.eq('新公告原表單再按一次：不會變兩則、附件在', [len(self.server_posts()), self.server_files(made[0]['id'])], [n0 + 1, name])

    def probe_lost_reopened(self):
        """等回應時取消又點開同一則（舊內容），之後回應弄丟：這張舊表單不能存。"""
        pa = self.lost_target()
        names = self.lost_save(pa, reopen=True)
        self.d.click('#fSave')
        self.eq('重開的舊表單：不給存、附件還在', [self.obs()['err'], self.server_files(pa['id'])], [STALE_FORM, names])
        self.d.click('#fCancel')
        self.edit_row(pa)
        self.answer()
        self.eq('取消再點編輯：拿到最新附件', self.obs()['form']['files'], names)

    def probe_lost_pin(self):
        """置頂回應弄丟：清單自己更新；讀不到時不開放編輯（舊的置頂狀態會蓋回去）。"""
        pa = self.server_on()[0]
        pin = '[data-pin="%s"]' % pa['id']
        ed = '[data-ed="%s"]' % pa['id']
        row = lambda: next(r['title'] for r in self.obs()['rows'] if r['id'] == pa['id']).startswith('📌')
        self.open_posts()
        self.open_row(pa['id'])
        self.d.hold('setPinned', lost=True)
        self.d.click(pin)
        self.d.release()
        self.eq('置頂回應弄丟：提示、清單自己更新', [self.toasts()[-1:], row()], [[LOST_ACT], not pa['pinned']])
        self.d.hold('setPinned', lost=True)
        self.d.click(pin)
        self.d.fail('adminData')
        self.d.release()
        self.toasts()
        self.d.click(ed)
        self.eq('置頂回應弄丟、清單讀不到：不開放編輯', [self.obs()['kind'], self.toasts()[-1:]], ['posts', [UNREADABLE]])
        self.d.fail(None)
        self.d.click(ed)
        self.d.fill('#fTitle', '置頂後改標題 %d' % self.seed)
        self.d.click('#fSave')
        self.eq('讀到最新再編輯：置頂狀態沒被蓋回去', self.post_by_id(pa['id'])['pinned'], pa['pinned'])

    # ----- 第一次晚寫入：前端逾時了，請求還卡在後端（有附件要等分享），之後才寫 -----
    def late_save(self, pa, release=True):
        """開 pa（原本沒附件）、加一個附件、按儲存；前端逾時，後端還沒寫。回傳這次要寫的附件名單。"""
        self.files_tmp()
        self.open_posts()
        self.edit_row(pa)
        self.d.upload(self.pdfs[:1])
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        if release:
            self.d.release()
            self.toasts()
        return [os.path.basename(self.pdfs[0])]

    def sent(self, action):
        return self.d.requests(action)

    def answer(self, yes=True):
        """回答「上一次儲存還沒確定」的確認框；框沒出現就會中斷（算失敗）。"""
        self.d.click('[data-ask="%s"]' % ('yes' if yes else 'no'))

    def probe_late_edit(self):
        """取消 → 再編輯 → 晚寫入落地 → 只改標題存：附件不能被清掉。"""
        pa = self.lost_target()
        names = self.late_save(pa)
        self.d.click('#fCancel')
        self.edit_row(pa)
        self.answer()
        self.eq('晚寫入・再編輯：先確認上一次、表單帶到那次的附件',[self.toasts()[-1:], self.obs()['form']['files']], [[CONFIRMED], names])
        self.d.land()
        title = '晚寫入後改標題 %d' % self.seed
        self.d.fill('#fTitle', title)
        self.d.click('#fSave')
        self.eq('晚寫入・再編輯只改標題：附件與標題都在', [self.server_files(pa['id']), self.post_by_id(pa['id'])['title']], [names, title])

    def probe_late_second_first(self):
        """第二次先存、第一次晚落地：標題不能被蓋回去。"""
        pa = self.lost_target()
        names = self.late_save(pa)
        self.d.click('#fCancel')
        self.edit_row(pa)
        self.answer()
        title = '第二次先存 %d' % self.seed
        self.d.fill('#fTitle', title)
        self.d.click('#fSave')
        self.d.land()
        self.eq('第二次先存、第一次晚落地：標題是第二次的、附件在', [self.post_by_id(pa['id'])['title'], self.server_files(pa['id'])], [title, names])

    def probe_late_remove(self):
        """留在原表單拿掉附件再按：附件不能被晚到的第一次加回去。"""
        pa = self.lost_target()
        self.late_save(pa)
        self.d.click('[data-rmf="0"]')
        self.d.click('#fSave')
        self.answer()
        self.eq('原表單拿掉附件再按：提示已儲存',self.toasts()[-1:], ['已儲存'])
        self.d.land()
        self.eq('原表單拿掉附件再按：第一次晚落地也沒把附件加回去', self.server_files(pa['id']), [])

    def probe_late_new(self):
        """新增公告改了內容再按：只能有一則、內容是第二次的。"""
        n0 = len(self.server_posts())
        t1, t2 = '晚寫入新公告一 %d' % self.seed, '晚寫入新公告二 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', t1)
        self.d.click('#uAll')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.release()
        self.toasts()
        self.d.fill('#fTitle', t2)
        self.d.click('#fSave')
        self.answer()
        self.d.land()
        titles = [p['title'] for p in self.server_posts()]
        self.eq('新公告改內容再按、第一次晚落地：只多一則、是第二次的內容',
                [len(titles), titles.count(t1), titles.count(t2), self.toasts()[-1:]], [n0 + 1, 0, 1, ['已上架']])

    def probe_late_new_other(self):
        """獨立版：新公告結果不明後換一張新表單重打，先把上一次確認下來、停一次，不會默默建兩則。"""
        n0 = len(self.server_posts())
        t1, t2 = '換表單新公告一 %d' % self.seed, '換表單新公告二 %d' % self.seed
        self.d.open('standalone', self.admin_token())
        self.d.click('[data-at="new"]')
        self.d.fill('#fTitle', t1)
        self.d.click('#uAll')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.release()
        self.d.click('[data-at="posts"]')
        self.d.click('[data-at="new"]')
        self.d.fill('#fTitle', t2)
        self.d.click('#uAll')
        self.d.click('#fSave')
        self.answer()
        self.d.land()
        titles = [p['title'] for p in self.server_posts()]
        self.eq('換表單重打：先停下、講明上一則已建立', [len(titles), titles.count(t1), titles.count(t2), self.d.texts('#fErr')], [n0 + 1, 1, 0, [NEW_CONFIRMED]])
        self.d.click('#fSave')
        titles = [p['title'] for p in self.server_posts()]
        self.eq('換表單重打：看過之後再按一次才新增', [len(titles), titles.count(t2)], [n0 + 2, 1])

    def probe_late_new_expired(self):
        """新公告等超過 6 分鐘才再按（內容改過）：沿用同一個冪等鍵，那次若已寫入就改那一則、不建第二則。"""
        n0 = len(self.server_posts())
        t1, t2 = '超時新公告一 %d' % self.seed, '超時新公告二 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', t1)
        self.d.click('#uAll')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.release()
        self.d.land()
        self.d.advance(6 * 60000 + 1000)
        self.d.fill('#fTitle', t2)
        self.d.click('#fSave')
        titles = [p['title'] for p in self.server_posts()]
        self.eq('超時後改內容再按：只有一則、是新內容', [len(titles), titles.count(t1), titles.count(t2)], [n0 + 1, 0, 1])

    def pin_word(self, p):
        return '已取消置頂' if p['pinned'] else '已置頂'

    def probe_late_pin(self):
        """取消 → 按置頂：置頂不能被晚到的第一次蓋掉。"""
        pa = self.lost_target()
        names = self.late_save(pa)
        self.d.click('#fCancel')
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.answer()
        self.eq('晚寫入・按置頂：先確認上一次再置頂',self.toasts()[-1:], [CONFIRMED + '；' + self.pin_word(pa)])
        self.d.land()
        self.eq('晚寫入・按置頂：第一次晚落地沒把置頂蓋回去', [self.post_by_id(pa['id'])['pinned'], self.server_files(pa['id'])], [not pa['pinned'], names])

    def probe_pin_while_saving(self):
        """儲存還在送就取消、按置頂：先擋下；結果出來（或不明）之後再按才送。"""
        pa = self.lost_target()
        pin = '[data-pin="%s"]' % pa['id']
        names = self.late_save(pa, release=False)
        self.d.click('#fCancel')
        n0 = self.sent('setPinned')
        self.d.click(pin)
        self.eq('儲存還在送・按置頂：不送、有提示', [self.sent('setPinned') - n0, self.toasts()[-1:]], [0, [IN_FLIGHT]])
        self.d.release()
        self.toasts()
        self.d.click(pin)
        self.answer()
        self.d.land()
        self.eq('結果不明後按置頂：置頂成功、附件在',[self.post_by_id(pa['id'])['pinned'], self.server_files(pa['id'])], [not pa['pinned'], names])

    def probe_late_unreachable(self):
        """後端不通：不開、不改；恢復後再按就開。"""
        pa = self.lost_target()
        ed, pin = '[data-ed="%s"]' % pa['id'], '[data-pin="%s"]' % pa['id']
        names = self.late_save(pa)
        self.d.click('#fCancel')
        self.d.fail('savePost')
        self.d.click(ed)
        self.answer()
        self.eq('後端不通・按編輯：不開、有提示', [self.obs()['kind'], self.toasts()[-1:]], ['posts', [WAIT_EDIT]])
        n0 = self.sent('setPinned')
        self.d.click(pin)
        self.answer()
        self.eq('後端不通・按置頂：不送、有提示', [self.sent('setPinned') - n0, self.toasts()[-1:]], [0, [WAIT_ACT]])
        self.d.fail(None)
        self.d.click(ed)
        self.answer()
        self.eq('後端恢復・再按編輯：開、附件在',self.obs()['form']['files'], names)

    def probe_late_refused(self):
        """重送一直被回絕：超過 6 分鐘改看清單並開放；手機時鐘被往後調不算。"""
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        self.late_save(pa)
        self.d.click('#fCancel')
        self.d.fail('savePost', code='BAD_REQ')
        self.d.click(ed)
        self.answer()
        self.d.wall(10 * 60000)
        self.d.click(ed)
        self.answer()
        self.eq('重送被回絕、只有手機時鐘跳了 10 分鐘：仍不開', self.obs()['kind'], 'posts')
        self.d.advance(5 * 60000)
        self.d.click(ed)
        self.answer()
        self.eq('重送被回絕、實際過了 5 分鐘：仍不開', self.obs()['kind'], 'posts')
        self.d.advance(61000)
        self.toasts()
        n0 = self.sent('savePost')
        self.d.click(ed)
        self.eq('超過 6 分鐘：不再重送、讀清單後開表單', [self.sent('savePost') - n0, self.obs()['kind'], self.obs()['form']['files']], [0, 'form', []])

    def probe_late_settle_unknown(self):
        """重送自己也沒收到結果：從那次重送重新起算。"""
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        self.late_save(pa)
        self.d.click('#fCancel')
        self.d.fail('savePost')
        self.d.advance(5 * 60000)
        self.d.click(ed)
        self.answer()
        self.d.advance(5 * 60000)
        n0 = self.sent('savePost')
        self.d.click(ed)
        self.answer()
        self.eq('重送不明後 5 分鐘：還是先重送、不開',[self.sent('savePost') - n0, self.obs()['kind']], [1, 'posts'])
        self.d.advance(6 * 60000 + 1000)
        self.d.click(ed)
        self.eq('重送不明後超過 6 分鐘：開表單', self.obs()['kind'], 'form')

    def probe_late_double_click(self):
        """確認上一次的途中連點、又按置頂：只重送一次，置頂先擋下。"""
        pa = self.lost_target()
        ed, pin = '[data-ed="%s"]' % pa['id'], '[data-pin="%s"]' % pa['id']
        names = self.late_save(pa)
        self.d.click('#fCancel')
        self.d.hold('savePost')
        n0, p0 = self.sent('savePost'), self.sent('setPinned')
        self.d.click(ed)
        self.d.force(ed)
        self.d.click(pin)
        self.eq('確認框開著時連點：還沒重送任何東西、置頂不送', [self.sent('savePost') - n0, self.sent('setPinned') - p0, len(self.d.texts('.ask-box'))], [0, 0, 1])
        self.toasts()
        self.answer()
        self.d.force(ed)
        self.d.click(pin)
        self.eq('確認途中連點：只重送一次、置頂不送',[self.sent('savePost') - n0, self.sent('setPinned') - p0, self.toasts()[-1:]], [1, 0, [WAIT_ACT]])
        self.d.release()
        self.eq('確認完：開表單、附件在', self.obs()['form']['files'], names)

    # ----- 重載後紀錄還在（sessionStorage）、認不出是不是同一次登入就不重送、重送前先問、下架放行 -----
    def stored(self):
        return json.loads(self.d.stored() or '[]')

    def reload_row(self, pa, new_frame=False):
        self.d.reload('posts', TICKET, new_frame)
        self.open_row(pa['id'])

    def probe_stored_lifecycle(self):
        """送出當下就寫進分頁儲存區；成功或明確回絕才清；結果不明留著。"""
        pa = self.lost_target()
        self.open_posts()
        self.edit_row(pa)
        self.d.hold('savePost')
        self.d.click('#fSave')
        rec = self.stored()
        self.eq('送出當下已寫進分頁儲存區', [len(rec), [r['post']['title'] for r in rec], all(r.get('reqId') for r in rec)], [1, [pa['title']], True])
        self.d.release()
        self.eq('存成功：紀錄清掉', self.stored(), [])
        self.open_row(pa['id'])
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.fail('savePost', code='BAD_REQ')
        self.d.click('#fSave')
        self.eq('明確回絕：紀錄清掉', self.stored(), [])
        self.d.fail('savePost')
        self.d.click('#fSave')
        self.eq('結果不明：紀錄留著', len(self.stored()), 1)
        self.d.fail('savePost', code='BAD_REQ')
        self.d.click('#fSave')
        self.eq('原表單再按被回絕：之前那次的紀錄還在', len(self.stored()), 1)

    def reload_locked(self, label, pa, in_flight=False):
        """內嵌版框重建（登出管理系統再進來）：不重送、不開、不改；晚寫入落地、滿 6 分鐘後照清單開。"""
        names = self.late_save(pa, release=not in_flight)
        self.reload_row(pa, new_frame=True)
        self.toasts()
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.eq(label + '：不跳確認、不重送、不開、不改', [self.d.texts('.ask-box'), self.sent('savePost'), self.sent('setPinned'), self.obs()['kind'], self.toasts()],
                [[], 0, 0, 'posts', [OTHER_LOGIN % 6] * 2])
        self.d.land()
        self.d.advance(6 * 60000 + 1000)
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq(label + '：滿 6 分鐘後開表單、帶到晚寫入的附件、沒重送', [self.obs().get('form', {}).get('files'), self.sent('savePost')], [names, 0])
        title = '重載後改標題 %d' % self.seed
        self.d.fill('#fTitle', title)
        self.d.click('#fSave')
        self.eq(label + '：之後只改標題儲存，附件與標題都在', [self.server_files(pa['id']), self.post_by_id(pa['id'])['title']], [names, title])

    def probe_reload_locked(self):
        self.reload_locked('重載', self.lost_target())

    def probe_reload_in_flight(self):
        self.reload_locked('儲存中重載', self.lost_target(), in_flight=True)

    def probe_reload_pin(self):
        """重載後滿 6 分鐘才按置頂：置頂成功、晚寫入的附件在。"""
        pa = self.lost_target()
        names = self.late_save(pa)
        self.reload_row(pa, new_frame=True)
        self.d.land()
        self.d.advance(6 * 60000 + 1000)
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.eq('重載滿 6 分鐘後置頂：成功、附件在、沒重送', [self.post_by_id(pa['id'])['pinned'], self.server_files(pa['id']), self.sent('savePost')],
                [not pa['pinned'], names, 0])

    def probe_reload_new(self):
        """重載後有結果不明的新公告：先擋住、不建第二則。"""
        n0 = len(self.server_posts())
        t1, t2 = '重載新公告一 %d' % self.seed, '重載新公告二 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', t1)
        self.d.click('#uAll')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.reload('new', TICKET, new_frame=True)
        self.d.fill('#fTitle', t2)
        self.d.click('#uAll')
        self.d.click('#fSave')
        self.eq('重載後換內容上架：先擋住、不送',[self.d.texts('#fErr'), self.sent('savePost')], [[OTHER_LOGIN % 6], 0])
        self.d.land()
        titles = [p['title'] for p in self.server_posts()]
        self.eq('重載後新公告晚落地：只有那一則', [len(titles), titles.count(t1), titles.count(t2)], [n0 + 1, 1, 0])
        self.d.advance(6 * 60000 + 1000)
        self.d.click('#fSave')
        self.eq('滿 6 分鐘後：先請主管看清單', [self.d.texts('#fErr'), self.sent('savePost')], [[NEW_EXPIRED], 0])
        self.d.click('#fSave')
        self.eq('看過清單再按才新增', len(self.server_posts()), n0 + 2)

    def standalone_late(self, token, pa, release=True):
        """獨立版：開 pa、加附件、儲存；前端逾時、後端還沒寫。回傳要寫的附件名單。"""
        self.files_tmp()
        self.d.open('standalone', token)
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.upload(self.pdfs[:1])
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        if release:
            self.d.release()
        return [os.path.basename(self.pdfs[0])]

    def probe_reload_same_login(self):
        """獨立版重載（同一次登入）：第一次碰那一則先問，按確認才重送。"""
        token, pa = self.admin_token(), self.lost_target()
        names = self.standalone_late(token, pa)
        self.d.reload('standalone', token)
        self.toasts()
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq('同一次登入重載後按編輯：先問、還沒送', [len(self.d.texts('.ask-box')), self.sent('savePost')], [1, 0])
        self.answer()
        self.eq('確認後：重送一次、開表單、附件在', [self.sent('savePost'), len(self.d.texts('#fTitle')), self.server_files(pa['id']), self.toasts()[-1:]], [1, 1, names, [CONFIRMED]])
        self.d.land()
        title = '同登入重載後改標題 %d' % self.seed
        self.d.fill('#fTitle', title)
        self.d.click('#fSave')
        self.eq('晚落地後只改標題存：附件與標題都在', [self.server_files(pa['id']), self.post_by_id(pa['id'])['title']], [names, title])

        self.eq('確認存好後：紀錄清掉', self.stored(), [])

        pa = self.lost_target()
        names = self.standalone_late(token, pa, release=False)     # 儲存還在送就重載
        self.d.reload('standalone', token)
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.answer()
        self.d.land()
        self.eq('同一次登入重載後置頂：確認後置頂、晚落地沒蓋回、附件在', [self.post_by_id(pa['id'])['pinned'], self.server_files(pa['id'])], [not pa['pinned'], names])

        n0 = len(self.server_posts())
        t1, t2 = '同登入新公告一 %d' % self.seed, '同登入新公告二 %d' % self.seed
        self.d.open('standalone', token)
        self.d.click('[data-at="new"]')
        self.d.fill('#fTitle', t1)
        self.d.click('#uAll')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.reload('standalone', token)
        self.d.click('[data-at="new"]')
        self.d.fill('#fTitle', t2)
        self.d.click('#uAll')
        self.d.click('#fSave')
        self.answer()
        self.d.land()
        titles = [p['title'] for p in self.server_posts()]
        self.eq('同一次登入重載後的新公告：確認後只有那一則', [len(titles), titles.count(t1), titles.count(t2), self.d.texts('#fErr')], [n0 + 1, 1, 0, [NEW_CONFIRMED]])

    def probe_other_login(self):
        """換一次登入：不拿這次的憑證送上一次的內容；下架照常；滿 6 分鐘照清單。"""
        pa = self.lost_target()
        self.standalone_late(self.admin_token(), pa)
        self.d.reload('standalone', self.admin_token())
        self.toasts()
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.eq('換人登入：不問、不重送、不改', [self.d.texts('.ask-box'), self.sent('savePost'), self.sent('setPinned'), self.toasts()], [[], 0, 0, [OTHER_LOGIN % 6] * 2])
        self.d.advance(6 * 60000 + 1000)
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq('換人登入滿 6 分鐘：照清單開表單、沒重送', [len(self.d.texts('#fTitle')), self.sent('savePost'), self.stored()], [1, 0, []])

        # 獨立版同一頁中途換了登入（另一個分頁登入覆蓋了憑證）：也一樣
        pa = self.lost_target()
        self.standalone_late(self.admin_token(), pa)
        self.d.click('#fCancel')
        self.d.set_token(self.admin_token())
        n0 = self.sent('savePost')
        self.toasts()
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq('同一頁中途換登入：不問、不重送', [self.d.texts('.ask-box'), self.sent('savePost') - n0, self.toasts()], [[], 0, [OTHER_LOGIN % 6]])

        # 確認框開著時才換登入：按確認也不送
        pa = self.lost_target()
        self.standalone_late(self.admin_token(), pa)
        self.d.click('#fCancel')
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.set_token(self.admin_token())
        n0 = self.sent('savePost')
        self.toasts()
        self.answer()
        self.eq('確認框開著時換登入：按確認也不送', [self.sent('savePost') - n0, len(self.d.texts('#fTitle')), self.toasts()], [0, 0, [OTHER_LOGIN % 6]])

    def probe_same_frame_reload(self):
        """內嵌版切分頁重載（同一個框、憑證換新）：跳確認框，按確認才重送。"""
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        names = self.late_save(pa, release=False)          # 帶附件、還在「儲存中…」就切分頁
        self.reload_row(pa)
        self.d.click(ed)
        self.eq('同框重載後按編輯：先問、還沒送', [len(self.d.texts('.ask-box')), self.sent('savePost')], [1, 0])
        self.answer()
        self.eq('同框確認後：只重送一次、開表單、附件在', [self.sent('savePost'), self.obs().get('form', {}).get('files'), self.server_files(pa['id']), self.stored()],
                [1, names, names, []])
        self.d.land()
        self.eq('同框確認後原請求晚落地：附件沒變', self.server_files(pa['id']), names)

        pa = self.lost_target()
        names = self.late_save(pa)
        self.reload_row(pa)
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.answer()
        self.d.land()
        self.eq('同框重載後置頂：確認後置頂、晚落地沒蓋回、附件在', [self.post_by_id(pa['id'])['pinned'], self.server_files(pa['id'])], [not pa['pinned'], names])

        n0 = len(self.server_posts())
        t1, t2 = '同框新公告一 %d' % self.seed, '同框新公告二 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', t1)
        self.d.click('#uAll')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.reload('new', TICKET)
        self.d.fill('#fTitle', t2)
        self.d.click('#uAll')
        self.d.click('#fSave')
        self.answer()
        self.d.land()
        titles = [p['title'] for p in self.server_posts()]
        self.eq('同框重載後的新公告：確認後只有那一則', [len(titles), titles.count(t1), titles.count(t2), self.d.texts('#fErr')], [n0 + 1, 1, 0, [NEW_CONFIRMED]])

    def probe_ask_body_space(self):
        """內文只差頭尾空白：後端照原樣寫入，確認框不能說和清單相同。"""
        pa = self.lost_target()
        self.open_posts()
        self.edit_row(pa)
        self.d.fill('#fBody', str(pa.get('body') or '') + '\n  ')
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.release()
        self.d.click('#fCancel')
        self.d.click('[data-ed="%s"]' % pa['id'])
        text = (self.d.texts('.ask-box') or [''])[0]
        self.eq('內文只差空白：確認框有列出來', ['內容文字不同（只差頭尾空白）' in text, '和目前清單上的內容相同' in text], [True, False])
        self.answer(False)

    def probe_decline(self):
        """選「先不要」：不重送、不開、不改，之後不再問；滿 6 分鐘照清單。"""
        pa = self.lost_target()
        before = [pa['title'], [], pa['pinned']]

        def now():
            p = self.post_by_id(pa['id'])
            return [p['title'], [f['name'] for f in p['files']], p['pinned']]
        ed, pin = '[data-ed="%s"]' % pa['id'], '[data-pin="%s"]' % pa['id']
        self.late_save(pa)              # 這次的請求永遠不落地＝其實沒寫進去
        self.d.click('#fCancel')
        n0, p0 = self.sent('savePost'), self.sent('setPinned')
        self.toasts()
        self.d.click(pin)
        self.answer(False)
        self.eq('先不要：不重送、不改', [self.sent('savePost') - n0, self.sent('setPinned') - p0, now(), self.toasts()], [0, 0, before, [DECLINED % 6]])
        self.d.click(ed)
        self.d.click(pin)
        self.eq('先不要之後再按：不再問、仍鎖住', [self.d.texts('.ask-box'), self.sent('savePost') - n0, self.sent('setPinned') - p0, self.obs()['kind'], self.toasts()],
                [[], 0, 0, 'posts', [DECLINED % 6] * 2])
        self.d.advance(6 * 60000 + 1000)
        self.d.click(ed)
        self.eq('先不要滿 6 分鐘：照清單開表單、沒重送', [self.sent('savePost') - n0, self.obs().get('form', {}).get('files'), now()], [0, [], before])

        token, pa = self.admin_token(), self.lost_target()
        self.standalone_late(token, pa)
        self.d.click('#fCancel')
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.answer(False)
        self.d.reload('standalone', token)
        self.toasts()
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.eq('先不要之後重載：不再問、不重送', [self.d.texts('.ask-box'), self.sent('savePost'), self.toasts()], [[], 0, [DECLINED % 6]])

        # 原表單改了內容再按、選先不要：這次打的也不送
        pa = self.lost_target()
        self.late_save(pa)
        self.d.fill('#fTitle', '不該送出 %d' % self.seed)
        n0 = self.sent('savePost')
        self.d.click('#fSave')
        self.answer(False)
        self.eq('原表單改內容後選先不要：不送、表單講明', [self.sent('savePost') - n0, self.d.texts('#fErr'), self.post_by_id(pa['id'])['title']], [0, [DECLINED % 6], pa['title']])

    def probe_ask_text(self):
        """確認框寫明那次的內容與和清單的差別；不用瀏覽器原生對話框。"""
        self.files_tmp()
        name = os.path.basename(self.pdfs[0])
        pa = self.lost_target()
        self.open_posts()
        self.edit_row(pa)
        self.d.upload(self.pdfs[:1])
        self.d.click('#fSave')
        self.open_posts()
        self.edit_row(pa)
        title = '放棄掉的標題 %d' % self.seed
        self.d.click('[data-rmf="0"]')
        self.d.fill('#fTitle', title)
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.release()
        self.d.click('#fCancel')
        self.d.events()
        self.d.click('[data-pin="%s"]' % pa['id'])
        text = (self.d.texts('.ask-box') or [''])[0]
        want = ['上一次按儲存的結果還沒確定', '那次要存的內容', '標題：' + title, '附件：0 個', '和目前清單的差別',
                '標題：目前「%s」，那次「%s」' % (pa['title'], title), '會移除附件：' + name]
        self.eq('確認框寫明內容與差別', [w for w in want if w not in text], [])
        self.eq('確認框兩個按鈕、沒用原生對話框', [self.d.texts('.ask-box button'), self.d.events()['confirms']], [['確認存入那次內容', '先不要'], []])
        self.answer(False)
        self.eq('先不要：附件與標題原樣', [self.server_files(pa['id']), self.post_by_id(pa['id'])['title']], [[name], pa['title']])

    def probe_ask_too_late(self):
        """確認框放到超過 6 分鐘才按確認：不重送，照清單。"""
        pa = self.lost_target()
        self.late_save(pa)
        self.d.click('#fCancel')
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.advance(6 * 60000 + 1000)
        n0 = self.sent('savePost')
        self.toasts()
        self.answer()
        self.eq('確認框放太久：不重送、有說明、開清單上的表單', [self.sent('savePost') - n0, self.toasts()[:1], self.obs()['kind']],
                [0, ['已超過 6 分鐘，沒有重送，以清單為準'], 'form'])

    def probe_off_while_unsure(self):
        """儲存中、結果不明都能下架；晚寫入落地後仍是下架；重新上架照擋。"""
        pa = self.lost_target()
        off = '[data-off="%s"]' % pa['id']
        names = self.late_save(pa, release=False)
        self.d.click('#fCancel')
        self.d.set_confirm(True)
        n0 = self.sent('setPublished')
        self.toasts()
        self.d.click(off)
        self.eq('儲存中下架：送出且成功', [self.sent('setPublished') - n0, self.toasts()[-1:]], [1, ['已下架並封存']])
        self.d.release()
        self.d.land()
        p = self.post_by_id(pa['id'])
        self.eq('晚寫入落地：仍是下架、內容是那次的', [p['status']['state'], [f['name'] for f in p['files']]], ['off', names])

        pa = self.lost_target()
        off = '[data-off="%s"]' % pa['id']
        self.late_save(pa)
        self.d.click('#fCancel')
        n0 = self.sent('setPublished')
        self.d.click(off)
        self.eq('結果不明下架：不問、直接送', [self.d.texts('.ask-box'), self.sent('setPublished') - n0, self.post_by_id(pa['id'])['status']['state']], [[], 1, 'off'])
        self.d.click('[data-af="off"]')
        self.open_row(pa['id'])
        n0 = self.sent('setPublished')
        self.d.click('[data-re="%s"]' % pa['id'])
        self.eq('結果不明重新上架：先問', len(self.d.texts('.ask-box')), 1)
        self.answer(False)
        self.eq('重新上架選先不要：沒送', [self.sent('setPublished') - n0, self.post_by_id(pa['id'])['status']['state']], [0, 'off'])

    def probe_storage_broken(self):
        """分頁儲存區不能用：退回只放記憶體，畫面照常。"""
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        self.files_tmp()
        self.open_posts()
        self.d.storage_break(True)
        self.edit_row(pa)
        self.d.upload(self.pdfs[:1])
        self.d.hold('savePost', late=True)
        self.d.click('#fSave')
        self.d.release()
        self.d.click('#fCancel')
        self.d.click(ed)
        self.answer()
        self.eq('儲存區丟例外：同一頁照樣先問再確認', self.obs().get('form', {}).get('files'), [os.path.basename(self.pdfs[0])])
        self.reload_row(pa)
        self.d.click(ed)
        self.eq('儲存區丟例外：重載後畫面照常可編輯', self.obs()['kind'], 'form')

    def probe_storage_junk(self):
        """儲存區內容壞掉或過期：照常開、不擋。"""
        pa = self.lost_target()
        good = {'title': 't', 'units': [], 'files': []}
        junk = ['{壞', '"abc"', 'null', '{}', '[null]', '[{"reqId":1}]', json.dumps([{'reqId': 'x', 'sent': 0, 'post': dict(good, id=pa['id'])}]),
                json.dumps([{'reqId': 'x', 'sent': 9e15, 'post': dict(good, id=pa['id'], files=[None])}])]
        bad = []
        for text in junk:
            self.open_posts()
            self.d.storage_set(text)
            self.reload_row(pa)
            self.d.click('[data-ed="%s"]' % pa['id'])
            if self.obs()['kind'] != 'form':
                bad.append(text)
        self.eq('儲存區壞內容／過期紀錄：照常開表單', bad, [])

    def probe_reload_clock(self):
        """重載前手機時鐘被往回調：當成剛送出；超過 6 分鐘的紀錄重載時丟掉。"""
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        self.late_save(pa)
        self.d.wall(-10 * 60000)
        self.reload_row(pa, new_frame=True)
        self.toasts()
        self.d.click(ed)
        self.eq('時鐘往回調後重載：仍鎖住', [self.obs()['kind'], self.toasts()[-1:]], ['posts', [OTHER_LOGIN % 6]])
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        self.late_save(pa)
        self.d.advance(6 * 60000 + 1000)
        self.reload_row(pa)
        self.eq('超過 6 分鐘重載：紀錄丟掉', self.stored(), [])
        self.d.click(ed)
        self.eq('超過 6 分鐘重載：直接開表單', self.obs()['kind'], 'form')

    def probe_request_order(self):
        """沒有結果不明時，編輯儲存、置頂、下架送的請求跟以前一樣，一個不多。"""
        pa = self.lost_target()
        self.open_posts()
        self.open_row(pa['id'])
        n0 = len(self.d.log())
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.fill('#fTitle', '請求順序 %d' % self.seed)
        self.d.click('#fSave')
        self.open_row(pa['id'])
        self.d.click('[data-pin="%s"]' % pa['id'])
        self.d.click('[data-off="%s"]' % pa['id'])
        self.eq('正常編輯、置頂、下架的請求順序', self.d.log()[n0:],
                ['savePost', 'adminData', 'receipts', 'setPinned', 'adminData', 'receipts', 'setPublished', 'adminData'])

    # ----- 資料多舊了：時鐘往回調、往前調（或睡眠）都要算舊 -----
    def probe_copy_clock(self):
        note = ['名單超過 5 分鐘，已重新讀取，請再按一次複製']
        for label, steps in (('過了 6 分鐘又把時鐘往回調 4 分鐘', (('advance', 360000), ('wall', -240000))),
                             ('時鐘往前調 10 分鐘（睡眠醒來單調時鐘沒走也一樣）', (('wall', 600000),))):
            p = self.listed_post()
            if not p:
                return
            self.open_posts()
            self.open_row(p['id'])
            self.sign_if_any(p)
            for op, ms in steps:
                getattr(self.d, op)(ms)
            self.d.clip_set('（原本的東西）')
            self.d.click('[data-cp="%s"]' % p['id'])
            self.eq(label + '：不複製舊名單、重讀', [self.d.clip_get(), self.toasts()[-1:]], ['（原本的東西）', note])
            self.eq(label + '：重讀後再按就複製得到', self.copy_now(p)[:1], '「')

    def probe_slow_receipts(self):
        """回條回應在路上拖 80 秒：時效從送出請求起算，不是從回應到達。"""
        p = self.listed_post()
        if not p:
            return
        cp = '[data-cp="%s"]' % p['id']
        self.open_posts()
        self.d.hold('receipts', reply=True)
        self.open_row(p['id'])
        self.sign_if_any(p)
        self.d.advance(80000)
        self.d.release()
        self.d.advance(270000)                                  # 到達後 4 分 30 秒＝送出後 5 分 50 秒
        self.d.clip_set('（原本的東西）')
        self.toasts()
        self.d.click(cp)
        self.eq('回應晚到後按複製：重讀、不複製', [self.d.clip_get(), self.toasts()[-1:]], ['（原本的東西）', ['名單超過 5 分鐘，已重新讀取，請再按一次複製']])
        self.eq('回應晚到重讀後：再按就複製得到', self.copy_now(p)[:1], '「')

        self.open_posts()                                       # 手動複製畫面也從送出起算
        self.d.hold('receipts', reply=True)
        self.open_row(p['id'])
        self.d.advance(80000)
        self.d.release()
        self.d.clip_fail(True)
        self.d.advance(200000)
        self.d.click(cp)
        self.d.advance(22000)
        self.eq('回應晚到的手動複製畫面：送出滿 5 分鐘就收掉', self.obs().get('manual'), EXPIRED_TEXT)
        self.d.clip_fail(False)

    # ----- 剪貼簿改寫被拒，之後補寫 -----
    MAYBE_OLD = '剪貼簿裡可能是舊名單，請不要貼上。請回到公告再按一次複製。'

    def refused_spoil(self, p):
        """名單寫進剪貼簿時面板已關、改寫又被瀏覽器拒絕；回傳剪貼簿裡那份舊名單。"""
        self.open_posts()
        self.open_row(p['id'])
        self.d.clip_hang(True)
        self.d.click('[data-cp="%s"]' % p['id'])
        self.close_panel()
        self.d.clip_accept()
        self.d.clip_reject()
        self.d.clip_hang(False)
        return self.d.clip_get()

    def probe_spoil_retry(self):
        p = self.listed_post()
        if not p:
            return
        cp = '[data-cp="%s"]' % p['id']
        for label, wake in (('之後點畫面', lambda: self.d.click('.copy-warn span')), ('之後視窗重新取得焦點', self.d.win_focus), ('之後切回分頁', self.d.visible)):
            old = self.refused_spoil(p)
            self.eq('改寫被拒：舊名單還在、有常駐警告', [old[:1], self.warns()], ['「', [self.MAYBE_OLD]])
            self.d.clip_fail(True)
            wake()
            self.eq(label + '但還是寫不進去：警告留著', [self.d.clip_get(), self.warns()], [old, [self.MAYBE_OLD]])
            self.d.clip_fail(False)
            wake()
            self.eq(label + '：剪貼簿換成提示', [self.d.clip_get(), self.warns()], [EXPIRED_TEXT, ['已清掉剪貼簿裡的舊名單']])
            self.d.clip_set('（別的東西）')
            wake()
            self.eq(label + '：清掉之後不再一直寫', self.d.clip_get(), '（別的東西）')

        self.refused_spoil(p)                                   # 中間自己又複製成功一次
        self.d.clip_fail(True)
        self.open_row(p['id'])
        self.d.clip_fail(False)
        fresh = self.copy_now(p)
        self.d.win_focus()
        self.d.visible()
        self.eq('中間有新的成功複製：不補寫蓋掉', [self.d.clip_get(), fresh[:1], self.warns()], [fresh, '「', []])

        self.refused_spoil(p)                                   # 中間從手動複製畫面按出新名單
        self.d.clip_fail(True)
        self.open_row(p['id'])
        self.d.click(cp)
        self.d.copy_event()
        fresh = self.d.clip_get()
        self.d.clip_fail(False)
        self.d.win_focus()
        self.eq('手動複製出新名單後：不補寫蓋掉', [self.d.clip_get(), fresh[:1]], [fresh, '「'])

    def probe_spoil_expiry(self):
        """補寫有期限：改寫失敗後 10 分鐘內才補，按「知道了」也取消。"""
        p = self.listed_post()
        if not p:
            return
        for label, steps, rewrite in (('9 分鐘後回來', (('advance', 9 * 60000),), True),
                                      ('11 分鐘後回來', (('advance', 11 * 60000),), False),
                                      ('睡了 11 分鐘（單調時鐘沒走）', (('wall', 11 * 60000),), False),
                                      ('過了 11 分鐘又把時鐘往回調', (('advance', 11 * 60000), ('wall', -20 * 60000)), False)):
            old = self.refused_spoil(p)
            for op, ms in steps:
                getattr(self.d, op)(ms)
            self.d.win_focus()
            self.d.visible()
            self.d.click('.copy-warn span')
            if rewrite:
                self.eq(label + '：補寫', [self.d.clip_get(), self.warns()], [EXPIRED_TEXT, ['已清掉剪貼簿裡的舊名單']])
            else:
                self.eq(label + '：不補寫、警告留著', [self.d.clip_get(), self.warns()], [old, [self.MAYBE_OLD]])

        old = self.refused_spoil(p)
        self.d.click('.copy-warn button')
        self.d.win_focus()
        self.d.visible()
        self.eq('按「知道了」之後：不補寫', [self.d.clip_get(), self.warns()], [old, []])

    # ----- 剪貼簿警告的狀態表（js/admin.js「事件 × 目前狀態 → 新狀態」），逐格 -----
    CLEARED = '已清掉剪貼簿裡的舊名單'
    STATES = ('none', 'pending', 'expired', 'cleared')

    def stale_write(self, p):
        """目前這一頁上：名單寫進剪貼簿時面板已關（不能用了），改寫又被拒。回傳寫進去的舊名單。"""
        self.d.clip_fail(False)
        if not self.obs().get('panel'):
            self.open_row(p['id'])
        self.d.clip_hang(True)
        self.d.click('[data-cp="%s"]' % p['id'])
        self.close_panel()
        self.d.clip_accept()
        self.d.clip_reject()
        self.d.clip_hang(False)
        return self.d.clip_get()

    def to_state(self, p, state):
        """重開一頁、做出指定狀態。回傳時剪貼簿「寫不進去」（之後點畫面不會自己補寫掉）。"""
        self.d.clip_fail(False)
        self.open_posts()
        if state != 'none':
            self.stale_write(p)
            if state == 'expired':
                self.d.clip_fail(True)
                self.d.advance(11 * 60000)
                self.d.win_focus()
            if state == 'cleared':
                self.d.win_focus()
        self.d.clip_fail(True)

    def shown(self):
        """畫面上 (i) 的樣子。"""
        w = self.warns()
        if not w:
            return 'none'
        if w == [self.MAYBE_OLD]:
            return 'old'
        return 'cleared' if len(w) == 1 and ('已清掉' in w[0] or '已換成提示文字' in w[0]) else repr(w)

    def state_now(self):
        """目前狀態（會叫醒一次補寫來分辨待補寫與過期，所以放在每格最後）。"""
        seen = self.shown()
        self.d.clip_fail(False)
        self.d.clip_set('（記號）')
        self.d.win_focus()
        wrote = self.d.clip_get() != '（記號）'
        if seen == 'old':
            return 'pending' if wrote else 'expired'
        return seen + ('（又寫了剪貼簿）' if wrote else '')

    def probe_warn_table(self):
        p = self.listed_post()
        if not p:
            return
        cp = '[data-cp="%s"]' % p['id']

        def other_and_back():
            other = next((x for x in self.server_on() if x['id'] != p['id']), None)
            self.open_row(p['id'])
            if other:
                self.open_row(other['id'])
                self.open_row(p['id'])
            self.close_panel()

        def refetch():
            self.open_row(p['id'])
            self.toggle_pin(p)
            self.close_panel()

        def rerender():
            self.d.click('[data-af="off"]')
            self.d.click('[data-af="on"]')

        def fail_now():                      # 包商重現一：再按複製立刻被拒 → 手動複製畫面 → 返回
            self.open_row(p['id'])
            self.d.click(cp)
            self.d.click('#stBack')
            self.close_panel()

        def fail_late():                     # 包商重現二：拖過 5 分鐘才被拒
            self.open_row(p['id'])
            self.d.clip_fail(False)
            self.d.clip_hang(True)
            self.d.click(cp)
            self.d.advance(6 * 60000)
            self.d.clip_reject()
            self.d.clip_hang(False)
            self.d.clip_fail(True)
            self.close_panel()

        def slow(dismiss):                   # 超過 10 秒的提示不能蓋掉警告；按提示的「知道了」不影響警告與補寫
            def run():
                self.open_row(p['id'])
                self.d.clip_fail(False)
                self.d.clip_hang(True)
                self.d.click(cp)
                self.d.advance(11000)
                self.d.clip_fail(True)
                self.eq('還沒完成的提示另放一格', self.notes(), [SLOW_NOTE])
                before = self.warns()
                if dismiss:
                    self.d.click('.copy-note button')
                    self.eq('按提示的知道了：只收提示', [self.notes(), self.warns()], [[], before])
                self.close_panel()
                self.eq('那次複製還沒結果：警告原樣', self.warns(), before)
                self.d.clip_reject()                 # 最後才被拒（面板已關，不會走手動畫面）
                self.d.clip_hang(False)
                self.eq('那次複製沒成：提示收掉', self.notes(), [])
            return run

        same = dict((s, s) for s in self.STATES)
        for label, event in (('切到別則再回來', other_and_back), ('清單重抓', refetch), ('切分類重畫', rerender), ('面板開了又關', lambda: (self.open_row(p['id']), self.close_panel())),
                             ('再按複製立刻被拒', fail_now), ('再按複製拖過 5 分鐘才被拒', fail_late), ('再按複製還沒結果（超過 10 秒）', slow(False)), ('按掉還沒完成的提示', slow(True))):
            for state in self.STATES:
                self.to_state(p, state)
                event()
                self.eq('狀態表｜%s × %s' % (label, state), self.state_now(), same[state])

        def stale_again():
            self.stale_write(p)
            self.d.clip_fail(True)

        def confirmed():
            self.open_row(p['id'])
            self.d.clip_fail(False)
            self.eq('狀態表｜之後一次複製成功：拿到新名單', self.copy_now(p)[:1], '「')

        def rewrite_ok():
            self.d.clip_fail(False)
            self.d.win_focus()

        def rewrite_refused():
            self.d.win_focus()
            self.d.visible()

        def overdue():
            self.d.advance(11 * 60000)
            self.d.win_focus()

        def dismiss():
            if self.warns():
                self.d.click('.copy-warn button')

        def manual(wait, collapsed=False):
            def run():
                self.open_row(p['id'])
                self.d.click(cp)                        # 寫不進去 → 手動複製畫面
                if wait:
                    self.d.wall(wait)
                self.d.copy_event(collapsed)
            return run

        def busy():                          # 有複製正在寫的時候點畫面／回到頁面：不補寫
            self.open_row(p['id'])
            self.d.clip_fail(False)
            self.d.clip_hang(True)
            self.d.click(cp)
            self.d.clip_hang(False)                  # 之後的寫入會立刻成功：有補寫的話剪貼簿一定會變
            self.d.clip_set('（記號）')
            self.d.win_focus()
            self.d.visible()
            self.close_panel()
            self.eq('有複製在寫時：不補寫', self.d.clip_get(), '（記號）')
            self.d.clip_fail(True)
            self.d.clip_reject()

        def reload():
            self.d.reload('posts', TICKET)

        table = (
            ('有複製正在寫時叫醒', busy, same),
            ('整頁重載', reload, same),
            ('名單寫進去了但已不能用',stale_again, {'none': 'pending', 'pending': 'pending', 'expired': 'pending', 'cleared': 'pending'}),
            ('之後一次複製成功', confirmed, dict((s, 'none') for s in self.STATES)),
            ('手動複製畫面按出新名單', manual(0), dict((s, 'none') for s in self.STATES)),
            ('手動複製畫面沒選到字就按複製', manual(0, True), same),
            ('手動複製畫面到期後按複製', manual(6 * 60000), {'none': 'none', 'pending': 'cleared', 'expired': 'cleared', 'cleared': 'cleared'}),
            ('補寫成功', rewrite_ok, {'none': 'none', 'pending': 'cleared', 'expired': 'expired', 'cleared': 'cleared'}),
            ('補寫被拒', rewrite_refused, same),
            ('改寫失敗超過 10 分鐘', overdue, {'none': 'none', 'pending': 'expired', 'expired': 'expired', 'cleared': 'cleared'}),
            ('按「知道了」', dismiss, dict((s, 'none') for s in self.STATES)))
        for label, event, want in table:
            for state in self.STATES:
                self.to_state(p, state)
                event()
                self.eq('狀態表｜%s × %s' % (label, state), self.state_now(), want[state])
        self.d.clip_fail(False)

    def probe_slow_rewrite(self):
        """改寫本身卡超過 10 分鐘才成功：剪貼簿已換成提示，訊息要跟著變。"""
        p = self.listed_post()
        if not p:
            return
        self.open_posts()
        self.open_row(p['id'])
        self.d.clip_hang(True)
        self.d.click('[data-cp="%s"]' % p['id'])
        self.close_panel()
        self.d.clip_accept()                                  # 舊名單寫進去；改寫那次卡住
        self.d.advance(11 * 60000)
        self.d.win_focus()
        self.eq('改寫卡著、超過 10 分鐘：警告還在', self.shown(), 'old')
        self.d.clip_accept()
        self.eq('之後那次改寫才成功：顯示已清掉', [self.d.clip_get(), self.shown()], [EXPIRED_TEXT, 'cleared'])
        self.d.clip_hang(False)
        self.d.reload('posts', TICKET)
        self.eq('重載後仍是已清掉', self.shown(), 'cleared')

    # ----- 剪貼簿警告跨整頁重載（管理系統切分頁、後端搬家重整） -----
    def probe_warn_reload(self):
        p = self.listed_post()
        if not p:
            return
        self.d.storage_break(False)

        def make(view='posts'):
            self.d.clip_fail(False)
            if view == 'standalone':                           # 舊版面：點一下展開回條、再點一下收起
                self.d.open('standalone', self.admin_token())
                rx = '[data-rx="%s"]' % p['id']
                self.d.click(rx)
                self.d.clip_hang(True)
                self.d.click('[data-cp="%s"]' % p['id'])
                self.d.click(rx)
                self.d.clip_accept()
                self.d.clip_reject()
                self.d.clip_hang(False)
                return self.d.clip_get()
            self.open_posts()
            old = self.stale_write(p)
            self.d.clip_fail(False)
            return old

        def wake():
            self.d.click('.copy-warn span')
            self.d.win_focus()
            self.d.visible()

        def check(label, old, rewrite):
            wake()
            if rewrite:
                self.eq(label + '：補寫', [self.d.clip_get(), self.shown()], [EXPIRED_TEXT, 'cleared'])
            else:
                self.eq(label + '：只留警告、不補寫', [self.d.clip_get(), self.warns()], [old, [self.MAYBE_OLD]])

        old = make()
        saved = self.d.clip_store()
        self.eq('儲存的只有一筆、只有五個欄位', [len(saved), sorted(json.loads(saved[0][1])) if saved else None], [1, ['at', 'left', 'msg', 'state', 'until']])
        text = saved[0][1] if saved else ''
        self.check('儲存的內容沒有姓名、標題、名單', not any(s['name'] in text for s in self.W.staff) and p['title'] not in text and old not in text, text)
        for view in ('board', 'new', 'posts'):                 # 切到任何一頁都看得到
            self.d.reload(view, TICKET)
            self.eq('重載到 %s：警告原字照樣' % view, [self.warns(), self.d.clip_get()], [[self.MAYBE_OLD], old])
        check('期限內重載', old, True)
        self.d.reload('posts', TICKET)
        self.eq('重載後：已清掉的訊息留著', self.warns(), [self.CLEARED])
        self.d.click('.copy-warn button')
        self.eq('重載後按知道了：收掉、儲存清掉', [self.warns(), self.d.clip_store()], [[], []])
        self.d.reload('posts', TICKET)
        self.eq('再重載不回來', self.warns(), [])

        old = make()
        self.d.reload('posts', TICKET)
        self.d.click('.copy-warn button')
        self.d.reload('board', TICKET)
        wake_old = self.warns()
        self.d.win_focus()
        self.eq('警告按知道了再重載：不回來、不補寫', [wake_old, self.d.clip_get()], [[], old])

        for label, before, after, rewrite in (
                ('9 分鐘後重載', [('advance', 9 * 60000)], [], True),
                ('超過 10 分鐘後重載', [('advance', 11 * 60000)], [], False),
                ('重載後才超過 10 分鐘（重載不延期限）', [('advance', 6 * 60000)], [('advance', 5 * 60000)], False),
                ('時鐘往回調後重載（起算在未來）', [('wall', -20 * 60000)], [], False)):
            old = make()
            for op, ms in before:
                getattr(self.d, op)(ms)
            self.d.reload('posts', TICKET)
            for op, ms in after:
                getattr(self.d, op)(ms)
            check(label, old, rewrite)

        old = make()                                           # 之後成功複製：儲存一起清
        self.d.clip_fail(True)                                 # 點開那一下不要先把它補寫掉
        self.open_row(p['id'])
        self.d.clip_fail(False)
        self.copy_now(p)
        self.eq('之後成功複製：儲存清掉', self.d.clip_store(), [])
        self.d.reload('posts', TICKET)
        self.eq('重載後沒有警告', self.warns(), [])

        old = make()                                           # 框重建（登出管理系統再進來）認不出是同一個框
        self.d.reload('posts', TICKET, new_frame=True)
        self.eq('框重建：警告不會回來（已知限制）', self.warns(), [])

        old = make('standalone')                               # 獨立網址用固定鍵
        self.d.reload('standalone', self.admin_token())
        self.eq('獨立網址重載：警告回來', self.warns(), [self.MAYBE_OLD])
        check('獨立網址重載', old, True)

        self.d.clip_fail(False)                                # 儲存區被擋：退回只放記憶體
        self.open_posts()
        self.d.errors()
        self.d.storage_break(True)
        old = self.stale_write(p)
        self.d.clip_fail(False)
        self.eq('儲存被擋：警告照常', [self.warns(), self.d.errors()], [[self.MAYBE_OLD], []])
        check('儲存被擋：同一頁', old, True)
        self.d.reload('posts', TICKET)
        self.eq('儲存被擋時重載：沒有警告、沒有例外', [self.warns(), self.d.errors()], [[], []])
        self.d.storage_break(False)

        old = make()                                           # 儲存內容被竄改
        key, value = self.d.clip_store()[0]
        good = json.loads(value)
        tampered = [('不是 JSON', '{壞', False), ('不是物件', '[1]', False), ('不認得的訊息代號', dict(good, msg='nope'), False),
                    ('訊息代號是原型鍵', dict(good, msg='__proto__'), False), ('訊息代號是標籤', dict(good, msg='<img src=x>'), False),
                    ('沒有訊息代號', {'state': 'pending'}, False),
                    ('起算時間型別不對', dict(good, at='abc'), True), ('沒有期限', dict((k, v) for k, v in good.items() if k != 'until'), True),
                    ('期限被拉長', dict(good, until=good['at'] + 10 ** 12), True), ('起算在未來', dict(good, at=good['at'] + 10 ** 9, until=good['until'] + 10 ** 9), True),
                    ('狀態不認得', dict(good, state='x'), True), ('狀態型別不對', dict(good, state={'toString': None}), True),
                    ('訊息與狀態對不上', dict(good, msg='done'), True),
                    ('額度超過 10 分', dict(good, left=10 ** 12), True), ('額度是負的', dict(good, left=-1), True),
                    ('額度型別不對', dict(good, left='600000'), True), ('沒有額度', dict((k, v) for k, v in good.items() if k != 'left'), True)]
        for label, bad, keep in tampered:
            self.d.clip_store_set(key, bad if isinstance(bad, str) else json.dumps(bad))
            self.d.errors()
            self.d.reload('posts', TICKET, kill=True)   # 舊頁面不寫回，竄改的內容才留得住
            self.eq('竄改｜%s：沒有例外' % label, self.d.errors(), [])
            if keep:
                check('竄改｜' + label, old, False)
            else:
                wake_w = self.warns()
                self.d.win_focus()
                self.eq('竄改｜%s：整筆丟掉' % label, [wake_w, self.d.clip_store(), self.d.clip_get()], [[], [], old])

    # ----- 補寫額度只減不增：每次重載前舊頁面有寫回時，時鐘往回調、重載不會把額度加回來 -----
    def saved_warn(self):
        saved = self.d.clip_store()
        return json.loads(saved[0][1]) if saved else {}

    def pending_page(self, p):
        """做出待補寫：回傳舊名單；剪貼簿保持寫不進去。"""
        self.d.storage_break(False)
        self.d.clip_fail(False)
        self.open_posts()
        old = self.stale_write(p)
        self.d.clip_fail(True)
        return old

    def reload_blocked(self, view='posts', kill=False):
        self.d.reload(view, TICKET, kill=kill)
        self.d.clip_fail(True)

    def no_rewrite(self, label, old):
        self.d.clip_fail(False)
        self.d.visible()
        self.d.win_focus()
        self.d.click('.copy-warn span')
        self.eq(label + '：不補寫、警告留著', [self.d.clip_get(), self.warns()], [old, [self.MAYBE_OLD]])

    def probe_budget(self):
        p = self.listed_post()
        if not p:
            return
        minute = 60000
        old = self.pending_page(p)
        self.d.advance(1500 * minute)
        self.d.wall(-1495 * minute)
        self.reload_blocked()
        self.no_rewrite('活著過了 1500 分又回調 1495 分後重載', old)

        old = self.pending_page(p)
        lefts = []
        for n in range(10):
            self.d.advance(8 * minute)
            self.d.wall(-8 * minute)
            self.reload_blocked('posts' if n % 2 else 'board')
            lefts.append(self.saved_warn().get('left'))
        self.check('每 8 分回調＋重載 ×10：額度只減不增', all(x is not None for x in lefts) and lefts == sorted(lefts, reverse=True), lefts)
        self.eq('每 8 分回調＋重載 ×10：第二輪起就過期', [self.saved_warn().get('state'), lefts[1] if len(lefts) > 1 else None], ['expired', 0])
        self.no_rewrite('每 8 分回調＋重載 ×10', old)

        old = self.pending_page(p)                              # 判成過期要寫回：之後再回調時鐘不能復活
        self.d.wall(11 * minute)
        self.reload_blocked(kill=True)
        self.eq('重載時判成過期：寫回儲存', self.saved_warn().get('state'), 'expired')
        self.d.wall(-11 * minute)
        self.reload_blocked()
        self.no_rewrite('判成過期後再回調時鐘', old)

        old = self.pending_page(p)                              # 舊頁面沒收到 pagehide：切到背景時已寫回
        self.d.advance(11 * minute)
        self.d.wall(-11 * minute)
        self.d.hidden()
        self.reload_blocked(kill=True)
        self.no_rewrite('藏到背景後頁面直接沒了', old)

        for mode, label in (('remove', '只有刪除丟例外'), ('set', '只有寫入丟例外')):
            old = self.pending_page(p)
            self.d.errors()
            self.d.storage_break(mode)
            if mode == 'remove':
                self.d.click('.copy-warn button')
                self.eq(label + '：按知道了後改寫成已結束', self.saved_warn(), {'state': 'ended'})
            else:
                self.d.advance(minute)
                self.d.hidden()
                self.eq(label + '：寫不回去就刪掉舊紀錄（不把額度帶回來）', self.d.clip_store(), [])
            self.d.reload('posts', TICKET)
            self.d.storage_break(False)
            self.eq(label + '：重載後沒有警告、沒有例外', [self.warns(), self.d.errors()], [[], []])

        rng = random.Random(self.seed + 23)                     # 隨機序列：重載、時鐘前後調、藏起來、事件交錯
        ops = ('advance', 'advance', 'back', 'back', 'forward', 'reload', 'reload', 'hidden', 'visible', 'focus', 'click')
        for round_ in range(4):
            old = self.pending_page(p)
            alive, last, trail = 0, 10 * minute, []
            long_run = round_ % 2                               # 單數回合多走時間，累計多半超過 10 分
            for _ in range(rng.randint(20, 28) if long_run else rng.randint(6, 14)):
                op = rng.choice(ops + ('advance',) * 3 * long_run)
                if op == 'advance':
                    ms = rng.randint(5000, 4 * minute)
                    alive += ms
                    self.d.advance(ms)
                elif op == 'back':
                    self.d.wall(-rng.randint(1000, 30 * minute))
                elif op == 'forward':
                    self.d.wall(rng.randint(1000, 2 * minute))
                elif op == 'reload':
                    self.reload_blocked(rng.choice(('posts', 'board', 'new')))
                elif op == 'hidden':
                    self.d.hidden()
                elif op == 'visible':
                    self.d.visible()
                elif op == 'focus':
                    self.d.win_focus()
                elif self.warns():
                    self.d.click('.copy-warn span')
                left = self.saved_warn().get('left')
                trail.append((op, left, alive // 1000))
                if left is None or left > last:
                    break
                last = left
            tag = '隨機序列 %d' % round_
            self.check(tag + '：剩餘只減不增', trail and trail[-1][1] is not None and trail[-1][1] <= last, trail)
            self.d.hidden()
            rec = self.saved_warn()
            if alive > 10 * minute:
                self.eq(tag + '：活著超過 10 分＝過期', [rec.get('state'), rec.get('left')], ['expired', 0])
            else:
                self.check(tag + '：剩餘不超過 10 分扣掉活著的時間', rec.get('left', 10 ** 12) <= 10 * minute - alive, (rec, alive, trail))
            self.d.clip_fail(False)
            self.d.clip_set('（記號）')
            self.d.visible()
            self.d.win_focus()
            self.eq(tag + '：有額度才補寫', self.d.clip_get() == EXPIRED_TEXT, rec.get('state') == 'pending')
        self.d.clip_fail(False)

    # ----- 寫入被拒當下：改走傳統複製前要重新檢查 -----
    def probe_reject_gate(self):
        p = self.listed_post()
        if not p:
            return
        minute, other = 60000, '（別處複製的東西）'
        cp = '[data-cp="%s"]' % p['id']

        def stuck():
            """舊名單已寫進去、面板已關，改寫那次卡住。"""
            self.d.storage_break(False)
            self.d.clip_fail(False)
            self.open_posts()
            self.open_row(p['id'])
            self.d.clip_hang(True)
            self.d.click(cp)
            self.close_panel()
            self.d.clip_accept()

        def reject_with_legacy():
            self.d.clip_hang(True, True)                        # 傳統複製可用
            self.d.clip_reject()
            self.d.clip_hang(False)

        stuck()
        self.d.clip_hang(False)
        self.d.click('.copy-warn button')
        self.d.clip_set(other)
        reject_with_legacy()
        self.eq('改寫卡著時按知道了，之後被拒：剪貼簿不動、沒有警告', [self.d.clip_get(), self.warns()], [other, []])

        stuck()
        self.d.clip_hang(False)
        self.open_row(p['id'])
        new = self.copy_now(p)
        self.check('（前提）新名單複製成功', new not in ('', EXPIRED_TEXT) and not self.warns(), (new[:30], self.warns()))
        reject_with_legacy()
        self.eq('改寫卡著時另一次複製成功，之後被拒：新名單留著', [self.d.clip_get(), self.warns()], [new, []])

        for minutes in (12, 30):                                # 首次改寫卡很久
            stuck()
            self.d.advance(minutes * minute)
            self.d.clip_set(other)
            reject_with_legacy()
            self.eq('首次改寫卡 %d 分才被拒：不寫、警告留著' % minutes, [self.d.clip_get(), self.warns()], [other, [self.MAYBE_OLD]])

        stuck()                                                 # 第 9 分發出的補寫卡 30 分
        self.to_pending_retry(9 * minute)
        self.d.advance(30 * minute)
        self.d.clip_set(other)
        reject_with_legacy()
        self.eq('第 9 分的補寫卡 30 分才被拒：不寫、警告留著', [self.d.clip_get(), self.warns()], [other, [self.MAYBE_OLD]])

        stuck()                                                 # 對照：額度還有，被拒後傳統複製照做
        self.d.advance(9 * minute)
        self.d.clip_set(other)
        reject_with_legacy()
        self.eq('首次改寫卡 9 分才被拒（額度還有）：傳統複製寫提示', [self.d.clip_get(), self.shown()], [EXPIRED_TEXT, 'cleared'])

        # 改寫卡著時又按了一次複製、還沒結果：改寫這時被拒，不可寫
        for second in ('成功', '沒成'):
            stuck()
            self.open_row(p['id'])
            self.d.click(cp)                                    # 第二次複製排在改寫後面
            self.d.clip_set(other)
            self.d.clip_hang(True, True)
            self.d.clip_reject(first=True)                      # 只有改寫被拒
            self.eq('另一次複製在路上時改寫被拒（之後%s）：先不寫' % second, [self.d.clip_get(), self.warns()], [other, [self.MAYBE_OLD]])
            self.d.clip_hang(False)
            if second == '成功':
                self.d.clip_accept()
                self.check('　那次成功：剪貼簿是新名單、沒有警告', self.d.clip_get() not in (other, EXPIRED_TEXT) and not self.warns(), (self.d.clip_get()[:30], self.warns()))
            else:
                self.d.clip_reject()
                self.eq('　那次沒成：補寫補上', [self.d.clip_get(), self.shown()], [EXPIRED_TEXT, 'cleared'])

        # 晚成功發現舊名單時，另一次複製已經在路上：改寫不可排在它後面蓋掉它
        q = next((x for x in self.server_on() if x['id'] != p['id']), None)
        if q:
            cq = '[data-cp="%s"]' % q['id']
            for second in ('成功', '沒成'):
                self.d.clip_fail(False)
                self.open_posts()
                self.open_row(p['id'])
                self.d.clip_hang(True)
                self.d.click(cp)
                self.open_row(q['id'])
                self.d.click(cq)
                self.d.clip_accept(first=True)                  # 第一次晚成功（人已離開那一則）
                self.eq('另一次在路上時發現舊名單（之後%s）：有警告' % second, self.warns(), [self.MAYBE_OLD])
                if second == '成功':
                    self.d.clip_accept()
                    new = self.d.clip_get()
                    self.d.clip_accept()                        # 若有排在後面的改寫，這裡會蓋掉新名單
                    self.d.clip_hang(False)
                    self.check('　那次成功：新名單留著、沒有警告', new != EXPIRED_TEXT and self.d.clip_get() == new and not self.warns(), (self.d.clip_get()[:30], self.warns()))
                else:
                    self.d.clip_hang(False)
                    self.d.clip_reject()
                    self.eq('　那次沒成：補寫舊名單', [self.d.clip_get(), self.shown()], [EXPIRED_TEXT, 'cleared'])

        # 同一則連按兩次都卡住再一起被拒：只有後按的那次走傳統複製、只報一次
        self.d.clip_fail(False)
        self.open_posts()
        self.open_row(p['id'])
        self.d.clip_hang(True)
        self.d.click(cp)
        self.d.click(cp)
        self.toasts()
        reject_with_legacy()
        self.eq('連按兩次都被拒：只報一次已複製', [t for t in self.toasts() if '複製' in t], ['已複製，可以貼到 LINE 群組'])

        # 啟用碼訊息：卡著時名單複製成功，之後那次被拒不可蓋掉名單
        self.d.open('standalone', self.admin_token())
        self.d.click('[data-at="staff"]')
        self.d.click('[data-ic]' if self.d.texts('[data-ic]') else '[data-rp]')
        self.d.clip_hang(True)
        self.d.click('#cdCopy')
        self.d.clip_hang(False)
        self.d.click('#cdBack')
        self.d.click('[data-at="posts"]')
        self.d.click('[data-rx="%s"]' % p['id'])
        new = self.copy_now(p)
        reject_with_legacy()
        self.eq('啟用碼那次卡著、名單已複製成功、之後被拒：名單留著、不跳手動畫面',
                [self.d.clip_get(), self.d.texts('#stBack'), [t for t in self.toasts() if '複製' in t]], [new, [], []])
        self.d.clip_fail(False)

    def to_pending_retry(self, after):
        """首次改寫被拒後過 after 毫秒，觸發一次補寫並讓它卡住。"""
        self.d.clip_hang(True)
        self.d.clip_reject()                                    # stuck() 留下的首次改寫
        self.d.clip_fail(False)
        self.d.advance(after)
        self.d.win_focus()

    # ----- 管理工作階段換掉之後，先前那次複製一律失效 -----
    DENIED = '登入已逾時，請重新整理這一頁'

    def probe_session_copy(self):
        p = self.listed_post()
        if not p:
            return
        cp, pin = '[data-cp="%s"]' % p['id'], '[data-pin="%s"]' % p['id']

        def embed():
            self.open_posts()
            self.open_row(p['id'])

        def alone():
            self.d.open('standalone', self.admin_token())
            self.d.click('[data-rx="%s"]' % p['id'])

        def auth():
            self.d.fail('setPinned', 'AUTH')
            self.d.click(pin)
            self.d.fail(None)

        ways = (('嵌入版・置頂回 AUTH（登入逾時）', embed, auth),
                ('獨立版・置頂回 AUTH（回到通行碼畫面）', alone, auth),
                ('獨立版・按登出', alone, lambda: self.d.click('#lock')),
                ('獨立版・按關閉', alone, lambda: self.d.click('[data-close]')),
                ('同一瀏覽器另一分頁換人登入', embed, lambda: self.d.set_token('別人的憑證')))
        for label, enter, lose in ways:
            for outcome in ('晚成功', '晚失敗（傳統複製可用）', '晚失敗（只能手動）'):
                tag = '工作階段｜%s × %s' % (label, outcome)
                self.d.clip_hang(False)
                enter()
                self.d.clip_set('（原本的東西）')
                self.d.clip_hang(True, outcome == '晚失敗（傳統複製可用）')
                self.d.click(cp)
                lose()
                self.toasts()
                if outcome == '晚成功':
                    self.d.clip_accept()
                    self.eq(tag + '：不說已複製、警告不要貼上', [[t for t in self.toasts() if '已複製' in t], '請不要貼上' in ''.join(self.warns())], [[], True])
                    self.d.clip_accept()
                    self.eq(tag + '：剪貼簿改寫成提示文字', self.d.clip_get(), EXPIRED_TEXT)
                else:
                    self.d.clip_reject()
                    self.eq(tag + '：不走傳統複製、不叫出手動畫面',
                            [self.d.clip_get(), self.obs().get('manual'), [t for t in self.toasts() if '已複製' in t]], ['（原本的東西）', None, []])
                self.d.clip_hang(False)

        self.open_posts()                               # 逾時之後，先前送出的回條才回來：管理面板不可蓋回逾時畫面
        self.d.hold('receipts', reply=True)
        self.open_row(p['id'])
        self.d.hold(None)
        self.d.fail('setPinned', 'AUTH')
        self.d.click(pin)
        self.d.fail(None)
        self.d.release()
        self.eq('工作階段｜逾時後回條才到：仍是逾時畫面、沒有名單', [self.obs().get('errbox'), self.obs().get('kind')], [self.DENIED, None])

        for label, lose in (('改寫被拒後', lambda: None),):   # 改寫（提示文字）發出後工作階段才換：那一次不走傳統複製，之後點畫面再補寫
            self.d.open('standalone', self.admin_token())
            self.d.click('[data-rx="%s"]' % p['id'])
            self.d.clip_hang(True)
            self.d.click(cp)
            self.d.click('[data-rx="%s"]' % p['id'])
            self.d.clip_accept()                        # 舊名單寫進去、改寫發出
            old = self.d.clip_get()
            self.d.clip_hang(True, True)
            self.d.click('[data-close]')                 # 這一下同時會叫出一次新的補寫（排在後面、還沒結果）
            self.d.clip_reject(first=True)               # 只拒絕關面板之前發出的那一次
            self.eq('工作階段｜改寫發出後面板關掉才被拒：那次不走傳統複製、警告留著', [self.d.clip_get(), self.warns()], [old, [self.MAYBE_OLD]])
            self.d.clip_hang(False)
            self.d.clip_reject()
            self.d.win_focus()
            self.eq('工作階段｜之後回到頁面：照樣補寫', self.d.clip_get(), EXPIRED_TEXT)

        self.probe_session_code()

    CODE_GONE = '啟用碼訊息已清掉，請到同仁名單重新產生'
    CODE_MAYBE = '剪貼簿裡可能是啟用碼訊息，請不要貼到別處。要給同仁請到同仁名單重新產生一組。'
    CODE_LATE = '剛才那次複製太晚完成：剪貼簿已換成提示文字。要給同仁請到同仁名單重新產生啟用碼。'
    CODE_DONE = '已清掉剪貼簿裡的啟用碼訊息'

    def probe_session_code(self):
        """啟用碼訊息的複製走名單那條路：失效後晚成功＝改寫＋警告，晚失敗＝不走傳統複製。"""
        p = self.listed_post()

        def code_screen():
            self.d.clip_hang(False)
            if self.warns():
                self.d.click('.copy-warn button')
            self.d.open('standalone', self.admin_token())
            self.d.click('[data-at="staff"]')
            self.d.click('[data-ic]' if self.d.texts('[data-ic]') else '[data-rp]')
            self.d.clip_set('（原本的東西）')

        def back_then(lose):
            def run():
                self.d.click('#cdBack')
                lose()
            return run

        def auth_from_panel():
            self.d.click('[data-at="posts"]')
            self.d.fail('setPinned', 'AUTH')
            self.d.click('[data-pin="%s"]' % p['id'])
            self.d.fail(None)

        def auth_on_reload():
            self.d.fail('adminData', 'AUTH')
            self.d.click('#cdBack')
            self.d.fail(None)

        ways = (('置頂回 AUTH', back_then(auth_from_panel)), ('重抓清單回 AUTH', auth_on_reload),
                ('按登出', back_then(lambda: self.d.click('#lock'))), ('按關閉', back_then(lambda: self.d.click('[data-close]'))),
                ('另一分頁換人登入', lambda: self.d.set_token('別人的憑證')))
        for label, lose in ways:
            for outcome in ('晚成功', '晚失敗（傳統複製可用）', '晚失敗（只能手動）'):
                tag = '工作階段｜啟用碼 × %s × %s' % (label, outcome)
                code_screen()
                self.d.clip_hang(True, outcome == '晚失敗（傳統複製可用）')
                self.d.click('#cdCopy')
                lose()
                self.toasts()
                if outcome == '晚成功':
                    self.d.clip_accept()
                    self.eq(tag + '：不說已複製、警告不要貼', [[t for t in self.toasts() if '已複製' in t], self.warns()], [[], [self.CODE_MAYBE]])
                    self.d.clip_accept()
                    self.eq(tag + '：剪貼簿改寫成提示文字', [self.d.clip_get(), self.warns()], [self.CODE_GONE, [self.CODE_LATE]])
                else:
                    self.d.clip_reject()
                    self.eq(tag + '：不走傳統複製、不叫出手動畫面',
                            [self.d.clip_get(), self.obs().get('manual'), [t for t in self.toasts() if '已複製' in t]], ['（原本的東西）', None, []])
                self.d.clip_hang(False)

        tag = '工作階段｜啟用碼改寫沒成、整頁重載'            # 警告留著（只存訊息代號），之後補寫的是啟用碼的提示文字
        code_screen()
        self.d.clip_hang(True)
        self.d.click('#cdCopy')
        self.d.set_token('別人的憑證')
        self.d.clip_accept()
        msg = self.d.clip_get()
        self.d.clip_reject()
        self.d.clip_hang(False)
        self.check(tag + '：儲存裡沒有啟用碼訊息', '啟用碼：' in msg and '啟用碼：' not in json.dumps(self.d.clip_store(), ensure_ascii=False), self.d.clip_store())
        self.d.reload('standalone', self.admin_token())          # 同一種網址重載（嵌入版與獨立版的紀錄各自分開）
        self.eq(tag + '：警告還在', self.warns(), [self.CODE_MAYBE])
        self.d.win_focus()
        self.eq(tag + '：回到頁面補寫', [self.d.clip_get(), self.warns()], [self.CODE_GONE, [self.CODE_DONE]])
        self.d.click('.copy-warn button')

        tag = '工作階段｜啟用碼手動畫面'
        for label, lose, want in (('沒換人', lambda: None, None), ('另一分頁換人後', lambda: self.d.set_token('別人的憑證'), self.CODE_GONE)):
            code_screen()
            self.d.clip_hang(True)
            self.d.clip_fail(True)
            self.d.click('#cdCopy')
            self.d.clip_reject()
            self.d.clip_hang(False)
            lose()
            self.d.copy_event()
            got = self.d.clip_get()
            self.check(tag + '：%s按複製' % label, got == want if want else '啟用碼：' in got, got[:40])
            self.d.clip_fail(False)

    # ----- 寫入的成功回應認身分：認不出就當結果不明、任何公告都不動 -----
    def two_posts(self):
        """甲：沒有附件；乙：有一個附件。"""
        pa = self.lost_target()
        pb = next(x for x in self.server_on() if x['id'] != pa['id'])
        if not pb['files']:
            self.api('/', {'action': 'savePost', 'atoken': self.admin_token(), 'post': dict(pb, files=[{'id': 'demo-b', 'name': 'b.pdf'}])})
        return pa, self.post_by_id(pb['id'])

    def check_untouched(self, tag, pb):
        """清單重抓不到的情況下再編輯乙、直接儲存：乙的標題與附件原封不動。"""
        files = [f['name'] for f in pb['files']]
        self.edit_row(pb)
        o = self.obs().get('form') or {}
        self.eq(tag + '：乙的編輯表單是乙自己的內容', [o.get('title'), o.get('files')], [pb['title'], files])
        if o:
            self.d.click('#fSave')
        self.toasts()
        self.eq(tag + '：乙存回去附件還在', [self.post_by_id(pb['id'])['title'], self.server_files(pb['id'])], [pb['title'], files])

    def probe_reply_identity(self):
        pa, pb = self.two_posts()
        title = '甲改標題 %d' % self.seed
        sent = dict(pa, title=title)
        for label, post in (('回應編號是乙', dict(sent, id=pb['id'])), ('回應編號空字串', dict(sent, id=''))):
            tag = '認身分｜編輯・%s' % label
            self.open_posts()
            self.edit_row(pa)
            self.d.fill('#fTitle', title)
            self.toasts()
            self.d.poison('savePost', {'post': post})
            self.d.fail('adminData')
            self.d.click('#fSave')
            self.eq(tag + '：當結果不明、不說已儲存', [self.obs().get('err'), [t for t in self.toasts() if '已儲存' in t], self.stored() is not None], [LOST_FORM, [], True])
            if self.obs().get('kind') == 'form':
                self.d.click('#fCancel')
            self.check_untouched(tag, pb)
            self.d.fail(None)

        # 認得身分之後，清單用的是後端回應的內容（後端會整理欄位），不是送出去的那份；清單重抓失敗時編輯底稿也是它
        tidied = {'title': title + '（後端整理）', 'files': [{'id': 'srv-1', 'name': '後端改名.pdf', 'type': 'pdf', 'size': 10}]}
        want = [tidied['title'], ['後端改名.pdf']]
        tag = '認身分｜儲存・後端整理過內容'
        self.open_posts()
        self.edit_row(pa)
        self.d.fill('#fTitle', title)
        self.d.poison('savePost', {'post': dict(self.post_by_id(pa['id']), **tidied)})
        self.d.fail('adminData')
        self.d.click('#fSave')
        self.toasts()
        self.edit_row(pa)
        o = self.obs().get('form') or {}
        self.eq(tag + '：重抓失敗時編輯底稿是後端回應', [o.get('title'), o.get('files')], want)
        self.d.fail(None)

        tag = '認身分｜確認上一次儲存（重送）・後端整理過內容'
        pa, pb = self.two_posts()
        self.lost_save(pa)
        self.d.click('#fCancel')
        self.toasts()
        self.d.poison('savePost', {'post': dict(self.post_by_id(pa['id']), **tidied)})
        self.d.fail('adminData')
        self.edit_row(pa)
        self.toasts()
        self.answer()
        self.eq(tag + '：重抓失敗時不開編輯表單', [self.obs().get('kind'), '先不開放編輯' in ''.join(self.toasts())], ['posts', True])
        self.close_panel()
        row = ''.join(self.d.texts('[data-sel="%s"]' % pa['id']))
        self.check(tag + '：清單那一列是後端回應的標題', tidied['title'] in row, row)
        self.d.fail(None)

        tag = '認身分｜確認上一次儲存（重送）回應編號是乙'
        pa, pb = self.two_posts()
        self.lost_save(pa)
        self.d.click('#fCancel')
        self.toasts()
        self.d.poison('savePost', {'post': dict(self.post_by_id(pa['id']), id=pb['id'])})
        self.d.fail('adminData')
        self.edit_row(pa)
        self.answer()
        self.eq(tag + '：沒確定、紀錄留著、不開表單', [self.toasts()[-1:], self.obs()['kind'], self.stored() is not None], [[WAIT_EDIT], 'posts', True])
        self.close_panel()
        self.check_untouched(tag, pb)
        self.d.fail(None)

        for action, sel, word in (('setPinned', '[data-pin="%s"]', '置頂'), ('setPublished', '[data-off="%s"]', '下架')):
            pa, pb = self.two_posts()
            for label, data in (('回應是乙', {'post': pb}), ('回應缺內容', {}), ('回應編號空', {'post': dict(pa, id='')})):
                tag = '認身分｜%s・%s' % (word, label)
                self.open_posts()
                self.open_row(pa['id'])
                self.toasts()
                self.d.poison(action, data)
                self.d.click(sel % pa['id'])
                self.eq(tag + '：當結果不明', self.toasts(), [LOST_ACT])

        pa, pb = self.two_posts()
        tag = '認身分｜新增・回應編號是清單上別則'
        title = '新增認身分 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', title)
        self.d.click('#uAll')
        self.toasts()
        self.d.poison('savePost', {'post': dict(pb, title=title, files=[])})
        self.d.click('#fSave')
        self.eq(tag + '：當結果不明、不說已上架', [self.obs().get('err'), [t for t in self.toasts() if '上架' in t], self.stored() is not None], [LOST_FORM, [], True])
        self.d.click('#fSave')
        self.eq(tag + '：原表單再按一次照常上架', [self.toasts()[-1:], len([x for x in self.server_posts() if x['title'] == title])], [['已上架'], 1])

        for label, wait in (('馬上再按', 0), ('超過 6 分鐘、改過內容再按', 6 * 60000 + 1000)):
            tag = '認身分｜新增・回應弄丟、清單已重抓到那一則，%s' % label     # 重送拿回清單上已有的編號是合法的
            title = '新增重送 %d %d' % (self.seed, wait)
            self.d.open('new', TICKET)
            self.d.fill('#fTitle', title)
            self.d.click('#uAll')
            self.toasts()
            self.d.hold('savePost', lost=True)
            self.d.click('#fSave')
            self.d.release()
            self.toasts()
            if wait:
                self.d.advance(wait)
                self.d.fill('#fTitle', title + ' 改')
                title += ' 改'
            self.d.click('#fSave')
            self.eq(tag + '：認得、只有一則', [self.toasts()[-1:], len([x for x in self.server_posts() if x['title'] == title])], [['已上架'], 1])

        pa, pb = self.two_posts()
        self.files_tmp()
        name = os.path.basename(self.pdfs[0])
        self.open_posts()
        self.edit_row(pa)
        for label, data in (('附件編號是乙的', {'id': pb['files'][0]['id'], 'name': name}), ('檔名不是剛送的', {'id': 'F-other', 'name': '別的.pdf'})):
            self.d.poison('uploadFile', data)
            self.d.upload(self.pdfs[:1])
            self.eq('認身分｜上傳・%s：不收' % label, [self.obs()['form']['files'], self.obs()['err']], [[], name + '：上傳結果不完整，請再傳一次'])

    def probe_proto_ext(self):
        """副檔名是物件原型鍵：照「只接受 Word／PDF／Excel」擋下，不送上傳。"""
        self.files_tmp()
        names = ['怪檔.constructor', '怪檔.__proto__', '怪檔.CONSTRUCTOR', '怪檔.toString']
        paths = []
        for n in names:
            paths.append(os.path.join(self.tmp, n))
            with open(paths[-1], 'wb') as f:
                f.write(b'%PDF-1.4\n')
        pa = self.lost_target()
        self.open_posts()
        self.edit_row(pa)
        self.toasts()
        n0 = self.sent('uploadFile')
        self.d.errors()
        self.d.upload(paths)
        said = ''.join(self.toasts()) + (self.obs().get('err') or '')
        self.eq('原型鍵副檔名：不上傳、不進表單', [self.sent('uploadFile') - n0, self.obs()['form']['files'], self.d.errors()], [0, [], []])
        self.check('原型鍵副檔名：講明只接受哪幾種', all(n + '：只接受 Word／PDF／Excel' in said for n in names), said)
        self.d.click('#fCancel')

    # ----- 編號、單位、代碼剛好是物件原型的鍵 -----
    PROTO = ('__proto__', 'constructor', 'toString')

    def probe_proto_keys(self):
        data = X.make(self.seed, self.today, 'full')
        ids = [p['id'] for p in X.World(data, self.today).listing('on')][:3]
        rename = dict(zip(ids, self.PROTO))
        for p in data['posts']:
            p['id'] = rename.get(p['id'], p['id'])
        for r in data['reads'] + data['sigReads']:
            r['postId'] = rename.get(r['postId'], r['postId'])
        self.load(data)
        self.open_posts()
        self.d.errors()
        for pid in rename.values():
            p = self.post_by_id(pid)
            self.d.clip_set('')
            self.open_row(pid)
            self.eq('編號 %s：點開面板正常' % pid, len((self.obs().get('panel') or {}).get('secs', [])), 3)
            self.d.click('[data-cp="%s"]' % pid)
            self.eq('編號 %s：複製得到名單' % pid, self.d.clip_get()[:1], '「')
            self.toasts()
            self.edit_row(p)
            self.d.fill('#fTitle', '原型鍵改標題 ' + pid)
            self.d.click('#fSave')
            self.eq('編號 %s：編輯儲存正常' % pid, [self.toasts()[-1:], self.post_by_id(pid)['title']], [['已儲存'], '原型鍵改標題 ' + pid])
            self.eq('編號 %s：前端沒有例外' % pid, self.d.errors(), [])
        for pid in rename.values():                             # 結果不明的對照表也用這些編號當鍵
            self.open_posts()
            self.edit_row(self.post_by_id(pid))
            self.d.fill('#fTitle', '原型鍵弄丟 ' + pid)
            self.d.hold('savePost', lost=True)
            self.d.click('#fSave')
            self.d.release()
            self.eq('編號 %s：回應弄丟講明' % pid, self.obs().get('err'), LOST_FORM)
            self.d.click('#fCancel')
            self.d.errors()
            self.edit_row(self.post_by_id(pid))
            if self.d.texts('.ask-box'):
                self.answer()
            self.eq('編號 %s：確認上一次後開得了編輯' % pid, [self.d.value('#fTitle'), self.d.errors()], ['原型鍵弄丟 ' + pid, []])
            self.d.click('#fCancel')

        rows = self.api('/', {'action': 'receipts', 'atoken': self.admin_token(), 'postId': '__proto__'})['data']
        for i, (unit, sid) in enumerate(zip(self.PROTO, self.PROTO)):
            if i < len(rows['rows']):
                rows['rows'][i].update(unit=unit, staffId=sid, read=False, active=True, inTarget=True, at=None, sig=None)
        self.open_posts()
        self.d.errors()
        self.d.poison('receipts', rows)
        self.open_row('__proto__')
        self.eq('回條的單位／同仁編號是原型鍵：名單照常', [len((self.obs().get('panel') or {}).get('secs', [])), self.d.errors()], [3, []])
        self.check('回條的單位是原型鍵：畫面不出現程式內容', 'native code' not in json.dumps(self.obs(), ensure_ascii=False), self.obs().get('panel'))

        self.open_posts()                                       # 失敗代碼剛好是原型鍵：不能當成「後端明確回絕」
        self.edit_row(self.post_by_id('constructor'))
        self.d.poison('savePost', None, json.dumps({'ok': False, 'code': 'toString', 'message': '壞代碼'}))
        self.d.click('#fSave')
        self.eq('失敗代碼是原型鍵：當結果不明', self.obs().get('err'), LOST_FORM)
        self.d.errors()
        self.load(X.make(self.seed, self.today, 'full'))

    def probe_render_state(self):
        """同一份資料只有點開某一則才畫不出來：收起面板就好，不能整頁卡在錯誤頁。"""
        pa = self.lost_target()
        login = self.api('/', {'action': 'dzyAdminLogin', 'ticket': TICKET})['data']
        for p in login['data']['posts']:
            if p['id'] == pa['id']:
                p['expiresOn'] = 'BOOM'
        self.d.open_poisoned('posts', TICKET, 'dzyAdminLogin', login)
        self.d.sabotage('BOOM', 'embedPanelHTML')              # 只有明細面板畫這個日期會丟
        self.cur = 'on'
        self.d.errors()
        self.open_row(pa['id'])
        o = self.obs()
        self.check('面板畫不出來：有記下例外', bool(self.d.errors()), '沒有')
        self.eq('面板畫不出來：收起面板、清單照常', [o['kind'], o.get('errbox') or '', bool(o.get('rows')), bool(o.get('panel'))], ['posts', '', True, False])
        self.d.click('[data-af="off"]')
        self.d.click('[data-af="on"]')
        self.eq('面板畫不出來之後：切分類照常', self.d.errors(), [])

    # ----- 剪貼簿晚成功、手動複製停太久 -----
    def warns(self):
        return self.d.texts('.copy-warn span')

    def notes(self):
        return self.d.texts('.copy-note span')

    def probe_copy_left(self):
        """剪貼簿晚成功時名單已不能用（太舊、人走了、關面板、清單換了）：改寫成提示文字、警告不自己消失。"""
        def leave_other(p):
            other = next(x for x in self.server_on() if x['id'] != p['id'])
            self.open_row(other['id'])

        def old_and_left(p):
            self.d.advance(2000)
            leave_other(p)
        ways = [('換看別則又超過 5 分鐘', 299000, old_and_left), ('換看別則（還沒超過 5 分鐘）', 0, leave_other),
                ('關掉面板', 0, lambda p: self.close_panel()), ('去編輯', 0, lambda p: self.d.click('[data-ed="%s"]' % p['id'])),
                ('清單重抓、名單換一份', 0, self.toggle_pin)]
        for label, wait, leave in ways:
            p = self.listed_post()
            if not p or (label.startswith('換看') and len(self.server_on()) < 2):
                continue
            cp = '[data-cp="%s"]' % p['id']
            self.open_posts()
            self.open_row(p['id'])
            self.d.advance(wait)
            self.d.clip_hang(True)
            self.d.click(cp)
            leave(p)
            self.sign_if_any(p)
            self.d.clip_accept()                      # 原本那次寫進去了；改寫的那次也卡住
            self.eq(label + '：晚成功先警告不要貼上', ['請不要貼上' in ''.join(self.warns()), self.toasts()[-1:] != ['已複製，可以貼到 LINE 群組']], [True, True])
            self.d.clip_accept()
            self.eq(label + '：剪貼簿改成提示文字', [self.d.clip_get(), '已換成提示文字' in ''.join(self.warns())], [EXPIRED_TEXT, True])
            self.d.advance(60000)
            self.eq(label + '：警告不會自己消失', len(self.warns()), 1)
            self.d.click('.copy-warn button')
            self.eq(label + '：按知道了才收', self.warns(), [])
            self.d.clip_hang(False)

        p = self.listed_post()                        # 改寫也失敗
        if not p:
            return
        cp = '[data-cp="%s"]' % p['id']
        self.open_posts()
        self.open_row(p['id'])
        self.d.clip_hang(True)
        self.d.click(cp)
        self.close_panel()
        self.d.clip_accept()
        self.d.clip_reject()
        self.eq('改寫也失敗：警告講明剪貼簿裡可能是舊名單', self.warns(), ['剪貼簿裡可能是舊名單，請不要貼上。請回到公告再按一次複製。'])
        self.d.clip_hang(False)

    def probe_copy_slow(self):
        """超過 10 秒還沒結果先講；之後成功仍照同一套檢查。"""
        p = self.listed_post()
        if not p:
            return
        cp = '[data-cp="%s"]' % p['id']
        self.open_posts()
        self.open_row(p['id'])
        want = self.copy_now(p)
        self.d.clip_set('')
        self.d.clip_hang(True)
        self.d.click(cp)
        self.d.advance(9000)
        self.eq('9 秒：還不提示', self.notes(), [])
        self.d.advance(2000)
        self.eq('超過 10 秒：講明還沒完成（另一格，不佔警告）', [self.notes(), self.warns()], [[SLOW_NOTE], []])
        self.d.clip_accept()
        self.eq('之後成功且名單仍可用：已複製、提示收掉', [self.toasts()[-1:], self.notes() + self.warns(), self.d.clip_get()], [['已複製，可以貼到 LINE 群組'], [], want])
        self.d.click(cp)
        self.d.advance(11000)
        self.d.advance(301000)
        self.d.clip_accept()
        self.d.clip_accept()
        self.eq('提示過之後拖過 5 分鐘才成功：改寫成提示文字', self.d.clip_get(), EXPIRED_TEXT)
        self.d.clip_hang(False)
        self.eq('剪貼簿晚成功重讀後：再按就複製得到', self.copy_now(p)[:1], '「')

    def probe_manual_expire(self):
        """手動複製畫面停超過 5 分鐘：文字收掉；複製當下也再查一次。"""
        p = self.listed_post()
        if not p:
            return
        cp = '[data-cp="%s"]' % p['id']
        for label, op, ms in (('停了超過 5 分鐘', 'advance', 302000), ('睡眠醒來（計時器還沒跑）', 'wall', 360000)):
            self.open_posts()
            self.open_row(p['id'])
            self.d.clip_fail(True)
            self.d.click(cp)
            self.d.copy_event()
            self.eq(label + '・剛開時複製：就是名單', [self.d.clip_get(), self.d.clip_get()[:1]], [self.obs().get('manual'), '「'])
            getattr(self.d, op)(ms)
            if op == 'advance':
                self.eq(label + '：畫面文字收掉', self.obs().get('manual'), EXPIRED_TEXT)
            self.d.clip_set('（原本的東西）')
            self.d.copy_event()
            self.eq(label + '：複製到的是提示文字', [self.d.clip_get(), self.obs().get('manual')], [EXPIRED_TEXT, EXPIRED_TEXT])
            self.d.clip_fail(False)

    # ----- 壞資料（整類）：欄位型別不對整份不收；漏網的由重畫保護退回 -----
    BAD_TYPED = [{}, {'toString': None}, {'valueOf': None, 'toString': None}, [None]]      # 任何欄位放這幾種都必須整份不收
    BAD_OTHER = [None, [], 123, 1.5, True, 'x' * 100000, '__DEL__', {'toString': 1}]
    FUZZ = int(os.environ.get('E2E_FUZZ') or 1)     # 隨機壞資料的組數倍率

    def mutate(self, doc, path, value):
        doc = json.loads(json.dumps(doc))
        x = doc
        for k in path[:-1]:
            x = x[k]
        if value == '__DEL__':
            if isinstance(x, dict):
                x.pop(path[-1], None)
            else:
                del x[path[-1]]
        else:
            x[path[-1]] = value
        return doc

    def paths(self, data):
        out = [('today',), ('posts',), ('staff',), ('quota',), ('staffSource',)]
        if data.get('quota'):
            out += [('quota', 'usage'), ('quota', 'limit')]
        for i, p in enumerate(data['posts']):
            out += [('posts', i)] + [('posts', i, f) for f in ('id', 'title', 'body', 'units', 'publishOn', 'expiresOn', 'pinned', 'published', 'offOn', 'files', 'status', 'readCount', 'targetCount')]
            out += [('posts', i, 'units', 0), ('posts', i, 'status', 'state')] if p['units'] else [('posts', i, 'status', 'state')]
            if p['status']['state'] == 'off':
                out += [('posts', i, 'status', 'offDate'), ('posts', i, 'status', 'month')]
            if p['files']:
                out += [('posts', i, 'files', 0)] + [('posts', i, 'files', 0, f) for f in ('id', 'name', 'type', 'size')]
        for j in range(min(3, len(data['staff']))):
            out += [('staff', j)] + [('staff', j, f) for f in ('id', 'name', 'unit', 'store')]
        return out

    def quiet(self, label, detail=''):
        return self.eq('%s：前端沒有例外 %s' % (label, detail), self.d.errors(), [])

    def probe_fuzz_list(self):
        rng = random.Random(self.seed + 7)
        login = self.api('/', {'action': 'dzyAdminLogin', 'ticket': TICKET})['data']
        data = login['data']
        pa = self.lost_target()
        ed = '[data-ed="%s"]' % pa['id']
        data = self.api('/', {'action': 'dzyAdminLogin', 'ticket': TICKET})['data']['data']
        self.open_posts()
        for n in range(16 * self.FUZZ):
            typed = n % 2 == 0
            path, value = rng.choice(self.paths(data)), rng.choice(self.BAD_TYPED if typed else self.BAD_OTHER)
            if n == 0:       # 外部審查的原樣重現
                path, value = ('posts', 0, 'title'), {'toString': None}
            tag = '清單 %s=%s' % ('.'.join(map(str, path)), json.dumps(value)[:30])
            self.open_posts()
            self.edit_row(pa)
            before_title = self.d.value('#fTitle')
            self.toasts()
            self.d.errors()
            self.d.poison('adminData', self.mutate(data, path, value))
            self.d.click('#fSave')
            self.quiet(tag)
            if typed:
                self.eq(tag + '：整份不收、上一份清單還在', [self.toasts()[-1:], self.obs()['kind'], any(before_title in r['title'] for r in self.obs()['rows'])],
                        [['已儲存，但清單沒有更新成功，請重新整理'], 'posts', True])
                self.edit_row(pa)
                self.d.click('#fCancel')
                self.eq(tag + '：之後編輯、取消照常', self.obs()['kind'], 'posts')
                self.edit_row(pa)
                self.d.click('#fSave')
                self.eq(tag + '：之後儲存照常', self.toasts()[-1:], ['已儲存'])
            self.quiet(tag, '（操作後）')

    def probe_fuzz_rows(self):
        rng = random.Random(self.seed + 11)
        p = self.listed_post()
        if not p:
            return
        rows = self.api('/', {'action': 'receipts', 'atoken': self.admin_token(), 'postId': p['id']})['data']
        if not rows['rows']:
            return
        for n in range(10 * self.FUZZ):
            typed = n % 2 == 0
            i = rng.randrange(len(rows['rows']))
            path = rng.choice([('rows',), ('rows', i)] + [('rows', i, f) for f in ('staffId', 'name', 'unit', 'at', 'sig', 'read', 'active', 'inTarget')])
            value = rng.choice(self.BAD_TYPED if typed else self.BAD_OTHER)
            tag = '回條 %s=%s' % ('.'.join(map(str, path)), json.dumps(value)[:30])
            self.open_posts()
            self.d.errors()
            self.d.poison('receipts', self.mutate(rows, path, value))
            self.open_row(p['id'])
            self.quiet(tag)
            if typed:
                self.eq(tag + '：不收、面板講失敗', [h for s in self.obs()['panel']['secs'] for h in s['hints']], ['回條讀取失敗：回條資料不完整'])
                self.d.click('[data-rr="%s"]' % p['id'])
                self.eq(tag + '：再試一次就好', len(self.obs()['panel']['secs']), 3)
            self.close_panel()
            self.quiet(tag, '（操作後）')

    def probe_fuzz_writes(self):
        """儲存回應、上傳回應、失敗回應的代碼與訊息。"""
        rng = random.Random(self.seed + 13)
        self.files_tmp()
        pa = self.lost_target()
        good = {'post': self.post_by_id(pa['id'])}
        fields = ('id', 'title', 'body', 'units', 'publishOn', 'expiresOn', 'pinned', 'published', 'offOn', 'files', 'status')
        for n in range(8 * self.FUZZ):
            typed = n % 2 == 0
            path = rng.choice([('post',)] + [('post', f) for f in fields] + [('post', 'status', 'state')])
            value = rng.choice(self.BAD_TYPED if typed else self.BAD_OTHER)
            tag = '儲存回應 %s=%s' % ('.'.join(path), json.dumps(value)[:30])
            self.open_posts()
            self.edit_row(pa)
            self.d.errors()
            self.d.poison('savePost', self.mutate(good, path, value))
            self.d.click('#fSave')
            self.quiet(tag)
            if typed:
                self.eq(tag + '：當結果不明、鈕可按', [self.d.disabled('#fSave'), self.obs()['err']], [False, LOST_FORM])
                self.d.click('#fCancel')
                self.eq(tag + '：取消照常', self.obs()['kind'], 'posts')
            self.quiet(tag, '（操作後）')
        up = {'id': 'F-9', 'name': 'a.pdf', 'type': 'pdf', 'size': 10}
        for n in range(6 * self.FUZZ):
            typed = n % 2 == 0
            path = (rng.choice(('id', 'name', 'type', 'size')),)
            value = rng.choice(self.BAD_TYPED if typed else self.BAD_OTHER)
            tag = '上傳回應 %s=%s' % (path[0], json.dumps(value)[:30])
            self.open_posts()
            self.edit_row(pa)
            self.d.errors()
            self.d.poison('uploadFile', self.mutate(up, path, value))
            self.d.upload(self.pdfs[:1])
            self.quiet(tag)
            if typed:
                self.eq(tag + '：不收', self.obs()['form']['files'], [])
            self.d.click('#fCancel')
            self.eq(tag + '：取消照常', self.obs()['kind'], 'posts')
            self.quiet(tag, '（操作後）')
        for action in ('savePost', 'receipts'):
            value = rng.choice(self.BAD_TYPED)
            raw = json.dumps({'ok': False, 'code': value, 'message': value})
            tag = '失敗回應 %s code／message=%s' % (action, json.dumps(value))
            self.open_posts()
            if action == 'savePost':
                self.edit_row(pa)
                self.d.errors()
                self.d.poison(action, None, raw)
                self.d.click('#fSave')
                self.eq(tag + '：鈕可按', self.d.disabled('#fSave'), False)
                self.d.click('#fCancel')
            else:
                p = self.server_on()[0]
                self.d.errors()
                self.d.poison(action, None, raw)
                self.open_row(p['id'])
                self.d.click('[data-rr="%s"]' % p['id'])
                self.close_panel()
            self.quiet(tag)
            self.eq(tag + '：回到清單', self.obs()['kind'], 'posts')

    def probe_fuzz_login_storage(self):
        rng = random.Random(self.seed + 17)
        login = self.api('/', {'action': 'dzyAdminLogin', 'ticket': TICKET})['data']
        for n in range(6 * self.FUZZ):
            typed = n % 2 == 0
            path = rng.choice([('atoken',), ('data',)] + [('data',) + x for x in self.paths(login['data'])])
            value = rng.choice(self.BAD_TYPED if typed else self.BAD_OTHER)
            tag = '登入回應 %s=%s' % ('.'.join(map(str, path)), json.dumps(value)[:30])
            self.d.open_poisoned('posts', TICKET, 'dzyAdminLogin', self.mutate(login, path, value))
            self.quiet(tag)
            if typed:
                self.eq(tag + '：不收、畫面有說明', bool(self.obs().get('errbox')), True)
        pa = self.lost_target()
        rec = [{'reqId': 'fz', 'sent': 1e15, 'by': 'x', 'no': False, 'post': {'id': pa['id'], 'title': 't', 'body': '', 'units': ['mzt'], 'files': [], 'publishOn': self.W.today, 'expiresOn': '', 'pinned': False}}]
        for n in range(6 * self.FUZZ):
            path = rng.choice([(0,), (0, 'reqId'), (0, 'sent'), (0, 'by'), (0, 'no'), (0, 'post')] + [(0, 'post', f) for f in ('id', 'title', 'body', 'units', 'files', 'publishOn', 'expiresOn', 'pinned')])
            value = rng.choice(self.BAD_TYPED + self.BAD_OTHER)
            tag = '分頁儲存區 %s=%s' % ('.'.join(map(str, path)), json.dumps(value)[:30])
            self.open_posts()
            self.d.storage_set(json.dumps(self.mutate(rec, path, value)))
            self.reload_row(pa)
            self.d.click('[data-ed="%s"]' % pa['id'])
            if self.d.texts('.ask-box'):
                self.answer(False)
            self.quiet(tag)
            self.check(tag + '：畫面照常', self.obs()['kind'] in ('form', 'posts'), self.obs()['kind'])

    def probe_render_guard(self):
        """驗型別沒擋到、重畫才丟例外的資料：退回上一份畫得出來的，不留在狀態裡。"""
        pa = self.lost_target()
        data = self.api('/', {'action': 'dzyAdminLogin', 'ticket': TICKET})['data']['data']
        bad = json.loads(json.dumps(data))
        for p in bad['posts']:
            if p['id'] == pa['id']:
                p['publishOn'], p['title'] = 'BOOM', '壞掉的一份'
        self.open_posts()
        self.d.sabotage('BOOM')
        self.edit_row(pa)
        self.toasts()
        self.d.poison('adminData', bad)
        self.d.click('#fSave')
        self.check('重畫保護：有記下例外', bool(self.d.errors()), '沒有')
        self.eq('重畫保護：講明更新失敗、上一份清單還在', ['清單更新失敗' in self.toasts(), self.obs()['kind'], any('壞掉的一份' in r['title'] for r in self.obs()['rows'])], [True, 'posts', False])
        n0 = self.sent('adminData')
        self.edit_row(pa)
        self.eq('重畫保護：之後按編輯先重讀', [self.sent('adminData') - n0, self.obs()['kind']], [1, 'form'])
        self.d.click('#fCancel')
        self.eq('重畫保護：取消照常', self.obs()['kind'], 'posts')

        self.open_posts()                             # 打字中收到壞的一份（不重畫），按取消才畫到
        self.d.sabotage('BOOM')
        self.edit_row(pa)
        self.d.hold('savePost', lost=True)
        self.d.click('#fSave')
        self.d.poison('adminData', bad)
        self.d.release()
        self.d.click('#fCancel')
        self.eq('重畫保護：打字中收到壞資料、按取消仍回得去', [self.obs()['kind'], any('壞掉的一份' in r['title'] for r in self.obs()['rows'])], ['posts', False])

        self.open_posts()                             # 連上一份都畫不出來：給重試鈕，不留死畫面
        self.d.sabotage(next(p['publishOn'] for p in data['posts'] if p['id'] == pa['id']))
        self.d.click('[data-af="on"]')
        self.eq('重畫保護：上一份也畫不出來時有說明與重試', [self.obs().get('errbox'), len(self.d.texts('#adRetry'))], ['清單更新失敗', 1])
        self.d.errors()

    def probe_copy_late_ok(self):
        """剪貼簿拖過 5 分鐘才成功：不能說已複製。"""
        p, who = self.unsigned_post()
        cp = '[data-cp="%s"]' % p['id']
        self.open_posts()
        self.open_row(p['id'])
        self.d.clip_hang(True)
        self.d.click(cp)
        self.d.advance(60000)
        self.d.clip_accept()
        self.eq('剪貼簿 1 分鐘後成功：照常提示已複製', self.toasts()[-1:], ['已複製，可以貼到 LINE 群組'])
        self.toasts()
        self.d.click(cp)
        self.sign(p, who)
        self.d.advance(301000)
        self.d.clip_accept()
        self.eq('剪貼簿拖過 5 分鐘才成功：不說已複製、警告不要貼上', [self.toasts(), '請不要貼上' in ''.join(self.warns())], [[], True])
        self.d.clip_accept()
        self.eq('剪貼簿拖過 5 分鐘才成功：改寫成提示文字', self.d.clip_get(), EXPIRED_TEXT)
        self.d.clip_hang(False)
        self.check_latest('剪貼簿晚成功重讀後', p)

    def probe_copy_async(self):
        """剪貼簿卡很久才失敗：走退路前再查一次時效與回條是不是同一份。"""
        old_note, fail_note = ['名單超過 5 分鐘，已重新讀取，請再按一次複製'], ['剛才沒有複製成功，請再按一次複製']
        for legacy in (False, True):
            p, who = self.unsigned_post()
            cp = '[data-cp="%s"]' % p['id']
            label = '剪貼簿拖過 5 分鐘才失敗（%s）' % ('舊式複製可用' if legacy else '只能手動')
            self.open_posts()
            self.open_row(p['id'])
            self.d.clip_set('（原本的東西）')
            self.d.clip_hang(True, legacy)
            self.d.advance(290000)
            self.d.click(cp)
            self.sign(p, who)
            self.d.advance(20000)
            self.d.clip_reject()
            self.eq(label + '：不複製、不顯示舊文字、提示', [self.d.clip_get(), self.obs().get('manual'), self.toasts()[-1:]], ['（原本的東西）', None, old_note])
            self.d.clip_hang(False)
            self.check_latest(label + '重讀後', p)
        p = self.unsigned_post()[0]
        cp = '[data-cp="%s"]' % p['id']
        self.open_posts()
        self.open_row(p['id'])
        self.d.clip_set('（原本的東西）')
        self.d.clip_hang(True, True)
        self.d.click(cp)
        self.toggle_pin(p)
        self.d.clip_reject()
        self.eq('剪貼簿失敗前清單已重抓：不複製舊名單', [self.d.clip_get(), self.toasts()[-1:]], ['（原本的東西）', fail_note])
        self.d.click(cp)
        self.d.clip_reject()
        self.eq('時效內、名單沒換：舊式複製退路照舊', [self.d.clip_get(), self.toasts()[-1:]], [self.W.copy_text(p), ['已複製，可以貼到 LINE 群組']])
        self.d.clip_hang(True)
        self.d.click(cp)
        self.d.clip_reject()
        self.eq('時效內、名單沒換：手動複製退路照舊', self.obs().get('manual'), self.W.copy_text(p))
        self.d.clip_hang(False)

    def probe_standalone_edit_reload_fail(self):
        """獨立版：改了對象、清單重抓失敗，展開的名單不能還是存檔前的。"""
        p = self.unsigned_post()[0]
        before = self.expect_names(p)
        want = next([u] for u in D.UNITS if self.expect_names(dict(p, units=[u])) != before)
        self.d.open('standalone', self.admin_token())
        self.d.click('[data-rx="%s"]' % p['id'])
        self.d.click('[data-ed="%s"]' % p['id'])
        self.set_units(p['units'], want)
        self.d.fail('adminData')
        self.d.click('#fSave')
        self.toasts()
        p['units'] = want
        self.eq('獨立版・改對象後清單重抓失敗：名單是新對象的', self.row_names(), self.expect_names(p))

    def probe_copy_stale(self):
        """面板一直開著超過 5 分鐘：按複製先重讀、這次不複製（手動複製退路也一樣）。"""
        note = ['名單超過 5 分鐘，已重新讀取，請再按一次複製']
        p, who = self.unsigned_post()
        cp = '[data-cp="%s"]' % p['id']
        self.open_posts()
        self.open_row(p['id'])
        old = self.W.copy_text(p)
        self.sign(p, who)
        self.d.advance(290000)
        self.d.click(cp)
        self.eq('5 分鐘內照舊直接複製', [self.d.clip_get(), self.toasts()[-1:]], [old, ['已複製，可以貼到 LINE 群組']])
        self.d.advance(20000)
        self.d.clip_set('（原本的東西）')
        self.d.click(cp)
        self.eq('超過 5 分鐘按複製：不複製、提示重讀', [self.d.clip_get(), self.toasts()[-1:]], ['（原本的東西）', note])
        self.check_latest('超過 5 分鐘重讀後', p)
        p2, who2 = self.unsigned_post()
        self.open_posts()
        self.open_row(p2['id'])
        self.sign(p2, who2)
        self.d.advance(301000)
        self.d.clip_fail(True)
        self.d.click('[data-cp="%s"]' % p2['id'])
        self.eq('手動複製退路：超過 5 分鐘不先拿舊名單出來', [self.obs().get('manual'), self.toasts()[-1:]], [None, note])
        self.d.click('[data-cp="%s"]' % p2['id'])
        self.eq('手動複製退路：重讀後的內容', self.obs().get('manual'), self.W.copy_text(p2))
        self.check_back('手動複製退路')
        self.d.click('#stBack')
        self.d.clip_fail(False)

    def typed(self, title):
        """在表單上打字並做記號；回傳「輸入框是不是同一個、字還在不在」的取值函式。"""
        self.d.fill('#fTitle', title)
        self.d.fill('#fBody', title + ' 的內容')
        self.d.mark('#fTitle')
        return lambda: [self.d.marked('#fTitle'), self.d.value('#fTitle'), self.d.value('#fBody')]

    def post_by_id(self, pid):
        return next(x for x in self.server_posts() if x['id'] == pid)

    def probe_save_other_draft(self):
        """甲儲存中 → 取消 → 編輯乙打到一半 → 甲存成功：乙不能被清掉或重畫。"""
        pa, pb = self.on_posts()
        for reload_ok in (True, False):
            title_a, title_b = '甲改過 %d %d' % (self.seed, reload_ok), '乙打到一半 %d %d' % (self.seed, reload_ok)
            old_b = self.post_by_id(pb['id'])['title']
            label = '甲存成功時正在編輯乙' + ('' if reload_ok else '（清單重抓失敗）')
            self.open_posts()
            self.edit_row(pa)
            self.d.fill('#fTitle', title_a)
            self.d.hold('savePost')
            self.d.click('#fSave')
            self.d.click('#fCancel')
            self.edit_row(pb)
            state = self.typed(title_b)
            if not reload_ok:
                self.d.fail('adminData')
            self.d.release()
            want = '剛才那則已儲存' + ('' if reload_ok else '，但清單沒有更新成功，請重新整理')
            self.eq(label + '：提示講明是剛才那則', self.toasts()[-1:], [want])
            if not self.eq(label + '：乙的表單沒被清掉或重畫', state(), [True, title_b, title_b + ' 的內容']):
                return
            self.eq(label + '：乙可以存、伺服器上甲已改而乙未改',
                    [self.d.disabled('#fSave'), self.post_by_id(pa['id'])['title'], self.post_by_id(pb['id'])['title']], [False, title_a, old_b])
            pa['title'] = title_a
            if not reload_ok:
                self.d.fail(None)
                continue
            self.d.click('#fCancel')
            self.check(label + '：回清單看得到甲的新標題', any(title_a in r['title'] for r in self.obs()['rows']), [r['title'] for r in self.obs()['rows']][:5])

    def probe_save_left_list(self):
        """甲儲存中 → 取消 → 在清單點開乙的面板 → 甲存成功：不跳頁。"""
        pa, pb = self.on_posts()
        self.open_posts()
        self.edit_row(pa)
        self.d.hold('savePost')
        self.d.click('#fSave')
        self.d.click('#fCancel')
        self.open_row(pb['id'])
        self.d.release()
        o = self.obs()
        self.eq('甲存成功時在看乙的面板：面板不收、提示講明是剛才那則',
                [o['kind'], [r['id'] for r in o['rows'] if r['sel']], self.toasts()[-1:]], ['posts', [pb['id']], ['剛才那則已儲存']])

    def probe_save_same_again(self):
        """甲儲存中 → 取消 → 又點開甲（舊內容）→ 甲存成功：舊草稿要清掉，免得蓋回剛存的附件。"""
        self.files_tmp()
        pa = self.on_posts()[0]
        names = [f['name'] for f in pa['files']] + [os.path.basename(self.pdfs[0])]
        self.open_posts()
        self.edit_row(pa)
        self.d.upload(self.pdfs[:1])
        self.d.hold('savePost')
        self.d.click('#fSave')
        self.d.click('#fCancel')
        self.edit_row(pa)
        self.d.release()
        self.eq('同一則又點開、前一次存成功：舊草稿清掉、附件是剛存的、提示講明是剛才那則',
                [self.obs()['kind'], self.server_files(pa['id']), self.toasts()[-1:]], ['posts', names, ['剛才那則已儲存']])
        pa['files'] = self.post_by_id(pa['id'])['files']

    def probe_remove_while_saving(self):
        pa = next(x for x in self.W.listing('on') if x['files'])
        names = [f['name'] for f in pa['files']]
        self.open_posts()
        self.edit_row(pa)
        self.d.hold('savePost', fail=True, code='BAD_REQ')
        self.d.click('#fSave')
        self.eq('儲存中：移除鈕停用', self.d.disabled('[data-rmf="0"]'), True)
        self.d.force('[data-rmf="0"]')
        self.eq('儲存中按移除：畫面附件不變', self.obs()['form']['files'], names)
        if not self.d.standalone:
            self.check('儲存中「＋ 加檔案」變灰', len(names) >= 5 or self.d.opacity('.bf-add') < 1, '沒變灰')
        self.d.release()
        self.toasts()
        self.eq('存檔失敗後：移除鈕恢復可按', self.d.disabled('[data-rmf="0"]'), False)

    def probe_standalone_saving_redraw(self):
        """獨立版儲存中切分頁鈕重畫表單：移除、加檔案、儲存都還是停用。"""
        pa = next(x for x in self.W.listing('on') if x['files'] and len(x['files']) < 5)
        self.d.open('standalone', self.admin_token())
        self.d.click('[data-ed="%s"]' % pa['id'])
        self.d.hold('savePost')
        self.d.click('#fSave')
        self.d.click('[data-at="new"]')
        self.eq('獨立版・儲存中重畫表單：仍停用', [self.d.disabled(x) for x in ('#fSave', '#fFile', '[data-rmf="0"]')], [True, True, True])
        self.d.release()
        self.toasts()

    def probe_standalone_tab_back(self):
        p, who = self.unsigned_post()
        self.d.open('standalone', self.admin_token())
        self.d.click('[data-rx="%s"]' % p['id'])
        self.d.click('[data-at="new"]')
        self.sign(p, who)
        self.d.click('[data-at="posts"]')
        self.eq('獨立版・切到新增公告再切回：回條重抓', self.row_names(), self.expect_names(p))

    def probe_standalone_reload_while_typing(self):
        """獨立版：置頂後馬上切去新增公告打字，清單重抓回來不能把輸入框換掉。"""
        p = self.on_posts()[0]
        self.d.open('standalone', self.admin_token())
        self.d.hold('adminData', reply=True)
        self.d.click('[data-pin="%s"]' % p['id'])
        self.d.click('[data-at="new"]')
        state = self.typed('打到一半 %d' % self.seed)
        self.d.release()
        self.toasts()
        self.eq('獨立版・打字中清單重抓回來：輸入框沒被重畫', state(), [True, '打到一半 %d' % self.seed, '打到一半 %d 的內容' % self.seed])
        p['pinned'] = self.post_by_id(p['id'])['pinned']

    def probe_double_save_new(self):
        """新增：存檔途中、存完清單還沒重抓回來，都不能再送。"""
        self.files_tmp()
        for held, label in (('adminData', '存完清單還沒回來'), ('savePost', '存檔途中')):
            title = '連按兩次 %s %d' % (held, self.seed)
            self.d.open('new', TICKET)
            self.d.fill('#fTitle', title)
            self.d.click('#uAll')
            self.d.upload(self.pdfs[:2])
            n0 = self.d.requests('savePost')
            self.d.hold(held)
            self.d.click('#fSave')
            self.d.wait_toast() if held == 'adminData' else None
            self.eq('新增・%s：上架鈕停用' % label, self.d.disabled('#fSave'), True)
            self.d.force('#fSave')
            if held == 'savePost':                      # 途中重畫表單的情況在 probe_standalone_saving_redraw
                self.eq('新增・儲存中不收新附件', self.d.disabled('#fFile'), True)
            self.eq('新增・%s：重複觸發不再送出' % label, self.d.requests('savePost') - n0, 1)
            self.d.release()
            self.toasts()
            mine = [p for p in self.server_posts() if p['title'] == title]
            self.eq('新增・%s：只有一則、附件都在' % label, [len(p['files']) for p in mine], [2])
            self.eq('新增・%s：做完後鈕恢復可按' % label, self.d.disabled('#fSave'), False)

    def probe_save_error(self):
        """存檔失敗：鈕要恢復、內容與附件留著、可以再送。"""
        self.files_tmp()
        title = '存檔失敗再送 %d' % self.seed
        self.d.open('new', TICKET)
        self.d.fill('#fTitle', title)
        self.d.click('#uAll')
        self.d.upload(self.pdfs[:2])
        self.d.fail('savePost', code='BAD_REQ')
        self.d.click('#fSave')
        o = self.obs()
        self.eq('存檔失敗：原因、附件留著、鈕可按', [o['err'], len(o['form']['files']), self.d.disabled('#fSave')], ['系統忙碌，請稍後再試', 2, False])
        self.d.fail(None)
        self.d.click('#fSave')
        self.toasts()
        self.eq('存檔失敗後再送：成功且附件都在', [len(p['files']) for p in self.server_posts() if p['title'] == title], [2])

    def probe_double_save_edit(self):
        p = next(x for x in self.W.listing('on') if x['files'])
        names = [f['name'] for f in p['files']]
        self.open_posts()
        self.open_row(p['id'])
        self.d.click('[data-ed="%s"]' % p['id'])
        n0 = self.d.requests('savePost')
        self.d.hold('adminData')
        self.d.click('#fSave')
        self.d.wait_toast()
        self.eq('編輯・存完清單還沒回來：儲存鈕停用', self.d.disabled('#fSave'), True)
        self.d.force('#fSave')
        self.eq('編輯：重複觸發不再送出', self.d.requests('savePost') - n0, 1)
        self.d.release()
        self.toasts()
        self.eq('編輯：沒動過的附件都在', self.server_files(p['id']), names)

    def probe_reload_fail(self):
        """存成功但清單重抓失敗：舊表單不能把附件清掉，再點編輯帶到的要是剛存好的附件。"""
        self.files_tmp()
        lst = [x for x in self.W.listing('on') if len(x['files']) < 5]
        p = sorted(lst, key=lambda x: not x['files'])[0]
        names = [f['name'] for f in p['files']] + [os.path.basename(self.pdfs[0])]
        self.open_posts()
        self.open_row(p['id'])
        self.d.click('[data-ed="%s"]' % p['id'])
        self.d.upload(self.pdfs[:1])
        self.d.fail('adminData')
        self.d.click('#fSave')
        self.eq('清單重抓失敗：仍看得到「已儲存」', self.toasts()[-1:], ['已儲存，但清單沒有更新成功，請重新整理'])
        kind = self.obs()['kind']
        if kind == 'form':
            self.d.force('#fSave')
        self.eq('清單重抓失敗：舊表單收掉、附件沒被清掉', [kind, self.server_files(p['id'])], ['posts', names])
        if kind != 'posts':
            return
        self.open_row(p['id'])
        self.d.click('[data-ed="%s"]' % p['id'])
        self.eq('清單重抓失敗後再點編輯：帶到剛存好的附件', self.obs()['form']['files'], names)
        self.d.fail(None)
        self.d.click('#fSave')
        self.toasts()
        self.eq('再存一次：附件仍完整', self.server_files(p['id']), names)

    def probe_standalone(self):
        """獨立網址的舊版面用同一套回條快取與儲存：一起驗（只有假 DOM 驅動能開）。"""
        p, who = self.unsigned_post()
        self.d.open('standalone', self.admin_token())

        def signed():
            return sorted(t.startswith('✓ ' + who['name']) for t in self.d.texts('.names span') if who['name'] in t)
        self.d.fail('receipts')
        self.d.click('[data-rx="%s"]' % p['id'])
        if not self.eq('獨立版・回條讀取失敗：有說明', self.d.texts('.err'), ['回條讀取失敗：系統忙碌，請稍後再試']):
            return
        self.d.fail(None)
        self.d.click('[data-rr]')
        before = signed()
        self.sign(p, who)
        self.toggle_pin(p)
        self.eq('獨立版・展開回條後按置頂：名單重抓、不停在載入中', [self.d.texts('.loading'), signed() == before], [[], False])
        self.copy_check('獨立版', p)

    # ---------- 全部 ----------
    def probes(self):
        # 會比對整份清單的放前面（後面幾項存公告，測試端的應有狀態不逐一同步）
        todo = [self.probe_stale_receipts, self.probe_late_reply, self.probe_reopen_receipts, self.probe_copy_stale,
                self.probe_receipts_fail, self.probe_reload_order, self.probe_upload_pending_new, self.probe_upload_switch,
                self.probe_double_save_new, self.probe_save_error, self.probe_leave_error, self.probe_save_other_draft,
                self.probe_save_left_list, self.probe_save_same_again, self.probe_remove_while_saving,
                self.probe_double_save_edit, self.probe_reload_fail, self.probe_reload_fail_new]
        if self.d.standalone:          # 獨立網址、故意餵壞資料、弄丟回應、剪貼簿卡住的只跑假 DOM
            todo.insert(todo.index(self.probe_copy_stale) + 1, self.probe_copy_async)
            todo.insert(todo.index(self.probe_copy_async) + 1, self.probe_copy_late_ok)
            todo += [self.probe_standalone, self.probe_standalone_reopen, self.probe_standalone_tab_back,
                     self.probe_standalone_saving_redraw, self.probe_standalone_reload_while_typing, self.probe_stale_form,
                     self.probe_standalone_edit_reload_fail, self.probe_bad_list, self.probe_bad_save_reply,
                     self.probe_bad_receipts, self.probe_bad_upload, self.probe_lost_reedit, self.probe_lost_unreadable,
                     self.probe_lost_resend, self.probe_lost_new, self.probe_lost_reopened, self.probe_lost_pin,
                     self.probe_late_edit, self.probe_late_second_first, self.probe_late_remove, self.probe_late_new,
                     self.probe_late_new_other, self.probe_late_new_expired, self.probe_late_pin, self.probe_pin_while_saving, self.probe_late_unreachable,
                     self.probe_late_refused, self.probe_late_settle_unknown, self.probe_late_double_click, self.probe_request_order,
                     self.probe_stored_lifecycle, self.probe_reload_locked, self.probe_reload_in_flight, self.probe_reload_pin,
                     self.probe_reload_new, self.probe_reload_same_login, self.probe_other_login, self.probe_decline,
                     self.probe_ask_text, self.probe_ask_too_late, self.probe_storage_broken, self.probe_storage_junk,
                     self.probe_reload_clock, self.probe_off_while_unsure, self.probe_same_frame_reload, self.probe_ask_body_space,
                     self.probe_fuzz_list, self.probe_fuzz_writes, self.probe_fuzz_login_storage, self.probe_render_guard]
            # 這幾項拿測試端的應有狀態比對名單，要排在會改伺服器資料的項目前面
            at = todo.index(self.probe_bad_upload) + 1
            todo[at:at] = [self.probe_copy_clock, self.probe_copy_left, self.probe_copy_slow, self.probe_manual_expire, self.probe_fuzz_rows,
                           self.probe_slow_receipts, self.probe_spoil_retry, self.probe_spoil_expiry, self.probe_warn_table, self.probe_slow_rewrite, self.probe_warn_reload, self.probe_budget, self.probe_reject_gate, self.probe_proto_ext]
            todo += [self.probe_session_copy, self.probe_reply_identity]
            todo += [self.probe_render_state, self.probe_proto_keys]     # proto_keys 會換掉整組資料，放最後
        for fn in todo:
            try:
                fn()
            except Exception as e:          # 一項中斷不能讓後面幾項沒跑到
                self.check(fn.__name__ + ' 中斷', False, repr(e)[:600])
            self.d.fail(None)

    def run(self, big=True):
        self.browse()
        self.keyboard_and_groups()
        self.manual_copy()
        self.pin()
        self.take_down()
        self.republish()
        self.edit()
        self.create(big=big)
        self.denied()
        if self.data['shape'] == 'full':
            need = ['filter-on', 'filter-plan', 'filter-off', 'panel', 'close', 'copy', 'manual-copy', 'key-Enter', 'key-Space', 'group',
                    'pin', 'unpin', 'off-on', 'off-plan', 'republish', 'republish-expired', 'edit', 'cancel-edit', 'remove-file', 'upload', 'create', 'denied']
            miss = [x for x in need if x not in self.ran]
            self.check('完整型資料：每一種操作都實際做到', not miss, '沒做到：%s' % miss)

    def empty_states(self, data):
        self.load(data)
        self.d.open('posts', TICKET)
        self.cur = 'on'
        for k in ('on', 'plan', 'off'):
            self.to_filter(k)
            self.verify_list('沒有任何公告-' + k)


def first_diff(got, exp, path=''):
    """只印第一個不同的地方。"""
    if isinstance(got, dict) and isinstance(exp, dict):
        for k in sorted(set(got) | set(exp)):
            if got.get(k) != exp.get(k):
                return first_diff(got.get(k), exp.get(k), path + '.' + k)
    if isinstance(got, list) and isinstance(exp, list):
        if len(got) != len(exp):
            return '%s 筆數 %d，應為 %d｜實際 %s｜應為 %s' % (path, len(got), len(exp), json.dumps(got, ensure_ascii=False)[:160], json.dumps(exp, ensure_ascii=False)[:160])
        for i, (a, b) in enumerate(zip(got, exp)):
            if a != b:
                return first_diff(a, b, '%s[%d]' % (path, i))
    return '%s 實際 %r｜應為 %r' % (path, got, exp)
