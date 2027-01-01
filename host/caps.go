package main

// What this machine has, reported to Kriya when it connects and every 30 s: CPU, RAM, GPUs, Docker, disk, tmux (or
// ConPTY), the job kinds it runs,
// Claude Code with whether it is signed in, and every engine on it (engines.go). The sign-in check only looks whether a login exists; it never reads it.

import (
	"bufio"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

type GPU struct {
	Name   string `json:"name"`
	MemMiB *int64 `json:"memMiB"`
}

type ClaudeInfo struct {
	Path  string `json:"path"`
	Found bool   `json:"found"`
	// tokenfile (the Claude token file has a token: claudetoken.go), credentials (~/.claude/.credentials.json exists),
	// keychain (macOS), env (a token in this service's env), launcher (--claude names a wrapper the owner set up,
	// which signs in its own way), none.
	Login string `json:"login"`
	// `claude --version` ("2.1.322"), looked up every 5 minutes; empty when it didn't answer.
	Version string `json:"version,omitempty"`
	// The Claude token file: its path, whether it is usable and why not (never its content).
	TokenFile map[string]any `json:"tokenFile,omitempty"`
}

type Caps struct {
	CPUs     int       `json:"cpus"`
	CPUModel string    `json:"cpuModel,omitempty"`
	MemTotal int64     `json:"memTotal,omitempty"`
	MemAvail int64     `json:"memAvail,omitempty"`
	GPUs     []GPU     `json:"gpus"`
	Docker   bool      `json:"docker"`
	Disk     *DiskInfo `json:"disk"`
	Tmux     bool      `json:"tmux"`
	// The job kinds this machine runs ("claude", "task"), what interactive jobs run in ("tmux", "conpty"), and the
	// shell of tasks ("sh", "powershell"). A launchpad that knows these lets jobs start without tmux (Windows).
	Jobs    []string   `json:"jobs"`
	PTY     string     `json:"pty"`
	Shell   string     `json:"shell"`
	Claude  ClaudeInfo `json:"claude"`
	Load    []float64  `json:"load,omitempty"`
	UptimeS *float64   `json:"uptimeS,omitempty"`
	// The phone bridge on this machine (phonebridge.go), when installed: service, state, one line for the user.
	PhoneBridge map[string]any `json:"phoneBridge,omitempty"`
	// Desktop control (desk.go): enabled by the machine's user, the input path, whether the portal was granted.
	Desktop map[string]any `json:"desktop,omitempty"`
	// The launchpad autoheal (lpheal.go), on the machine that runs the launchpad: state, heals, the last log lines.
	LaunchpadHeal map[string]any `json:"launchpadHeal,omitempty"`
	// Its own heartbeat (selfstats.go): memory, start, last error.
	Self map[string]any `json:"self,omitempty"`
	// The presenter this machine reads for Kriya (clicker.go): on, clicker-only, the devices held now.
	Clicker map[string]any `json:"clicker,omitempty"`
	// The coding-agent engines on this machine (engines.go): Claude Code, Codex, Antigravity, Gemini CLI.
	Engines []EngineInfo `json:"engines,omitempty"`
	// What Install can use here and the installs since this service started (harness.go, EN1).
	HarnessSetup *HarnessSetup `json:"harnessSetup,omitempty"`
	// Whether host workers here can run inside the guard, and how (sandbox.go, HS1).
	Guard *GuardInfo `json:"guard,omitempty"`
	// HW-CAP: machine health telemetry (conntrack, per-worker procs/RSS, scope availability & active limits; health.go).
	Health *MachineHealth `json:"health,omitempty"`
	// Apps made in Kriya can be put on this Mac (macapp.go): what it can build.
	Apps map[string]any `json:"apps,omitempty"`
}

type DiskInfo struct {
	Total int64 `json:"total"`
	Avail int64 `json:"avail"`
}

var slow struct {
	sync.Mutex
	at       time.Time
	gpus     []GPU
	docker   bool
	model    string
	claudeAt time.Time
	claudeOf string
	claudeV  string
}

// claudeVersion: `<path> --version` ("2.1.322 (Claude Code)" → "2.1.322"), every 5 minutes or when the path changes.
func claudeVersion(p string, found bool) string {
	slow.Lock()
	defer slow.Unlock()
	if slow.claudeOf == p && time.Since(slow.claudeAt) < 5*time.Minute {
		return slow.claudeV
	}
	v := ""
	if found {
		r := run(15*time.Second, "", p, "--version")
		if m := reVersion.FindString(r.Stdout); r.Code == 0 && m != "" {
			v = m
		}
	}
	slow.claudeAt, slow.claudeOf, slow.claudeV = time.Now(), p, v
	return v
}

var reVersion = regexp.MustCompile(`\b\d+\.\d+\.\d+\b`)

func capabilities(c *Config) Caps {
	caps := Caps{CPUs: runtime.NumCPU(), GPUs: []GPU{}, Apps: macAppCaps(c)}
	if appsOnly(c) {
		// Nothing else of this computer is told, and nothing else runs here.
		caps.Jobs, caps.Claude = []string{}, ClaudeInfo{Login: "none"}
		return caps
	}
	// GPUs, Docker and the CPU model change rarely and cost a process each: looked up every 5 minutes.
	slow.Lock()
	if time.Since(slow.at) > 5*time.Minute {
		slow.gpus, slow.docker, slow.model = gpus(), docker(), cpuModel()
		slow.at = time.Now()
	}
	caps.GPUs, caps.Docker, caps.CPUModel = slow.gpus, slow.docker, slow.model
	slow.Unlock()
	caps.MemTotal, caps.MemAvail = memory()
	caps.Disk = disk(c.Root)
	caps.PTY = ptyBackend()
	caps.Tmux = caps.PTY == "tmux"
	caps.Jobs, caps.Shell = jobKinds(), taskShellName()
	caps.Claude = claude(c)
	caps.PhoneBridge = bridgeCapsInfo()
	caps.Desktop = deskCapsInfo()
	caps.LaunchpadHeal = healCapsInfo()
	caps.Clicker = clickerCapsInfo(c)
	if clickerOnly(c) {
		caps.Jobs = []string{} // a clicker-only machine runs no jobs (dispatch refuses them too)
	}
	caps.Self = selfStats()
	caps.Engines = enginesInfo(c)
	caps.HarnessSetup = harnessSetupInfo()
	g := guardInfo()
	caps.Guard = &g
	caps.Health = machineHealthInfo(c)
	if runtime.GOOS == "linux" {
		if b, err := os.ReadFile("/proc/loadavg"); err == nil {
			for _, f := range strings.Fields(string(b))[:3] {
				v, _ := strconv.ParseFloat(f, 64)
				caps.Load = append(caps.Load, v)
			}
		}
		if b, err := os.ReadFile("/proc/uptime"); err == nil {
			if v, err := strconv.ParseFloat(strings.Fields(string(b))[0], 64); err == nil {
				caps.UptimeS = &v
			}
		}
	}
	return caps
}

func claudePath(c *Config) string {
	if c.Claude != "" {
		return c.Claude
	}
	if p, err := exec.LookPath("claude"); err == nil {
		return p
	}
	def := filepath.Join(home(), ".local", "bin", "claude")
	if runtime.GOOS == "windows" {
		// The native installer's place (npm's claude.cmd is found on the PATH above).
		def += ".exe"
	}
	// None of the owner's own: the one Kriya installed (harness.go), if any.
	if _, err := os.Stat(def); err != nil {
		if p := filepath.Join(harnessBinDir(), binName("claude")); nonEmptyFile(p) {
			return p
		}
	}
	return def
}

func claude(c *Config) ClaudeInfo {
	p := claudePath(c)
	st, err := os.Stat(p)
	ci := ClaudeInfo{Path: p, Found: err == nil && !st.IsDir() && (runtime.GOOS == "windows" || st.Mode()&0o111 != 0), Login: "none", TokenFile: tokenFileState(c)}
	ci.Version = claudeVersion(p, ci.Found)
	if l := tokenFileLogin(c); l != "" {
		ci.Login = l
	} else if _, err := os.Stat(filepath.Join(home(), ".claude", ".credentials.json")); err == nil {
		ci.Login = "credentials"
	} else if runtime.GOOS == "darwin" && exec.Command("security", "find-generic-password", "-s", "Claude Code-credentials").Run() == nil {
		// Without -w, security prints only the item's attributes (discarded): the secret is never read.
		ci.Login = "keychain"
	} else if os.Getenv("CLAUDE_CODE_OAUTH_TOKEN") != "" || os.Getenv("ANTHROPIC_API_KEY") != "" {
		ci.Login = "env"
	} else if b := strings.ToLower(filepath.Base(c.Claude)); c.Claude != "" && b != "claude" && b != "claude.exe" && b != "claude.cmd" {
		ci.Login = "launcher"
	}
	return ci
}

func gpus() []GPU {
	out := []GPU{}
	if _, err := exec.LookPath("nvidia-smi"); err != nil {
		return out
	}
	r := run(10*time.Second, "", "nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits")
	for _, line := range strings.Split(strings.TrimSpace(r.Stdout), "\n") {
		f := strings.Split(line, ",")
		if len(f) < 1 || strings.TrimSpace(f[0]) == "" {
			continue
		}
		g := GPU{Name: strings.TrimSpace(f[0])}
		if len(f) > 1 {
			if v, err := strconv.ParseInt(strings.TrimSpace(f[1]), 10, 64); err == nil {
				g.MemMiB = &v
			}
		}
		out = append(out, g)
	}
	return out
}

func docker() bool {
	if _, err := exec.LookPath("docker"); err != nil {
		return false
	}
	return run(8*time.Second, "", "docker", "info", "--format", "{{.ServerVersion}}").Code == 0
}

func cpuModel() string {
	switch runtime.GOOS {
	case "linux":
		f, err := os.Open("/proc/cpuinfo")
		if err != nil {
			return ""
		}
		defer f.Close()
		s := bufio.NewScanner(f)
		for s.Scan() {
			if k, v, ok := strings.Cut(s.Text(), ":"); ok && strings.TrimSpace(k) == "model name" {
				return strings.TrimSpace(v)
			}
		}
	case "darwin":
		return strings.TrimSpace(run(5*time.Second, "", "sysctl", "-n", "machdep.cpu.brand_string").Stdout)
	}
	return ""
}

func memory() (total, avail int64) {
	switch runtime.GOOS {
	case "linux":
		b, err := os.ReadFile("/proc/meminfo")
		if err != nil {
			return
		}
		for _, line := range strings.Split(string(b), "\n") {
			f := strings.Fields(line)
			if len(f) < 2 {
				continue
			}
			v, _ := strconv.ParseInt(f[1], 10, 64)
			switch f[0] {
			case "MemTotal:":
				total = v * 1024
			case "MemAvailable:":
				avail = v * 1024
			}
		}
	case "darwin":
		total, _ = strconv.ParseInt(strings.TrimSpace(run(5*time.Second, "", "sysctl", "-n", "hw.memsize").Stdout), 10, 64)
	case "windows":
		total, avail = memoryOS()
	}
	return
}
