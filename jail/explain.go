package main

// SB1 (0.4.16): no silent refusals. A command's error output passes through as it is; a line that says a file was
// refused (Permission denied, EACCES, EPERM, read-only) gets one more line after it, in plain words: which path, and
// either why it is protected or that file permissions (not the jail) refused it. Each one is also a "denied" event in
// the jail's log (KRIYA_JAIL_LOG), which the server reads (server/jaildeny.ts).

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

var (
	reDeniedLine = regexp.MustCompile(`(?i)(permission denied|operation not permitted|read-only file system|\bEACCES\b|\bEPERM\b|\bEROFS\b)`)
	// Absolute paths in a line: after a space, quote, bracket, = or :, up to a space, quote, colon, comma or bracket.
	rePath    = regexp.MustCompile("(?:^|[\\s'\"`‘“(\\[=:])(/[^\\s'\"`’”:,;()\\[\\]{}]+)")
	reReading = regexp.MustCompile(`(?i)(^|\s)(cat|head|tail|less|more|grep|ls|stat|file|du|find|wc|sort|diff|cmp|source|\.):|cannot open .* for reading|cannot access|cannot read|opendir|for reading|reading `)
)

// candidates: the absolute paths a line names (not / itself, /proc or /dev), in order.
func candidates(line string) []string {
	var out []string
	for _, m := range rePath.FindAllStringSubmatch(line, -1) {
		p := filepath.Clean(strings.TrimRight(m[1], "."))
		if p != "/" && !strings.HasPrefix(p, "/proc/") && !strings.HasPrefix(p, "/dev/") {
			out = append(out, p)
		}
	}
	return out
}

// deniedPath: the path a refusal line is about: a protected one it names, else the last one ("bash: line 1: X: …",
// "mv: cannot move 'a' to 'b': …" name the program or the source first). "" when it names none.
// kernelLast: the last path a line names is in /proc or /dev (another user's process, a device): that refusal is not
// the jail's file rules, so nothing is said (and never the program's own path that came first).
func kernelLast(line string) bool {
	ms := rePath.FindAllStringSubmatch(line, -1)
	if len(ms) == 0 {
		return false
	}
	last := ms[len(ms)-1][1]
	return strings.HasPrefix(last, "/proc/") || strings.HasPrefix(last, "/dev/")
}

func deniedPath(line string, pl *Plan) string {
	ps := candidates(line)
	for _, p := range ps {
		if pl.why(p) != "" {
			return p
		}
	}
	if len(ps) == 0 || kernelLast(line) {
		return ""
	}
	return ps[len(ps)-1]
}

// explainLine: the plain-words line for an error line that names a refused path, or "".
// quiet: refusals that are expected and harmless, so they are neither said nor logged. Claude Code's bash writes a
// snapshot of the shell into the session's own folder under Kriya's state (hidden from commands): it was refused
// before 0.4.16 too and Claude Code carries on without it; saying it would alert the user at every session start.
func quiet(p string) bool { return strings.Contains(p, "/shell-snapshots/") }

func explainLine(line string, pl *Plan) string {
	if !reDeniedLine.MatchString(line) {
		return ""
	}
	p := deniedPath(line, pl)
	if p == "" || quiet(p) {
		return ""
	}
	verb := "writing to"
	if reReading.MatchString(line) {
		verb = "reading"
	}
	if why := pl.why(p); why != "" {
		return fmt.Sprintf("kriya-jail: %s %s was blocked: it's protected (%s). Commands may read and write anywhere else in the container: use your folder, /shared, $APP_DATA, /tmp or $HOME.", verb, p, why)
	}
	if dir := filepath.Dir(p); holdsProtected(dir, pl) {
		return fmt.Sprintf("kriya-jail: creating %s was blocked: %s holds protected files, so nothing new can be made directly in it (its existing folders are writable: use your folder, /shared, $APP_DATA, /tmp or a folder under $HOME).", p, dir)
	}
	return fmt.Sprintf("kriya-jail: %s %s was refused by file permissions (it belongs to another user, such as root or Kriya's server), not by the jail. Commands may write anywhere their user can: your folder, /shared, $APP_DATA, /tmp or $HOME.", verb, p)
}

// holdsProtected: dir has a hidden or protected path below it (the jail grants it no rule of its own).
func holdsProtected(dir string, pl *Plan) bool {
	for _, q := range append(append([]string{}, pl.Hide...), pl.Protect...) {
		if q != dir && within(q, dir) {
			return true
		}
	}
	return false
}

// packageEnv: npm -g and pip --user install into the policy's package folder (the engines' own folders are protected),
// whose bin/ comes first on PATH.
func packageEnv(environ []string, p *Policy) []string {
	if p.Packages == "" {
		return environ
	}
	env := envMap(environ)
	home := env["HOME"]
	if home == "" {
		return environ
	}
	dir := expand(p.Packages, env, home)
	set := map[string]string{"NPM_CONFIG_PREFIX": dir, "npm_config_prefix": dir, "PYTHONUSERBASE": dir, "PIP_BREAK_SYSTEM_PACKAGES": "1"}
	path := env["PATH"]
	bin := filepath.Join(dir, "bin")
	if !strings.HasPrefix(path, bin+":") && path != bin {
		if path == "" {
			path = bin
		} else {
			path = bin + ":" + path
		}
	}
	set["PATH"] = path
	var out []string
	for _, kv := range environ {
		k, _, _ := strings.Cut(kv, "=")
		if _, ok := set[k]; !ok {
			out = append(out, kv)
		}
	}
	for k, v := range set {
		out = append(out, k+"="+v)
	}
	return out
}

// explainer: what the scanner writes and logs, line by line (partial lines are kept until their newline).
type explainer struct {
	pl      *Plan
	out     io.Writer
	audit   func(map[string]any)
	session string
	buf     []byte
	said    map[string]bool
}

func (e *explainer) feed(b []byte) {
	e.buf = append(e.buf, b...)
	for {
		i := strings.IndexByte(string(e.buf), '\n')
		if i < 0 {
			if len(e.buf) > 8192 {
				e.buf = e.buf[len(e.buf)-4096:]
			}
			return
		}
		line := string(e.buf[:i])
		e.buf = e.buf[i+1:]
		if strings.HasPrefix(line, "kriya-jail: ") {
			continue
		}
		msg := explainLine(line, e.pl)
		if msg == "" {
			continue
		}
		p := deniedPath(line, e.pl)
		if e.said[p] {
			continue
		}
		e.said[p] = true
		_, _ = io.WriteString(e.out, msg+"\n")
		if e.audit != nil {
			ev := map[string]any{"event": "denied", "kind": "file", "path": p, "line": truncate(line, 300), "message": msg}
			if why := e.pl.why(p); why != "" {
				ev["why"] = why
				ev["protected"] = true
			}
			if e.session != "" {
				ev["session"] = e.session
			}
			e.audit(ev)
		}
	}
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// isTTY: is fd a terminal (then the command keeps it: an interactive shell)?
func isTTY(f *os.File) bool {
	var t syscall.Termios
	_, _, e := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), uintptr(syscall.TCGETS), uintptr(unsafe.Pointer(&t)))
	return e == 0
}

// scanStderr: give cmd a pipe for its stderr, copied to ours as it comes and explained. Returns the function to call
// once the command has exited: it waits briefly for the rest, and when something the command left running still holds
// the pipe (a server started with &), hands the pipe to a `kriya-jail drain` that keeps copying until it closes.
func scanStderr(cmd *exec.Cmd, pl *Plan, audit func(map[string]any), session string) (func(), error) {
	r, w, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = w
	e := &explainer{pl: pl, out: os.Stderr, audit: audit, session: session, said: map[string]bool{}}
	done := make(chan bool, 1) // true: EOF (nobody holds the pipe), false: stopped by the deadline
	go func() {
		b := make([]byte, 32<<10)
		for {
			n, err := r.Read(b)
			if n > 0 {
				_, _ = os.Stderr.Write(b[:n])
				e.feed(b[:n])
			}
			if err != nil {
				done <- err == io.EOF
				return
			}
		}
	}()
	started := func() { w.Close() }
	return func() {
		started()
		select {
		case <-done:
			r.Close()
			return
		case <-time.After(150 * time.Millisecond):
		}
		_ = r.SetReadDeadline(time.Now())
		if eof := <-done; eof {
			r.Close()
			return
		}
		_ = r.SetReadDeadline(time.Time{})
		self, err := os.Executable()
		if err == nil {
			d := &exec.Cmd{Path: self, Args: []string{"kriya-jail", "drain"}, Env: os.Environ(), Stdout: nil, Stderr: os.Stderr, ExtraFiles: []*os.File{r},
				SysProcAttr: &syscall.SysProcAttr{Setsid: true}}
			_ = d.Start()
		}
		r.Close()
	}, nil
}

// cmdDrain: kriya-jail drain (fd 3: a command's stderr pipe still held by what it left running): copy and explain until
// it closes.
func cmdDrain() {
	r := os.NewFile(3, "stderr-pipe")
	env := envMap(os.Environ())
	pl := &Plan{}
	if pol, err := loadPolicy(env); err == nil {
		pl = resolvePlan(pol, env)
	}
	e := &explainer{pl: pl, out: os.Stderr, audit: auditLogger(env["KRIYA_JAIL_LOG"]), session: env["UPA_SESSION"], said: map[string]bool{}}
	b := make([]byte, 32<<10)
	for {
		n, err := r.Read(b)
		if n > 0 {
			_, _ = os.Stderr.Write(b[:n])
			e.feed(b[:n])
		}
		if err != nil {
			return
		}
	}
}
