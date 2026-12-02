package main

// A minimal RFC 6455 WebSocket client (text messages, fragmentation, ping/pong, close), so kriya-host has no
// dependencies. The upgrade goes through net/http (HTTPS, proxies from the environment): a 101 response's Body is the
// connection (io.ReadWriteCloser) since Go 1.12.

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const wsGUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

type wsConn struct {
	rwc io.ReadWriteCloser
	r   *bufio.Reader
	mu  sync.Mutex
}

// HTTPError is a refused upgrade (e.g. 401: unknown or revoked machine key).
type HTTPError struct {
	Status int
	Body   string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("HTTP %d: %s", e.Status, strings.TrimSpace(e.Body))
}

// httpClient speaks HTTP/1.1 only (an upgrade can't go over HTTP/2).
func httpClient(timeout time.Duration) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.ForceAttemptHTTP2 = false
	tr.TLSNextProto = map[string]func(string, *tls.Conn) http.RoundTripper{}
	if tr.TLSClientConfig == nil {
		tr.TLSClientConfig = &tls.Config{}
	}
	tr.TLSClientConfig.NextProtos = []string{"http/1.1"}
	return &http.Client{Transport: tr, Timeout: timeout}
}

func wsDial(ctx context.Context, url string, header http.Header) (*wsConn, error) {
	return wsDialBuf(ctx, url, header, 0)
}

// wsDialBuf: wsDial with the TCP send buffer capped at sndBuf bytes (0: the system's). The phone bridge caps it so
// that its answers don't queue behind megabytes of video in the kernel when the link is slow (pb_video.go).
func wsDialBuf(ctx context.Context, url string, header http.Header, sndBuf int) (*wsConn, error) {
	kb := make([]byte, 16)
	_, _ = rand.Read(kb)
	key := base64.StdEncoding.EncodeToString(kb)
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range header {
		req.Header[k] = v
	}
	req.Header.Set("Connection", "Upgrade")
	req.Header.Set("Upgrade", "websocket")
	req.Header.Set("Sec-WebSocket-Version", "13")
	req.Header.Set("Sec-WebSocket-Key", key)
	cl := httpClient(0)
	if sndBuf > 0 {
		tr := cl.Transport.(*http.Transport)
		dial := (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext
		tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			c, err := dial(ctx, network, addr)
			if tc, ok := c.(*net.TCPConn); ok && err == nil {
				_ = tc.SetWriteBuffer(sndBuf)
			}
			return c, err
		}
	}
	resp, err := cl.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		return nil, &HTTPError{resp.StatusCode, string(b)}
	}
	sum := sha1.Sum([]byte(key + wsGUID))
	if resp.Header.Get("Sec-WebSocket-Accept") != base64.StdEncoding.EncodeToString(sum[:]) {
		resp.Body.Close()
		return nil, errors.New("bad Sec-WebSocket-Accept from the server")
	}
	rwc, ok := resp.Body.(io.ReadWriteCloser)
	if !ok {
		resp.Body.Close()
		return nil, errors.New("the connection can't be upgraded")
	}
	return &wsConn{rwc: rwc, r: bufio.NewReaderSize(rwc, 64*1024)}, nil
}

func (c *wsConn) writeFrame(op byte, payload []byte) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := len(payload)
	head := []byte{0x80 | op}
	switch {
	case n < 126:
		head = append(head, 0x80|byte(n))
	case n < 65536:
		head = append(head, 0x80|126, byte(n>>8), byte(n))
	default:
		head = append(head, 0x80|127)
		var b [8]byte
		binary.BigEndian.PutUint64(b[:], uint64(n))
		head = append(head, b[:]...)
	}
	var mask [4]byte
	_, _ = rand.Read(mask[:])
	head = append(head, mask[:]...)
	buf := make([]byte, len(head)+n)
	copy(buf, head)
	for i := 0; i < n; i++ {
		buf[len(head)+i] = payload[i] ^ mask[i&3]
	}
	_, err := c.rwc.Write(buf)
	return err
}

func (c *wsConn) WriteText(b []byte) error { return c.writeFrame(0x1, b) }

// WriteBinary sends one binary message (the phone bridge's video frames).
func (c *wsConn) WriteBinary(b []byte) error { return c.writeFrame(0x2, b) }

// CloseError is the server's close frame (4401: this machine was revoked).
type CloseError struct {
	Code   int
	Reason string
}

func (e *CloseError) Error() string {
	return fmt.Sprintf("closed by the server (%d %s)", e.Code, e.Reason)
}

// ReadText returns the next text message, answering pings on the way.
func (c *wsConn) ReadText(max int) ([]byte, error) {
	var msg []byte
	for {
		var h [2]byte
		if _, err := io.ReadFull(c.r, h[:]); err != nil {
			return nil, err
		}
		fin := h[0]&0x80 != 0
		op := h[0] & 0x0f
		n := int64(h[1] & 0x7f)
		if n == 126 {
			var b [2]byte
			if _, err := io.ReadFull(c.r, b[:]); err != nil {
				return nil, err
			}
			n = int64(binary.BigEndian.Uint16(b[:]))
		} else if n == 127 {
			var b [8]byte
			if _, err := io.ReadFull(c.r, b[:]); err != nil {
				return nil, err
			}
			n = int64(binary.BigEndian.Uint64(b[:]))
		}
		if n > int64(max) || int64(len(msg))+n > int64(max) {
			return nil, errors.New("message too big")
		}
		var mask [4]byte
		if h[1]&0x80 != 0 {
			if _, err := io.ReadFull(c.r, mask[:]); err != nil {
				return nil, err
			}
		}
		payload := make([]byte, n)
		if _, err := io.ReadFull(c.r, payload); err != nil {
			return nil, err
		}
		if h[1]&0x80 != 0 {
			for i := range payload {
				payload[i] ^= mask[i&3]
			}
		}
		switch op {
		case 0x8:
			code := 1005
			reason := ""
			if len(payload) >= 2 {
				code = int(binary.BigEndian.Uint16(payload[:2]))
				reason = string(payload[2:])
			}
			_ = c.writeFrame(0x8, payload[:min(2, len(payload))])
			return nil, &CloseError{code, reason}
		case 0x9:
			_ = c.writeFrame(0xa, payload)
			continue
		case 0xa:
			continue
		case 0x0, 0x1, 0x2:
			msg = append(msg, payload...)
			if fin {
				return msg, nil
			}
		default:
			return nil, fmt.Errorf("unsupported opcode %d", op)
		}
	}
}

func (c *wsConn) Close() error {
	_ = c.writeFrame(0x8, []byte{0x03, 0xe8})
	return c.rwc.Close()
}
