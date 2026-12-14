package main

// NAT-SEC5 · A job never carries this Kriya Host's home as KRIYA_HOST_HOME.
//
// A Claude job needs its Kriya Host's folder for the Stop hook (R14: else the hook checks HW_STATE against
// ~/.kriya-host/jobs and the turn never ends, for a second Kriya Host). It used to get it as KRIYA_HOST_HOME, so every
// command in the job inherited it, and a `kriya-host join` or install.sh run there (for a test Kriya, 14 Dec 2026)
// rewrote the machine's real Kriya Host. Now it gets KRIYA_HOST_JOB_HOME, which only `kriya-host hook` reads; and
// join / uninstall run inside a job refuse the Kriya Host that runs that job unless KRIYA_HOST_HOME_EXPLICIT=1.

import (
	"fmt"
	"os"
	"path/filepath"
)

const jobHomeVar = "KRIYA_HOST_JOB_HOME"

// claudeJobEnv: a Claude job's environment: the clean job env, its state folder, and its Kriya Host for the hook.
func claudeJobEnv(dir string) []string {
	return append(jobEnv(), "HW_STATE="+dir, jobHomeVar+"="+baseDir())
}

// hookHome: `kriya-host hook` in a job runs as the Kriya Host that started it (KRIYA_HOST_JOB_HOME), unless the hook's
// command names one (KRIYA_HOST_HOME=… kriya-host hook, as Kriya One writes it).
func hookHome() {
	if os.Getenv("KRIYA_HOST_HOME") != "" {
		return
	}
	if h := os.Getenv(jobHomeVar); filepath.IsAbs(h) {
		os.Setenv("KRIYA_HOST_HOME", h)
	}
}

// jobHostHome: the folder of the Kriya Host whose job this process runs in (HW_STATE is <home>/jobs/<job>, or
// KRIYA_HOST_JOB_HOME), else "".
func jobHostHome() string {
	if s := os.Getenv("HW_STATE"); filepath.IsAbs(s) {
		for p := filepath.Clean(s); p != filepath.Dir(p); p = filepath.Dir(p) {
			if filepath.Base(p) == "jobs" {
				return filepath.Dir(p)
			}
		}
	}
	if h := os.Getenv(jobHomeVar); filepath.IsAbs(h) {
		return filepath.Clean(h)
	}
	return ""
}

func samePath(a, b string) bool {
	if r, err := filepath.EvalSymlinks(a); err == nil {
		a = r
	}
	if r, err := filepath.EvalSymlinks(b); err == nil {
		b = r
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

// refuseOwnJobHost: an error when this runs inside a job and would act on (join, uninstall) the Kriya Host that runs
// that job, without KRIYA_HOST_HOME_EXPLICIT=1.
func refuseOwnJobHost(what string) error {
	if os.Getenv("KRIYA_HOST_HOME_EXPLICIT") == "1" {
		return nil
	}
	jh := jobHostHome()
	if jh == "" || !samePath(baseDir(), jh) {
		return nil
	}
	return fmt.Errorf("this runs inside a job of the Kriya Host in %s: %s here would change that Kriya Host (its key, config and service). "+
		"For a separate Kriya Host (a test one) set KRIYA_HOST_HOME to a folder of its own (and KRIYA_HOST_UNIT); "+
		"to %s this one on purpose, set KRIYA_HOST_HOME_EXPLICIT=1", jh, what, what)
}
