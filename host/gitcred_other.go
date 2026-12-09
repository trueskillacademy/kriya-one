//go:build !linux

package main

import (
	"errors"
	"net"
)

// GH2 · part 3: the guard's credential broker reads who is asking from /proc (Linux). Elsewhere there is none yet:
// the helper and the gh wrapper find no KRIYA_HOST_GITCRED and say nothing (git asks the next helper).
type gitCredBroker struct {
	ln  net.Listener
	key string
}

func (b *gitCredBroker) addr() string        { return "" }
func (b *gitCredBroker) setHelpers([]string) {}

// trustedGh: none here (the broker is Linux only).
func trustedGh(string) string   { return "" }
func (b *gitCredBroker) Close() {}

func startGitCredBroker(pl *guardPlan) (*gitCredBroker, error) {
	return nil, errors.New("Kriya's GitHub sign-in for host workers needs Linux for now")
}
