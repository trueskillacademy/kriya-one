package main

// tsserve: the HTTPS twins of the launchpad's agents on this machine (batch 9, item 62). A launchpad that runs with
// LP_TAILSCALE=0 and LP_HTTPS_HOST (it has no tailscale CLI of its own, e.g. in a container) asks the Kriya Host on
// the same machine to run, as this user, exactly:
//
//	tailscale serve --bg --https=<P+10000> http://127.0.0.1:<P>     (on)
//	tailscale serve --https=<P+10000> off                            (off)
//	tailscale serve status --json                                    (to look first; read-only)
//
// and nothing else: P must be an agent port (8810-8849, panels; 8910-8949, their canvas origins; this machine's owner
// may set KRIYA_HOST_SERVE_PORTS instead, or KRIYA_HOST_SERVE=0 to refuse every call), "on" never replaces another
// target on that HTTPS port and "off" only removes the mapping to http://127.0.0.1:<P>. No --yes: a command that
// would prompt fails instead. KRIYA_HOST_TAILSCALE: the CLI's path when it isn't on PATH (macOS: inside Tailscale.app).

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

const serveOffset = 10000

func tailscaleBin() string { return firstNonEmpty(os.Getenv("KRIYA_HOST_TAILSCALE"), "tailscale") }

type portRange struct{ lo, hi int }

func parseRanges(s string) ([]portRange, error) {
	var out []portRange
	for _, part := range strings.Split(s, ",") {
		part = strings.TrimSpace(part)
		lo, hi, isRange := strings.Cut(part, "-")
		a, err1 := strconv.Atoi(strings.TrimSpace(lo))
		b := a
		var err2 error
		if isRange {
			b, err2 = strconv.Atoi(strings.TrimSpace(hi))
		}
		// Unprivileged ports whose twin (+10000) is still a port.
		if err1 != nil || err2 != nil || a < 1024 || b < a || b+serveOffset > 65535 {
			return nil, fmt.Errorf("bad port range %q", part)
		}
		out = append(out, portRange{a, b})
	}
	return out, nil
}

func servePorts() ([]portRange, error) {
	return parseRanges(firstNonEmpty(os.Getenv("KRIYA_HOST_SERVE_PORTS"), "8810-8849,8910-8949"))
}

func portArg(a map[string]any) (int, error) {
	f, ok := a["port"].(float64)
	if !ok || f != float64(int(f)) || f < 1 || f > 65535 {
		return 0, fmt.Errorf("bad port %v", a["port"])
	}
	return int(f), nil
}

// serveArgs: the allowlist. The tailscale arguments for this action on this agent port, or why not.
func serveArgs(action string, port int) ([]string, error) {
	ranges, err := servePorts()
	if err != nil {
		return nil, err
	}
	in := false
	for _, r := range ranges {
		in = in || (port >= r.lo && port <= r.hi)
	}
	if !in {
		return nil, fmt.Errorf("port %d is not an agent port (%s)", port, firstNonEmpty(os.Getenv("KRIYA_HOST_SERVE_PORTS"), "8810-8849,8910-8949"))
	}
	https := "--https=" + strconv.Itoa(port+serveOffset)
	switch action {
	case "on":
		return []string{"serve", "--bg", https, "http://127.0.0.1:" + strconv.Itoa(port)}, nil
	case "off":
		return []string{"serve", https, "off"}, nil
	}
	return nil, fmt.Errorf("unknown serve action %q", action)
}

// serveStatus: {https port: the "/" proxy target} for this node, from `tailscale serve status --json`.
func serveStatus() (map[int]string, error) {
	r := run(20*time.Second, "", tailscaleBin(), "serve", "status", "--json")
	if r.Code != 0 {
		return nil, fmt.Errorf("tailscale serve status: %s", strings.TrimSpace(firstNonEmpty(r.Stderr, r.Stdout, "exit "+strconv.Itoa(r.Code))))
	}
	var cfg struct {
		Web map[string]struct {
			Handlers map[string]struct{ Proxy string }
		}
	}
	if s := strings.TrimSpace(r.Stdout); s != "" {
		if err := json.Unmarshal([]byte(s), &cfg); err != nil {
			return nil, fmt.Errorf("tailscale serve status: %v", err)
		}
	}
	out := map[int]string{}
	for hostport, web := range cfg.Web {
		i := strings.LastIndex(hostport, ":")
		p, err := strconv.Atoi(hostport[i+1:])
		if i < 0 || err != nil {
			continue
		}
		target := "(another handler)"
		if h, ok := web.Handlers["/"]; ok && len(web.Handlers) == 1 {
			target = strings.TrimSuffix(h.Proxy, "/")
		}
		out[p] = target
	}
	return out, nil
}

func opTsServe(a map[string]any) (any, error) {
	if os.Getenv("KRIYA_HOST_SERVE") == "0" {
		return nil, errors.New("tailscale serve is turned off on this machine (KRIYA_HOST_SERVE=0)")
	}
	action := sArg(a, "action")
	port, err := portArg(a)
	if err != nil {
		return nil, err
	}
	check := action
	if check == "status" {
		check = "off" // the same port rules
	}
	args, err := serveArgs(check, port)
	if err != nil {
		return nil, err
	}
	if _, err := exec.LookPath(tailscaleBin()); err != nil {
		return nil, errors.New("the tailscale CLI is not installed on this machine")
	}
	cur, err := serveStatus()
	if err != nil {
		return nil, err
	}
	https := port + serveOffset
	want := "http://127.0.0.1:" + strconv.Itoa(port)
	have, busy := cur[https]
	switch action {
	case "status":
		var target any
		if busy {
			target = have
		}
		return map[string]any{"port": port, "https": https, "target": target, "ours": have == want}, nil
	case "on":
		if have == want {
			return map[string]any{"state": "already", "https": https}, nil
		}
		if busy {
			return nil, fmt.Errorf("https port %d already serves %s: left alone", https, have)
		}
	case "off":
		if !busy {
			return map[string]any{"state": "absent", "https": https}, nil
		}
		if have != want {
			return nil, fmt.Errorf("https port %d serves %s, not %s: left alone", https, have, want)
		}
	}
	r := run(30*time.Second, "", tailscaleBin(), args...)
	if r.Code != 0 {
		return nil, fmt.Errorf("tailscale %s: %s", strings.Join(args, " "), strings.TrimSpace(firstNonEmpty(r.Stderr, r.Stdout, "exit "+strconv.Itoa(r.Code))))
	}
	return map[string]any{"state": action, "https": https}, nil
}
