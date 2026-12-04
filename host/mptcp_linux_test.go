//go:build linux

package main

import (
	"fmt"
	"net"
	"strconv"
	"strings"
	"syscall"
)

// fakeMPTCP (TestMain "fakemptcp HOST:PORT"): a GET / over socket(AF_INET, SOCK_STREAM, IPPROTO_MPTCP).
func fakeMPTCP(args []string) int {
	host, port, _ := net.SplitHostPort(args[0])
	p, _ := strconv.Atoi(port)
	fd, err := syscall.Socket(syscall.AF_INET, syscall.SOCK_STREAM, 262)
	if err != nil {
		fmt.Println("MPTCP-ERROR socket", err)
		return 1
	}
	defer syscall.Close(fd)
	var a [4]byte
	copy(a[:], net.ParseIP(host).To4())
	if err := syscall.Connect(fd, &syscall.SockaddrInet4{Port: p, Addr: a}); err != nil {
		fmt.Println("MPTCP-ERROR connect", err)
		return 1
	}
	_, _ = syscall.Write(fd, []byte("GET / HTTP/1.0\r\nHost: x\r\n\r\n"))
	buf := make([]byte, 4096)
	n, _ := syscall.Read(fd, buf)
	fmt.Println("MPTCP", strings.ReplaceAll(string(buf[:max(n, 0)]), "\r\n", " "))
	return 0
}
