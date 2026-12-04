package main

// The guard's network allow-list (HS1, network "model only"): a small HTTP proxy outside the sandbox that lets a
// guarded job reach only the listed host:port (the model endpoint, the Kriya server, the harness's vendor) and logs
// every other attempt. The job gets HTTP_PROXY / HTTPS_PROXY pointing at it; the sandbox lets it connect nowhere
// else (Landlock: that one TCP port; Seatbelt: that one localhost port; bubblewrap: no network at all but a unix
// socket to the proxy, bridged to 127.0.0.1:3128 inside by `kriya-host guard-bridge`). HTTPS goes through CONNECT
// (the proxy never sees inside TLS); plain HTTP through absolute-URI requests, forwarded as they are.

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var (
	reHostPort = regexp.MustCompile(`^[A-Za-z0-9.\-\[\]:]{1,255}:[0-9]{1,5}$`)
	reDenied   = regexp.MustCompile(`(?i)(permission denied|operation not permitted|read-only file system|\bEACCES\b|\bEPERM\b|\bEROFS\b|sandbox.*deny)`)
)

// bridgePort: the proxy's port inside a bubblewrap sandbox (its own network namespace, nothing else listens there).
const bridgePort = 3128

type guardProxy struct {
	ln    net.Listener
	allow map[string]bool
	log   string
	inner string // the proxy's address as the job sees it
	wg    sync.WaitGroup
}

func (p *guardProxy) Env() []string {
	u := "http://" + p.inner
	return []string{"HTTP_PROXY=" + u, "HTTPS_PROXY=" + u, "http_proxy=" + u, "https_proxy=" + u, "ALL_PROXY=" + u, "all_proxy=" + u, "NO_PROXY=", "no_proxy=",
		// Node's fetch and http (Qwen Code, Pi, Node harnesses and scripts) use the proxy only when told to (Node ≥ 24).
		"NODE_USE_ENV_PROXY=1"}
}

func (p *guardProxy) Close() { _ = p.ln.Close() }

// Port: the TCP port it listens on (0 on a unix socket).
func (p *guardProxy) Port() int {
	if a, ok := p.ln.Addr().(*net.TCPAddr); ok {
		return a.Port
	}
	return 0
}

// startGuardProxy listens on 127.0.0.1 (a free port) or, for bubblewrap, on the plan's unix socket.
func startGuardProxy(pl *guardPlan) (*guardProxy, error) {
	p := &guardProxy{allow: map[string]bool{}, log: pl.Log}
	for _, h := range pl.Hosts {
		p.allow[strings.ToLower(h)] = true
	}
	var err error
	if pl.Sock != "" {
		_ = removeFile(pl.Sock)
		p.ln, err = net.Listen("unix", pl.Sock)
		p.inner = "127.0.0.1:" + strconv.Itoa(bridgePort)
	} else {
		p.ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err == nil {
			p.inner = p.ln.Addr().String()
		}
	}
	if err != nil {
		return nil, err
	}
	go p.serve()
	return p, nil
}

func (p *guardProxy) serve() {
	for {
		c, err := p.ln.Accept()
		if err != nil {
			return
		}
		go p.handle(c)
	}
}

func (p *guardProxy) allowed(hp string) bool { return p.allow[strings.ToLower(hp)] }

func (p *guardProxy) deny(c net.Conn, hp string) {
	guardLog(p.log, map[string]any{"event": "denied", "kind": "network", "host": hp})
	_, _ = io.WriteString(c, "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n"+proxyRefusal(hp))
}

// proxyRefusal: what a job sees when the guard refuses a host (HS1b): that it is the guard, and how to get more.
func proxyRefusal(hp string) string {
	return "Kriya guard: " + hp + " is not allowed for this host worker (its machine's guard: network is the model endpoint and Kriya only). " +
		"If the task needs it, say so to the master (ask_master): it can brief the worker again with network: \"full\" (the user approves it once).\n"
}

func (p *guardProxy) handle(c net.Conn) {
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
		if !strings.Contains(hp, ":") {
			hp += ":443"
		}
		if !p.allowed(hp) {
			p.deny(c, hp)
			return
		}
		up, err := net.DialTimeout("tcp", hp, 15*time.Second)
		if err != nil {
			_, _ = io.WriteString(c, "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
			return
		}
		defer up.Close()
		_, _ = io.WriteString(c, "HTTP/1.1 200 Connection Established\r\n\r\n")
		pipeBoth(c, br, up)
		return
	}
	// Plain HTTP: an absolute URI to an allowed host, forwarded with the rest of the connection as it is.
	if req.URL == nil || req.URL.Host == "" {
		_, _ = io.WriteString(c, "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
		return
	}
	hp := req.URL.Host
	if !strings.Contains(hp, ":") {
		hp += ":80"
	}
	if req.URL.Scheme != "http" || !p.allowed(hp) {
		p.deny(c, hp)
		return
	}
	up, err := net.DialTimeout("tcp", hp, 15*time.Second)
	if err != nil {
		_, _ = io.WriteString(c, "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
		return
	}
	defer up.Close()
	// One request per connection upstream: Connection: close keeps the next request on this connection from
	// reaching another host unchecked.
	req.Header.Del("Proxy-Connection")
	req.Header.Del("Proxy-Authorization")
	req.Header.Set("Connection", "close")
	req.Close = true
	go func() {
		_ = req.Write(up)
	}()
	_, _ = io.Copy(c, up)
}

func pipeBoth(c net.Conn, br *bufio.Reader, up net.Conn) {
	done := make(chan struct{}, 2)
	go func() {
		// What the client sent after the CONNECT line, still in the reader, first.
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

// cmdGuardBridge: kriya-host guard-bridge SOCK PORT -- PROGRAM ARGS… (inside a bubblewrap sandbox without network):
// 127.0.0.1:PORT forwarded to the proxy's unix socket, PROGRAM run beside it; exits with PROGRAM's code.
func cmdGuardBridge(args []string) {
	if len(args) < 4 || args[2] != "--" {
		fail("guard-bridge <sock> <port> -- <program> [args…]")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:"+args[1])
	if err != nil {
		fail("guard-bridge: %v", err)
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				u, err := net.Dial("unix", args[0])
				if err != nil {
					return
				}
				defer u.Close()
				go func() { _, _ = io.Copy(u, c) }()
				_, _ = io.Copy(c, u)
			}()
		}
	}()
	runChildExit(args[3:])
}
