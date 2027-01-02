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
	if len(os.Args) > 1 && os.Args[1] == "pty" {
		os.Exit(ptyMain(os.Args[2:]))
	}
	var (
		probe             bool
		planPath          string
		cwd               string
		tmpDir            string
		memory            string
		maxProcs          int
		noRestrictedToken bool
		isolationFlag     string
		allowUnguarded    bool
		extraBlocked      stringList
	)
	fs := flag.NewFlagSet("kriya-win-guard", flag.ContinueOnError)
	fs.BoolVar(&probe, "probe", false, "Probe Job Object + AppContainer / Low-IL / Restricted Token support and print JSON")
	fs.StringVar(&planPath, "plan", "", "Path to NativeGuardPlan JSON file")
	fs.StringVar(&cwd, "cwd", "", "Working directory for guarded process")
	fs.StringVar(&tmpDir, "tmp", "", "Scoped temporary directory (TMP/TEMP/TMPDIR)")
	fs.StringVar(&memory, "memory", "", "Job memory limit (e.g. 2G, 512M, 50%, off)")
	fs.IntVar(&maxProcs, "max-procs", 0, "Job active process limit (64..65536)")
	fs.BoolVar(&noRestrictedToken, "no-restricted-token", false, "Deprecated: equivalent to --isolation none (requires the explicit unguarded opt-in)")
	fs.StringVar(&isolationFlag, "isolation", string(DefaultIsolation), "Process isolation: appcontainer (default, file isolation) | lowil | restricted")
	fs.BoolVar(&allowUnguarded, AllowUnguardedFlag, false, "Explicitly allow a loud fallback to an UNGUARDED process if an isolation step fails (same as KRIYA_NATIVE_GUARD=unguarded)")
	fs.Var(&extraBlocked, "block", "Additional blocked secret path (repeatable)")

	if err := fs.Parse(os.Args[1:]); err != nil {
		os.Exit(2)
	}

	mode, err := parseIsolationMode(isolationFlag)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
		os.Exit(2)
	}
	if noRestrictedToken {
		mode = IsolationNone
	}
	optIn, optInSource := unguardedOptIn(allowUnguarded, os.Getenv(UnguardedEnvName))

	if probe {
		res := finalizeProbe(probeOS(), mode)
		b, _ := json.Marshal(res)
		fmt.Println(string(b))
		if !res.OK {
			os.Exit(1)
		}
		os.Exit(0)
	}

	if mode == IsolationNone && !optIn {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: FAIL-CLOSED: isolation \"none\" (--no-restricted-token) disables process isolation; "+
			"set %s=%s or pass --%s to explicitly run unguarded\n", UnguardedEnvName, UnguardedEnvValue, AllowUnguardedFlag)
		os.Exit(ExitGuardFailure)
	}

	argv := fs.Args()
	var plan Plan
	if planPath != "" {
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

	envMap := envSliceToMap(baseEnv)
	home := plan.Home
	if home == "" {
		for k, v := range envMap {
			if strings.EqualFold(k, "USERPROFILE") && strings.TrimSpace(v) != "" {
				home = strings.TrimSpace(v)
			}
		}
	}
	cfg := LaunchConfig{
		Cwd:                plan.Cwd,
		TmpDir:             plan.TmpDir,
		Argv:               argv,
		Env:                scrubEnv(baseEnv, plan.TmpDir, guardLabel(mode)),
		Blocked:            blocked,
		MemoryMaxBytes:     memBytes,
		ActiveProcessLimit: procLimit,
		Isolation:          mode,
		AllowUnguarded:     optIn,
		OptInSource:        optInSource,
		Home:               home,
		RW:                 plan.RW,
		RO:                 plan.RO,
	}

	code, err := runGuarded(cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kriya-win-guard: %v\n", err)
	}
	os.Exit(code)
}
