package main

// HW-CAP: lightweight machine health telemetry reported in capabilities / heartbeat:
//   - conntrack count / max / percentage (when readable on Linux)
//   - per-worker process count & memory RSS (from cgroup v2 transient scopes on Linux)
//   - total worker process count & memory RSS
//   - whether systemd --user transient scopes are available, and effective TasksMax / MemoryMax

import (
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
)

type WorkerHealth struct {
	Job   string `json:"job"`
	Procs int    `json:"procs"`
	RSSMB int64  `json:"rssMB"`
	Unit  string `json:"unit,omitempty"`
}

type MachineHealth struct {
	ConntrackCount *int64         `json:"conntrackCount,omitempty"`
	ConntrackMax   *int64         `json:"conntrackMax,omitempty"`
	ConntrackPct   *float64       `json:"conntrackPct,omitempty"`
	Workers        []WorkerHealth `json:"workers,omitempty"`
	WorkerProcs    int            `json:"workerProcs"`
	WorkerRSSMB    int64          `json:"workerRssMB"`
	ScopeAvailable bool           `json:"scopeAvailable"`
	TasksMax       int            `json:"tasksMax"`
	MemoryMax      string         `json:"memoryMax,omitempty"`
}

var (
	conntrackCountPath = "/proc/sys/net/netfilter/nf_conntrack_count"
	conntrackMaxPath   = "/proc/sys/net/netfilter/nf_conntrack_max"
)

func readInt64File(path string) (int64, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	v, err := strconv.ParseInt(strings.TrimSpace(string(b)), 10, 64)
	if err != nil || v < 0 {
		return 0, false
	}
	return v, true
}

func readConntrack(countPath, maxPath string) (count, maxVal *int64, pct *float64) {
	c, ok1 := readInt64File(countPath)
	m, ok2 := readInt64File(maxPath)
	if !ok1 || !ok2 || m <= 0 {
		return nil, nil, nil
	}
	p := math.Round((float64(c)/float64(m))*1000) / 10
	return &c, &m, &p
}

func readWorkerCgroupHealth(sliceDir string) ([]WorkerHealth, int, int64) {
	entries, err := os.ReadDir(sliceDir)
	if err != nil {
		return nil, 0, 0
	}
	byJob := map[string]*WorkerHealth{}
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		name := e.Name()
		m := reScopeID.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		job := m[1]
		dir := filepath.Join(sliceDir, name)
		procs64, okP := readInt64File(filepath.Join(dir, "pids.current"))
		memBytes, okM := readInt64File(filepath.Join(dir, "memory.current"))
		if !okP && !okM {
			continue
		}
		procs := int(procs64)
		rssMB := memBytes / (1 << 20)
		// Skip empty/already-exited scopes waiting for systemd GC.
		if procs == 0 && rssMB == 0 {
			continue
		}
		cur, exists := byJob[job]
		if !exists {
			byJob[job] = &WorkerHealth{Job: job, Procs: procs, RSSMB: rssMB, Unit: name}
		} else {
			cur.Procs += procs
			cur.RSSMB += rssMB
		}
	}
	if len(byJob) == 0 {
		return nil, 0, 0
	}
	workers := make([]WorkerHealth, 0, len(byJob))
	totalProcs := 0
	var totalRSS int64
	for _, w := range byJob {
		workers = append(workers, *w)
		totalProcs += w.Procs
		totalRSS += w.RSSMB
	}
	sort.Slice(workers, func(i, j int) bool { return workers[i].Job < workers[j].Job })
	return workers, totalProcs, totalRSS
}

func machineHealthInfo(c *Config) *MachineHealth {
	eff := resolveJobLimits(c, nil)
	h := &MachineHealth{
		ScopeAvailable: scopeAvailable(),
		TasksMax:       eff.TasksMax,
		MemoryMax:      eff.MemoryMax,
	}
	if runtime.GOOS == "linux" {
		h.ConntrackCount, h.ConntrackMax, h.ConntrackPct = readConntrack(conntrackCountPath, conntrackMaxPath)
		h.Workers, h.WorkerProcs, h.WorkerRSSMB = readWorkerCgroupHealth(cgroupAppSliceDir())
	}
	return h
}
