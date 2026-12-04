//go:build linux

package main

// HS1 × EN1: Pi and Qwen Code turns (opEngine) start inside the machine's guard like the other engines: the plan
// beside the job's state, the harness and its runtime read-only, the job's own state (the CLI's agent dir / QWEN_HOME)
// read-write, the model endpoint in the network allow-list; SSH keys and the rest of the home refused.

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const fakeHeadlessProbe = `#!/bin/sh
[ "$1" = "--version" ] && { echo 9.9.9; exit 0; }
echo "guard=$KRIYA_GUARD proxy=${HTTPS_PROXY:+set} nodeproxy=$NODE_USE_ENV_PROXY"
cat "$HOME/.ssh/id_test" >/dev/null 2>&1 && echo LEAK-SSH || echo SSH-DENIED
ls "$HOME/notes" >/dev/null 2>&1 && echo LEAK-HOME || echo HOME-DENIED
d=${PI_CODING_AGENT_DIR:-$QWEN_HOME}
echo state > "$d/written.txt" && echo STATE-RW-OK
echo out > ./out.txt && echo JOB-RW-OK
echo "prompt=$(cat)"
`

func TestGuardPiQwenTurns(t *testing.T) {
	needLandlock(t)
	c := engineHost(t)
	h := home()
	for p, s := range map[string]string{".ssh/id_test": "SECRET-KEY", "notes/n.txt": "private"} {
		writeTok(t, filepath.Join(h, p), s, 0o600)
	}
	bin := filepath.Join(h, "fakebin")
	writeTok(t, filepath.Join(bin, "pi"), fakeHeadlessProbe, 0o755)
	writeTok(t, filepath.Join(bin, "qwen"), fakeHeadlessProbe, 0o755)
	setEngines(t, []EngineInfo{{ID: "pi", Found: true, Path: filepath.Join(bin, "pi")}, {ID: "qwen", Found: true, Path: filepath.Join(bin, "qwen")}})
	ep := map[string]any{"url": "http://192.0.2.20:8888/v1", "api": "openai", "model": "Inkling-2-Mini", "key": "sk-test"}
	guard := map[string]any{"mode": "guard", "network": "model"}
	for _, eng := range []string{"pi", "qwen"} {
		job := "hwg" + eng
		folder := filepath.Join(c.Root, "host-jobs", "g"+eng)
		ev, code, stderr := turn(t, c, map[string]any{"job": job, "engine": eng, "folder": folder, "prompt": "hello " + eng, "token": testToken, "endpoint": ep, "guard": guard})
		for _, want := range []string{"guard=landlock", "proxy=set", "nodeproxy=1", "SSH-DENIED", "HOME-DENIED", "STATE-RW-OK", "JOB-RW-OK", "prompt=hello " + eng} {
			if !strings.Contains(ev, want) {
				t.Errorf("%s: no %q in\n%s\nstderr %s (exit %s)", eng, want, ev, stderr, code)
			}
		}
		if strings.Contains(ev, "LEAK") {
			t.Errorf("%s leaked:\n%s", eng, ev)
		}
		// The plan: outside the job's state, the endpoint (not a vendor's hosts) allowed, the CLI's folder read-only.
		b, err := os.ReadFile(filepath.Join(stateRoot(), job+".guard.json"))
		if err != nil {
			t.Fatalf("%s: no guard plan: %v", eng, err)
		}
		var pl guardPlan
		_ = json.Unmarshal(b, &pl)
		if !contains(pl.Hosts, "192.0.2.20:8888") || !contains(pl.RuntimeRO, bin) || !contains(pl.Runtime, jobDir(job)) || !contains(pl.RW, folder) {
			t.Errorf("%s plan: %s", eng, b)
		}
		if strings.Contains(string(b), "sk-test") {
			t.Errorf("%s: the key is in the plan", eng)
		}
	}
}
