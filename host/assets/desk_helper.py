#!/usr/bin/env python3
# Kriya Host's desktop helper (host/desk*.go, docs/DESKTOP-CONTROL.md): the parts of driving a GNOME (Wayland) desktop
# that need D-Bus in the user's session, in one long-lived process started by kriya-host, one JSON request per line on
# stdin, one JSON answer per line on stdout ({"id", "ok", "result" | "error", "code"?}). It needs python3-gi with
# AT-SPI (gir1.2-atspi-2.0) and Gio (Ubuntu desktop has both). What it does:
#   tree / windows / act / settext / focusnode   the AT-SPI accessibility tree of the active window, its actions
#   locked / idle                                 the screen saver's lock; Mutter's idle time (user input detection)
#   portal_start / portal_stop / pointer / button / keysym / text / scroll
#                                                 the xdg-desktop-portal RemoteDesktop session (with a ScreenCast
#                                                 stream for absolute pointer moves), persisted by a restore token
#   screenshot                                    the Screenshot portal (non-interactive), the file removed after
# Password fields never carry text; nothing here types into one (kriya-host checks too). No network, no files but the
# restore token (kriya-host passes and stores it) and the screenshot it removes.
import base64
import json
import os
import sys
import threading
import time
import urllib.parse

VERSION = 1
MAX_NODES = 600
MAX_DEPTH = 40

# ---------------------------------------------------------------- the AT-SPI tree (pure parts are tested)

INTERACTIVE = {
    'push button', 'toggle button', 'check box', 'radio button', 'menu item', 'check menu item', 'radio menu item',
    'menu', 'combo box', 'list item', 'tree item', 'table cell', 'page tab', 'link', 'entry', 'password text', 'text',
    'spin button', 'slider', 'icon', 'tool bar item', 'button', 'switch', 'tab', 'heading', 'image', 'label', 'static',
    'document web', 'terminal', 'paragraph', 'section', 'notification', 'alert', 'dialog', 'status bar', 'progress bar',
}
SKIP_STATES_HIDDEN = ('showing', 'visible')


def clip(s, n=80):
    s = ' '.join(str(s or '').split())
    return s if len(s) <= n else s[: n - 1] + '…'


def node_view(path, role, name, desc, states, text, bounds, actions, depth):
    """One node as kriya-host gets it (password text never carries text)."""
    v = {'id': path, 'role': role, 'name': clip(name), 'depth': depth}
    if desc and clip(desc) != v['name']:
        v['desc'] = clip(desc, 60)
    st = [s for s in states if s in ('focused', 'editable', 'checked', 'selected', 'expanded', 'pressed', 'active')]
    if 'enabled' not in states and 'sensitive' not in states:
        st.append('disabled')
    if st:
        v['states'] = st
    if text and role != 'password text':
        v['text'] = clip(text, 120)
    if bounds and bounds[2] > 0 and bounds[3] > 0:
        v['bounds'] = [int(b) for b in bounds]
    if actions:
        v['actions'] = actions[:4]
    return v


def keep(role, name, states, actions, text):
    if not all(s in states for s in SKIP_STATES_HIDDEN):
        return False
    if actions or 'focused' in states or 'editable' in states:
        return True
    return bool(name or text) and role in INTERACTIVE


class Walker:
    """Walks an accessible (the real Atspi objects, or the tests' fakes with the same few methods)."""

    def __init__(self, api, max_nodes=MAX_NODES):
        self.api = api
        self.max = max_nodes
        self.out = []

    def walk(self, acc, path, depth):
        if len(self.out) >= self.max or depth > MAX_DEPTH or acc is None:
            return
        a = self.api
        try:
            role, name, states = a.role(acc), a.name(acc), a.states(acc)
        except Exception:
            return
        if 'showing' not in states and depth > 1:
            return  # a hidden subtree: nothing in it is on screen
        actions, text, bounds, desc = a.actions(acc), a.text(acc, role), a.bounds(acc), a.desc(acc)
        if keep(role, name, states, actions, text):
            self.out.append(node_view(path, role, name, desc, states, text, bounds, actions, depth))
        for i, ch in enumerate(a.children(acc)):
            self.walk(ch, f'{path}/{i}', depth + 1)


def resolve(api, root, path):
    """'a3/f0/2/5' → the accessible, or None (the screen changed)."""
    parts = path.split('/')
    if len(parts) < 2 or not parts[0].startswith('a') or not parts[1].startswith('f'):
        return None
    try:
        acc = api.child(root, int(parts[0][1:]))
        acc = api.child(acc, int(parts[1][1:]))
        for p in parts[2:]:
            acc = api.child(acc, int(p))
        return acc
    except Exception:
        return None


class RealAtspi:
    def __init__(self):
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi
        self.A = Atspi
        Atspi.init()

    def desktop(self):
        return self.A.get_desktop(0)

    def role(self, acc):
        return acc.get_role_name()

    def name(self, acc):
        return acc.get_name() or ''

    def desc(self, acc):
        try:
            return acc.get_description() or ''
        except Exception:
            return ''

    def states(self, acc):
        ss = acc.get_state_set()
        out = []
        for st in ss.get_states():
            out.append(self.A.StateType(st).value_nick.replace('-', ' ') if not isinstance(st, str) else st)
        return set(out)

    def actions(self, acc):
        try:
            ai = acc.get_action_iface()
            if not ai:
                return []
            return [ai.get_action_name(i) for i in range(ai.get_n_actions())]
        except Exception:
            return []

    def text(self, acc, role):
        if role == 'password text':
            return ''
        try:
            ti = acc.get_text_iface()
            if not ti:
                return ''
            n = ti.get_character_count()
            return ti.get_text(0, min(n, 200)) if n else ''
        except Exception:
            return ''

    def bounds(self, acc):
        try:
            ci = acc.get_component_iface()
            if not ci:
                return None
            e = ci.get_extents(self.A.CoordType.SCREEN)
            return [e.x, e.y, e.width, e.height]
        except Exception:
            return None

    def children(self, acc):
        try:
            n = acc.get_child_count()
        except Exception:
            return []
        out = []
        for i in range(min(n, 400)):
            try:
                out.append(acc.get_child_at_index(i))
            except Exception:
                out.append(None)
        return out

    def child(self, acc, i):
        return acc.get_child_at_index(i)

    def do_action(self, acc, name):
        ai = acc.get_action_iface()
        if not ai:
            raise RuntimeError('no actions on this element')
        names = [ai.get_action_name(i) for i in range(ai.get_n_actions())]
        want = name or next((n for n in names if n in ('click', 'press', 'activate', 'jump', 'toggle', 'open')), names[0] if names else '')
        if want not in names:
            raise RuntimeError(f'no action "{want}" (it has: {", ".join(names) or "none"})')
        return ai.do_action(names.index(want)) is not False, want

    def set_text(self, acc, text):
        ei = acc.get_editable_text_iface()
        if not ei:
            raise RuntimeError('this element is not editable text')
        return ei.set_text_contents(text) is not False

    def grab_focus(self, acc):
        ci = acc.get_component_iface()
        return bool(ci and ci.grab_focus())

    def pid(self, acc):
        try:
            return int(acc.get_process_id())
        except Exception:
            return 0


def active_frame(api):
    """(app index, frame index, app name, frame title) of the active window, or None."""
    desk = api.desktop()
    best = None
    for ai, app in enumerate(api.children(desk)):
        if app is None:
            continue
        try:
            an = api.name(app)
        except Exception:
            continue
        for fi, fr in enumerate(api.children(app)):
            if fr is None:
                continue
            try:
                st = api.states(fr)
            except Exception:
                continue
            if 'active' in st:
                return ai, fi, an, api.name(fr), app
            if best is None and 'showing' in st and api.role(fr) in ('frame', 'window', 'dialog'):
                best = (ai, fi, an, api.name(fr), app)
    return best


def app_pid(api, app):
    try:
        return int(api.pid(app)) if hasattr(api, 'pid') else 0
    except Exception:
        return 0


def windows(api):
    out = []
    desk = api.desktop()
    for ai, app in enumerate(api.children(desk)):
        if app is None:
            continue
        try:
            an = api.name(app)
        except Exception:
            continue
        for fi, fr in enumerate(api.children(app)):
            try:
                if fr is None or api.role(fr) not in ('frame', 'window', 'dialog', 'alert', 'file chooser'):
                    continue
                st = api.states(fr)
                out.append({'app': clip(an, 40), 'title': clip(api.name(fr), 80), 'active': 'active' in st, 'id': f'a{ai}/f{fi}', 'pid': app_pid(api, app)})
            except Exception:
                continue
    return out[:60]


def tree(api, max_nodes=MAX_NODES):
    af = active_frame(api)
    if not af:
        return {'window': None, 'nodes': []}
    ai, fi, an, title, app = af
    fr = api.child(api.child(api.desktop(), ai), fi)
    w = Walker(api, max_nodes)
    w.walk(fr, f'a{ai}/f{fi}', 1)
    return {'window': {'app': clip(an, 40), 'title': clip(title, 80), 'id': f'a{ai}/f{fi}', 'pid': app_pid(api, app)}, 'nodes': w.out, 'truncated': len(w.out) >= max_nodes}


# Roles a key press activates once they have the focus (an element that has no AT-SPI action of its own).
PRESS_KEY = {'push button': 'Enter', 'link': 'Enter', 'menu item': 'Enter', 'list item': 'Enter', 'page tab': 'Enter',
             'tree item': 'Enter', 'button': 'Enter', 'check box': 'space', 'radio button': 'space', 'toggle button': 'space',
             'switch': 'space'}


def act(api, path, acc, action=''):
    """Click an element without coordinates (item 87): its own action; else the nearest ancestor's (a link's text,
    a button's label: up to 3 levels); else the focus, and for a button-like role the key that presses it (Kriya
    Host sends that key). The answer says which."""
    role = api.role(acc)
    if api.actions(acc):
        ok, used = api.do_action(acc, action)
        return {'done': ok, 'action': used, 'via': 'self'}
    parts = path.split('/')
    for up in range(1, 4):
        if len(parts) - up < 2:
            break
        anc = resolve(api, api.desktop(), '/'.join(parts[:-up]))
        if anc is None or not api.actions(anc):
            continue
        if api.role(anc) in ('frame', 'window', 'dialog', 'application', 'document web', 'document frame'):
            break
        ok, used = api.do_action(anc, '')
        return {'done': ok, 'action': used, 'via': 'parent'}
    out = {'done': bool(api.grab_focus(acc)), 'action': 'focus', 'via': 'focus'}
    if out['done'] and role in PRESS_KEY:
        out['press'] = PRESS_KEY[role]
    return out


def pointer_pos():
    """The pointer's position in screen pixels, where a client can know it (an X11 session); on Wayland no client
    can: {'x': None}. Kriya Host checks a move with it."""
    if os.environ.get('XDG_SESSION_TYPE', '') != 'x11':
        return {'x': None, 'y': None, 'why': 'wayland: no client can read the pointer'}
    try:
        import gi
        gi.require_version('Gdk', '3.0')
        from gi.repository import Gdk
        disp = Gdk.Display.get_default()
        _scr, x, y = disp.get_default_seat().get_pointer().get_position()
        return {'x': int(x), 'y': int(y)}
    except Exception as e:  # noqa: BLE001
        return {'x': None, 'y': None, 'why': clip(str(e), 80)}


def focused(api):
    """The focused element of the active window (role, name, app): kriya-host refuses typing into a password field."""
    t = tree(api, 800)
    for n in t['nodes']:
        if 'focused' in n.get('states', []):
            return {'role': n['role'], 'name': n['name'], 'id': n['id'], 'app': (t['window'] or {}).get('app', '')}
    return {'role': '', 'name': '', 'id': '', 'app': (t['window'] or {}).get('app', '')}


# ---------------------------------------------------------------- D-Bus: lock, idle, portals

class Bus:
    def __init__(self):
        from gi.repository import Gio, GLib
        self.Gio, self.GLib = Gio, GLib
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.sender = self.bus.get_unique_name()[1:].replace('.', '_')
        self.n = 0

    def call(self, dest, path, iface, method, params=None, sig=None, timeout=10000):
        GLib = self.GLib
        r = self.bus.call_sync(dest, path, iface, method, params, GLib.VariantType(sig) if sig else None, self.Gio.DBusCallFlags.NONE, timeout, None)
        return r.unpack() if r is not None else None

    def locked(self):
        for dest, path, iface in (('org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver'), ('org.freedesktop.ScreenSaver', '/org/freedesktop/ScreenSaver', 'org.freedesktop.ScreenSaver')):
            try:
                return bool(self.call(dest, path, iface, 'GetActive', None, '(b)')[0]), dest
            except Exception:
                continue
        return None, ''

    def idle_ms(self):
        try:
            return int(self.call('org.gnome.Mutter.IdleMonitor', '/org/gnome/Mutter/IdleMonitor/Core', 'org.gnome.Mutter.IdleMonitor', 'GetIdletime', None, '(t)')[0])
        except Exception:
            return None

    def request(self, iface, method, args_before, options, sig):
        """A portal call with a Request object: waits for its Response (the user's grant dialog may take a while)."""
        GLib = self.GLib
        self.n += 1
        token = f'kriya{os.getpid()}_{self.n}'
        options = dict(options)
        options['handle_token'] = GLib.Variant('s', token)
        req_path = f'/org/freedesktop/portal/desktop/request/{self.sender}/{token}'
        done = {}
        loop = GLib.MainLoop()

        def on_resp(_c, _s, _p, _i, _sig, params):
            code, results = params.unpack()
            done['code'], done['results'] = code, results
            loop.quit()

        sub = self.bus.signal_subscribe('org.freedesktop.portal.Desktop', 'org.freedesktop.portal.Request', 'Response', req_path, None, self.Gio.DBusSignalFlags.NO_MATCH_RULE, on_resp)
        try:
            params = GLib.Variant(sig, tuple(args_before) + (options,))
            self.call('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', iface, method, params, '(o)', 30000)
            GLib.timeout_add_seconds(180, loop.quit)
            loop.run()
        finally:
            self.bus.signal_unsubscribe(sub)
        if 'code' not in done:
            raise RuntimeError('the portal did not answer (no one answered its dialog within 3 minutes)')
        if done['code'] == 1:
            raise PortalDenied('the user cancelled the portal dialog')
        if done['code'] != 0:
            raise RuntimeError(f'the portal refused ({done["code"]})')
        return done['results']

    def register_app(self, app_id):
        """xdg-desktop-portal ≥ 1.19: a host app names itself, so its grant (restore token) is remembered per app."""
        try:
            self.call('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', 'org.freedesktop.host.portal.Registry', 'Register', self.GLib.Variant('(sa{sv})', (app_id, {})), None)
            return True
        except Exception:
            return False


class PortalDenied(Exception):
    pass


class Remote:
    """One RemoteDesktop + ScreenCast session (keyboard and pointer; the monitor stream for absolute moves)."""
    RD = 'org.freedesktop.portal.RemoteDesktop'
    SC = 'org.freedesktop.portal.ScreenCast'

    def __init__(self, bus):
        self.bus = bus
        self.session = None
        self.streams = []

    def start(self, token):
        GLib = self.bus.GLib
        V = GLib.Variant
        r = self.bus.request(self.RD, 'CreateSession', (), {'session_handle_token': V('s', f'kriyas{os.getpid()}')}, '(a{sv})')
        self.session = r['session_handle']
        opts = {'types': V('u', 3), 'persist_mode': V('u', 2)}  # keyboard | pointer; persist until revoked
        if token:
            opts['restore_token'] = V('s', token)
        self.bus.request(self.RD, 'SelectDevices', (self.session,), opts, '(oa{sv})')
        try:
            self.bus.request(self.SC, 'SelectSources', (self.session,), {'types': V('u', 1), 'multiple': V('b', False), 'cursor_mode': V('u', 1)}, '(oa{sv})')
        except Exception:
            pass  # without a stream: relative pointer moves only
        res = self.bus.request(self.RD, 'Start', (self.session, ''), {}, '(osa{sv})')
        self.streams = []
        for node, props in res.get('streams', []) or []:
            pos = props.get('position', (0, 0))
            size = props.get('size', (0, 0))
            self.streams.append({'node': int(node), 'x': int(pos[0]), 'y': int(pos[1]), 'w': int(size[0]), 'h': int(size[1])})
        return {'token': res.get('restore_token', '') or token or '', 'devices': int(res.get('devices', 0)), 'streams': self.streams}

    def stop(self):
        if self.session:
            try:
                self.bus.call('org.freedesktop.portal.Desktop', self.session, 'org.freedesktop.portal.Session', 'Close', None, None)
            except Exception:
                pass
        self.session = None

    def _call(self, method, sig, args):
        if not self.session:
            raise RuntimeError('no remote desktop session (portal_start first)')
        V = self.bus.GLib.Variant
        self.bus.call('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop', self.RD, method, V(sig, (self.session, {}) + tuple(args)), None)

    def pointer(self, x, y):
        if self.streams:
            s = self.streams[0]
            self._call('NotifyPointerMotionAbsolute', '(oa{sv}udd)', (s['node'], float(x - s['x']), float(y - s['y'])))
        else:
            raise RuntimeError('no screen stream: absolute pointer moves are not available')

    def button(self, button, down):
        self._call('NotifyPointerButton', '(oa{sv}iu)', (int(button), 1 if down else 0))

    def keysym(self, keysym, down):
        self._call('NotifyKeyboardKeysym', '(oa{sv}iu)', (int(keysym), 1 if down else 0))

    def scroll(self, axis, steps):
        self._call('NotifyPointerAxisDiscrete', '(oa{sv}ui)', (int(axis), int(steps)))


def keysym_of_char(ch):
    """A character → its X keysym (Latin-1 as is, everything else as a Unicode keysym)."""
    o = ord(ch)
    if ch == '\n':
        return 0xFF0D
    if ch == '\t':
        return 0xFF09
    if 0x20 <= o <= 0x7E or 0xA0 <= o <= 0xFF:
        return o
    return 0x01000000 | o


def screenshot(bus):
    GLib = bus.GLib
    r = bus.request('org.freedesktop.portal.Screenshot', 'Screenshot', ('',), {'interactive': GLib.Variant('b', False), 'modal': GLib.Variant('b', False)}, '(sa{sv})')
    uri = r.get('uri', '')
    if not uri.startswith('file://'):
        raise RuntimeError('the screenshot portal gave no file')
    path = urllib.parse.unquote(uri[len('file://'):])
    with open(path, 'rb') as f:
        data = f.read()
    try:
        os.remove(path)  # the portal saved it in Pictures: it was ours, not the user's
    except OSError:
        pass
    return {'png': base64.b64encode(data).decode('ascii'), 'bytes': len(data)}


# ---------------------------------------------------------------- the request loop

class Helper:
    def __init__(self):
        self._atspi = None
        self._bus = None
        self.remote = None
        self.lock = threading.Lock()

    @property
    def atspi(self):
        if self._atspi is None:
            self._atspi = RealAtspi()
        return self._atspi

    @property
    def bus(self):
        if self._bus is None:
            self._bus = Bus()
        return self._bus

    def handle(self, op, a):
        if op == 'hello':
            out = {'version': VERSION, 'session': os.environ.get('XDG_SESSION_TYPE', ''), 'desktop': os.environ.get('XDG_CURRENT_DESKTOP', '')}
            try:
                self.atspi
                out['atspi'] = True
            except Exception as e:
                out['atspi'] = False
                out['atspiError'] = clip(str(e), 120)
            try:
                out['idle'] = self.bus.idle_ms() is not None
                out['locked'], _ = self.bus.locked()
            except Exception as e:
                out['bus'] = clip(str(e), 120)
            return out
        if op == 'tree':
            return tree(self.atspi, int(a.get('max', MAX_NODES)))
        if op == 'windows':
            return {'windows': windows(self.atspi)}
        if op == 'focused':
            return focused(self.atspi)
        if op in ('act', 'settext', 'focusnode', 'node'):
            acc = resolve(self.atspi, self.atspi.desktop(), str(a.get('id', '')))
            if acc is None:
                raise Coded('stale', 'that element is gone (the screen changed): read it again')
            role, name = self.atspi.role(acc), self.atspi.name(acc)
            if a.get('expect_role') is not None and (role != a.get('expect_role') or clip(name) != a.get('expect_name', clip(name))):
                raise Coded('stale', 'the screen changed since it was read: read it again')
            if op == 'node':
                return {'role': role, 'name': clip(name), 'actions': self.atspi.actions(acc), 'states': sorted(self.atspi.states(acc))}
            if op == 'act':
                r = act(self.atspi, str(a.get('id', '')), acc, a.get('action', ''))
                r.update({'role': role, 'name': clip(name)})
                return r
            if op == 'settext':
                if role == 'password text':
                    raise Coded('password', 'a password field: the user types it')
                return {'done': self.atspi.set_text(acc, str(a.get('text', ''))), 'role': role, 'name': clip(name)}
            return {'done': self.atspi.grab_focus(acc), 'role': role, 'name': clip(name)}
        if op == 'pointer_pos':
            return pointer_pos()
        if op == 'locked':
            locked, src = self.bus.locked()
            return {'locked': locked, 'source': src}
        if op == 'idle':
            return {'idleMs': self.bus.idle_ms()}
        if op == 'portal_start':
            if self.remote and self.remote.session:
                return {'token': a.get('token', ''), 'streams': self.remote.streams, 'reused': True}
            if a.get('app_id'):
                self.bus.register_app(str(a['app_id']))
            self.remote = Remote(self.bus)
            try:
                return self.remote.start(str(a.get('token', '')))
            except PortalDenied as e:
                raise Coded('portal_denied', str(e))
        if op == 'portal_stop':
            if self.remote:
                self.remote.stop()
            self.remote = None
            return {'stopped': True}
        if op in ('pointer', 'button', 'keysym', 'text', 'scroll'):
            if not self.remote or not self.remote.session:
                raise Coded('no_session', 'no remote desktop session (portal_start first)')
            r = self.remote
            if op == 'pointer':
                r.pointer(float(a['x']), float(a['y']))
            elif op == 'button':
                for i in range(int(a.get('clicks', 1))):
                    r.button(int(a.get('button', 272)), True)
                    time.sleep(0.02)
                    r.button(int(a.get('button', 272)), False)
                    time.sleep(0.06)
            elif op == 'keysym':
                for k in a.get('down', []):
                    r.keysym(int(k), True)
                    time.sleep(0.01)
                for k in reversed(a.get('down', [])):
                    r.keysym(int(k), False)
                    time.sleep(0.01)
            elif op == 'text':
                for ch in str(a.get('text', '')):
                    k = keysym_of_char(ch)
                    r.keysym(k, True)
                    r.keysym(k, False)
                    time.sleep(0.008)
            elif op == 'scroll':
                if a.get('dy'):
                    r.scroll(0, int(a['dy']))
                if a.get('dx'):
                    r.scroll(1, int(a['dx']))
            return {'done': True}
        if op == 'screenshot':
            return screenshot(self.bus)
        raise Coded('bad_op', f'unknown op {clip(op, 30)}')


class Coded(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def main():
    h = Helper()
    out = sys.stdout
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid = req.get('id')
        try:
            res = h.handle(str(req.get('op', '')), req.get('args') or {})
            msg = {'id': rid, 'ok': True, 'result': res}
        except Coded as e:
            msg = {'id': rid, 'ok': False, 'code': e.code, 'error': clip(str(e), 300)}
        except Exception as e:  # noqa: BLE001 — one failed request never ends the helper
            msg = {'id': rid, 'ok': False, 'error': clip(f'{type(e).__name__}: {e}', 300)}
        out.write(json.dumps(msg) + '\n')
        out.flush()


if __name__ == '__main__':
    main()
