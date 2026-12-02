//go:build !windows

package main

import "syscall"

// execReplace: become prog (claude-exec), so tmux sees Claude Code itself as the pane's command.
func execReplace(prog string, argv, env []string) error { return syscall.Exec(prog, argv, env) }
