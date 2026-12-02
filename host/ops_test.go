package main

import (
	"os"
	"path/filepath"
	"testing"
)

// The guard rails kriya-host keeps on its own side: the tmux commands Kriya may send, the job root, archive paths.

func TestCheckTmux(t *testing.T) {
	ok := [][]string{
		{"has-session", "-t", "=upa-hw-hwabc123"},
		{"capture-pane", "-p", "-J", "-t", "=upa-hw-hwabc123:", "-S", "-120"},
		{"display-message", "-p", "-t", "=upa-hw-hwabc123:", "#{pane_pid} #{pane_current_command}"},
		{"send-keys", "-t", "=upa-hw-hwabc123:", "Enter"},
		{"load-buffer", "-b", "hw-upa-hw-hwabc123", "-"},
		{"paste-buffer", "-p", "-d", "-b", "hw-upa-hw-hwabc123", "-t", "=upa-hw-hwabc123:"},
		{"kill-session", "-t", "=upa-hw-hwabc123"},
		{"set-option", "-t", "=upa-hw-hwabc123", "history-limit", "20000"},
	}
	for _, a := range ok {
		if err := checkTmux(a); err != nil {
			t.Errorf("%v: %v", a, err)
		}
	}
	bad := [][]string{
		{},
		{"new-session", "-d", "-s", "x", "sh"},
		{"run-shell", "id"},
		{"send-keys", "-t", "=upa-hw-hwabc123:", "rm -rf ~", "Enter"},
		{"send-keys", "-l", "-t", "=upa-hw-hwabc123:", "x"},
		{"has-session", "-t", "=other"},
		{"kill-session", "-t", "=upa-hw-hwabc123;kill-server"},
		{"kill-server"},
		{"load-buffer", "-b", "hw-upa-hw-hwabc123", "/etc/passwd"},
		{"display-message", "-p", "-t", "=upa-hw-hwabc123:", "#(id)"},
		{"set-option", "-t", "=upa-hw-hwabc123", "default-command", "sh"},
		{"capture-pane", "-p", "-t", "=upa-hw-hwabc123:", "-S", "x; id"},
	}
	for _, a := range bad {
		if checkTmux(a) == nil {
			t.Errorf("%v: allowed", a)
		}
	}
}

func TestInRoot(t *testing.T) {
	root := t.TempDir()
	out := t.TempDir()
	c := &Config{Root: root}
	if _, err := inRoot(c, filepath.Join(root, "a", "b")); err != nil {
		t.Error(err)
	}
	for _, p := range []string{root, out, filepath.Join(root, "..", "x"), "relative/path", ""} {
		if _, err := inRoot(c, p); err == nil {
			t.Errorf("%q: allowed", p)
		}
	}
	if err := os.Symlink(out, filepath.Join(root, "link")); err != nil {
		t.Fatal(err)
	}
	if _, err := inRoot(c, filepath.Join(root, "link", "x")); err == nil {
		t.Error("through a symlink out of the root: allowed")
	}
}

func TestSafeRel(t *testing.T) {
	for in, want := range map[string]string{"a/b": "a/b", "./a//b/": "a/b"} {
		if got, ok := safeRel(in); !ok || got != want {
			t.Errorf("%q → %q %v", in, got, ok)
		}
	}
	for _, in := range []string{"../x", "a/../../x", "/etc/passwd", "C:/x", "a\\..\\..\\x", ""} {
		if _, ok := safeRel(in); ok {
			t.Errorf("%q: allowed", in)
		}
	}
}

func TestUntarRefusesSymlinkInTheWay(t *testing.T) {
	dest := t.TempDir()
	out := t.TempDir()
	if err := os.Symlink(out, filepath.Join(dest, "d")); err != nil {
		t.Fatal(err)
	}
	if err := mkdirsNoLinks(dest, "d/x"); err == nil {
		t.Error("made folders through a symlink")
	}
}
