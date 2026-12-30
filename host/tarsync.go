package main

// A job folder travels as a tar over HTTPS (the launchpad's /host/files/<one-time ticket>, with this machine's key):
// in before the job starts, out when it finishes. Folders and regular files only (symlinks, devices and hard links are
// skipped both ways), never outside the folder, never through a symlink (or Windows junction) that is already there,
// within a size limit. Contents are copied byte for byte (CRLF stays CRLF). On Windows, names it can't hold (a:b
// streams, CON, trailing dots) are skipped, and on Windows and macOS a name differing from another only in case too.

import (
	"archive/tar"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

func limitArg(a map[string]any) int64 {
	if n, ok := a["maxBytes"].(float64); ok && n > 0 {
		return int64(n)
	}
	return 2 << 30
}

func transferURL(c *Config, a map[string]any) (string, error) {
	p := sArg(a, "path")
	if !strings.HasPrefix(p, "/host/files/") || strings.ContainsAny(p, "?#") {
		return "", errors.New("bad transfer path")
	}
	return c.URL + p, nil
}

func opSyncIn(c *Config, a map[string]any) (any, error) {
	job, err := jobArg(a)
	if err != nil {
		return nil, err
	}
	folder, err := inRoot(c, sArg(a, "folder"))
	if err != nil {
		return nil, err
	}
	u, err := transferURL(c, a)
	if err != nil {
		return nil, err
	}
	req, _ := http.NewRequest("GET", u, nil)
	req.Header.Set("Authorization", "Bearer "+c.Key)
	resp, err := httpClient(30 * time.Minute).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("download: HTTP %d %s", resp.StatusCode, strings.TrimSpace(string(b)))
	}
	if err := makeJobFolder(c, job, folder); err != nil {
		return nil, err
	}
	return untar(resp.Body, folder, limitArg(a))
}

type unpacked struct {
	Files   int      `json:"files"`
	Dirs    int      `json:"dirs"`
	Bytes   int64    `json:"bytes"`
	Skipped []string `json:"skipped"`
}

func safeRel(name string) (string, bool) { return safeRelFor(name, runtime.GOOS == "windows") }

// winReserved: names Windows gives a device, with any extension.
var winReserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$`)

// winBad: a name Windows can't hold as it is: a stream (a:b), characters it forbids, a trailing dot or space (it
// drops them, so two names become one), a device name.
func winBad(s string) bool {
	if strings.ContainsAny(s, `<>:"|?*`) || strings.HasSuffix(s, ".") || strings.HasSuffix(s, " ") || winReserved.MatchString(s) {
		return true
	}
	for _, r := range s {
		if r < 0x20 {
			return true
		}
	}
	return false
}

// safeRelFor: a relative path inside the folder (forward slashes), or false: absolute, a drive, `..`, and on Windows
// a name it can't hold.
func safeRelFor(name string, windows bool) (string, bool) {
	p := strings.ReplaceAll(name, "\\", "/")
	if p == "" || strings.HasPrefix(p, "/") || strings.Contains(p, "\x00") || (len(p) > 1 && p[1] == ':') {
		return "", false
	}
	parts := []string{}
	for _, s := range strings.Split(p, "/") {
		if s == "" || s == "." {
			continue
		}
		if s == ".." || (windows && winBad(s)) {
			return "", false
		}
		parts = append(parts, s)
	}
	if len(parts) == 0 {
		return "", false
	}
	return path.Join(parts...), true
}

// mkdirsNoLinks makes dest/rel as real folders, refusing a symlink or a file on the way.
func mkdirsNoLinks(dest, rel string) error {
	cur := dest
	for _, part := range strings.Split(rel, "/") {
		cur = filepath.Join(cur, part)
		st, err := os.Lstat(cur)
		if err != nil {
			if err := os.Mkdir(cur, 0o755); err != nil {
				return err
			}
			continue
		}
		if !st.IsDir() {
			return fmt.Errorf("%s is not a folder", cur)
		}
	}
	return nil
}

func untar(r io.Reader, dest string, max int64) (*unpacked, error) {
	return untarFor(r, dest, max, runtime.GOOS != "linux")
}

// untarFor: foldCase on a case-insensitive file system (Windows, macOS): a second name that differs from an earlier
// one only in case is skipped (it would overwrite it).
func untarFor(r io.Reader, dest string, max int64, foldCase bool) (*unpacked, error) {
	out := &unpacked{Skipped: []string{}}
	seen := map[string]string{}
	tr := tar.NewReader(r)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return out, nil
		}
		if err != nil {
			return out, err
		}
		rel, ok := safeRel(h.Name)
		if !ok {
			out.Skipped = append(out.Skipped, h.Name+" (unsafe path)")
			continue
		}
		if foldCase {
			k := strings.ToLower(rel)
			if prev, ok := seen[k]; ok && prev != rel {
				out.Skipped = append(out.Skipped, rel+" (differs only in case from "+prev+")")
				continue
			}
			seen[k] = rel
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := mkdirsNoLinks(dest, rel); err != nil {
				out.Skipped = append(out.Skipped, rel+"/ ("+err.Error()+")")
			} else {
				out.Dirs++
			}
		case tar.TypeReg, tar.TypeRegA:
			if out.Bytes+h.Size > max {
				return out, fmt.Errorf("the files are larger than %d MB", max>>20)
			}
			if dir := path.Dir(rel); dir != "." {
				if err := mkdirsNoLinks(dest, dir); err != nil {
					out.Skipped = append(out.Skipped, rel+" ("+err.Error()+")")
					continue
				}
			}
			target := filepath.Join(dest, filepath.FromSlash(rel))
			if st, err := os.Lstat(target); err == nil && !st.Mode().IsRegular() {
				out.Skipped = append(out.Skipped, rel+" (something else is in the way)")
				continue
			}
			tmp := filepath.Join(filepath.Dir(target), "."+filepath.Base(target)+".kriya.tmp")
			_ = os.Remove(tmp)
			f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC|os.O_EXCL, os.FileMode(h.Mode&0o777)|0o600)
			if err != nil {
				out.Skipped = append(out.Skipped, rel+" ("+err.Error()+")")
				continue
			}
			n, err := io.Copy(f, io.LimitReader(tr, h.Size))
			f.Close()
			if err != nil || n != h.Size {
				os.Remove(tmp)
				return out, fmt.Errorf("%s: short read", rel)
			}
			if err := os.Rename(tmp, target); err != nil {
				os.Remove(tmp)
				return out, err
			}
			_ = os.Chtimes(target, h.ModTime, h.ModTime)
			out.Files++
			out.Bytes += h.Size
		default:
			out.Skipped = append(out.Skipped, fmt.Sprintf("%s (type %c)", rel, h.Typeflag))
		}
	}
}

func opSyncOut(c *Config, a map[string]any) (any, error) {
	if _, err := jobArg(a); err != nil {
		return nil, err
	}
	folder, err := inRoot(c, sArg(a, "folder"))
	if err != nil {
		return nil, err
	}
	u, err := transferURL(c, a)
	if err != nil {
		return nil, err
	}
	max := limitArg(a)
	began := time.Now()
	// Walk first: the size limit is checked before anything is sent.
	type ent struct {
		rel string
		fi  os.FileInfo
		abs string
	}
	var ents []ent
	var total int64
	skipped := 0
	err = filepath.Walk(folder, func(p string, fi os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if p == folder {
			return nil
		}
		rel, _ := filepath.Rel(folder, p)
		if !fi.IsDir() && !fi.Mode().IsRegular() {
			skipped++
			return nil
		}
		if !fi.IsDir() {
			total += fi.Size()
			if total > max {
				return fmt.Errorf("%s is larger than %d MB", folder, max>>20)
			}
		}
		ents = append(ents, ent{filepath.ToSlash(rel), fi, p})
		return nil
	})
	if err != nil {
		return nil, err
	}
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		for _, e := range ents {
			h := &tar.Header{Name: e.rel, Mode: int64(e.fi.Mode().Perm()), ModTime: e.fi.ModTime(), Format: tar.FormatPAX}
			if e.fi.IsDir() {
				h.Typeflag, h.Name = tar.TypeDir, e.rel+"/"
			} else {
				h.Typeflag, h.Size = tar.TypeReg, e.fi.Size()
			}
			if err := tw.WriteHeader(h); err != nil {
				pw.CloseWithError(err)
				return
			}
			if !e.fi.IsDir() {
				f, err := os.Open(e.abs)
				if err != nil {
					pw.CloseWithError(err)
					return
				}
				// The size in the header is what was walked: a file that changed since is cut or padded.
				n, err := io.Copy(tw, io.LimitReader(f, e.fi.Size()))
				f.Close()
				if err == nil && n < e.fi.Size() {
					_, err = tw.Write(make([]byte, e.fi.Size()-n))
				}
				if err != nil {
					pw.CloseWithError(err)
					return
				}
			}
		}
		pw.CloseWithError(tw.Close())
	}()
	req, _ := http.NewRequest("PUT", u, pr)
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Content-Type", "application/x-tar")
	resp, err := httpClient(30 * time.Minute).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var res map[string]any
	_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&res)
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("upload: HTTP %d %v", resp.StatusCode, res["error"])
	}
	res["skippedHere"] = skipped
	copiedBack(folder, began, res) // leftovers.go
	return res, nil
}
