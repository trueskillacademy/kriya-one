package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"
)

type stringList []string

func (s *stringList) String() string { return strings.Join(*s, ",") }
func (s *stringList) Set(v string) error {
	if strings.TrimSpace(v) != "" {
		*s = append(*s, v)
	}
	return nil
}

func main() {
	var (
		probe             bool
		planPath          string
		cwd               string
		tmpDir            string
		memory            string
		maxProcs          int
		noRestrictedToken bool
		extraBlocked      stringList
	)
	fs := flag.NewFlagSet("kriya-win-guard", flag.ContinueOnError)
	fs.BoolVar(&probe, "probe", false, "Probe Win32 Job Object + Restricted Token support and print JSON")
	fs.StringVar(&planPath, "plan", "", "Path to NativeGuardPlan JSON file")
	fs.StringVar(&cwd, "cwd", "", "Working directory for guarded process")
	fs.StringVar(&tmpDir, "tmp", "", "Scoped temporary directory (TMP/TEMP/TMPDIR)")
	fs.StringVar(&memory, "memory", "", "Job memory limit (e.g. 2G, 512M, 50%, off)")
	fs.IntVar(&maxProcs, "max-procs", 0, "Job active process limit (64..65536)")
	fs.BoolVar(&noRestrictedToken, "no-restricted-token", false, "Disable CreateRestrictedToken (keep Job Object + path guard)")
	fs.Var(&extraBlocked, "block", "Additional blocked secret path (repeatable)")

	if err := fs.Parse(os.Args[1:]); err != nil {
		os.Exit(2)
	}

	if probe {
		res := probeOS()
		b, _ := json.Marshal(res)
		fmt.Println(string(b))
		if !res.OK {
			os.Exit(1)
		}
		os.Exit(0)
	}

	argv := fs.Args()
	var plan Plan
	if planPath != "" {
		var err error
		plan, err = loadPlanFile(planPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
			os.Exit(126)
		}
	}
	if cwd != "" {
		plan.Cwd = cwd
	}
	if tmpDir != "" {
		plan.TmpDir = tmpDir
	}
	if memory != "" {
		plan.Limits.MemoryMax = memory
	}
	if maxProcs != 0 {
		plan.Limits.TasksMax = maxProcs
	}
	plan.Blocked = append(plan.Blocked, extraBlocked...)

	baseEnv := os.Environ()
	blocked, err := validateLaunch(plan, argv, envSliceToMap(baseEnv))
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
		os.Exit(126)
	}

	memBytes, err := parseMemoryLimit(plan.Limits.MemoryMax, totalPhysicalMemory())
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
		os.Exit(126)
	}
	procLimit, err := clampActiveProcesses(plan.Limits.TasksMax)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
		os.Exit(126)
	}

	cfg := LaunchConfig{
		Cwd:                plan.Cwd,
		TmpDir:             plan.TmpDir,
		Argv:               argv,
		Env:                scrubEnv(baseEnv, plan.TmpDir),
		Blocked:            blocked,
		MemoryMaxBytes:     memBytes,
		ActiveProcessLimit: procLimit,
		UseRestrictedToken: !noRestrictedToken,
	}

	code, err := runGuarded(cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
	}
	os.Exit(code)
}
