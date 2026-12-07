//go:build windows

package main

import "os"

// links: Windows doesn't report a file's link count through os.FileInfo; the other checks stand.
func links(os.FileInfo) uint64 { return 1 }
