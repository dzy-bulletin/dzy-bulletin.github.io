# -*- coding: utf-8 -*-
"""公告管理新版（嵌入管理系統，PR #58）的資料產生器＋預期值。

資料每次重抽、分層讓邊界出現；預期值照規格在這裡自己算（不 import js/，只沿用 dataset.py 裡同樣照規格重寫的純函式）。
"""
import random
from datetime import date, datetime, timedelta

import dataset as D

NAMES_FILE = [('說明.pdf', 'pdf'), ('對照表.xlsx', 'xlsx'), ('SOP.docx', 'docx'), ('流程圖.pdf', 'pdf'), ('清單.xls', 'xlsx'), ('辦法.doc', 'docx')]
SHAPES = ['full'] * 7 + ['no-plan', 'no-off', 'no-on', 'empty', 'tiny', 'all-pinned', 'empty-unit']
SIG_AT = '2026-09-01T00:00:00.000Z'      # server/index.js /__addRead 固定寫這個時間


def fmt_md(d):
    _, m, day = d.split('-')
    return '%d/%d' % (int(m), int(day))


def fmt_time(iso_z):
    t = datetime.strptime(iso_z[:19], '%Y-%m-%dT%H:%M:%S') + timedelta(hours=8)
    return '%d/%d %02d:%02d' % (t.month, t.day, t.hour, t.minute)


def make(seed, today, shape=None):
    rng = random.Random(seed * 13 + 5)
    shape = shape or rng.choice(SHAPES)
    used = set()

    def name():
        while True:
            n = rng.choice(D.SURNAMES) + ''.join(rng.choice(D.GIVEN) for _ in range(rng.choice([1, 2, 2, 3])))
            if n not in used:
                used.add(n)
                return n

    if shape == 'full':
        counts = {'mzt': rng.randint(4, 7), 'mala': rng.randint(3, 6), 'cf': rng.randint(2, 4),     # 合計夠多，扣掉刪除的仍能超過 8 人未簽
                  'hq-dzy': rng.randint(1, 2), 'hq-mzt': rng.randint(1, 2), 'hq-mala': rng.randint(1, 2)}
    else:
        counts = {u: rng.randint(0, 6) for u in D.STAFF_UNITS}
        counts['mzt'] = max(1, counts['mzt'])
    if shape == 'empty-unit':
        counts['cf'] = 0
    staff, n = [], 0
    for u in D.STAFF_UNITS:
        for _ in range(counts[u]):
            n += 1
            staff.append({'id': 'S-%03d' % n, 'name': name(), 'unit': u, 'pin': D.rand_pin(rng), 'fail': 0,
                          'store': rng.choice(D.STORES[u]) if u in D.STORES else ''})
    if len(staff) > 3 and rng.random() < 0.6:          # 跨單位同名：名單文字要兩個都列
        a, b = rng.sample(staff, 2)
        if a['unit'] != b['unit']:
            b['name'] = a['name']

    # 公告種類
    if shape == 'empty':
        kinds = []
    elif shape == 'tiny':
        kinds = [rng.choice(['on', 'plan', 'manual', 'expired'])]
    else:
        kinds = (['on'] * rng.randint(4, 6) + ['plan'] * rng.randint(1, 2) + ['manual'] * rng.randint(2, 3) +
                 ['expired'] * rng.randint(2, 3) + ['manual-expired'] * rng.randint(0, 1))
        drop = {'no-plan': ['plan'], 'no-off': ['manual', 'expired', 'manual-expired'], 'no-on': ['on']}.get(shape, [])
        kinds = [k for k in kinds if k not in drop]
    rng.shuffle(kinds)

    levels = ['none', 'all', 'partial']
    on_i = 0
    posts = []
    for i, k in enumerate(kinds):
        pid = i + 1
        r = rng.random()
        units = D.UNITS[:] if r < 0.35 else sorted(rng.sample(D.UNITS, rng.randint(1, 2)), key=D.UNITS.index)
        if shape == 'empty-unit' and rng.random() < 0.5:
            units = ['cf']
        p = {'id': 'P-20260101-%03d' % pid, 'title': '%s（%d）' % (rng.choice(D.TITLES), pid), 'units': units,
             'pinned': shape == 'all-pinned' or rng.random() < 0.3, 'body': '第 %d 則測試內容\n第二行 <b>不是標籤</b> & "引號"' % pid,
             'published': True, 'offOn': '', 'expiresOn': '', 'level': rng.choice(levels)}
        nfiles = rng.randint(0, 3)
        if k == 'on':
            if shape == 'full':
                p['level'] = levels[on_i % 3]
                if on_i == 0:
                    p['units'] = D.UNITS[:]           # 全部＋沒人簽：未簽超過 8 人（群組預設收合）
                    nfiles = 5                        # 附件上限
                if on_i in (1, 2):
                    p['pinned'] = True
                if on_i == 1:
                    nfiles = 0
                if on_i == 3:
                    nfiles = rng.randint(2, 3)
            on_i += 1
            pub = today - timedelta(days=rng.choice([0, 0, rng.randint(1, 40)]))
            p['expiresOn'] = rng.choice(['', D.iso(today), D.iso(today + timedelta(days=rng.randint(1, 60)))])   # 到期日＝今天仍在架上
        elif k == 'plan':
            pub = today + timedelta(days=rng.randint(1, 5))
            p['expiresOn'] = rng.choice(['', D.iso(pub), D.iso(pub + timedelta(days=20))])
        elif k == 'expired':
            exp = today - timedelta(days=rng.choice([1, rng.randint(2, 70)]))
            p['expiresOn'] = D.iso(exp)
            pub = exp - timedelta(days=rng.randint(0, 20))
        else:
            off = today - timedelta(days=rng.choice([0, rng.randint(1, 50)]))
            p['published'] = False
            p['offOn'] = D.iso(off)
            pub = off - timedelta(days=rng.randint(1, 10))
            if k == 'manual-expired':
                p['expiresOn'] = D.iso(today - timedelta(days=rng.randint(1, 5)))
            else:
                p['expiresOn'] = rng.choice(['', D.iso(today + timedelta(days=rng.randint(5, 40)))])
        p['publishOn'] = D.iso(pub)
        p['files'] = [{'id': 'demo-%d-%d' % (pid, j), 'name': '%d_%d_%s' % (pid, j, fn), 'type': t, 'size': rng.randint(1, 9000) * 1024}
                      for j, (fn, t) in enumerate(rng.sample(NAMES_FILE, nfiles))]
        posts.append(p)

    # 同名公告（兩則上架中同標題；排序只能靠上架日與編號分）
    ons = [p for p, k in zip(posts, kinds) if k == 'on']
    if len(ons) >= 2 and (shape == 'full' or rng.random() < 0.5):
        ons[-1]['title'] = ons[-2]['title']

    # 刪除的同仁（簽過的要留紀錄、不計人數）
    deleted = [s['id'] for s in rng.sample(staff, min(len(staff), rng.randint(1, 2)))] if len(staff) > 6 else []

    # 完整型一定要湊得出「0 人未簽」：該全簽完的那幾則，對象剛好全是刪掉的同仁時（很少見，例：只發央廚、央廚兩人都刪了），改發給全部
    if shape == 'full':
        done = [p for p in ons if p['level'] == 'all']
        if not any(s['id'] not in deleted and D.must_sign(s['unit'], p) for p in done for s in staff):
            done[0]['units'] = D.UNITS[:]

    reads, sig_reads = [], []
    for p in posts:
        if p['publishOn'] > D.iso(today):
            continue
        for s in staff:
            target = D.must_sign(s['unit'], p)
            if target:
                signed = p['level'] == 'all' or (p['level'] == 'partial' and rng.random() < 0.5)
                if s['id'] in deleted:
                    signed = rng.random() < 0.7
            else:
                signed = p['level'] == 'partial' and rng.random() < 0.12      # 改過對象、不在名單但簽過
            if not signed:
                continue
            at = '%sT%02d:%02d:00.000Z' % (p['publishOn'], rng.randint(0, 23), rng.randint(0, 59))
            if len(sig_reads) < 3 and rng.random() < 0.08:
                sig_reads.append({'postId': p['id'], 'staffId': s['id'], 'at': SIG_AT, 'sig': True})
            else:
                reads.append({'postId': p['id'], 'staffId': s['id'], 'at': at})
    for p in posts:
        p.pop('level')
    admin_pass = 'E2E' + ''.join(rng.choice('abcdefghjk23456789') for _ in range(6))
    return {'shape': shape, 'staff': staff, 'posts': posts, 'reads': reads, 'sigReads': sig_reads, 'deleted': deleted,
            'clock': [], 'adminPass': admin_pass}


class World(object):
    """測試端自己維護的應有狀態；每個操作後同步改，再拿來比對畫面。"""

    def __init__(self, data, today):
        self.today = D.iso(today)
        self.staff = [dict(s, active=s['id'] not in data['deleted']) for s in data['staff']]
        self.posts = dict((p['id'], dict(p)) for p in data['posts'])
        self.reads = [dict(r) for r in data['reads']] + [dict(r) for r in data['sigReads']]

    def state(self, p):
        return D.status(p, self.today)[0]

    def targets(self, p):
        return [s for s in self.staff if s['active'] and D.must_sign(s['unit'], p)]

    def rows(self, p):
        """回條列：對象（在職）照名單順序，其後是簽過但不在對象內／已刪除的人（照簽名紀錄順序）。"""
        mine = [r for r in self.reads if r['postId'] == p['id']]
        by = dict((r['staffId'], r) for r in mine)
        out = []
        for s in self.targets(p):
            r = by.pop(s['id'], None)
            out.append({'name': s['name'], 'unit': s['unit'], 'read': r is not None, 'active': True, 'inTarget': True,
                        'at': r['at'] if r else None, 'sig': bool(r and r.get('sig'))})
        for r in mine:
            if r['staffId'] not in by:
                continue
            s = next(x for x in self.staff if x['id'] == r['staffId'])
            out.append({'name': s['name'], 'unit': s['unit'], 'read': True, 'active': s['active'], 'inTarget': False,
                        'at': r['at'], 'sig': bool(r.get('sig'))})
        return out

    def counts(self, p):
        tg = self.targets(p)
        ids = set(r['staffId'] for r in self.reads if r['postId'] == p['id'])
        return sum(1 for s in tg if s['id'] in ids), len(tg)

    def listing(self, k):
        lst = [p for p in self.posts.values() if self.state(p) == k]
        return D.history_order(lst, self.today) if k == 'off' else D.board_order(lst)

    def tabs(self, cur):
        return [[k, '%s %d' % (label, len(self.listing(k))), k == cur] for k, label in (('on', '上架中'), ('plan', '排定'), ('off', '已下架'))]

    @staticmethod
    def unit_text(p):
        return '全部' if D.is_all(p['units']) else '、'.join(D.UNIT_NAME[u] for u in D.UNITS if u in p['units'])

    def row(self, p, sel=None):
        st, off, month = D.status(p, self.today)
        if st == 'off':
            sub = '下架 %s（封存於 %s）' % (fmt_md(off), D.fmt_ym(month))
        elif st == 'plan':
            sub = '排定上架' + ('・到期 ' + fmt_md(p['expiresOn']) if p['expiresOn'] else '')
        else:
            sub = '到期 ' + fmt_md(p['expiresOn']) if p['expiresOn'] else '不自動下架'
        if p['files']:
            sub += '・📎%d' % len(p['files'])
        r, t = self.counts(p)
        pct = int(r * 100.0 / t + 0.5) if t else 0
        return {'id': p['id'], 'sel': p['id'] == sel, 'title': ('📌 ' if p['pinned'] else '') + p['title'], 'sub': sub,
                'unit': self.unit_text(p), 'date': fmt_md(p['publishOn']),
                'n': '—' if st == 'plan' else '%d / %d' % (r, t),
                'pct': None if st == 'plan' else 'width:%d%%' % pct,
                'full': None if st == 'plan' else pct >= 100}

    def empty_text(self, k):
        return {'on': '目前沒有上架中的公告', 'plan': '沒有排定上架的公告', 'off': '還沒有下架的公告'}[k]

    def panel(self, p):
        st, off, _ = D.status(p, self.today)
        meta = [self.unit_text(p), fmt_md(p['publishOn']) + ' 上架']
        if p['pinned']:
            meta.append('置頂')
        meta.append('下架 ' + fmt_md(off) if st == 'off' else ('到期 ' + fmt_md(p['expiresOn']) if p['expiresOn'] else '不自動下架'))

        def sec(head=None, total=None, hints=None, btns=None, groups=None):
            return {'head': head, 'sum': total, 'hints': hints or [], 'loading': False, 'btns': btns or [], 'groups': groups or []}

        if st == 'plan':
            secs = [sec(hints=['還沒上架，上架後才有已讀名單。'])]
        else:
            rows = self.rows(p)
            r, t = self.counts(p)
            pend = [x for x in rows if not x['read'] and x['active'] and x['inTarget']]
            done = [x for x in rows if x['read']]

            def groups(lst, opened):
                out = []
                for u in D.STAFF_UNITS:
                    g = [x for x in lst if x['unit'] == u]
                    if not g:
                        continue
                    names = []
                    for x in g:
                        note = '（已刪除）' if not x['active'] else ('（已不在公告單位）' if not x['inTarget'] else '')
                        text = ('✓ ' if x['read'] else '') + x['name'] + note + (' ' + fmt_time(x['at']) if x['read'] else '')
                        names.append([text, not x['read'], x['sig']])
                    out.append({'unit': D.STAFF_UNIT_NAME[u], 'count': '%d 人' % len(g), 'open': opened, 'names': names})
                return out

            pg, dg = groups(pend, len(pend) <= 8), groups(done, False)
            secs = [sec(total='已讀 %d / %d 人' % (r, t)),
                    sec(head='還沒讀 %d 人' % len(pend), btns=['📋 複製未簽名名單'], groups=pg,
                        hints=[] if pg else ['全部都讀了 ✅' if rows else '此單位沒有同仁']),
                    sec(head='已讀・已簽名 %d 人' % len(done), groups=dg, hints=[] if dg else ['還沒有人讀'])]
        acts = ['編輯'] + (['重新上架'] if st == 'off' else ['取消置頂' if p['pinned'] else '置頂', '下架'])
        return {'title': ('📌 ' if p['pinned'] else '') + p['title'], 'meta': '・'.join(meta), 'secs': secs, 'acts': acts}

    def copy_text(self, p):
        return D.unsigned_text(p['title'], self.rows(p))

    def form(self, p, edit):
        """編輯表單應有的內容。"""
        return {'title': p['title'], 'body': p['body'], 'units': [u for u in D.UNITS if u in p['units']], 'all': D.is_all(p['units']),
                'pinned': p['pinned'], 'pub': p['publishOn'], 'exp': p['expiresOn'], 'files': [f['name'] for f in p['files']],
                'save': '儲存修改' if edit else '上架公告', 'cancel': edit}

    @staticmethod
    def summary(pub, units):
        n = len(units)
        who = '還沒選對象' if n == 0 else ('發給全部' if n == 3 else '發給' + '、'.join(D.UNIT_NAME[u] for u in D.UNITS if u in units))
        return (fmt_md(pub) if pub else '未填日期') + ' 上架・' + who


def self_check(data, today):
    """資料產生器＋預期值的自洽檢查（不碰系統）。回傳問題清單。"""
    W, bad = World(data, today), []
    states = [W.state(p) for p in W.posts.values()]
    listed = [p['id'] for k in ('on', 'plan', 'off') for p in W.listing(k)]
    if sorted(listed) != sorted(W.posts):
        bad.append('三個分類加起來不等於全部公告')
    for p in W.posts.values():
        rows = W.rows(p)
        r, t = W.counts(p)
        pend = [x for x in rows if not x['read'] and x['active'] and x['inTarget']]
        if r + len(pend) != t:
            bad.append('%s 已讀＋未讀≠應讀' % p['id'])
        if len(rows) != t + sum(1 for x in rows if not x['inTarget']):
            bad.append('%s 回條列數不對' % p['id'])
        text = W.copy_text(p)
        if pend:
            listed_names = [n for line in text.split('\n')[1:-1] for n in line.split('：', 1)[1].split('、')]
            if sorted(listed_names) != sorted(x['name'] for x in pend) or ('（%d 人）' % len(pend)) not in text:
                bad.append('%s 未簽名文字與未讀名單不一致' % p['id'])
        elif not text.endswith('全部已簽名 ✅'):
            bad.append('%s 0 人未簽的文字不對' % p['id'])
    if data['shape'] == 'full':
        on = W.listing('on')
        levels = [W.counts(p) for p in on]
        need = {
            '有排定': 'plan' in states, '有下架': 'off' in states,
            '0 人未簽': any(t and r == t for r, t in levels), '全部未簽': any(t and r == 0 for r, t in levels),
            '未簽超過 8 人': any(t - r > 8 for r, t in levels), '附件 5 個': any(len(p['files']) == 5 for p in on),
            '附件 0 個': any(not p['files'] for p in on), '置頂至少 2 則': sum(1 for p in on if p['pinned']) >= 2,
            '同名公告': len(set(p['title'] for p in on)) < len(on),
            '手動下架未過期': any(not p['published'] and not (p['expiresOn'] and p['expiresOn'] < W.today) for p in W.posts.values()),
            '過期': any(p['published'] and p['expiresOn'] and p['expiresOn'] < W.today for p in W.posts.values()),
        }
        bad += ['完整型缺邊界：' + k for k, ok in need.items() if not ok]
    return bad
