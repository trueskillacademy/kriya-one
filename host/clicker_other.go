//go:build !linux && !darwin && !windows

package main

import "errors"

const (
	clickerCanSeize  = false
	clickerSeizeNote = "no clicker support on this OS"
)

type platformClicker struct{}

func (platformClicker) List() []clickerDev { return nil }
func (platformClicker) Open(clickerDev, bool) (clickerReader, error) {
	return nil, errors.New("the clicker bridge is not supported on this OS")
}

func clickerPermissionHintOS(clickerDev) string  { return "" }
func clickerListNote() string                    { return " (the clicker bridge runs on Linux, macOS and Windows)" }
func clickerAfterLearnNote(ClickerDevice) string { return "" }

const (
	clickerCanPass  = false
	clickerPassNote = "the air mouse's click can be Talk on Linux, macOS and Windows only"
)

func platformPointerOpen() (clickerPointerOut, error) {
	return nil, errors.New("no virtual mouse on this OS")
}

// platformHoldOpen: no hold reader here (Linux reads the hidraw node, clicker_hold.go).
func platformHoldOpen(clickerDev) (clickerHoldReader, string, error) {
	return nil, "", errClickerHoldNone
}
