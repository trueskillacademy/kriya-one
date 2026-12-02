#!/usr/bin/env python3
"""A virtual air mouse for test/clicker-host-browser.test.ts (0.4.5 N6): a uinput pointer (REL_X / REL_Y, BTN_LEFT,
BTN_RIGHT) named like a Norwii N9S's mouse node, with a made-up USB id (3243:0123 is invented for the test). Runs as
root in a privileged container (/dev from the host). Commands on stdin, one per line; answers on stdout:

  (start)     "ready <eventN>" once the device exists
  grabbed     "grabbed yes|no": another program (kriya-host) holds the node (EVIOCGRAB from here fails with EBUSY)
  out         finds kriya-host's virtual mouse ("Kriya Host clicker pointer") and holds it itself, so what kriya-host
              passes through reaches no desktop on this machine: "out <eventM>" or "out none"
  click       BTN_LEFT press and release: "sent click"
  rclick      BTN_RIGHT press and release: "sent rclick"
  move        REL_X 3, REL_Y -2: "sent move"
  seen        what came out of kriya-host's virtual mouse so far: "seen dx=… dy=… left=… right=…"
  leaked      "leaked N": events a plain reader of our own node got (0 while kriya-host holds it)
  quit        destroy the device

Every event is refused ("refused") unless our node is held by kriya-host and its virtual mouse by us, so nothing
reaches the desktop session.
"""

import errno
import fcntl
import glob
import os
import struct
import sys
import time

EV_SYN, EV_KEY, EV_REL = 0, 1, 2
BTN_LEFT, BTN_RIGHT = 0x110, 0x111
REL_X, REL_Y = 0, 1
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_RELBIT, UI_DEV_CREATE, UI_DEV_DESTROY = 0x40045564, 0x40045565, 0x40045566, 0x5501, 0x5502
EVIOCGRAB = 0x40044590
NAME = b"Norwii N9S Mouse (Kriya test, virtual)"
OUT_NAME = b"Kriya Host clicker pointer"


def ev(t, c, v):
    return struct.pack("llHHi", 0, 0, t, c, v)


def say(s):
    sys.stdout.write(s + "\n")
    sys.stdout.flush()


def find(name):
    for d in glob.glob("/sys/class/input/event*"):
        try:
            if open(d + "/device/name", "rb").read().strip() == name and os.path.exists("/dev/input/" + os.path.basename(d)):
                return os.path.basename(d)
        except OSError:
            pass
    return None


fd = os.open("/dev/uinput", os.O_WRONLY | os.O_NONBLOCK)
fcntl.ioctl(fd, UI_SET_EVBIT, EV_KEY)
fcntl.ioctl(fd, UI_SET_EVBIT, EV_REL)
for b in (BTN_LEFT, BTN_RIGHT):
    fcntl.ioctl(fd, UI_SET_KEYBIT, b)
for r in (REL_X, REL_Y):
    fcntl.ioctl(fd, UI_SET_RELBIT, r)
os.write(fd, struct.pack("80sHHHHi", NAME, 0x03, 0x3243, 0x0123, 1, 0) + b"\0" * (4 * 64 * 4))
fcntl.ioctl(fd, UI_DEV_CREATE)
node = None
for _ in range(50):
    node = find(NAME)
    if node:
        break
    time.sleep(0.1)
reader = os.open("/dev/input/" + node, os.O_RDONLY | os.O_NONBLOCK)
out = None
seen = {"dx": 0, "dy": 0, "left": 0, "right": 0}
leaked = 0


def held(n):
    probe = os.open("/dev/input/" + n, os.O_RDONLY | os.O_NONBLOCK)
    try:
        fcntl.ioctl(probe, EVIOCGRAB, 1)
        fcntl.ioctl(probe, EVIOCGRAB, 0)
        return False
    except OSError as e:
        return e.errno == errno.EBUSY
    finally:
        os.close(probe)


def drain_out():
    while out is not None:
        try:
            b = os.read(out, 24 * 64)
        except BlockingIOError:
            return
        for i in range(len(b) // 24):
            _, _, t, c, v = struct.unpack_from("llHHi", b, i * 24)
            if t == EV_REL and c == REL_X:
                seen["dx"] += v
            elif t == EV_REL and c == REL_Y:
                seen["dy"] += v
            elif t == EV_KEY and c == BTN_LEFT:
                seen["left"] += 1
            elif t == EV_KEY and c == BTN_RIGHT:
                seen["right"] += 1


def drain_own():
    global leaked
    while True:
        try:
            b = os.read(reader, 24 * 64)
        except BlockingIOError:
            return
        leaked += sum(1 for i in range(len(b) // 24) if struct.unpack_from("llHHi", b, i * 24)[2] != EV_SYN)


def send(*evs):
    os.write(fd, b"".join(ev(*e) for e in evs) + ev(EV_SYN, 0, 0))


say("ready " + node)
try:
    for line in sys.stdin:
        cmd = line.split()
        if not cmd:
            continue
        if cmd[0] == "quit":
            break
        if cmd[0] == "grabbed":
            say("grabbed " + ("yes" if held(node) else "no"))
        elif cmd[0] == "out":
            n = None
            for _ in range(50):
                n = find(OUT_NAME)
                if n:
                    break
                time.sleep(0.1)
            if n and out is None:
                out = os.open("/dev/input/" + n, os.O_RDONLY | os.O_NONBLOCK)
                fcntl.ioctl(out, EVIOCGRAB, 1)
            say("out " + (n or "none"))
        elif cmd[0] in ("click", "rclick", "move"):
            if out is None or not held(node):
                say("refused")
                continue
            if cmd[0] == "move":
                send((EV_REL, REL_X, 3), (EV_REL, REL_Y, -2))
            else:
                b = BTN_LEFT if cmd[0] == "click" else BTN_RIGHT
                send((EV_KEY, b, 1))
                time.sleep(0.08)
                send((EV_KEY, b, 0))
            say("sent " + cmd[0])
        elif cmd[0] == "seen":
            time.sleep(0.3)
            drain_out()
            say("seen dx=%d dy=%d left=%d right=%d" % (seen["dx"], seen["dy"], seen["left"], seen["right"]))
        elif cmd[0] == "leaked":
            time.sleep(0.1)
            drain_own()
            say("leaked %d" % leaked)
finally:
    os.close(reader)
    if out is not None:
        os.close(out)
    fcntl.ioctl(fd, UI_DEV_DESTROY)
    os.close(fd)
    say("destroyed")
