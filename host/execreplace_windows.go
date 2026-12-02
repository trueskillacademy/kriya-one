//go:build windows

package main

import "errors"

// Windows jobs run under the supervisor (jobd), which puts the token in the job's environment itself.
func execReplace(prog string, argv, env []string) error {
	return errors.New("claude-exec is not used on Windows")
}
