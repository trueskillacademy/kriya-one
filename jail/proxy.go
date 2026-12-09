package main

// The jail's network proxy (open to any internet host since 0.4.17; adapted from the HS1 guard's proxy, host/sandbox_proxy.go): the unjailed parent
// listens on 127.0.0.1:<free port>; the jailed command may connect to that port only (Landlock), and the proxy
// forwards CONNECT (HTTPS) and absolute-URI HTTP to allowed hosts. Loopback targets: only ports whose listener is a
// jailed process (a dev server a command started: its environment carries KRIYA_JAILED=1, which only the jail sets
// and which nothing unjailed inherits), never the panel's ports, Chromium's debugging port, an engine's own server.
// JAIL4: and of the same session (UPA_SESSION, as the JAIL3a stop broker checks it): one worker's command can't open
// another worker's test server. A jailed listener of no session (an app backend's `kriya-jail run`) keeps the rule
// before (any jailed command may reach it).

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type proxy struct {
	ln    net.Listener
	pl    *Plan
	audit func(map[string]any)
	// session: the command's session (UPA_SESSION of the jail's parent, set by the server; "" for an app backend).
	session string
	// jailedListener: may this session's command reach the loopback port's listener (tests replace it)?
	jailedListener func(port int) bool
}

func startProxy(pl *Plan, audit func(map[string]any), session string) (*proxy, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	p := &proxy{ln: ln, pl: pl, audit: audit, session: session}
	p.jailedListener = func(port int) bool { return sessionListener(port, p.session) }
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

// allowed (NETOPEN, 0.4.17): any internet host on any port; a loopback port only of this session's own jailed listener.
// Never: the cloud metadata addresses and names, link-local, an unspecified address, the panel's ports (DenyPort) on
// this machine or its private network, the proxy itself. Everything is logged by the audit hook (see handle).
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
	if blockedName(h) {
		return false
	}
	if ip := parseHostIP(h); ip != nil {
		if blockedIP(ip) {
			return false
		}
		if (ip.IsPrivate() || isHostGateway(ip)) && p.pl.DenyPort[port] {
			return false
		}
	} else if (h == "host.docker.internal" || h == "gateway.docker.internal") && p.pl.DenyPort[port] {
		return false
	}
	return true
}

var metadataNames = map[string]bool{"metadata.google.internal": true, "metadata": true, "instance-data": true, "instance-data.ec2.internal": true, "metadata.tencentyun.com": true}

// blockedName: the cloud metadata host names (a trailing dot or capitals don't help).
func blockedName(h string) bool {
	return metadataNames[strings.TrimSuffix(strings.ToLower(h), ".")]
}

// parseHostIP: a dotted, decimal, hex or octal IPv4 literal or an IPv6 literal (what curl and browsers accept), else nil.
func parseHostIP(h string) net.IP {
	h = strings.Trim(h, "[]")
	if ip := net.ParseIP(h); ip != nil {
		return ip
	}
	if n, err := strconv.ParseUint(h, 0, 32); err == nil {
		return net.IPv4(byte(n>>24), byte(n>>16), byte(n>>8), byte(n))
	}
	if parts := strings.Split(h, "."); len(parts) == 4 {
		var b [4]byte
		for i, x := range parts {
			n, err := strconv.ParseUint(x, 0, 8)
			if err != nil {
				return nil
			}
			b[i] = byte(n)
		}
		return net.IPv4(b[0], b[1], b[2], b[3])
	}
	return nil
}

// blockedIP: never reachable by a command whatever its name: loopback and unspecified (loopback has its own rule),
// link-local (169.254/16 holds the AWS/GCP/Azure/OpenStack metadata service, fe80::/10), and the other well-known
// metadata addresses (Alibaba 100.100.100.200, Azure wire server 168.63.129.16, AWS IPv6 fd00:ec2::254).
func blockedIP(ip net.IP) bool {
	if v4 := ip.To4(); v4 != nil {
		ip = v4
	}
	if ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return true
	}
	for _, m := range []string{"100.100.100.200", "168.63.129.16", "fd00:ec2::254"} {
		if ip.Equal(net.ParseIP(m)) {
			return true
		}
	}
	return false
}

// isHostGateway: a docker bridge gateway (172.17.0.1 style): the machine's own ports, where the panel listens.
func isHostGateway(ip net.IP) bool {
	v4 := ip.To4()
	return v4 != nil && v4[0] == 172 && v4[1] >= 16 && v4[1] < 32 && v4[3] == 1
}

// log: the audit trail of where commands connect (no blocking; the denied ones are logged by deny).
func (p *proxy) log(hp string) {
	if p.audit != nil {
		p.audit(map[string]any{"event": "connect", "kind": "network", "host": hp, "session": p.session})
	}
}

func (p *proxy) deny(c net.Conn, hp string) {
	if p.audit != nil {
		p.audit(map[string]any{"event": "denied", "kind": "network", "host": hp, "session": p.session})
	}
	if h, _, err := net.SplitHostPort(hp); err == nil && isLoopbackHost(h) {
		// JAIL4: a local port: Kriya's own, an unjailed program's, or another session's test server.
		_, _ = io.WriteString(c, "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n"+
			"Kriya command jail: "+hp+" is not a server this session's commands started. A command reaches only its own "+
			"session's local servers (another worker's test server is not yours, nor Kriya's own ports). Start yours on $PORT "+
			"(or $KRIYA_PORT_BASE+n): those ports are this session's alone.\n")
		return
	}
	_, _ = io.WriteString(c, "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n"+
		"Kriya command jail: "+hp+" is refused. Commands can reach any website, but not a cloud provider's metadata service, "+
		"a link-local address, or Kriya's own ports.\n")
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
		p.log(hp)
		up, err := dialOut(hp, p.pl)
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
	p.log(hp)
	up, err := dialOut(hp, p.pl)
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

// dialOut: connect to an allowed host:port, but never to this machine's loopback or an unspecified address by way of
// a name (a listed name that resolves to 127.0.0.1 must not reach the panel's ports; loopback has its own rule).
func dialOut(hp string, pl *Plan) (net.Conn, error) {
	h, port, err := net.SplitHostPort(hp)
	if err != nil {
		return nil, err
	}
	if isLoopbackHost(h) {
		return net.DialTimeout("tcp", hp, 15*time.Second)
	}
	if ip := parseHostIP(h); ip != nil {
		if blockedIP(ip) {
			return nil, fmt.Errorf("%s is not reachable", h)
		}
		return net.DialTimeout("tcp", net.JoinHostPort(ip.String(), port), 15*time.Second)
	}
	ips, err := net.DefaultResolver.LookupIPAddr(context.Background(), h)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("no address for %s", h)
	}
	n, _ := strconv.Atoi(port)
	for _, ip := range ips {
		// A name that resolves to a refused address (DNS rebinding to the metadata service or to this machine).
		if blockedIP(ip.IP) || ((ip.IP.IsPrivate() || isHostGateway(ip.IP)) && pl != nil && pl.DenyPort[n]) {
			return nil, fmt.Errorf("%s resolves to %s", h, ip.IP)
		}
	}
	return net.DialTimeout("tcp", net.JoinHostPort(ips[0].IP.String(), port), 15*time.Second)
}
