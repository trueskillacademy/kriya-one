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
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const (
	serveOffset         = 10000
	tailscaleAdminDNS   = "https://login.tailscale.com/admin/dns"
	tailscaleDownload   = "https://tailscale.com/download"
)

// findTailscaleIn locates the tailscale CLI: an explicit env path first (never falls through when set, so tests and
// custom setups stay deterministic), then PATH, then the given fallback paths (macOS App Store Tailscale.app).
func findTailscaleIn(envPath string, candidates []string) (string, bool) {
	if envPath != "" {
		if p, err := exec.LookPath(envPath); err == nil {
			return p, true
		}
		if st, err := os.Stat(envPath); err == nil && !st.IsDir() {
			return envPath, true
		}
		return envPath, false
	}
	if p, err := exec.LookPath("tailscale"); err == nil {
		return p, true
	}
	for _, c := range candidates {
		if c == "" {
			continue
		}
		if st, err := os.Stat(c); err == nil && !st.IsDir() && (runtime.GOOS == "windows" || st.Mode()&0o111 != 0) {
			return c, true
		}
	}
	return "tailscale", false
}

func defaultTailscaleCandidates() []string {
	if runtime.GOOS == "darwin" {
		h, _ := os.UserHomeDir()
		out := []string{
			"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
			"/opt/homebrew/bin/tailscale",
			"/usr/local/bin/tailscale",
		}
		if h != "" {
			out = append([]string{filepath.Join(h, "Applications", "Tailscale.app", "Contents", "MacOS", "Tailscale")}, out...)
		}
		return out
	}
	return nil
}

func resolveTailscaleBin() (string, bool) {
	return findTailscaleIn(os.Getenv("KRIYA_HOST_TAILSCALE"), defaultTailscaleCandidates())
}

func tailscaleBin() string {
	b, _ := resolveTailscaleBin()
	return b
}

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
func serveStatus(bin string) (map[int]string, error) {
	r := run(20*time.Second, "", bin, "serve", "status", "--json")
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

type tsSelfInfo struct {
	running        bool
	backendState   string
	dnsName        string
	magicDnsKnown  bool
	magicDns       bool
	certsKnown     bool
	certDomains    []string
	errMsg         string
}

func tailscaleSelfStatus(bin string) tsSelfInfo {
	r := run(15*time.Second, "", bin, "status", "--self", "--json")
	if r.Code != 0 {
		return tsSelfInfo{errMsg: strings.TrimSpace(firstNonEmpty(r.Stderr, r.Stdout, "exit "+strconv.Itoa(r.Code)))}
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(r.Stdout), &raw); err != nil {
		return tsSelfInfo{errMsg: err.Error()}
	}
	var st struct {
		BackendState string `json:"BackendState"`
		Self         *struct {
			DNSName string `json:"DNSName"`
		} `json:"Self"`
		CurrentTailnet *struct {
			MagicDNSEnabled *bool `json:"MagicDNSEnabled"`
		} `json:"CurrentTailnet"`
		CertDomains []string `json:"CertDomains"`
	}
	if err := json.Unmarshal([]byte(r.Stdout), &st); err != nil {
		return tsSelfInfo{errMsg: err.Error()}
	}
	info := tsSelfInfo{backendState: st.BackendState, certDomains: st.CertDomains}
	if st.Self != nil {
		info.dnsName = strings.TrimSuffix(strings.TrimSpace(st.Self.DNSName), ".")
	}
	info.running = st.BackendState == "Running" && info.dnsName != ""
	if st.CurrentTailnet != nil && st.CurrentTailnet.MagicDNSEnabled != nil {
		info.magicDnsKnown = true
		info.magicDns = *st.CurrentTailnet.MagicDNSEnabled
	}
	if _, ok := raw["CertDomains"]; ok || st.CurrentTailnet != nil {
		info.certsKnown = true
	}
	return info
}

func localPortFree(p int) bool {
	ln, err := net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(p))
	if err != nil {
		return false
	}
	_ = ln.Close()
	return true
}

func isOurPair(cur map[int]string, httpsPort, port int) bool {
	wantPanel := "http://127.0.0.1:" + strconv.Itoa(port)
	wantCanvas := "http://127.0.0.1:" + strconv.Itoa(port+100)
	return cur[httpsPort] == wantPanel && cur[httpsPort+100] == wantCanvas
}

// pickHttpsPort: reuse our existing pair (savedHttpsPort or port+10000), else port+10000 if free, else first free pair H, H+100 from 18000..19899.
func pickHttpsPort(cur map[int]string, port, savedHttpsPort int) (int, bool) {
	if savedHttpsPort > 1024 && savedHttpsPort < 65436 && isOurPair(cur, savedHttpsPort, port) {
		return savedHttpsPort, true
	}
	def := port + serveOffset
	if isOurPair(cur, def, port) {
		return def, true
	}
	free := func(h int) bool {
		_, b1 := cur[h]
		_, b2 := cur[h+100]
		return !b1 && !b2 && localPortFree(h) && localPortFree(h+100)
	}
	if free(def) {
		return def, true
	}
	for h := 18000; h <= 19899; h++ {
		if free(h) {
			return h, true
		}
	}
	return 0, false
}

func classifyServeErr(msg string) string {
	low := strings.ToLower(msg)
	if strings.Contains(low, "login.tailscale.com/admin/dns") ||
		strings.Contains(low, "magicdns") ||
		(strings.Contains(low, "https") && (strings.Contains(low, "not enabled") || strings.Contains(low, "enable") || strings.Contains(low, "cert"))) {
		return "needs_https_certs"
	}
	if strings.Contains(low, "--operator") || strings.Contains(low, "access denied") || strings.Contains(low, "permission denied") {
		return "needs_operator"
	}
	return "error"
}

func opPhoneAccess(action string, port int, a map[string]any) (any, error) {
	// Both panel port and canvas port (port+100) must be allowlisted agent ports.
	if _, err := serveArgs("on", port); err != nil {
		return nil, err
	}
	if _, err := serveArgs("on", port+100); err != nil {
		return nil, err
	}
	savedHttps := 0
	if f, ok := a["httpsPort"].(float64); ok && f == float64(int(f)) && f > 1024 && f < 65436 {
		savedHttps = int(f)
	}
	bin, ok := resolveTailscaleBin()
	if !ok {
		return map[string]any{
			"ok":          false,
			"state":       "no_cli",
			"adminUrl":    tailscaleAdminDNS,
			"downloadUrl": tailscaleDownload,
		}, nil
	}
	if action == "phone_off" {
		cur, err := serveStatus(bin)
		if err != nil {
			return map[string]any{"ok": false, "state": "error", "error": err.Error()}, nil
		}
		hp := savedHttps
		if hp == 0 || !isOurPair(cur, hp, port) {
			hp = port + serveOffset
		}
		wantPanel := "http://127.0.0.1:" + strconv.Itoa(port)
		wantCanvas := "http://127.0.0.1:" + strconv.Itoa(port+100)
		for _, pair := range [][2]any{{hp, wantPanel}, {hp + 100, wantCanvas}} {
			p := pair[0].(int)
			want := pair[1].(string)
			if cur[p] == want {
				r := run(30*time.Second, "", bin, "serve", "--https="+strconv.Itoa(p), "off")
				if r.Code != 0 {
					msg := strings.TrimSpace(firstNonEmpty(r.Stderr, r.Stdout, "exit "+strconv.Itoa(r.Code)))
					return map[string]any{"ok": false, "state": classifyServeErr(msg), "error": msg}, nil
				}
			}
		}
		return map[string]any{"ok": true, "state": "off"}, nil
	}

	self := tailscaleSelfStatus(bin)
	if !self.running {
		return map[string]any{
			"ok":           false,
			"state":        "not_running",
			"cli":          bin,
			"backendState": self.backendState,
			"error":        self.errMsg,
			"adminUrl":     tailscaleAdminDNS,
		}, nil
	}
	if (self.magicDnsKnown && !self.magicDns) || (self.certsKnown && len(self.certDomains) == 0) {
		return map[string]any{
			"ok":          false,
			"state":       "needs_https_certs",
			"cli":         bin,
			"dnsName":     self.dnsName,
			"magicDns":    !self.magicDnsKnown || self.magicDns,
			"certDomains": self.certDomains,
			"adminUrl":    tailscaleAdminDNS,
		}, nil
	}
	cur, err := serveStatus(bin)
	if err != nil {
		return map[string]any{"ok": false, "state": classifyServeErr(err.Error()), "cli": bin, "dnsName": self.dnsName, "error": err.Error(), "adminUrl": tailscaleAdminDNS}, nil
	}
	servingPort := 0
	if savedHttps > 0 && isOurPair(cur, savedHttps, port) {
		servingPort = savedHttps
	} else if isOurPair(cur, port+serveOffset, port) {
		servingPort = port + serveOffset
	}
	if action == "phone_status" {
		res := map[string]any{
			"ok":          true,
			"state":       "ready",
			"cli":         bin,
			"dnsName":     self.dnsName,
			"magicDns":    true,
			"certDomains": self.certDomains,
			"serving":     servingPort > 0,
			"adminUrl":    tailscaleAdminDNS,
		}
		if servingPort > 0 {
			res["state"] = "on"
			res["httpsPort"] = servingPort
			res["canvasHttpsPort"] = servingPort + 100
			res["url"] = fmt.Sprintf("https://%s:%d", self.dnsName, servingPort)
		}
		return res, nil
	}

	// phone_on: pick free pair (never touching another target), run tailscale serve for panel + canvas.
	hp, found := pickHttpsPort(cur, port, savedHttps)
	if !found {
		return map[string]any{
			"ok":       false,
			"state":    "port_busy",
			"dnsName":  self.dnsName,
			"error":    "no free HTTPS port pair for tailscale serve",
			"adminUrl": tailscaleAdminDNS,
		}, nil
	}
	for _, pair := range [][2]int{{hp, port}, {hp + 100, port + 100}} {
		hport, targetPort := pair[0], pair[1]
		want := "http://127.0.0.1:" + strconv.Itoa(targetPort)
		if cur[hport] == want {
			continue
		}
		r := run(30*time.Second, "", bin, "serve", "--bg", "--https="+strconv.Itoa(hport), want)
		if r.Code != 0 {
			msg := strings.TrimSpace(firstNonEmpty(r.Stderr, r.Stdout, "exit "+strconv.Itoa(r.Code)))
			return map[string]any{
				"ok":       false,
				"state":    classifyServeErr(msg),
				"cli":      bin,
				"dnsName":  self.dnsName,
				"error":    msg,
				"adminUrl": tailscaleAdminDNS,
			}, nil
		}
	}
	return map[string]any{
		"ok":              true,
		"state":           "on",
		"cli":             bin,
		"dnsName":         self.dnsName,
		"httpsPort":       hp,
		"canvasHttpsPort": hp + 100,
		"url":             fmt.Sprintf("https://%s:%d", self.dnsName, hp),
		"adminUrl":        tailscaleAdminDNS,
	}, nil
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
	if action == "phone_status" || action == "phone_on" || action == "phone_off" {
		return opPhoneAccess(action, port, a)
	}
	check := action
	if check == "status" {
		check = "off" // the same port rules
	}
	args, err := serveArgs(check, port)
	if err != nil {
		return nil, err
	}
	bin, ok := resolveTailscaleBin()
	if !ok {
		return nil, errors.New("the tailscale CLI is not installed on this machine")
	}
	cur, err := serveStatus(bin)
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
	r := run(30*time.Second, "", bin, args...)
	if r.Code != 0 {
		return nil, fmt.Errorf("tailscale %s: %s", strings.Join(args, " "), strings.TrimSpace(firstNonEmpty(r.Stderr, r.Stdout, "exit "+strconv.Itoa(r.Code))))
	}
	return map[string]any{"state": action, "https": https}, nil
}
