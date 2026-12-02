#!/usr/bin/env python3
"""A virtual presenter for test/clicker-host-browser.test.ts: a uinput keyboard named like a Norwii N9S, with a
made-up USB id (3243:0122 is invented for the test, not a real Norwii id). Runs as root in a privileged container
(/dev from the host). Commands on stdin, one per line; answers on stdout:

  (start)            "ready <eventN>" once the device exists
  grabbed            "grabbed yes|no": EVIOCGRAB from here fails with EBUSY while another program (kriya-host) holds it
  key NAME           press and release (KEY_PAGEDOWN, …): "sent NAME"; refused ("refused") unless the device is held
  leaked             "leaked N": key events a plain reader of the node got (0 while kriya-host holds it)
  quit               destroy the device

A key is only sent once the device is verified held by someone else, so nothing reaches the desktop session.
"""

import errno
import fcntl
import glob
import os
import struct
import sys
import time

EV_SYN, EV_KEY = 0, 1
KEYS = {"KEY_ESC": 1, "KEY_TAB": 15, "KEY_ENTER": 28, "KEY_B": 48, "KEY_DOT": 52, "KEY_F5": 63, "KEY_PAGEUP": 104,
        "KEY_PAGEDOWN": 109, "KEY_VOLUMEDOWN": 114, "KEY_VOLUMEUP": 115}
UI_SET_EVBIT, UI_SET_KEYBIT, UI_DEV_CREATE, UI_DEV_DESTROY = 0x40045564, 0x40045565, 0x5501, 0x5502
EVIOCGRAB = 0x40044590
NAME = b"Norwii N9S Keyboard (Kriya test, virtual)"


def ev(t, c, v):
    return struct.pack("llHHi", 0, 0, t, c, v)


def say(s):
    sys.stdout.write(s + "\n")
    sys.stdout.flush()


fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
for c in KEYS.values():
    fcntl.ioctl(fd, UI_SET_KEYBIT, c)
# struct uinput_user_dev: name[80], input_id {bustype USB=3, vendor, product, version}, ff_effects_max, abs arrays.
os.write(fd, struct.pack("80sHHHHi", NAME, 0x03, 0x3243, 0x0122, 1, 0) + b"\0" * (4 * 64 * 4))
fcntl.ioctl(fd, UI_DEV_CREATE)
node = None
for _ in range(50):
    for d in glob.glob("/sys/class/input/event*"):
        try:
            if open(d + "/device/name", "rb").read().strip() == NAME:
                node = os.path.basename(d)
        except OSError:
            pass
    if node and os.path.exists("/dev/input/" + node):
        break
    time.sleep(0.1)
reader = os.open("/dev/input/" + node, os.O_RDONLY | os.O_NONBLOCK)
leaked = 0


def held():
    """True when another fd holds the grab (ours then fails with EBUSY)."""
    probe = os.open("/dev/input/" + node, os.O_RDONLY | os.O_NONBLOCK)
    try:
        fcntl.ioctl(probe, EVIOCGRAB, 1)
        fcntl.ioctl(probe, EVIOCGRAB, 0)
        return False
    except OSError as e:
        return e.errno == errno.EBUSY
    finally:
        os.close(probe)


def drain():
    global leaked
    while True:
        try:
            b = os.read(reader, 24 * 64)
        except BlockingIOError:
            return
        for i in range(len(b) // 24):
            _, _, t, _, _ = struct.unpack_from("llHHi", b, i * 24)
            if t == EV_KEY:
                leaked += 1


say("ready " + node)
try:
    for line in sys.stdin:
        cmd = line.split()
        if not cmd:
            continue
        if cmd[0] == "quit":
            break
        if cmd[0] == "grabbed":
            say("grabbed " + ("yes" if held() else "no"))
        elif cmd[0] == "key":
            if not held():
                say("refused")
                continue
            c = KEYS[cmd[1]]
            os.write(fd, ev(EV_KEY, c, 1) + ev(EV_SYN, 0, 0))
            time.sleep(0.05)
            os.write(fd, ev(EV_KEY, c, 0) + ev(EV_SYN, 0, 0))
            say("sent " + cmd[1])
        elif cmd[0] == "leaked":
            time.sleep(0.1)
            drain()
            say("leaked %d" % leaked)
finally:
    os.close(reader)
    fcntl.ioctl(fd, UI_DEV_DESTROY)
    os.close(fd)
    say("destroyed")
