#!/usr/bin/env python3
# The desktop helper's pure parts with a fake AT-SPI tree (no D-Bus, no desktop): python3 host/assets/desk_helper_test.py
import io
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import desk_helper as dh  # noqa: E402


class N:
    def __init__(self, role, name='', states=('showing', 'visible', 'enabled'), actions=(), text='', bounds=(0, 0, 10, 10), kids=()):
        self.role, self.name, self.states, self.actions, self.text_, self.bounds_, self.kids = role, name, set(states), list(actions), text, bounds, list(kids)
        self.done = []


class FakeApi:
    def __init__(self, desktop):
        self.d = desktop

    def desktop(self): return self.d
    def role(self, a): return a.role
    def name(self, a): return a.name
    def desc(self, a): return ''
    def states(self, a): return a.states
    def actions(self, a): return a.actions
    def text(self, a, role): return '' if role == 'password text' else a.text_
    def bounds(self, a): return list(a.bounds_)
    def children(self, a): return a.kids
    def child(self, a, i): return a.kids[i]

    def do_action(self, a, name):
        a.done.append(name or a.actions[0])
        return True, name or a.actions[0]

    def set_text(self, a, t):
        a.text_ = t
        return True

    def grab_focus(self, a):
        a.done.append('focus')
        return True

    def pid(self, a): return getattr(a, 'pid_', 0)


ACTIVE = ('showing', 'visible', 'enabled', 'active')


def desk():
    gedit = N('frame', 'notes.txt – Text Editor', ACTIVE, kids=[
        N('tool bar', kids=[N('push button', 'Save', actions=['click']), N('push button', 'Open', actions=['click'])]),
        N('text', 'Document', ('showing', 'visible', 'enabled', 'editable', 'focused'), text='hello world'),
        N('panel', kids=[N('push button', 'Hidden', ('enabled',), actions=['click'])]),
        N('password text', 'Password', ('showing', 'visible', 'enabled', 'editable'), text='hunter2'),
        N('label', ''),
    ])
    files = N('frame', 'Downloads', ('showing', 'visible', 'enabled'))
    return N('desktop frame', 'main', kids=[N('application', 'gnome-shell', kids=[]), N('application', 'Files', kids=[files]), N('application', 'Text Editor', kids=[gedit])])


class TreeTest(unittest.TestCase):
    def test_tree_of_the_active_window(self):
        t = dh.tree(FakeApi(desk()))
        self.assertEqual(t['window'], {'app': 'Text Editor', 'title': 'notes.txt – Text Editor', 'id': 'a2/f0', 'pid': 0})
        names = [(n['role'], n['name']) for n in t['nodes']]
        self.assertIn(('push button', 'Save'), names)
        self.assertIn(('text', 'Document'), names)
        self.assertNotIn(('push button', 'Hidden'), names, 'not showing: left out')
        self.assertNotIn(('label', ''), names, 'nothing to show: left out')
        save = next(n for n in t['nodes'] if n['name'] == 'Save')
        self.assertEqual(save['id'], 'a2/f0/0/0')
        self.assertEqual(save['actions'], ['click'])

    def test_password_fields_never_carry_text(self):
        t = dh.tree(FakeApi(desk()))
        pw = next(n for n in t['nodes'] if n['role'] == 'password text')
        self.assertNotIn('text', pw)
        self.assertNotIn('hunter2', json.dumps(t))
        doc = next(n for n in t['nodes'] if n['name'] == 'Document')
        self.assertEqual(doc['text'], 'hello world')
        self.assertIn('focused', doc['states'])

    def test_resolve_and_focused(self):
        api = FakeApi(desk())
        self.assertEqual(dh.resolve(api, api.desktop(), 'a2/f0/0/1').name, 'Open')
        self.assertIsNone(dh.resolve(api, api.desktop(), 'a2/f0/9'))
        self.assertIsNone(dh.resolve(api, api.desktop(), 'nonsense'))
        self.assertEqual(dh.focused(api)['role'], 'text')

    def test_windows(self):
        w = dh.windows(FakeApi(desk()))
        self.assertEqual([(x['app'], x['active']) for x in w], [('Files', False), ('Text Editor', True)])

    def test_keysyms(self):
        self.assertEqual(dh.keysym_of_char('a'), ord('a'))
        self.assertEqual(dh.keysym_of_char('é'), 0xE9)
        self.assertEqual(dh.keysym_of_char('₹'), 0x01000000 | 0x20B9)
        self.assertEqual(dh.keysym_of_char('\n'), 0xFF0D)


class LoopTest(unittest.TestCase):
    def test_request_loop_answers_by_id_and_refuses_password_text(self):
        api = FakeApi(desk())
        h = dh.Helper()
        h._atspi = api
        reqs = [
            {'id': 1, 'op': 'act', 'args': {'id': 'a2/f0/0/0', 'expect_role': 'push button', 'expect_name': 'Save'}},
            {'id': 2, 'op': 'act', 'args': {'id': 'a2/f0/0/0', 'expect_role': 'push button', 'expect_name': 'Open'}},
            {'id': 3, 'op': 'settext', 'args': {'id': 'a2/f0/3', 'text': 'x'}},
            {'id': 4, 'op': 'settext', 'args': {'id': 'a2/f0/1', 'text': 'new text'}},
            {'id': 5, 'op': 'pointer', 'args': {'x': 1, 'y': 2}},
            {'id': 6, 'op': 'rm'},
        ]
        sys_in, sys_out = sys.stdin, sys.stdout
        sys.stdin = io.StringIO('\n'.join(json.dumps(r) for r in reqs) + '\nnot json\n')
        sys.stdout = io.StringIO()
        orig = dh.Helper
        try:
            dh.Helper = lambda: h
            dh.main()
            out = [json.loads(l) for l in sys.stdout.getvalue().splitlines()]
        finally:
            dh.Helper = orig
            sys.stdin, sys.stdout = sys_in, sys_out
        by = {m['id']: m for m in out}
        self.assertTrue(by[1]['ok'])
        self.assertEqual(by[1]['result']['action'], 'click')
        self.assertEqual(by[2]['code'], 'stale')
        self.assertEqual(by[3]['code'], 'password')
        self.assertTrue(by[4]['ok'])
        self.assertEqual(api.d.kids[2].kids[0].kids[1].text_, 'new text')
        self.assertEqual(by[5]['code'], 'no_session')
        self.assertEqual(by[6]['code'], 'bad_op')
        self.assertEqual(len(out), 6, 'a line that is not JSON gets no answer')


class Batch21Test(unittest.TestCase):
    """Item 87: an element without its own action is reached through its parent's action or by focusing it (never
    by coordinates); windows and the tree carry the app's pid (Kriya's own Chrome is told apart by it)."""

    def mk(self):
        link_text = N('static', 'Sign in with Google')
        link = N('link', 'Sign in', actions=['jump'], kids=[link_text])
        field = N('entry', 'Search', ('showing', 'visible', 'enabled', 'focusable'))
        frame = N('frame', 'X', ACTIVE, kids=[N('section', kids=[link, field])])
        app = N('application', 'Google Chrome', kids=[frame])
        app.pid_ = 4242
        return N('desktop frame', 'main', kids=[app]), link, link_text, field

    def run_ops(self, d, reqs):
        h = dh.Helper()
        h._atspi = FakeApi(d)
        return [h.handle(op, a) for op, a in reqs]

    def test_act_falls_back_to_the_parents_action(self):
        d, link, text, _ = self.mk()
        r, = self.run_ops(d, [('act', {'id': 'a0/f0/0/0/0'})])
        self.assertEqual(r['action'], 'jump')
        self.assertEqual(r['via'], 'parent')
        self.assertEqual(link.done, ['jump'])
        self.assertEqual(text.done, [])

    def test_act_focuses_an_element_without_any_action(self):
        d, _, _, field = self.mk()
        r, = self.run_ops(d, [('act', {'id': 'a0/f0/0/1'})])
        self.assertEqual(r['action'], 'focus')
        self.assertTrue(r['done'])
        self.assertEqual(field.done, ['focus'])
        self.assertNotIn('press', r, 'a field is only focused, nothing pressed')

    def test_windows_and_tree_carry_the_pid(self):
        d, _, _, _ = self.mk()
        w, t = self.run_ops(d, [('windows', {}), ('tree', {})])
        self.assertEqual(w['windows'][0]['pid'], 4242)
        self.assertEqual(t['window']['pid'], 4242)

    def test_pointer_pos_is_unknown_on_wayland(self):
        os.environ['XDG_SESSION_TYPE'] = 'wayland'
        r, = self.run_ops(self.mk()[0], [('pointer_pos', {})])
        self.assertIsNone(r['x'])


if __name__ == '__main__':
    unittest.main()
