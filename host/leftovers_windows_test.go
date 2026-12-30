//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// HY1 on Windows: a junction in a job folder goes with the folder; what it points at stays.
func TestLeftoversJunction(t *testing.T) {
	r := newLeftRig(t)
	outside := filepath.Join(home(), "precious")
	r.write(filepath.Join(outside, "photo.jpg"), "photo")
	p := r.job("hwaaa1", "a")
	if b, err := exec.Command("cmd", "/c", "mklink", "/J", filepath.Join(p, "link"), outside).CombinedOutput(); err != nil {
		t.Fatalf("mklink: %v %s", err, b)
	}
	r.back("hwaaa1", p)
	it := r.list().at(p)
	if it == nil {
		t.Fatal(r.list().why(p))
	}
	if why := r.remove(*it); why != "" {
		t.Fatal(why)
	}
	call(t, r.c, "leftovers", map[string]any{"action": "purge", "ids": []any{r.list().Trash[0].ID}})
	if _, err := os.Stat(filepath.Join(outside, "photo.jpg")); err != nil {
		t.Fatal("followed a junction")
	}
}
