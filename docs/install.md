# Installing Kriya One

<!-- NAT-LNX1: this file holds only the Linux sandbox section on this branch. NAT-INST1 writes the rest of
     docs/install.md: when merging, keep NAT-INST1's file and put this section in its Linux part. -->

## Linux: Ubuntu 24.04 and later (Kriya's sandbox and AppArmor)

Kriya runs every AI assistant (Claude Code, Codex, Antigravity, OpenCode, the open-source ones) and every command
they run inside a sandbox: on Linux that is **bubblewrap** (`bwrap`) with a seccomp filter. Kriya never runs an
assistant without it.

Ubuntu 24.04 and later set `kernel.apparmor_restrict_unprivileged_userns = 1`. That stops programs without an
AppArmor profile from creating the user namespace bubblewrap needs, so bubblewrap fails with:

```
bwrap: setting up uid map: Permission denied
bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted
```

and on a default Ubuntu desktop Kriya can't chat until this is allowed for Kriya.

### The fix (one time, needs your password once)

```sh
sudo sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-enable
```

(Kriya's setup page and **Settings → Security & logins → Protection** show this command with the exact path of your
install, and a **Check again** button.) It:

1. copies the system's `/usr/bin/bwrap` to **`/usr/local/libexec/kriya-one/bwrap`**, owned by root (only the
   system's own root-owned bwrap is ever copied, never one from your PATH);
2. writes **`/etc/apparmor.d/kriya-bwrap`**, which allows user namespaces for that one path only:

   ```
   abi <abi/4.0>,
   include <tunables/global>

   profile kriya-bwrap /usr/local/libexec/kriya-one/bwrap flags=(unconfined) {
     userns,

     include if exists <local/kriya-bwrap>
   }
   ```

3. checks it with `apparmor_parser -Q` and loads it with `apparmor_parser -r`, then tries bubblewrap as you.

Running it again is safe: unchanged files are left as they are and the profile is loaded again. Then press
**Check again** in Kriya (or restart Kriya One). The installer (`install.sh`, `kriya-native.sh install`) explains
this and asks before running `sudo`; it never does it silently. `KRIYA_SANDBOX_ENABLE=yes|no` answers that question
for unattended installs.

### Why a copy, and not a profile for /usr/bin/bwrap

Ubuntu's own answer (`bwrap-userns-restrict`) puts a profile on the system `/usr/bin/bwrap`. That loosens bwrap for
**every** program that uses it. Kriya's profile attaches only to Kriya's own copy, so the rest of the computer keeps
the restriction. The copy is root-owned in a root-owned folder: the profile attaches by path, so nobody but root can
put something else there (Kriya ignores the copy if it is not root-owned).

The trade-off: the copy does not update when `apt` updates bubblewrap. Run `sandbox-enable` again after a bubblewrap
update to refresh it. bubblewrap is LGPL-2.0-or-later; Kriya does not ship it, the copy is made on your computer
from your distribution's package.

### Check, and remove

```sh
sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-status          # the switch, the bwrap in use, the profile, a real test
sudo sh ~/Kriya/app/current/deploy/one/kriya-native.sh sandbox-disable    # unload and remove the profile and the copy
```

Uninstalling the last Kriya One instance offers `sandbox-disable` (and asks first); with other instances on the
computer the profile is kept for them.

### Meanwhile

Setup, Settings, signing in to your AI accounts, voice set-up and your files all work. Chats and workers start as
soon as the sandbox works. `KRIYA_NATIVE_GUARD=unguarded` (or `kriya-native.sh install --unguarded`) runs them
without the sandbox instead; that is your explicit choice and Settings says so.
