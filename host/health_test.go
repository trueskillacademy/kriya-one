package main

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestReadConntrack(t *testing.T) {
	dir := t.TempDir()
	cp := filepath.Join(dir, "count")
	mp := filepath.Join(dir, "max")

	// Missing files -> nil
	c, m, p := readConntrack(cp, mp)
	if c != nil || m != nil || p != nil {
		t.Fatalf("expected nils for missing files, got %v %v %v", c, m, p)
	}

	// Valid conntrack files
	_ = os.WriteFile(cp, []byte("196608\n"), 0o644)
	_ = os.WriteFile(mp, []byte("262144\n"), 0o644)
	c, m, p = readConntrack(cp, mp)
	if c == nil || m == nil || p == nil {
		t.Fatalf("expected parsed conntrack, got nils")
	}
	if *c != 196608 || *m != 262144 || *p != 75.0 {
		t.Fatalf("got count=%d max=%d pct=%.1f, want 196608 262144 75.0", *c, *m, *p)
	}

	// Zero max -> nil (avoid division by zero)
	_ = os.WriteFile(mp, []byte("0\n"), 0o644)
	c, m, p = readConntrack(cp, mp)
	if c != nil || m != nil || p != nil {
		t.Fatalf("expected nils for zero max, got %v %v %v", c, m, p)
	}
}

func TestReadWorkerCgroupHealth(t *testing.T) {
	slice := t.TempDir()

	// Worker 1: 12 procs, 256 MiB
	w1 := filepath.Join(slice, "kriya-hw-hwaaa1-100.scope")
	_ = os.MkdirAll(w1, 0o755)
	_ = os.WriteFile(filepath.Join(w1, "pids.current"), []byte("12\n"), 0o644)
	_ = os.WriteFile(filepath.Join(w1, "memory.current"), []byte("268435456\n"), 0o644)

	// Worker 2: 5 procs, 100 MiB
	w2 := filepath.Join(slice, "kriya-hw-hwbbb2-200.scope")
	_ = os.MkdirAll(w2, 0o755)
	_ = os.WriteFile(filepath.Join(w2, "pids.current"), []byte("5\n"), 0o644)
	_ = os.WriteFile(filepath.Join(w2, "memory.current"), []byte("104857600\n"), 0o644)

	// Exited/empty worker scope (0 procs, 0 memory) -> skipped
	w3 := filepath.Join(slice, "kriya-hw-hwccc3-300.scope")
	_ = os.MkdirAll(w3, 0o755)
	_ = os.WriteFile(filepath.Join(w3, "pids.current"), []byte("0\n"), 0o644)
	_ = os.WriteFile(filepath.Join(w3, "memory.current"), []byte("0\n"), 0o644)

	// Unrelated scope -> ignored
	other := filepath.Join(slice, "app-gnome-firefox.scope")
	_ = os.MkdirAll(other, 0o755)
	_ = os.WriteFile(filepath.Join(other, "pids.current"), []byte("99\n"), 0o644)
	_ = os.WriteFile(filepath.Join(other, "memory.current"), []byte("999999999\n"), 0o644)

	workers, totalProcs, totalRSS := readWorkerCgroupHealth(slice)
	if len(workers) != 2 {
		t.Fatalf("expected 2 active workers, got %d: %+v", len(workers), workers)
	}
	if workers[0].Job != "hwaaa1" || workers[0].Procs != 12 || workers[0].RSSMB != 256 {
		t.Fatalf("unexpected worker 0: %+v", workers[0])
	}
	if workers[1].Job != "hwbbb2" || workers[1].Procs != 5 || workers[1].RSSMB != 100 {
		t.Fatalf("unexpected worker 1: %+v", workers[1])
	}
	if totalProcs != 17 || totalRSS != 356 {
		t.Fatalf("totals = (%d procs, %d MB), want (17, 356)", totalProcs, totalRSS)
	}
}

func TestMachineHealthInfoIncludesDefaultsAndMetrics(t *testing.T) {
	t.Setenv("KRIYA_HOST_TASKS_MAX", "")
	t.Setenv("KRIYA_HOST_MEMORY_MAX", "")
	t.Setenv("KRIYA_HOST_NO_SCOPE", "1")

	dir := t.TempDir()
	cp := filepath.Join(dir, "nf_conntrack_count")
	mp := filepath.Join(dir, "nf_conntrack_max")
	_ = os.WriteFile(cp, []byte("5000\n"), 0o644)
	_ = os.WriteFile(mp, []byte("10000\n"), 0o644)
	oldC, oldM := conntrackCountPath, conntrackMaxPath
	conntrackCountPath, conntrackMaxPath = cp, mp
	t.Cleanup(func() { conntrackCountPath, conntrackMaxPath = oldC, oldM })

	h := machineHealthInfo(&Config{})
	if h.TasksMax != defaultTasksMax || h.MemoryMax != "" {
		t.Fatalf("unexpected limits in health: %+v", h)
	}
	if h.ScopeAvailable {
		t.Fatalf("expected ScopeAvailable=false with KRIYA_HOST_NO_SCOPE=1")
	}
	if runtime.GOOS == "linux" {
		if h.ConntrackPct == nil || *h.ConntrackPct != 50.0 {
			t.Fatalf("expected ConntrackPct=50.0, got %v", h.ConntrackPct)
		}
	}
}
