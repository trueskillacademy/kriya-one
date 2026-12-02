package main

// Input for the desktop call (desk.go): the RemoteDesktop portal through the helper (the default: a one-time grant
// by the user, kept with a restore token), or ydotool (uinput) when the portal is not there. Both take screen pixels
// as the screenshot shows them.

import (
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

type deskInput interface {
	name() string
	pointer(x, y int) error
	click(button string, clicks int) error
	keys(chord []keySpec) error
	text(s string) error
	scroll(dx, dy int) error
}

// ---------------------------------------------------------------- the portal (through desk_helper.py)

type portalInput struct {
	d *deskCtl
}

func (p *portalInput) name() string { return "portal" }

// session: a RemoteDesktop session open in the helper (silent with the saved restore token; the first time GNOME asks
// the user to allow remote control, once).
func (p *portalInput) session() error {
	if p.d.portalOpen {
		return nil
	}
	r, err := p.d.hcall("portal_start", map[string]any{"token": p.d.cfg.PortalToken, "app_id": deskAppID}, 200*time.Second)
	if err != nil {
		return err
	}
	if t, _ := r["token"].(string); t != "" && t != p.d.cfg.PortalToken {
		p.d.cfg.PortalToken = t
		if err := saveDeskConfig(p.d.cfg); err != nil {
			p.d.log("desktop: can't save the portal's restore token: %v", err)
		}
	}
	p.d.streams = nil
	if ss, ok := r["streams"].([]any); ok {
		for _, s := range ss {
			if m, ok := s.(map[string]any); ok {
				p.d.streams = append(p.d.streams, [4]int{dnum(m["x"]), dnum(m["y"]), dnum(m["w"]), dnum(m["h"])})
			}
		}
	}
	p.d.portalOpen = true
	return nil
}

func (p *portalInput) call(op string, args map[string]any) error {
	if err := p.session(); err != nil {
		return err
	}
	_, err := p.d.hcall(op, args, 20*time.Second)
	if ce, ok := err.(*codedErr); ok && ce.Code == "no_session" {
		// the helper was restarted (its session went with it): open it again (silently, with the token), once
		p.d.portalOpen = false
		if err := p.session(); err != nil {
			return err
		}
		_, err = p.d.hcall(op, args, 20*time.Second)
	}
	return err
}

func (p *portalInput) pointer(x, y int) error {
	if err := p.session(); err != nil { // the stream's size first (it maps the screenshot's pixels)
		return err
	}
	sx, sy := p.d.toStream(x, y)
	return p.call("pointer", map[string]any{"x": sx, "y": sy})
}

var portalButtons = map[string]int{"left": 272, "right": 273, "middle": 274}

func (p *portalInput) click(button string, clicks int) error {
	return p.call("button", map[string]any{"button": portalButtons[button], "clicks": clicks})
}

func (p *portalInput) keys(chord []keySpec) error {
	ks := make([]int, len(chord))
	for i, k := range chord {
		ks[i] = k.Keysym
	}
	return p.call("keysym", map[string]any{"down": ks})
}

func (p *portalInput) text(s string) error { return p.call("text", map[string]any{"text": s}) }

func (p *portalInput) scroll(dx, dy int) error {
	return p.call("scroll", map[string]any{"dx": dx, "dy": dy})
}

// ---------------------------------------------------------------- ydotool (uinput; ydotoold must run)

type ydotoolInput struct {
	path string
	run  func(name string, args ...string) error
}

func newYdotool(path string) *ydotoolInput {
	if path == "" {
		path = "ydotool"
	}
	return &ydotoolInput{path: path, run: func(name string, args ...string) error {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, name, args...).CombinedOutput()
		if err != nil {
			msg := strings.TrimSpace(string(out))
			if len(msg) > 200 {
				msg = msg[:200]
			}
			return fmt.Errorf("ydotool: %v %s", err, msg)
		}
		return nil
	}}
}

func (y *ydotoolInput) name() string { return "ydotool" }

func (y *ydotoolInput) pointer(x, y2 int) error {
	return y.run(y.path, "mousemove", "--absolute", "-x", strconv.Itoa(x), "-y", strconv.Itoa(y2))
}

var ydoButtons = map[string]string{"left": "0xC0", "right": "0xC1", "middle": "0xC2"}

func (y *ydotoolInput) click(button string, clicks int) error {
	args := []string{"click"}
	if clicks > 1 {
		args = append(args, "--repeat", strconv.Itoa(clicks), "--next-delay", "80")
	}
	return y.run(y.path, append(args, ydoButtons[button])...)
}

func (y *ydotoolInput) keys(chord []keySpec) error {
	args := []string{"key"}
	for _, k := range chord {
		args = append(args, fmt.Sprintf("%d:1", k.Code))
	}
	for i := len(chord) - 1; i >= 0; i-- {
		args = append(args, fmt.Sprintf("%d:0", chord[i].Code))
	}
	return y.run(y.path, args...)
}

func (y *ydotoolInput) text(s string) error {
	return y.run(y.path, "type", "--key-delay", "8", "--", s)
}

func (y *ydotoolInput) scroll(dx, dy int) error {
	return y.run(y.path, "mousemove", "--wheel", "-x", strconv.Itoa(dx), "-y", strconv.Itoa(-dy))
}

func dnum(v any) int {
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	case int64:
		return int(n)
	}
	return 0
}
