# test/real-env: the REAL-ENV tier

These tests run the **packaged Kriya One Lab** on a real machine with the real harnesses and sign-ins. They are not
part of `npm test`. See `docs/testing/real-env.md` for what the Lab is, how to build it, how to run the tier and what
stays manual.

```
run.mjs            the runner: install + launch the Lab, start the sidecar, sign in, run a tier, write REPORT.md
host-task.sh       the Mac and the Linux test server host task (wraps run.mjs)
host-task.ps1      the oldwindows host task
sidecar/           the Lab control sidecar (shipped inside Lab builds as lab/sidecar; run from a copy in
                   ~/KriyaLab/lab-control/sidecar): 127.0.0.1, bearer token in ~/KriyaLab/lab-control/token (0600)
lib/lab.mjs        the sidecar client + record(), shot(), realTurn() (budgeted), masterOn(), needs()
lib/budget.mjs     REAL_ENV_TOKENS / REAL_ENV_BUDGET_USD / REAL_ENV_TOKEN_BUDGET
lib/fixtures.mjs   RE-00's release twin (instance re00, a free port from 8850, ~/KriyaLab/re00)
lib/build-linux.mjs  the Linux run mode's Lab / release folders, built from a checkout + the pinned Electron zip
p0/                the P0 tests, run in name order (RE-00 first)
```

Rules the tests keep:

- They touch only `~/KriyaLab`, the `lab` and `re00` instances, the `kriya-one-lab` tmux socket, and the throwaway
  homes in `~/KriyaLab/throwaway`. Never `~/Kriya`, the `assistant` instance, or a person's sign-in.
- Credential stores are listed by name only.
- A machine that can't run a check skips it with the reason.
