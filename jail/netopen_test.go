package main

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// NETOPEN (0.4.17, 9 Dec 2026): commands reach any internet host over HTTP(S) and any port through the jail's proxy.
// Still refused: the cloud metadata addresses, link-local, loopback that isn't this session's own (JAIL4), and the
// panel's ports on any address that is this machine or its private network.
func openProxy(t *testing.T) *proxy {
	t.Helper()
	pl := &Plan{DenyPort: map[int]bool{7800: true, 7900: true}}
	p, err := startProxy(pl, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.ln.Close() })
	p.jailedListener = func(port int) bool { return port == 3000 }
	return p
}

func TestProxyAllowsAnyInternetHostAndPort(t *testing.T) {
	p := openProxy(t)
	for _, hp := range []string{"example.com:443", "api.metals.dev:443", "example.com:80", "example.com:8443", "ssh.example.org:22",
		"93.184.216.34:443", "1.1.1.1:853", "10.0.0.5:443", "192.168.1.50:8000", "host.docker.internal:8150", "registry.npmjs.org:443",
		"[2606:2800:220:1:248:1893:25c8:1946]:443"} {
		if !p.allowed(hp) {
			t.Errorf("%s refused", hp)
		}
	}
}

func TestProxyStillRefusesMetadataLinkLocalAndOthersLoopback(t *testing.T) {
	p := openProxy(t)
	for _, hp := range []string{"169.254.169.254:80", "169.254.169.254:443", "169.254.0.5:80", "100.100.100.200:80", "168.63.129.16:80",
		"metadata.google.internal:80", "METADATA.GOOGLE.INTERNAL.:80", "instance-data:80", "[fd00:ec2::254]:80", "[fe80::1]:8000", "[::1]:9000",
		"0.0.0.0:80", "[::ffff:169.254.169.254]:80", "2852039166:80", "0xa9fea9fe:80",
		"127.0.0.1:7800", "127.0.0.1:9222", "localhost:7900", "127.0.0.1:" + itoa(p.Port()),
		"192.168.1.50:7800", "host.docker.internal:7800"} {
		if p.allowed(hp) {
			t.Errorf("%s allowed", hp)
		}
	}
	if !p.allowed("127.0.0.1:3000") || !p.allowed("localhost:3000") {
		t.Errorf("the session's own local server must stay reachable")
	}
}

func TestDialOutRefusesNamesThatResolveToMetadataOrLoopback(t *testing.T) {
	pl := &Plan{DenyPort: map[int]bool{7800: true}}
	for _, hp := range []string{"169.254.169.254:80"} {
		if c, err := dialOut(hp, pl); err == nil {
			c.Close()
			t.Errorf("%s dialled", hp)
		}
	}
}

// Through the proxy to a fake upstream on a non-standard port: the host name is not on any list.
func TestProxyForwardsToAnArbitraryUpstream(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("UPSTREAM-OK")) }))
	defer up.Close()
	p := openProxy(t)
	p.jailedListener = func(int) bool { return true } // the fake upstream is on loopback: stand in for any host
	c, err := net.Dial("tcp", p.ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	host := strings.TrimPrefix(up.URL, "http://")
	_, _ = io.WriteString(c, "CONNECT "+host+" HTTP/1.1\r\nHost: "+host+"\r\n\r\n")
	br := bufio.NewReader(c)
	line, _ := br.ReadString('\n')
	if !strings.Contains(line, "200") {
		t.Fatalf("CONNECT: %q", line)
	}
}

func TestDenyMessageNoLongerMentionsAnAllowList(t *testing.T) {
	p := openProxy(t)
	a, b := net.Pipe()
	go func() { p.deny(b, "169.254.169.254:80"); b.Close() }()
	out, _ := io.ReadAll(a)
	s := string(out)
	if !strings.Contains(s, "403") || strings.Contains(s, "allow-list") || strings.Contains(s, "Extra hosts") {
		t.Errorf("deny text: %s", s)
	}
}

func TestDefaultNetworkIsProxyAndOldAllowlistValueIsAnAlias(t *testing.T) {
	p := testPolicy(t)
	if pl := resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent"}); pl.Net != "proxy" {
		t.Errorf("default %q", pl.Net)
	}
	if pl := resolvePlan(p, map[string]string{"HOME": "/home/agent", "UPA_HOME": "/agent", "KRIYA_JAIL_NET": "allowlist"}); pl.Net != "proxy" {
		t.Errorf("alias %q", pl.Net)
	}
}
