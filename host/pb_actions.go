package main

// Kriya item 81 (part A): assistant-style quick actions on the phone, the bridge op "action" {action, params,
// approved} (the shared schema: docs/PHONE-ACTIONS-BRIDGE.md, {action, params}). Android intents through `am start` and
// content providers through `content` first; UI taps only where Android has no other way (the Send button of a
// prefilled message, the Save of the calendar editor when the provider refuses the shell, the flashlight's Quick
// Settings tile). Every answer is {line, done, …}: one short line of what happened, read back where the phone lets
// us (dumpsys alarm, the calendar provider, telephony.registry, the conversation on screen, media_session, settings).
// Calls and messages are outward: without approved:true (the tool checked an APPROVED request_approval, like the
// send guard of act) the recipient is resolved and named, and nothing is dialled, opened or tapped.

import (
	"fmt"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // the phone's time zone for reminders (the bridge may run where the OS has no zoneinfo)
)

// actSleep: the waits for the phone to settle (tests make them instant).
var actSleep = time.Sleep

func (b *bridge) action(d *phoneDev, a map[string]any, t *opTiming) (any, error) {
	name := str(a["action"])
	p, _ := a["params"].(map[string]any)
	if p == nil {
		p = map[string]any{}
	}
	approved := a["approved"] == true
	name, p = normalizeAction(name, p)
	if name == "open_app" {
		return nil, oerr("not_supported", "open_app is not a quick action on the phone bridge: use device_open (the bridge's op open_app)")
	}
	run, ok := map[string]func(*drive, *opTiming, map[string]any, bool) (map[string]any, error){
		"alarm": actAlarm, "timer": actTimer, "reminder": actReminder, "call": actCall, "message": actMessage,
		"navigate": actNavigate, "play": actPlay, "toggle": actToggle,
	}[name]
	if !ok {
		return nil, oerr("bad_args", "action: alarm, timer, reminder, call, message, navigate, play or toggle")
	}
	v := b.engage(d, a)
	if err := v.awake(t); err != nil {
		return nil, err
	}
	r, err := run(v, t, p, approved)
	if r != nil {
		if _, ok := r["done"]; !ok {
			r["done"] = true
		}
		r["action"] = name
	}
	return r, err
}

// normalizeAction: the Kriya app's vocabulary (part B, server/phoneaction.ts ACTION_PARAMS: sms, whatsapp,
// play_music, flashlight, dnd, volume, reminder {title, at, minutes_before}, navigate modes driving…) → the bridge's.
// The bridge's own names pass unchanged; both are in docs/phone-action.schema.json.
func normalizeAction(name string, p map[string]any) (string, map[string]any) {
	q := map[string]any{}
	for k, v := range p {
		q[k] = v
	}
	onOff := func(v any) string {
		if v == true {
			return "on"
		}
		return "off"
	}
	switch name {
	case "sms", "whatsapp":
		q["app"] = name
		return "message", q
	case "play_music":
		parts := []string{pstr(p, "query")}
		for _, k := range []string{"artist", "album"} {
			if s := pstr(p, k); s != "" {
				parts = append(parts, s)
			}
			delete(q, k)
		}
		q["query"] = strings.Join(parts, " ")
		return "play", q
	case "flashlight", "dnd":
		return "toggle", map[string]any{"what": name, "value": onOff(p["on"])}
	case "volume":
		r := map[string]any{"what": "volume", "stream": firstNonEmpty(pstr(p, "stream"), "music")}
		if c := pstr(p, "change"); c != "" {
			r["value"] = c
		} else {
			r["value"] = pstr(p, "level")
		}
		return "toggle", r
	case "reminder":
		if _, ok := p["title"]; ok {
			q["text"] = p["title"]
			delete(q, "title")
		}
		if _, ok := p["at"]; ok {
			q["when"] = p["at"]
			delete(q, "at")
		}
		if _, ok := p["minutes_before"]; ok {
			q["minutes"] = p["minutes_before"]
			delete(q, "minutes_before")
		}
		delete(q, "notes")
		return "reminder", q
	case "navigate":
		if m, ok := map[string]string{"driving": "drive", "walking": "walk", "bicycling": "bike"}[pstr(p, "mode")]; ok {
			q["mode"] = m
		}
		return "navigate", q
	}
	return name, q
}

// ---------------------------------------------------------------- small helpers

var (
	reAmFail    = regexp.MustCompile(`(?i)unable to resolve Intent|No Activity found|does not exist|Error: Activity class`)
	reAmDenied  = regexp.MustCompile(`(?i)Permission Denial|SecurityException|not allowed|restricted by|DISALLOW_`)
	reNumberArg = regexp.MustCompile(`^\+?[0-9 ()-]{3,20}$`)
)

// amStart: `am start <args>`; an intent no app takes is not_found (`what` names it), a refusal policy_blocked.
func amStart(d *phoneDev, args, what string) error {
	out, err := d.sh("am start "+args+" 2>&1", 20*time.Second)
	if err != nil {
		return err
	}
	if reAmFail.MatchString(out) {
		return oerr("not_found", "no app on the phone takes %s", what)
	}
	if reAmDenied.MatchString(out) {
		return oerr("policy_blocked", "the phone refused %s from the bridge (%s)", what, firstLine(strings.TrimSpace(out[strings.Index(out, "\n")+1:])))
	}
	return nil
}

func pstr(p map[string]any, k string) string {
	switch v := p[k].(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return ""
}

func clipS(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}

func installed(d *phoneDev, pkg string) bool {
	out, _ := d.sh("pm path "+pkg, 10*time.Second)
	return strings.Contains(out, "package:")
}

// ---------------------------------------------------------------- content provider rows

// parseContentRows: `content query` output ("Row: 0 k1=v1, k2=v2") with the projection's keys in order (a value may
// hold ", " or "=").
func parseContentRows(out string, keys []string) []map[string]string {
	var rows []map[string]string
	for _, l := range strings.Split(strings.ReplaceAll(out, "\r", ""), "\n") {
		if !strings.HasPrefix(l, "Row: ") {
			continue
		}
		rest := l[5:]
		if i := strings.IndexByte(rest, ' '); i >= 0 {
			rest = rest[i+1:]
		}
		row := map[string]string{}
		for i, k := range keys {
			if !strings.HasPrefix(rest, k+"=") {
				break
			}
			rest = rest[len(k)+1:]
			end := len(rest)
			if i+1 < len(keys) {
				if j := strings.Index(rest, ", "+keys[i+1]+"="); j >= 0 {
					end = j
				}
			}
			row[k] = rest[:end]
			rest = strings.TrimPrefix(rest[end:], ", ")
		}
		rows = append(rows, row)
	}
	return rows
}

func sqlQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

// ---------------------------------------------------------------- times and durations

var reDurPart = regexp.MustCompile(`(?i)(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)`)

// parseDuration: "5m", "1h30m", "90s", "10 minutes", "1 hour 5 min", or plain seconds.
func parseDuration(s string) (int, error) {
	s = strings.TrimSpace(s)
	if n, err := strconv.Atoi(s); err == nil {
		if n <= 0 {
			return 0, fmt.Errorf("a duration above 0")
		}
		return n, nil
	}
	ms := reDurPart.FindAllStringSubmatch(s, -1)
	if ms == nil || strings.HasPrefix(s, "-") || strings.TrimSpace(reDurPart.ReplaceAllString(s, "")) != "" {
		return 0, fmt.Errorf("a duration like 5m, 1h30m, 90s or 10 minutes")
	}
	total := 0
	for _, m := range ms {
		n, _ := strconv.Atoi(m[1])
		switch strings.ToLower(m[2])[0] {
		case 'h':
			total += n * 3600
		case 'm':
			total += n * 60
		default:
			total += n
		}
	}
	if total <= 0 {
		return 0, fmt.Errorf("a duration above 0")
	}
	return total, nil
}

func durText(sec int) string {
	h, m, s := sec/3600, sec%3600/60, sec%60
	var p []string
	if h > 0 {
		p = append(p, fmt.Sprintf("%d h", h))
	}
	if m > 0 {
		p = append(p, fmt.Sprintf("%d min", m))
	}
	if s > 0 {
		p = append(p, fmt.Sprintf("%d s", s))
	}
	return strings.Join(p, " ")
}

var (
	reHHMM   = regexp.MustCompile(`^([01]?\d|2[0-3])[:.]([0-5]\d)$`)
	reIn     = regexp.MustCompile(`(?i)^in\s+(\d+)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d)$`)
	reTmrw   = regexp.MustCompile(`(?i)^tomorrow\s+(?:at\s+)?(\d{1,2}[:.]\d\d)$`)
	reAbsDay = regexp.MustCompile(`^(\d{4}-\d\d-\d\d)[ T](\d{1,2}:\d\d)(?::\d\d)?$`)
)

// parseWhen: the phone's local time for a reminder (see the schema).
func parseWhen(s string, now time.Time) (time.Time, error) {
	s = strings.TrimSpace(s)
	loc := now.Location()
	hm := func(x string) (int, int, bool) {
		m := reHHMM.FindStringSubmatch(x)
		if m == nil {
			return 0, 0, false
		}
		h, _ := strconv.Atoi(m[1])
		mi, _ := strconv.Atoi(m[2])
		return h, mi, true
	}
	if h, m, ok := hm(s); ok {
		at := time.Date(now.Year(), now.Month(), now.Day(), h, m, 0, 0, loc)
		if !at.After(now) {
			at = at.AddDate(0, 0, 1)
		}
		return at, nil
	}
	if m := reTmrw.FindStringSubmatch(s); m != nil {
		if h, mi, ok := hm(m[1]); ok {
			return time.Date(now.Year(), now.Month(), now.Day()+1, h, mi, 0, 0, loc), nil
		}
	}
	if m := reIn.FindStringSubmatch(s); m != nil {
		n, _ := strconv.Atoi(m[1])
		switch strings.ToLower(m[2])[0] {
		case 'm':
			return now.Add(time.Duration(n) * time.Minute).Truncate(time.Minute), nil
		case 'h':
			return now.Add(time.Duration(n) * time.Hour).Truncate(time.Minute), nil
		default:
			return now.AddDate(0, 0, n).Truncate(time.Minute), nil
		}
	}
	if m := reAbsDay.FindStringSubmatch(s); m != nil {
		if at, err := time.ParseInLocation("2006-01-02 15:04", m[1]+" "+fmt.Sprintf("%05s", m[2]), loc); err == nil {
			return at, nil
		}
	}
	return time.Time{}, fmt.Errorf(`when: "2026-11-09 09:00", "HH:MM", "tomorrow HH:MM" or "in 20 minutes"`)
}

// phoneNow: the phone's clock and time zone.
func phoneNow(d *phoneDev) (time.Time, error) {
	out, err := d.sh("date +%s; getprop persist.sys.timezone", 10*time.Second)
	if err != nil {
		return time.Time{}, err
	}
	l := strings.Fields(out)
	if len(l) < 1 {
		return time.Time{}, oerr("internal", "can't read the phone's clock")
	}
	sec, err := strconv.ParseInt(l[0], 10, 64)
	if err != nil {
		return time.Time{}, oerr("internal", "can't read the phone's clock")
	}
	loc := time.UTC
	if len(l) > 1 {
		if z, err := time.LoadLocation(l[1]); err == nil {
			loc = z
		}
	}
	return time.Unix(sec, 0).In(loc), nil
}

// ---------------------------------------------------------------- alarm

var dayNum = map[string]int{"sun": 1, "mon": 2, "tue": 3, "wed": 4, "thu": 5, "fri": 6, "sat": 7}
var dayName = []string{"", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"}

var reAlarmClock = regexp.MustCompile(`time:\d+ = (\d{4}-\d\d-\d\d \d\d:\d\d)`)

// parseAlarmClocks: the "next alarm clock" times of `dumpsys alarm` (wall-clock times, as the phone prints them).
func parseAlarmClocks(out string) []time.Time {
	var ts []time.Time
	i := strings.Index(strings.ToLower(out), "next alarm clock")
	if i < 0 {
		i = strings.Index(out, "nextAlarmClock")
	}
	if i < 0 {
		return nil
	}
	sec := out[i:]
	if j := strings.Index(sec[1:], "\n\n"); j > 0 {
		sec = sec[:j+1]
	}
	for _, m := range reAlarmClock.FindAllStringSubmatch(sec, -1) {
		if t, err := time.Parse("2006-01-02 15:04", m[1]); err == nil {
			ts = append(ts, t)
		}
	}
	return ts
}

func nextAlarms(d *phoneDev) []time.Time {
	out, _ := d.sh("dumpsys alarm | grep -i -A4 'next alarm clock\\|nextAlarmClock'", 15*time.Second)
	return parseAlarmClocks(out)
}

func actAlarm(v *drive, t *opTiming, p map[string]any, _ bool) (map[string]any, error) {
	d := v.d
	op := pstr(p, "op")
	if op == "" {
		op = "set"
	}
	label := clipS(pstr(p, "label"), 80)
	var h, m int
	hasTime := false
	if s := pstr(p, "time"); s != "" {
		mm := reHHMM.FindStringSubmatch(s)
		if mm == nil {
			return nil, oerr("bad_args", "time: 24-hour HH:MM")
		}
		h, _ = strconv.Atoi(mm[1])
		m, _ = strconv.Atoi(mm[2])
		hasTime = true
	}
	switch op {
	case "list":
		ac := nextAlarms(d)
		if len(ac) == 0 {
			return map[string]any{"line": "no alarm is set (none the phone knows of)", "alarms": []string{}}, nil
		}
		return map[string]any{"line": fmt.Sprintf("next alarm: %s (the Clock app has the full list)", ac[0].Format("Mon 2 Jan 15:04")), "alarms": []string{ac[0].Format("2006-01-02 15:04")}}, nil
	case "dismiss":
		args := "-a android.intent.action.DISMISS_ALARM"
		what := "the next alarm"
		switch {
		case hasTime:
			args += fmt.Sprintf(" --es android.intent.extra.alarm.SEARCH_MODE android.time --ei android.intent.extra.alarm.HOUR %d --ei android.intent.extra.alarm.MINUTES %d", h, m)
			what = fmt.Sprintf("the %02d:%02d alarm", h, m)
		case label != "":
			args += " --es android.intent.extra.alarm.SEARCH_MODE android.label --es android.intent.extra.alarm.MESSAGE " + devQuote(label)
			what = fmt.Sprintf("the alarm '%s'", label)
		default:
			args += " --es android.intent.extra.alarm.SEARCH_MODE android.next"
		}
		if err := amStart(d, args, "dismissing an alarm"); err != nil {
			return nil, err
		}
		actSleep(1500 * time.Millisecond)
		next := "none"
		if ac := nextAlarms(d); len(ac) > 0 {
			next = ac[0].Format("Mon 15:04")
		}
		return map[string]any{"line": fmt.Sprintf("asked the Clock app to dismiss %s (next alarm now: %s; it may ask on the phone when several match)", what, next)}, nil
	case "set":
	default:
		return nil, oerr("bad_args", "op: set, list or dismiss")
	}
	if !hasTime {
		return nil, oerr("bad_args", "time: 24-hour HH:MM")
	}
	args := fmt.Sprintf("-a android.intent.action.SET_ALARM --ei android.intent.extra.alarm.HOUR %d --ei android.intent.extra.alarm.MINUTES %d", h, m)
	if label != "" {
		args += " --es android.intent.extra.alarm.MESSAGE " + devQuote(label)
	}
	var days []int
	if ds, ok := p["days"].([]any); ok && len(ds) > 0 {
		seen := map[int]bool{}
		for _, x := range ds {
			ds := strings.ToLower(strings.TrimSpace(fmt.Sprint(x)))
			n, ok := 0, false
			if len(ds) >= 3 {
				n, ok = dayNum[ds[:3]]
			}
			if !ok {
				return nil, oerr("bad_args", "days: mon, tue, wed, thu, fri, sat, sun")
			}
			if !seen[n] {
				seen[n] = true
				days = append(days, n)
			}
		}
		// Monday first, Sunday last (as people say them)
		sort.Slice(days, func(i, j int) bool { return (days[i]+5)%7 < (days[j]+5)%7 })
		var ns []string
		for _, n := range days {
			ns = append(ns, strconv.Itoa(n))
		}
		args += " --eial android.intent.extra.alarm.DAYS " + strings.Join(ns, ",")
	}
	args += " --ez android.intent.extra.alarm.SKIP_UI true"
	if err := amStart(d, args, "an alarm (no clock app)"); err != nil {
		return nil, err
	}
	desc := fmt.Sprintf("%02d:%02d", h, m)
	if label != "" {
		desc += fmt.Sprintf(" '%s'", label)
	}
	if len(days) > 0 {
		var ns []string
		for _, n := range days {
			ns = append(ns, dayName[n])
		}
		desc += " (" + strings.Join(ns, ", ") + ")"
	}
	actSleep(1500 * time.Millisecond)
	ac := nextAlarms(d)
	res := map[string]any{"time": fmt.Sprintf("%02d:%02d", h, m), "checked": false}
	for _, x := range ac {
		if x.Hour() == h && x.Minute() == m {
			res["checked"] = true
			res["line"] = fmt.Sprintf("alarm set for %s (checked: next alarm %s)", desc, x.Format("Mon 15:04"))
			return res, nil
		}
	}
	if len(ac) > 0 {
		res["line"] = fmt.Sprintf("alarm set for %s (the Clock app took it; the next alarm is %s, an earlier one)", desc, ac[0].Format("Mon 15:04"))
	} else {
		res["line"] = fmt.Sprintf("alarm set for %s (the Clock app took it; not read back: the phone shows no next alarm yet)", desc)
	}
	return res, nil
}

// ---------------------------------------------------------------- timer

func actTimer(v *drive, t *opTiming, p map[string]any, _ bool) (map[string]any, error) {
	d := v.d
	sec := int(num(p["seconds"], 0))
	if sec == 0 && pstr(p, "duration") != "" {
		var err error
		if sec, err = parseDuration(pstr(p, "duration")); err != nil {
			return nil, oerr("bad_args", "duration: %v", err)
		}
	}
	if sec <= 0 || sec > 86400 {
		return nil, oerr("bad_args", "seconds (1 to 86400) or duration (\"5m\", \"1h30m\")")
	}
	label := clipS(pstr(p, "label"), 80)
	args := fmt.Sprintf("-a android.intent.action.SET_TIMER --ei android.intent.extra.alarm.LENGTH %d", sec)
	if label != "" {
		args += " --es android.intent.extra.alarm.MESSAGE " + devQuote(label)
	}
	args += " --ez android.intent.extra.alarm.SKIP_UI true"
	if err := amStart(d, args, "a timer (no clock app)"); err != nil {
		return nil, err
	}
	desc := durText(sec)
	if label != "" {
		desc += fmt.Sprintf(" '%s'", label)
	}
	actSleep(1500 * time.Millisecond)
	out, _ := d.sh("dumpsys notification | grep -E 'NotificationRecord.*pkg=com\\.(google\\.)?android\\.deskclock'", 15*time.Second)
	if strings.Contains(out, "deskclock") {
		return map[string]any{"line": fmt.Sprintf("timer set for %s (checked: the Clock app shows a timer)", desc), "seconds": sec, "checked": true}, nil
	}
	return map[string]any{"line": fmt.Sprintf("timer set for %s (not read back: no timer notification from the Clock app yet)", desc), "seconds": sec, "checked": false}, nil
}

// ---------------------------------------------------------------- reminder (a calendar event with a reminder)

const calURI = "content://com.android.calendar"

func refused(out string) bool {
	return reAmDenied.MatchString(out) || strings.Contains(out, "Error while accessing provider")
}

func actReminder(v *drive, t *opTiming, p map[string]any, _ bool) (map[string]any, error) {
	d := v.d
	text := clipS(pstr(p, "text"), 200)
	if text == "" || pstr(p, "when") == "" {
		return nil, oerr("bad_args", "text and when")
	}
	before := int(math.Max(0, math.Min(40320, num(p["minutes"], 0))))
	now, err := phoneNow(d)
	if err != nil {
		return nil, err
	}
	at, err := parseWhen(pstr(p, "when"), now)
	if err != nil {
		return nil, oerr("bad_args", "%v", err)
	}
	start := at.UnixMilli()
	end := start + 30*60*1000
	whenS := at.Format("Mon 2 Jan 15:04")
	alert := "at the time"
	if before > 0 {
		alert = fmt.Sprintf("%d min before", before)
	}
	res := map[string]any{"at": at.Format(time.RFC3339), "text": text}

	// path 1: the calendar provider
	cals, _ := d.sh("content query --uri "+calURI+"/calendars --projection _id:calendar_access_level:visible:isPrimary:account_name 2>&1", 15*time.Second)
	if !refused(cals) {
		rows := parseContentRows(cals, []string{"_id", "calendar_access_level", "visible", "isPrimary", "account_name"})
		calID := ""
		for _, prim := range []bool{true, false} {
			for _, r := range rows {
				lvl, _ := strconv.Atoi(r["calendar_access_level"])
				if lvl >= 500 && r["visible"] != "0" && (!prim || r["isPrimary"] == "1") {
					calID = r["_id"]
					break
				}
			}
			if calID != "" {
				break
			}
		}
		if calID == "" {
			return nil, oerr("not_found", "no calendar on the phone takes events (add a Google account's calendar)")
		}
		ins := fmt.Sprintf("content insert --uri %s/events --bind %s --bind %s --bind %s --bind %s --bind %s --bind %s 2>&1", calURI,
			devQuote("calendar_id:i:"+calID), devQuote("title:s:"+text), devQuote(fmt.Sprintf("dtstart:l:%d", start)), devQuote(fmt.Sprintf("dtend:l:%d", end)),
			devQuote("eventTimezone:s:"+at.Location().String()), devQuote("hasAlarm:i:1"))
		out, err := d.sh(ins, 15*time.Second)
		if err != nil {
			return nil, err
		}
		if !refused(out) {
			q, _ := d.sh(fmt.Sprintf("content query --uri %s/events --projection _id:title:dtstart --where %s 2>&1", calURI, devQuote(fmt.Sprintf("calendar_id=%s AND dtstart=%d AND deleted=0", calID, start))), 15*time.Second)
			evID := 0
			for _, r := range parseContentRows(q, []string{"_id", "title", "dtstart"}) {
				if n, _ := strconv.Atoi(r["_id"]); r["title"] == text && n > evID {
					evID = n
				}
			}
			if evID == 0 {
				return nil, oerr("internal", "the calendar did not keep the event (inserted, but not found when read back)")
			}
			_, _ = d.sh(fmt.Sprintf("content insert --uri %s/reminders --bind %s --bind %s --bind %s 2>&1", calURI,
				devQuote(fmt.Sprintf("event_id:l:%d", evID)), devQuote(fmt.Sprintf("minutes:i:%d", before)), devQuote("method:i:1")), 15*time.Second)
			rq, _ := d.sh(fmt.Sprintf("content query --uri %s/reminders --projection _id:minutes:method --where %s 2>&1", calURI, devQuote(fmt.Sprintf("event_id=%d", evID))), 15*time.Second)
			check := "not read back: the event has no reminder row (the calendar's default notification applies)"
			for _, r := range parseContentRows(rq, []string{"_id", "minutes", "method"}) {
				if r["minutes"] == strconv.Itoa(before) {
					check = fmt.Sprintf("checked: event %d has the reminder", evID)
				}
			}
			res["path"], res["event"] = "provider", evID
			res["line"] = fmt.Sprintf("reminder '%s' set for %s, alert %s (calendar provider insert; %s)", clipS(text, 60), whenS, alert, check)
			return res, nil
		}
	}

	// path 2: the calendar app's editor, prefilled, then Save
	args := fmt.Sprintf("-a android.intent.action.INSERT -d %s/events --es title %s --el beginTime %d --el endTime %d --ez allDay false", calURI, devQuote(text), start, end)
	if err := amStart(d, args, "a new calendar event (no calendar app)"); err != nil {
		return nil, err
	}
	var save *pbNode
	for i := 0; i < 8 && save == nil; i++ {
		actSleep(700 * time.Millisecond)
		d.changed()
		nodes, _, err := v.read(t, 0)
		if err != nil {
			return nil, err
		}
		for j := range nodes {
			n := nodes[j]
			if n.Click && n.Enabled && regexp.MustCompile(`(?i)^save$`).MatchString(nodeLabel(n)) {
				save = &n
				break
			}
		}
	}
	res["path"] = "intent"
	if save == nil {
		res["done"] = false
		res["line"] = fmt.Sprintf("the calendar editor is open with '%s' on %s (the provider refused the shell) but has no Save button I can see: the user taps Save", clipS(text, 60), whenS)
		return res, nil
	}
	x, y := (save.B[0]+save.B[2])/2, (save.B[1]+save.B[3])/2
	if _, err := v.guardTap(t, x, y, false, nil); err != nil {
		return nil, err
	}
	if err := v.tap(t, x, y, 0); err != nil {
		return nil, err
	}
	actSleep(1200 * time.Millisecond)
	d.changed()
	check := "not confirmed: the editor is still open"
	if nodes, _, err := v.read(t, 0); err == nil {
		gone := true
		for _, n := range nodes {
			if n.Click && regexp.MustCompile(`(?i)^save$`).MatchString(nodeLabel(n)) {
				gone = false
			}
		}
		if gone {
			check = "checked: the editor closed"
		}
	}
	res["line"] = fmt.Sprintf("reminder '%s' for %s added through the Calendar app's editor (the provider refused the shell), tapped Save; %s; the alert is the calendar's default", clipS(text, 60), whenS, check)
	return res, nil
}

// ---------------------------------------------------------------- contacts

type contact struct{ Name, Number, Type string }

var phoneTypes = map[string]string{"1": "home", "2": "mobile", "3": "work", "4": "work fax", "5": "home fax", "6": "pager", "7": "other", "17": "work mobile"}

func digitsOf(s string) string {
	var b strings.Builder
	for i, r := range s {
		if r >= '0' && r <= '9' || (r == '+' && i == 0) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// sameNumber: two spellings of one number (the last 10 digits).
func numKey(s string) string {
	d := strings.TrimPrefix(digitsOf(s), "+")
	if len(d) > 10 {
		d = d[len(d)-10:]
	}
	return d
}

// recipient: {contact | number} → one contact, or candidates (done:false answer) when several match.
func recipient(d *phoneDev, p map[string]any) (*contact, map[string]any, error) {
	if n := pstr(p, "number"); n != "" {
		if !reNumberArg.MatchString(n) || len(digitsOf(n)) < 3 {
			return nil, nil, oerr("bad_args", "number: digits, + ( ) - and spaces")
		}
		return &contact{Number: n}, nil, nil
	}
	name := clipS(pstr(p, "contact"), 80)
	if name == "" {
		return nil, nil, oerr("bad_args", "contact (a name) or number")
	}
	like := strings.NewReplacer("%", "", "_", "").Replace(name)
	out, err := d.sh(fmt.Sprintf("content query --uri content://com.android.contacts/data/phones --projection display_name:data1:data2:contact_id --where %s 2>&1",
		devQuote("display_name LIKE "+sqlQuote("%"+like+"%"))), 20*time.Second)
	if err != nil {
		return nil, nil, err
	}
	if refused(out) {
		return nil, nil, oerr("policy_blocked", "the phone refused the contacts query from the bridge: give the number")
	}
	var all []contact
	seen := map[string]bool{}
	for _, r := range parseContentRows(out, []string{"display_name", "data1", "data2", "contact_id"}) {
		k := r["contact_id"] + "|" + numKey(r["data1"])
		if r["data1"] == "" || seen[k] {
			continue
		}
		seen[k] = true
		ty := phoneTypes[r["data2"]]
		if ty == "" {
			ty = "other"
		}
		all = append(all, contact{r["display_name"], r["data1"], ty})
	}
	var exact []contact
	for _, c := range all {
		if strings.EqualFold(strings.TrimSpace(c.Name), name) {
			exact = append(exact, c)
		}
	}
	if len(exact) > 0 {
		all = exact
	}
	switch len(all) {
	case 0:
		return nil, nil, oerr("not_found", "no contact on the phone matches %q (give the number)", name)
	case 1:
		return &all[0], nil, nil
	}
	var cands []map[string]any
	var parts []string
	for i, c := range all {
		if i >= 8 {
			break
		}
		cands = append(cands, map[string]any{"name": c.Name, "number": c.Number, "type": c.Type})
		parts = append(parts, fmt.Sprintf("%s (%s) %s", c.Name, c.Type, c.Number))
	}
	return nil, map[string]any{"done": false, "ambiguous": true, "candidates": cands,
		"line": fmt.Sprintf("%d numbers match %q: %s; say which (give the number)", len(all), name, strings.Join(parts, "; "))}, nil
}

func (c *contact) String() string {
	if c.Name == "" {
		return c.Number
	}
	return fmt.Sprintf("%s (%s)", c.Name, c.Number)
}

// ---------------------------------------------------------------- call

var reCallState = regexp.MustCompile(`mCallState=(\d)`)

func actCall(v *drive, t *opTiming, p map[string]any, approved bool) (map[string]any, error) {
	d := v.d
	c, amb, err := recipient(d, p)
	if err != nil || amb != nil {
		return amb, err
	}
	res := map[string]any{"to": c.Name, "number": c.Number}
	if !approved {
		res["done"], res["needsApproval"] = false, true
		res["line"] = fmt.Sprintf("not called: calling %s needs the user's approval", c)
		return res, nil
	}
	if err := amStart(d, "-a android.intent.action.CALL -d tel:"+digitsOf(c.Number), "a phone call"); err != nil {
		return nil, err
	}
	actSleep(2500 * time.Millisecond)
	out, _ := d.sh("dumpsys telephony.registry | grep -m2 mCallState", 10*time.Second)
	if m := reCallState.FindStringSubmatch(out); m != nil && m[1] != "0" {
		res["line"] = fmt.Sprintf("calling %s (checked: the call is up)", c)
		return res, nil
	}
	res["line"] = fmt.Sprintf("calling %s (not confirmed: no call is up yet; the phone may ask which SIM)", c)
	return res, nil
}

// ---------------------------------------------------------------- message (SMS, WhatsApp)

var reSendLabel = regexp.MustCompile(`(?i)^send( sms| mms| message| encrypted message)?$`)
var reSendID = regexp.MustCompile(`(?i)[:/](send|send_message_button\w*|compose_message_send\w*|send_button\w*)$`)

// countryCodes: the SIM's country → its calling code, for a national number in a wa.me link.
var countryCodes = map[string]string{"in": "91", "us": "1", "ca": "1", "gb": "44", "au": "61", "ae": "971", "sg": "65", "de": "49", "fr": "33", "nz": "64", "za": "27", "lk": "94", "np": "977", "bd": "880", "pk": "92", "my": "60", "ie": "353"}

func waNumber(d *phoneDev, n string) (string, error) {
	ds := digitsOf(n)
	if strings.HasPrefix(ds, "+") {
		return ds[1:], nil
	}
	if strings.HasPrefix(ds, "00") {
		return ds[2:], nil
	}
	cc, _ := d.sh("getprop gsm.sim.operator.iso-country", 5*time.Second)
	code := countryCodes[strings.ToLower(strings.TrimSpace(strings.Split(cc, ",")[0]))]
	if code == "" {
		return "", oerr("bad_args", "WhatsApp needs the number with its country code (+…)")
	}
	return code + strings.TrimLeft(ds, "0"), nil
}

func waEscape(s string) string { return strings.ReplaceAll(url.QueryEscape(s), "+", "%20") }

func actMessage(v *drive, t *opTiming, p map[string]any, approved bool) (map[string]any, error) {
	d := v.d
	text := pstr(p, "text")
	if text == "" || len([]rune(text)) > 1000 {
		return nil, oerr("bad_args", "text: 1 to 1000 characters")
	}
	app := strings.ToLower(pstr(p, "app"))
	if app == "" {
		app = "sms"
	}
	if app != "sms" && app != "whatsapp" {
		return nil, oerr("bad_args", "app: sms or whatsapp")
	}
	c, amb, err := recipient(d, p)
	if err != nil || amb != nil {
		return amb, err
	}
	kind := map[string]string{"sms": "an SMS", "whatsapp": "a WhatsApp message"}[app]
	res := map[string]any{"to": c.Name, "number": c.Number, "app": app}
	if !approved {
		res["done"], res["needsApproval"] = false, true
		res["line"] = fmt.Sprintf("not sent: %s to %s needs the user's approval", kind, c)
		return res, nil
	}
	pkg := ""
	if app == "sms" {
		if err := amStart(d, fmt.Sprintf("-a android.intent.action.SENDTO -d smsto:%s --es sms_body %s", digitsOf(c.Number), devQuote(text)), "an SMS (no messaging app)"); err != nil {
			return nil, err
		}
	} else {
		pkg = "com.whatsapp"
		if !installed(d, pkg) {
			if !installed(d, "com.whatsapp.w4b") {
				return nil, oerr("not_found", "WhatsApp is not installed on the phone")
			}
			pkg = "com.whatsapp.w4b"
		}
		num, err := waNumber(d, c.Number)
		if err != nil {
			return nil, err
		}
		if err := amStart(d, fmt.Sprintf("-a android.intent.action.VIEW -d %s -p %s", devQuote("https://wa.me/"+num+"?text="+waEscape(text)), pkg), "a WhatsApp link"); err != nil {
			return nil, err
		}
	}
	// the prefilled box and its Send button
	want := clipS(strings.TrimSpace(text), 24)
	want = strings.TrimSuffix(want, "…")
	var send *pbNode
	boxOK := false
	for i := 0; i < 10 && send == nil; i++ {
		actSleep(600 * time.Millisecond)
		d.changed()
		nodes, fg, err := v.read(t, 0)
		if err != nil {
			return nil, err
		}
		if pkg != "" && fg != pkg {
			continue
		}
		boxOK = false
		for _, n := range nodes {
			if n.Edit && strings.Contains(n.Text, want) {
				boxOK = true
			}
		}
		for j := range nodes {
			n := nodes[j]
			if n.Click && n.Enabled && (reSendLabel.MatchString(strings.TrimSpace(nodeLabel(n))) || reSendID.MatchString(n.ID)) {
				send = &n
				break
			}
		}
	}
	appName := map[string]string{"sms": "SMS", "whatsapp": "WhatsApp message"}[app]
	if send == nil {
		return nil, oerr("not_found", "%s to %s: no Send button on the screen (the app may want a first-run step: device_read shows it); nothing sent", appName, c)
	}
	if !boxOK {
		return nil, oerr("not_found", "%s to %s: the message box does not hold the text; nothing sent", appName, c)
	}
	x, y := (send.B[0]+send.B[2])/2, (send.B[1]+send.B[3])/2
	if _, err := v.guardTap(t, x, y, true, nil); err != nil {
		return nil, err
	}
	if err := v.tap(t, x, y, 0); err != nil {
		return nil, err
	}
	// read back: the text is in the conversation and no longer in the box
	check := "tapped Send, not confirmed (the text is still in the box or not on screen)"
	for i := 0; i < 4; i++ {
		actSleep(800 * time.Millisecond)
		d.changed()
		nodes, _, err := v.read(t, 0)
		if err != nil {
			break
		}
		inBox, shown := false, false
		for _, n := range nodes {
			if !strings.Contains(n.Text, want) && !strings.Contains(n.Desc, want) {
				continue
			}
			if n.Edit {
				inBox = true
			} else {
				shown = true
			}
		}
		if shown && !inBox {
			check = ""
			break
		}
	}
	if check == "" {
		res["line"] = fmt.Sprintf("%s sent to %s: '%s' (checked: it shows in the conversation)", appName, c, clipS(text, 60))
		res["checked"] = true
	} else {
		res["line"] = fmt.Sprintf("%s to %s: %s", appName, c, check)
		res["checked"] = false
	}
	return res, nil
}

// ---------------------------------------------------------------- navigate

const mapsPkg = "com.google.android.apps.maps"

func actNavigate(v *drive, t *opTiming, p map[string]any, _ bool) (map[string]any, error) {
	d := v.d
	dest := clipS(pstr(p, "destination"), 200)
	if dest == "" {
		return nil, oerr("bad_args", "destination")
	}
	mode := strings.ToLower(pstr(p, "mode"))
	if mode == "" {
		mode = "drive"
	}
	codes := map[string]string{"drive": "d", "walk": "w", "bike": "b", "two_wheeler": "l"}
	words := map[string]string{"drive": "car", "walk": "walking", "bike": "bike", "two_wheeler": "two-wheeler", "transit": "transit"}
	var args string
	if mode == "transit" {
		args = fmt.Sprintf("-a android.intent.action.VIEW -d %s -p %s", devQuote("https://www.google.com/maps/dir/?api=1&destination="+url.QueryEscape(dest)+"&travelmode=transit"), mapsPkg)
	} else if c, ok := codes[mode]; ok {
		args = "-a android.intent.action.VIEW -d " + devQuote("google.navigation:q="+url.QueryEscape(dest)+"&mode="+c)
	} else {
		return nil, oerr("bad_args", "mode: drive, walk, bike, two_wheeler or transit")
	}
	if err := amStart(d, args, "navigation (no maps app)"); err != nil {
		return nil, err
	}
	actSleep(1500 * time.Millisecond)
	fg, _, _ := d.foreground()
	what := "navigating to"
	if mode == "transit" {
		what = "transit directions to"
	}
	if fg == mapsPkg {
		return map[string]any{"line": fmt.Sprintf("%s '%s' by %s in Google Maps (checked: Maps is in front)", what, dest, words[mode])}, nil
	}
	return map[string]any{"line": fmt.Sprintf("%s '%s' by %s (not confirmed: %s is in front)", what, dest, words[mode], firstNonEmpty(fg, "nothing known"))}, nil
}

// ---------------------------------------------------------------- play

var musicApps = []struct{ key, pkg, name string }{
	{"youtube_music", "com.google.android.apps.youtube.music", "YouTube Music"},
	{"spotify", "com.spotify.music", "Spotify"},
}

var (
	rePkgLine   = regexp.MustCompile(`package=([\w.]+)`)
	rePlayState = regexp.MustCompile(`state=PlaybackState \{state=(\d+)`)
)

// parseMediaSessions: `dumpsys media_session` → package → its last PlaybackState (3 = playing).
func parseMediaSessions(out string) map[string]int {
	m := map[string]int{}
	cur := ""
	for _, l := range strings.Split(out, "\n") {
		if r := rePkgLine.FindStringSubmatch(l); r != nil {
			cur = r[1]
		}
		if r := rePlayState.FindStringSubmatch(l); r != nil && cur != "" {
			n, _ := strconv.Atoi(r[1])
			if _, ok := m[cur]; !ok || n == 3 {
				m[cur] = n
			}
		}
	}
	return m
}

func actPlay(v *drive, t *opTiming, p map[string]any, _ bool) (map[string]any, error) {
	d := v.d
	q := clipS(pstr(p, "query"), 200)
	if q == "" {
		return nil, oerr("bad_args", "query")
	}
	want := strings.ToLower(pstr(p, "app"))
	var app *struct{ key, pkg, name string }
	for i := range musicApps {
		a := &musicApps[i]
		if want != "" && want != a.key {
			continue
		}
		if installed(d, a.pkg) {
			app = a
			break
		}
		if want != "" {
			return nil, oerr("not_found", "%s is not installed on the phone", a.name)
		}
	}
	if want != "" && app == nil {
		return nil, oerr("bad_args", "app: youtube_music or spotify")
	}
	if app == nil {
		return nil, oerr("not_found", "neither YouTube Music nor Spotify is installed on the phone")
	}
	args := fmt.Sprintf("-a android.media.action.MEDIA_PLAY_FROM_SEARCH --es query %s --es android.intent.extra.focus %s -p %s", devQuote(q), devQuote("vnd.android.cursor.item/*"), app.pkg)
	if err := amStart(d, args, "play-from-search in "+app.name); err != nil {
		return nil, err
	}
	for i := 0; i < 3; i++ {
		actSleep(2 * time.Second)
		out, _ := d.sh("dumpsys media_session | grep -E 'package=|state=PlaybackState'", 15*time.Second)
		if parseMediaSessions(out)[app.pkg] == 3 {
			return map[string]any{"line": fmt.Sprintf("playing '%s' in %s (checked: it is playing)", q, app.name), "app": app.pkg}, nil
		}
	}
	return map[string]any{"line": fmt.Sprintf("asked %s to play '%s' (not playing yet: the app may want a tap; device_read shows it)", app.name, q), "app": app.pkg, "done": false}, nil
}

// ---------------------------------------------------------------- toggle

const policyMsg = "the phone's policy (a work profile's device policy, or a rule on the phone) blocks changing it from the bridge"

var reVolume = regexp.MustCompile(`volume is (\d+) in range \[(\d+)\.\.(\d+)\]`)

func parseVolume(out string) (v, lo, hi int, ok bool) {
	m := reVolume.FindStringSubmatch(out)
	if m == nil {
		return 0, 0, 0, false
	}
	v, _ = strconv.Atoi(m[1])
	lo, _ = strconv.Atoi(m[2])
	hi, _ = strconv.Atoi(m[3])
	return v, lo, hi, true
}

func pct(p map[string]any) (int, bool) {
	s := strings.TrimSuffix(pstr(p, "value"), "%")
	f, err := strconv.ParseFloat(s, 64)
	if err != nil || f < 0 || f > 100 {
		return 0, false
	}
	return int(math.Round(f)), true
}

func actToggle(v *drive, t *opTiming, p map[string]any, _ bool) (map[string]any, error) {
	d := v.d
	what := strings.ToLower(pstr(p, "what"))
	val := strings.ToLower(pstr(p, "value"))
	switch what {
	case "dnd":
		mode := map[string]string{"on": "priority", "priority": "priority", "off": "off", "alarms": "alarms", "none": "none"}[val]
		if mode == "" {
			return nil, oerr("bad_args", "dnd: on (priority only), alarms, none or off")
		}
		zen := map[string]string{"off": "0", "priority": "1", "none": "2", "alarms": "3"}[mode]
		out, err := d.sh("cmd notification set_dnd "+mode+" 2>&1", 10*time.Second)
		if err != nil {
			return nil, err
		}
		got, _ := d.sh("settings get global zen_mode", 10*time.Second)
		if strings.TrimSpace(got) != zen {
			why := ""
			if reAmDenied.MatchString(out) {
				why = " (" + firstLine(strings.TrimSpace(out)) + ")"
			}
			return nil, oerr("policy_blocked", "Do Not Disturb not changed: %s%s", policyMsg, why)
		}
		desc := map[string]string{"off": "off", "priority": "on (priority only)", "alarms": "on (alarms only)", "none": "on (total silence)"}[mode]
		return map[string]any{"line": "Do Not Disturb " + desc + " (checked)", "value": mode}, nil
	case "volume":
		streams := map[string]string{"": "3", "music": "3", "media": "3", "ring": "2", "alarm": "4", "notification": "5", "call": "0"}
		sn, ok := streams[strings.ToLower(pstr(p, "stream"))]
		if !ok {
			return nil, oerr("bad_args", "stream: music, ring, alarm, notification or call")
		}
		sname := map[string]string{"3": "media", "2": "ring", "4": "alarm", "5": "notification", "0": "call"}[sn]
		get := "cmd media_session volume --stream " + sn + " --get 2>&1"
		before, err := d.sh(get, 10*time.Second)
		if err != nil {
			return nil, err
		}
		cur, lo, hi, ok := parseVolume(before)
		if !ok {
			return nil, oerr("not_supported", "the phone's `cmd media_session volume` did not answer (%s)", firstLine(strings.TrimSpace(before)))
		}
		var cmd string
		target := -1
		switch val {
		case "up":
			cmd = "--adj raise"
		case "down":
			cmd = "--adj lower"
		case "mute":
			target = lo
		case "unmute":
			target = cur
			if cur == lo {
				target = lo + max(1, (hi-lo)/3)
			}
		default:
			n, ok := pct(p)
			if !ok {
				return nil, oerr("bad_args", "volume: 0-100 (%%), up, down, mute or unmute")
			}
			target = lo + int(math.Round(float64(n)*float64(hi-lo)/100))
		}
		if target >= 0 {
			cmd = fmt.Sprintf("--set %d", target)
		}
		out, err := d.sh("cmd media_session volume --stream "+sn+" "+cmd+" 2>&1", 10*time.Second)
		if err != nil {
			return nil, err
		}
		after, _ := d.sh(get, 10*time.Second)
		now, _, _, ok := parseVolume(after)
		if !ok || (target >= 0 && now != target) {
			why := ""
			if reAmDenied.MatchString(out) {
				why = " (" + firstLine(strings.TrimSpace(out)) + ")"
			}
			return nil, oerr("policy_blocked", "%s volume not changed: %s%s", sname, policyMsg, why)
		}
		return map[string]any{"line": fmt.Sprintf("%s volume %d/%d (%d%%) (checked)", sname, now, hi, int(math.Round(float64(now-lo)*100/float64(max(1, hi-lo))))), "value": now, "max": hi}, nil
	case "brightness":
		if val == "auto" {
			_, _ = d.sh("settings put system screen_brightness_mode 1", 10*time.Second)
			got, _ := d.sh("settings get system screen_brightness_mode", 10*time.Second)
			if strings.TrimSpace(got) != "1" {
				return nil, oerr("policy_blocked", "brightness not changed: %s", policyMsg)
			}
			return map[string]any{"line": "brightness automatic (checked)", "value": "auto"}, nil
		}
		n, ok := pct(p)
		if !ok {
			return nil, oerr("bad_args", "brightness: 0-100 (%%) or auto")
		}
		lvl := max(1, int(math.Round(float64(n)*255/100)))
		_, err := d.sh(fmt.Sprintf("settings put system screen_brightness_mode 0; settings put system screen_brightness %d", lvl), 10*time.Second)
		if err != nil {
			return nil, err
		}
		gm, _ := d.sh("settings get system screen_brightness_mode", 10*time.Second)
		gl, _ := d.sh("settings get system screen_brightness", 10*time.Second)
		f := strings.Fields(gm + " " + gl)
		if len(f) < 2 || f[0] != "0" || f[1] != strconv.Itoa(lvl) {
			return nil, oerr("policy_blocked", "brightness not changed (the phone kept %s): %s", strings.Join(f, "/"), policyMsg)
		}
		return map[string]any{"line": fmt.Sprintf("brightness %d%% (manual, %d/255) (checked)", n, lvl), "value": lvl}, nil
	case "flashlight":
		on := map[string]int{"on": 1, "true": 1, "1": 1, "off": 0, "false": 0, "0": 0}
		want, ok := on[val]
		if !ok {
			return nil, oerr("bad_args", "flashlight: on or off")
		}
		return flashlight(v, t, want == 1)
	}
	return nil, oerr("bad_args", "what: flashlight, dnd, volume or brightness")
}

var reTorch = regexp.MustCompile(`(?i)^(flashlight|torch)\b`)

// flashlight: Android has no shell command for the torch (CameraManager.setTorchMode needs an app), so: Quick
// Settings, the Flashlight tile (its checked state), a tap if needed, the state read back, Quick Settings closed.
func flashlight(v *drive, t *opTiming, want bool) (map[string]any, error) {
	d := v.d
	tile := func() (*pbNode, bool, error) {
		d.changed()
		nodes, _, err := v.read(t, 0)
		if err != nil {
			return nil, false, err
		}
		for i := range nodes {
			n := nodes[i]
			if n.Click && reTorch.MatchString(nodeLabel(n)) {
				st := n.Checked
				if !n.Check {
					st = regexp.MustCompile(`(?i)\bon\b`).MatchString(n.Desc + " " + n.Text)
				}
				return &n, st, nil
			}
		}
		return nil, false, nil
	}
	if _, err := d.sh("cmd statusbar expand-settings", 10*time.Second); err != nil {
		return nil, err
	}
	defer d.sh("cmd statusbar collapse", 10*time.Second) //nolint:errcheck
	actSleep(700 * time.Millisecond)
	n, st, err := tile()
	if err != nil {
		return nil, err
	}
	word := map[bool]string{true: "on", false: "off"}
	if n == nil {
		return nil, oerr("not_found", "no Flashlight tile on the first page of Quick Settings (Android has no shell command for the torch): the user can add the tile")
	}
	if st == want {
		return map[string]any{"line": fmt.Sprintf("flashlight already %s (the Quick Settings tile says so)", word[want])}, nil
	}
	x, y := (n.B[0]+n.B[2])/2, (n.B[1]+n.B[3])/2
	if err := v.tap(t, x, y, 0); err != nil {
		return nil, err
	}
	actSleep(500 * time.Millisecond)
	n2, st2, err := tile()
	check := "not read back"
	if err == nil && n2 != nil {
		if st2 == want {
			check = "checked"
		} else {
			return nil, oerr("policy_blocked", "the flashlight stayed %s after the tile tap (the camera may be in use, or %s)", word[st2], policyMsg)
		}
	}
	return map[string]any{"line": fmt.Sprintf("flashlight %s (through the Quick Settings tile: Android has no shell command for the torch; %s)", word[want], check)}, nil
}
