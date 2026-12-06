package main

// The jail's network allow-list (adapted from the HS1 guard's proxy, host/sandbox_proxy.go): the unjailed parent
// listens on 127.0.0.1:<free port>; the jailed command may connect to that port only (Landlock), and the proxy
// forwards CONNECT (HTTPS) and absolute-URI HTTP to allowed hosts. Loopback targets: only ports whose listener is a
// jailed process (a dev server a command started: its environment carries KRIYA_JAILED=1, which only the jail sets
// and which nothing unjailed inherits), never the panel's ports, Chromium's debugging port, an engine's own server.

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

type proxy struct {
	ln    net.Listener
	pl    *Plan
	audit func(map[string]any)
	// jailedListener: is the loopback port's listener a jailed process (tests replace it)?
	jailedListener func(port int) bool
}

func startProxy(pl *Plan, audit func(map[string]any)) (*proxy, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	p := &proxy{ln: ln, pl: pl, audit: audit, jailedListener: loopbackJailedListener}
	go p.serve()
	return p, nil
}

func (p *proxy) Port() int { return p.ln.Addr().(*net.TCPAddr).Port }

func (p *proxy) Env() []string {
	u := "http://" + p.ln.Addr().String()
	return []string{"HTTP_PROXY=" + u, "HTTPS_PROXY=" + u, "http_proxy=" + u, "https_proxy=" + u, "ALL_PROXY=" + u, "all_proxy=" + u,
		"NO_PROXY=", "no_proxy=", "NODE_USE_ENV_PROXY=1", "npm_config_proxy=" + u, "npm_config_https_proxy=" + u}
}

func (p *proxy) serve() {
	for {
		c, err := p.ln.Accept()
		if err != nil {
			return
		}
		go p.handle(c)
	}
}

func isLoopbackHost(h string) bool {
	h = strings.Trim(strings.ToLower(h), "[]")
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// allowed: an allow-listed host on 443/80 (or its listed port), or a loopback port of this uid's own listener.
func (p *proxy) allowed(hp string) bool {
	h, ps, err := net.SplitHostPort(hp)
	if err != nil {
		return false
	}
	port, _ := strconv.Atoi(ps)
	if isLoopbackHost(h) {
		if p.pl.DenyPort[port] || port == p.Port() {
			return false
		}
		return p.jailedListener(port)
	}
	if ip := net.ParseIP(h); ip != nil && ip.To4() == nil {
		return false // IPv6 literals never
	}
	// A name or an IPv4 address on the list (0.4.14: the user's saved services and extra hosts may be IP:port; any
	// other address, the LAN or a metadata service, stays refused). Loopback never comes from the list (above).
	return hostAllowed(net.JoinHostPort(h, ps), p.pl.Hosts)
}

func (p *proxy) deny(c net.Conn, hp string) {
	if p.audit != nil {
		p.audit(map[string]any{"event": "denied", "kind": "network", "host": hp})
	}
	_, _ = io.WriteString(c, "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n"+
		"Kriya command jail: "+hp+" is not on the network allow-list for commands (model APIs, Kriya, package registries, GitHub). "+
		"The services saved in Settings → Models & services are allowed automatically (exactly their host and port). "+
		"The user can add this host in Settings → Security & logins → Command jail → Extra hosts commands may reach, "+
		"or the assistant can fetch the page with its own web tools.\n")
}

func (p *proxy) handle(c net.Conn) {
	defer c.Close()
	_ = c.SetReadDeadline(time.Now().Add(30 * time.Second))
	br := bufio.NewReader(c)
	req, err := http.ReadRequest(br)
	if err != nil {
		return
	}
	_ = c.SetReadDeadline(time.Time{})
	if req.Method == http.MethodConnect {
		hp := req.Host
		if _, _, err := net.SplitHostPort(hp); err != nil {
			hp = net.JoinHostPort(hp, "443")
		}
		if !p.allowed(hp) {
			p.deny(c, hp)
			return
		}
		up, err := dialOut(hp)
		if err != nil {
			_, _ = io.WriteString(c, "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
			return
		}
		defer up.Close()
		_, _ = io.WriteString(c, "HTTP/1.1 200 Connection Established\r\n\r\n")
		pipeBoth(c, br, up)
		return
	}
	if req.URL == nil || req.URL.Host == "" || req.URL.Scheme != "http" {
		_, _ = io.WriteString(c, "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
		return
	}
	hp := req.URL.Host
	if _, _, err := net.SplitHostPort(hp); err != nil {
		hp = net.JoinHostPort(hp, "80")
	}
	if !p.allowed(hp) {
		p.deny(c, hp)
		return
	}
	up, err := dialOut(hp)
	if err != nil {
		_, _ = io.WriteString(c, "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
		return
	}
	defer up.Close()
	req.Header.Del("Proxy-Connection")
	req.Header.Del("Proxy-Authorization")
	req.Header.Set("Connection", "close")
	req.Close = true
	go func() { _ = req.Write(up) }()
	_, _ = io.Copy(c, up)
}

func pipeBoth(c net.Conn, br *bufio.Reader, up net.Conn) {
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(up, br)
		if t, ok := up.(*net.TCPConn); ok {
			_ = t.CloseWrite()
		}
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(c, up)
		if t, ok := c.(interface{ CloseWrite() error }); ok {
			_ = t.CloseWrite()
		}
		done <- struct{}{}
	}()
	<-done
	<-done
}

// loopbackJailedListener: the socket listening on loopback:port (state 0A in /proc/net/tcp*), the process holding it
// (a scan of /proc/*/fd: only this uid's processes are readable, so another user's listener is never "jailed"), and
// whether that process was started by the jail.
func loopbackJailedListener(port int) bool {
	want := fmt.Sprintf(":%04X", port)
	inode := ""
	for _, f := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(b), "\n")[1:] {
			x := strings.Fields(line)
			if len(x) > 9 && x[3] == "0A" && strings.HasSuffix(x[1], want) {
				inode = x[9]
			}
		}
	}
	if inode == "" || inode == "0" {
		return false
	}
	target := "socket:[" + inode + "]"
	procs, _ := os.ReadDir("/proc")
	for _, d := range procs {
		if _, err := strconv.Atoi(d.Name()); err != nil {
			continue
		}
		fds, err := os.ReadDir("/proc/" + d.Name() + "/fd")
		if err != nil {
			continue
		}
		for _, fd := range fds {
			if l, _ := os.Readlink("/proc/" + d.Name() + "/fd/" + fd.Name()); l == target {
				env, err := os.ReadFile("/proc/" + d.Name() + "/environ")
				if err != nil {
					return false
				}
				for _, kv := range strings.Split(string(env), "\x00") {
					if kv == "KRIYA_JAILED=1" {
						return true
					}
				}
				return false
			}
		}
	}
	return false
}

// dialOut: connect to an allowed host:port, but never to this machine's loopback or an unspecified address by way of
// a name (a listed name that resolves to 127.0.0.1 must not reach the panel's ports; loopback has its own rule).
func dialOut(hp string) (net.Conn, error) {
	h, port, err := net.SplitHostPort(hp)
	if err != nil {
		return nil, err
	}
	if isLoopbackHost(h) {
		return net.DialTimeout("tcp", hp, 15*time.Second)
	}
	ips, err := net.DefaultResolver.LookupIPAddr(context.Background(), h)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("no address for %s", h)
	}
	for _, ip := range ips {
		if ip.IP.IsLoopback() || ip.IP.IsUnspecified() {
			return nil, fmt.Errorf("%s resolves to %s", h, ip.IP)
		}
	}
	return net.DialTimeout("tcp", net.JoinHostPort(ips[0].IP.String(), port), 15*time.Second)
}
