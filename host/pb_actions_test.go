package main

// Kriya item 81 (part A): the bridge op "action" (pb_actions.go), against the fake adb (pb_test.go): what runs on the
// phone, what is read back, and the approval guard of call / message.

import (
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

// actRig: a connected bridge on the fake adb; `answers` maps a command fragment to its output (first match, checked
// in order of the slice); every command is recorded.
type actRig struct {
	t    *testing.T
	f    *fakeAdb
	b    *bridge
	mu   sync.Mutex
	ans  [][2]string
	ui   func() string
	cmds []string
}

func newActRig(t *testing.T) *actRig {
	r := &actRig{t: t, ui: func() string { return chatXML }}
	f := newFakeAdb(t)
	base := phoneShell("", map[string]string{"date +%s": "1794193800\nAsia/Kolkata\n"}) // 2026-11-09 08:40 IST
	f.exec = func(cmd string) string {
		r.mu.Lock()
		r.cmds = append(r.cmds, cmd)
		ans := append([][2]string{}, r.ans...)
		ui := r.ui
		r.mu.Unlock()
		for _, a := range ans {
			if strings.Contains(cmd, a[0]) {
				return a[1]
			}
		}
		if strings.HasPrefix(cmd, "uiautomator dump") {
			return ui()
		}
		if strings.HasPrefix(cmd, "am start") {
			return "Starting: Intent { act=… }\n"
		}
		return base(cmd)
	}
	f.devices = "10.0.0.5:40001 device model:Pixel"
	b := testBridge(t, f)
	b.cfg.Phone.IP = "10.0.0.5"
	b.adbTick()
	if !b.agentMode() {
		t.Fatal("connected")
	}
	old := actSleep
	actSleep = func(time.Duration) {}
	t.Cleanup(func() { actSleep = old; b.stopDrive("test end") })
	r.f, r.b = f, b
	return r
}

func (r *actRig) on(frag, out string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ans = append([][2]string{{frag, out}}, r.ans...)
}

func (r *actRig) ran(frag string) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, c := range r.cmds {
		if strings.Contains(c, frag) {
			out = append(out, c)
		}
	}
	return out
}

func (r *actRig) do(action string, params map[string]any, approved bool) (map[string]any, *opError) {
	r.t.Helper()
	a := map[string]any{"action": action, "params": params}
	if approved {
		a["approved"] = true
	}
	res, err := r.b.do("action", a)
	if err != nil {
		oe, ok := err.(*opError)
		if !ok {
			r.t.Fatalf("%s: %v", action, err)
		}
		return nil, oe
	}
	return res.(map[string]any), nil
}

func (r *actRig) must(action string, params map[string]any, approved bool) map[string]any {
	r.t.Helper()
	m, e := r.do(action, params, approved)
	if e != nil {
		r.t.Fatalf("%s %v: %s %s", action, params, e.Code, e.Msg)
	}
	return m
}

func line(m map[string]any) string { return str(m["line"]) }

// ---------------------------------------------------------------- parsers

func TestActionParsers(t *testing.T) {
	for in, want := range map[string]int{"5m": 300, "1h30m": 5400, "90s": 90, "10 minutes": 600, "1 hour 5 min": 3900, "45": 45, "2 hrs": 7200} {
		if got, err := parseDuration(in); err != nil || got != want {
			t.Fatalf("duration %q: %d %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "soon", "0", "-5m"} {
		if _, err := parseDuration(bad); err == nil {
			t.Fatalf("duration %q must fail", bad)
		}
	}
	loc, _ := time.LoadLocation("Asia/Kolkata")
	now := time.Date(2026, 11, 9, 8, 40, 0, 0, loc)
	for in, want := range map[string]string{
		"2026-11-10 09:00": "2026-11-10 09:00", "2026-11-10T09:30": "2026-11-10 09:30", "10:15": "2026-11-09 10:15", "07:00": "2026-11-10 07:00",
		"tomorrow 9:05": "2026-11-10 09:05", "in 20 minutes": "2026-11-09 09:00", "in 2 hours": "2026-11-09 10:40", "in 1 day": "2026-11-10 08:40",
	} {
		got, err := parseWhen(in, now)
		if err != nil || got.Format("2006-01-02 15:04") != want {
			t.Fatalf("when %q: %v %v", in, got, err)
		}
	}
	if _, err := parseWhen("next blue moon", now); err == nil {
		t.Fatal("bad when")
	}
	rows := parseContentRows("Row: 0 _id=3, title=Lunch, with Asha, dtstart=17\nRow: 1 _id=4, title=x=y, dtstart=NULL\n", []string{"_id", "title", "dtstart"})
	if len(rows) != 2 || rows[0]["title"] != "Lunch, with Asha" || rows[1]["title"] != "x=y" || rows[1]["dtstart"] != "NULL" {
		t.Fatalf("rows: %v", rows)
	}
	ac := parseAlarmClocks("Next alarm clock information:\n    user:0 pendingSend:false time:1794272400000 = 2026-11-10 06:30:00 = +21h50m\n")
	if len(ac) != 1 || ac[0].Format("Mon 15:04") != "Tue 06:30" {
		t.Fatalf("alarm clocks: %v", ac)
	}
	if v, lo, hi, ok := parseVolume("[V] volume is 7 in range [0..15]"); !ok || v != 7 || lo != 0 || hi != 15 {
		t.Fatal("volume")
	}
	ms := parseMediaSessions("  Sessions Stack:\n    com.spotify.music/spotify-media-session (userId=0)\n      package=com.spotify.music\n      state=PlaybackState {state=3, position=0}\n    YTM\n      package=com.google.android.apps.youtube.music\n      state=PlaybackState {state=2, position=0}\n")
	if ms["com.spotify.music"] != 3 || ms["com.google.android.apps.youtube.music"] != 2 {
		t.Fatalf("sessions: %v", ms)
	}
}

// ---------------------------------------------------------------- alarm, timer

func TestActionAlarm(t *testing.T) {
	r := newActRig(t)
	r.on("dumpsys alarm", "  Next alarm clock information:\n    user:0 pendingSend:false time:1794272400000 = 2026-11-10 06:30:00 = +21h50m\n")
	m := r.must("alarm", map[string]any{"time": "6:30", "label": "walk", "days": []any{"mon", "wed", "fri"}}, false)
	c := r.ran("android.intent.action.SET_ALARM")
	if len(c) != 1 || !strings.Contains(c[0], "--ei android.intent.extra.alarm.HOUR 6 --ei android.intent.extra.alarm.MINUTES 30") ||
		!strings.Contains(c[0], "--ez android.intent.extra.alarm.SKIP_UI true") || !strings.Contains(c[0], "--es android.intent.extra.alarm.MESSAGE 'walk'") ||
		!strings.Contains(c[0], "--eial android.intent.extra.alarm.DAYS 2,4,6") {
		t.Fatalf("intent: %v", c)
	}
	if line(m) != "alarm set for 06:30 'walk' (Mon, Wed, Fri) (checked: next alarm Tue 06:30)" || m["checked"] != true {
		t.Fatalf("line: %q", line(m))
	}
	// the next alarm is another one: said, not claimed
	r.on("dumpsys alarm", "  Next alarm clock information:\n    user:0 pendingSend:false time:1794268800000 = 2026-11-10 05:30:00 = +1h\n")
	m = r.must("alarm", map[string]any{"time": "07:45"}, false)
	if !strings.HasPrefix(line(m), "alarm set for 07:45 (the Clock app took it; the next alarm is Tue 05:30") || m["checked"] == true {
		t.Fatalf("line: %q", line(m))
	}
	// no clock app
	r.on("SET_ALARM", "Error: Activity not started, unable to resolve Intent { act=android.intent.action.SET_ALARM }\n")
	if _, e := r.do("alarm", map[string]any{"time": "07:45"}, false); e == nil || e.Code != "not_found" {
		t.Fatalf("no clock: %v", e)
	}
	// list / dismiss
	m = r.must("alarm", map[string]any{"op": "list"}, false)
	if line(m) != "next alarm: Tue 10 Nov 05:30 (the Clock app has the full list)" {
		t.Fatalf("list: %q", line(m))
	}
	r.must("alarm", map[string]any{"op": "dismiss", "time": "05:30"}, false)
	if c := r.ran("DISMISS_ALARM"); len(c) != 1 || !strings.Contains(c[0], "SEARCH_MODE android.time") || !strings.Contains(c[0], "HOUR 5 ") {
		t.Fatalf("dismiss: %v", c)
	}
	for _, bad := range []map[string]any{{"time": "25:00"}, {}, {"time": "06:30", "days": []any{"funday"}}} {
		if _, e := r.do("alarm", bad, false); e == nil || e.Code != "bad_args" {
			t.Fatalf("bad %v: %v", bad, e)
		}
	}
}

func TestActionTimer(t *testing.T) {
	r := newActRig(t)
	r.on("dumpsys notification", "  NotificationRecord(0x1: pkg=com.google.android.deskclock user=UserHandle{0} id=2147483647\n")
	m := r.must("timer", map[string]any{"duration": "10 minutes", "label": "pasta"}, false)
	c := r.ran("SET_TIMER")
	if len(c) != 1 || !strings.Contains(c[0], "--ei android.intent.extra.alarm.LENGTH 600") || !strings.Contains(c[0], "SKIP_UI true") {
		t.Fatalf("intent: %v", c)
	}
	if line(m) != "timer set for 10 min 'pasta' (checked: the Clock app shows a timer)" {
		t.Fatalf("line: %q", line(m))
	}
	r.on("dumpsys notification", "")
	m = r.must("timer", map[string]any{"seconds": 90.0}, false)
	if line(m) != "timer set for 1 min 30 s (not read back: no timer notification from the Clock app yet)" {
		t.Fatalf("line: %q", line(m))
	}
}

// ---------------------------------------------------------------- reminder

func TestActionReminderProvider(t *testing.T) {
	r := newActRig(t)
	r.on("content query --uri content://com.android.calendar/calendars", "Row: 0 _id=1, calendar_access_level=200, visible=1, isPrimary=0, account_name=holidays\nRow: 1 _id=3, calendar_access_level=700, visible=1, isPrimary=1, account_name=me@example.com\n")
	r.on("content query --uri content://com.android.calendar/events", "Row: 0 _id=41, title=Call the bank, dtstart=1794274200000\n")
	r.on("content query --uri content://com.android.calendar/reminders", "Row: 0 _id=7, minutes=10, method=1\n")
	m := r.must("reminder", map[string]any{"text": "Call the bank", "when": "tomorrow 07:00", "minutes": 10.0}, false)
	ins := r.ran("content insert --uri content://com.android.calendar/events")
	if len(ins) != 1 || !strings.Contains(ins[0], "'calendar_id:i:3'") || !strings.Contains(ins[0], "'title:s:Call the bank'") ||
		!strings.Contains(ins[0], "'dtstart:l:1794274200000'") || !strings.Contains(ins[0], "'eventTimezone:s:Asia/Kolkata'") || !strings.Contains(ins[0], "'hasAlarm:i:1'") {
		t.Fatalf("event insert: %v", ins)
	}
	rem := r.ran("content insert --uri content://com.android.calendar/reminders")
	if len(rem) != 1 || !strings.Contains(rem[0], "'event_id:l:41'") || !strings.Contains(rem[0], "'minutes:i:10'") {
		t.Fatalf("reminder insert: %v", rem)
	}
	if line(m) != "reminder 'Call the bank' set for Tue 10 Nov 07:00, alert 10 min before (calendar provider insert; checked: event 41 has the reminder)" || m["path"] != "provider" {
		t.Fatalf("line: %q", line(m))
	}
}

const calEditXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.google.android.calendar" content-desc="" clickable="false" enabled="true" focused="false" bounds="[0,0][1080,2400]">
  <node index="0" text="Call the bank" resource-id="com.google.android.calendar:id/title" class="android.widget.EditText" package="com.google.android.calendar" content-desc="" clickable="true" enabled="true" focused="false" bounds="[40,200][900,300]" />
  <node index="1" text="Save" resource-id="com.google.android.calendar:id/save" class="android.widget.Button" package="com.google.android.calendar" content-desc="" clickable="true" enabled="true" focused="false" bounds="[880,80][1060,180]" />
</node></hierarchy>`

func TestActionReminderIntentFallback(t *testing.T) {
	r := newActRig(t)
	r.on("content query --uri content://com.android.calendar/calendars", "Error while accessing provider:com.android.calendar\njava.lang.SecurityException: Permission Denial: opening provider com.android.providers.calendar.CalendarProvider2 from ProcessRecord{… 2000:com.android.shell/2000} requires android.permission.READ_CALENDAR\n")
	r.mu.Lock()
	r.ui = func() string { // the editor, then (after the Save tap) the calendar
		if len(r.ran("input tap 970 130")) > 0 {
			return chatXML
		}
		return calEditXML
	}
	r.mu.Unlock()
	m := r.must("reminder", map[string]any{"text": "Call the bank", "when": "2026-11-10 07:00"}, false)
	if c := r.ran("android.intent.action.INSERT"); len(c) != 1 || !strings.Contains(c[0], "--el beginTime 1794274200000") || !strings.Contains(c[0], "--es title 'Call the bank'") {
		t.Fatalf("intent: %v", c)
	}
	if c := r.ran("input tap 970 130"); len(c) != 1 {
		t.Fatalf("Save tap: %v", r.ran("input"))
	}
	if m["path"] != "intent" || !strings.Contains(line(m), "Calendar app's editor (the provider refused the shell), tapped Save") {
		t.Fatalf("line: %q", line(m))
	}
}

// ---------------------------------------------------------------- call: contacts, the approval guard

const contactRows = "Row: 0 display_name=Asha Kumar, data1=+91 98450 12345, data2=2, contact_id=11\nRow: 1 display_name=Asha Kumar, data1=+919845012345, data2=2, contact_id=11\nRow: 2 display_name=Ashan Rao, data1=080 2222 3333, data2=3, contact_id=12\n"

func TestActionCallGuard(t *testing.T) {
	r := newActRig(t)
	r.on("content query --uri content://com.android.contacts/data/phones", contactRows)
	// two contacts match "asha": candidates, nothing dialled (even with approval)
	m := r.must("call", map[string]any{"contact": "ash"}, true)
	if m["done"] != false || len(m["candidates"].([]map[string]any)) != 2 || len(r.ran("action.CALL")) != 0 {
		t.Fatalf("ambiguous: %v", m)
	}
	if !strings.Contains(line(m), "Asha Kumar (mobile) +91 98450 12345") || !strings.Contains(line(m), "Ashan Rao (work) 080 2222 3333") {
		t.Fatalf("line: %q", line(m))
	}
	// an exact name wins; its two spellings of one number are one candidate. Without approval: refused, not dialled
	m = r.must("call", map[string]any{"contact": "asha kumar"}, false)
	if m["done"] != false || m["needsApproval"] != true || m["number"] != "+91 98450 12345" || len(r.ran("action.CALL")) != 0 {
		t.Fatalf("unapproved: %v", m)
	}
	if line(m) != "not called: calling Asha Kumar (+91 98450 12345) needs the user's approval" {
		t.Fatalf("line: %q", line(m))
	}
	// the where clause quotes the name (SQL and shell)
	if q := r.ran("display_name LIKE"); !strings.Contains(q[len(q)-1], `'%asha kumar%'`) {
		t.Fatalf("query: %v", q)
	}
	r.must("call", map[string]any{"contact": "O'Neil"}, false) // no rows: still a clean query
	if q := r.ran("display_name LIKE"); !strings.Contains(q[len(q)-1], `%O'\'''\''Neil%`) {
		t.Fatalf("quoted: %v", q[len(q)-1])
	}
	// approved: ACTION_CALL, read back from telephony.registry
	r.on("telephony.registry", "  mCallState=2\n")
	m = r.must("call", map[string]any{"contact": "Asha Kumar"}, true)
	if c := r.ran("android.intent.action.CALL"); len(c) != 1 || !strings.Contains(c[0], "-d tel:+919845012345") {
		t.Fatalf("call: %v", c)
	}
	if line(m) != "calling Asha Kumar (+91 98450 12345) (checked: the call is up)" || m["done"] != true {
		t.Fatalf("line: %q", line(m))
	}
	// a number, approved
	m = r.must("call", map[string]any{"number": "+1 (555) 010-9999"}, true)
	if c := r.ran("tel:+15550109999"); len(c) != 1 || !strings.HasPrefix(line(m), "calling +1 (555) 010-9999") {
		t.Fatalf("number: %v %q", c, line(m))
	}
	// unknown name
	r.on("content query --uri content://com.android.contacts/data/phones", "No result found.\n")
	if _, e := r.do("call", map[string]any{"contact": "Zed"}, true); e == nil || e.Code != "not_found" {
		t.Fatalf("unknown: %v", e)
	}
	for _, bad := range []map[string]any{{}, {"number": "call me; reboot"}} {
		if _, e := r.do("call", bad, true); e == nil || e.Code != "bad_args" {
			t.Fatalf("bad %v: %v", bad, e)
		}
	}
	if n := len(r.ran("action.CALL")); n != 2 {
		t.Fatalf("dialled %d times", n)
	}
}

// ---------------------------------------------------------------- message: SMS / WhatsApp, the approval guard

const smsXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.google.android.apps.messaging" content-desc="" clickable="false" enabled="true" focused="false" bounds="[0,0][1080,2400]">
  <node index="0" text="Asha Kumar" resource-id="" class="android.widget.TextView" package="com.google.android.apps.messaging" content-desc="" clickable="false" enabled="true" focused="false" bounds="[40,120][800,220]" />
  <node index="1" text="On my way" resource-id="com.google.android.apps.messaging:id/compose_message_text" class="android.widget.EditText" package="com.google.android.apps.messaging" content-desc="" clickable="true" enabled="true" focused="true" bounds="[40,2200][900,2320]" />
  <node index="2" text="" resource-id="com.google.android.apps.messaging:id/send_message_button_icon" class="android.view.View" package="com.google.android.apps.messaging" content-desc="Send SMS" clickable="true" enabled="true" focused="false" bounds="[920,2200][1060,2320]" />
</node></hierarchy>`

const smsSentXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.google.android.apps.messaging" content-desc="" clickable="false" enabled="true" focused="false" bounds="[0,0][1080,2400]">
  <node index="0" text="On my way" resource-id="com.google.android.apps.messaging:id/message_text" class="android.widget.TextView" package="com.google.android.apps.messaging" content-desc="" clickable="false" enabled="true" focused="false" bounds="[400,1800][1000,1900]" />
  <node index="1" text="" hint="Text message" resource-id="com.google.android.apps.messaging:id/compose_message_text" class="android.widget.EditText" package="com.google.android.apps.messaging" content-desc="" clickable="true" enabled="true" focused="true" bounds="[40,2200][900,2320]" />
</node></hierarchy>`

func TestActionMessageGuard(t *testing.T) {
	r := newActRig(t)
	r.on("content query --uri content://com.android.contacts/data/phones", contactRows)
	// not approved: the recipient is resolved and named, nothing is opened or tapped
	m := r.must("message", map[string]any{"contact": "Asha Kumar", "text": "On my way"}, false)
	if m["needsApproval"] != true || m["done"] != false || len(r.ran("am start")) != 0 || len(r.ran("input tap")) != 0 {
		t.Fatalf("unapproved: %v %v", m, r.ran("am start"))
	}
	if line(m) != "not sent: an SMS to Asha Kumar (+91 98450 12345) needs the user's approval" {
		t.Fatalf("line: %q", line(m))
	}
	// approved SMS: SENDTO with the body, the Send tap, read back
	r.mu.Lock()
	r.ui = func() string {
		if len(r.ran("input tap 990 2260")) > 0 {
			return smsSentXML
		}
		return smsXML
	}
	r.mu.Unlock()
	m = r.must("message", map[string]any{"contact": "Asha Kumar", "text": "On my way"}, true)
	if c := r.ran("SENDTO"); len(c) != 1 || !strings.Contains(c[0], "-d smsto:+919845012345") || !strings.Contains(c[0], "--es sms_body 'On my way'") {
		t.Fatalf("intent: %v", c)
	}
	if line(m) != "SMS sent to Asha Kumar (+91 98450 12345): 'On my way' (checked: it shows in the conversation)" {
		t.Fatalf("line: %q", line(m))
	}
	// the box does not hold the text (a draft, another chat): nothing is tapped
	r.mu.Lock()
	r.ui = func() string { return strings.Replace(smsXML, `text="On my way"`, `text="something else"`, 1) }
	r.mu.Unlock()
	taps := len(r.ran("input tap"))
	if _, e := r.do("message", map[string]any{"number": "+919845012345", "text": "On my way"}, true); e == nil || e.Code != "not_found" || len(r.ran("input tap")) != taps {
		t.Fatalf("wrong box: %v", e)
	}
}

const waXMLChat = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.whatsapp" content-desc="" clickable="false" enabled="true" focused="false" bounds="[0,0][1080,2400]">
  <node index="0" text="Hi there, 5 mins" resource-id="com.whatsapp:id/entry" class="android.widget.EditText" package="com.whatsapp" content-desc="" clickable="true" enabled="true" focused="true" bounds="[40,2200][900,2320]" />
  <node index="1" text="" resource-id="com.whatsapp:id/send" class="android.widget.ImageButton" package="com.whatsapp" content-desc="Send" clickable="true" enabled="true" focused="false" bounds="[920,2200][1060,2320]" />
</node></hierarchy>`

func TestActionMessageWhatsApp(t *testing.T) {
	r := newActRig(t)
	r.on("content query --uri content://com.android.contacts/data/phones", "Row: 0 display_name=Ravi, data1=98450 12345, data2=2, contact_id=3\n")
	r.on("pm path com.whatsapp", "package:/data/app/com.whatsapp/base.apk\n")
	r.on("gsm.sim.operator.iso-country", "in\n")
	r.on("topResumedActivity", "  topResumedActivity=ActivityRecord{1 u0 com.whatsapp/.Conversation t1}\n")
	r.mu.Lock()
	r.ui = func() string { return waXMLChat }
	r.mu.Unlock()
	m := r.must("message", map[string]any{"contact": "Ravi", "text": "Hi there, 5 mins", "app": "whatsapp"}, true)
	c := r.ran("wa.me")
	if len(c) != 1 || !strings.Contains(c[0], "'https://wa.me/919845012345?text=Hi%20there%2C%205%20mins'") || !strings.Contains(c[0], "-p com.whatsapp") {
		t.Fatalf("intent: %v", c)
	}
	if len(r.ran("input tap 990 2260")) != 1 {
		t.Fatal("send tap")
	}
	// the screen did not change after the tap: tapped, not confirmed (said plainly)
	if !strings.HasPrefix(line(m), "WhatsApp message to Ravi (98450 12345): tapped Send, not confirmed") {
		t.Fatalf("line: %q", line(m))
	}
	// unapproved WhatsApp: nothing opened
	n := len(r.ran("am start"))
	m = r.must("message", map[string]any{"contact": "Ravi", "text": "x", "app": "whatsapp"}, false)
	if m["needsApproval"] != true || len(r.ran("am start")) != n {
		t.Fatal("unapproved whatsapp")
	}
	// WhatsApp not installed
	r.on("pm path com.whatsapp", "")
	if _, e := r.do("message", map[string]any{"contact": "Ravi", "text": "x", "app": "whatsapp"}, true); e == nil || e.Code != "not_found" {
		t.Fatalf("no whatsapp: %v", e)
	}
}

// ---------------------------------------------------------------- navigate, play

func TestActionNavigatePlay(t *testing.T) {
	r := newActRig(t)
	r.on("topResumedActivity", "  topResumedActivity=ActivityRecord{1 u0 com.google.android.apps.maps/.MapsActivity t1}\n")
	m := r.must("navigate", map[string]any{"destination": "Indiranagar Metro & Co", "mode": "two_wheeler"}, false)
	if c := r.ran("google.navigation"); len(c) != 1 || !strings.Contains(c[0], "'google.navigation:q=Indiranagar+Metro+%26+Co&mode=l'") {
		t.Fatalf("nav: %v", c)
	}
	if line(m) != "navigating to 'Indiranagar Metro & Co' by two-wheeler in Google Maps (checked: Maps is in front)" {
		t.Fatalf("line: %q", line(m))
	}
	r.must("navigate", map[string]any{"destination": "MG Road", "mode": "transit"}, false)
	if c := r.ran("travelmode=transit"); len(c) != 1 || !strings.Contains(c[0], "-p com.google.android.apps.maps") {
		t.Fatalf("transit: %v", c)
	}

	r.on("pm path com.google.android.apps.youtube.music", "package:/x.apk\n")
	r.on("dumpsys media_session", "      package=com.google.android.apps.youtube.music\n      state=PlaybackState {state=3, position=0}\n")
	m = r.must("play", map[string]any{"query": "lofi beats"}, false)
	if c := r.ran("MEDIA_PLAY_FROM_SEARCH"); len(c) != 1 || !strings.Contains(c[0], "--es query 'lofi beats'") || !strings.Contains(c[0], "-p com.google.android.apps.youtube.music") {
		t.Fatalf("play: %v", c)
	}
	if line(m) != "playing 'lofi beats' in YouTube Music (checked: it is playing)" {
		t.Fatalf("line: %q", line(m))
	}
	if _, e := r.do("play", map[string]any{"query": "x", "app": "spotify"}, false); e == nil || e.Code != "not_found" {
		t.Fatalf("no spotify: %v", e)
	}
}

// ---------------------------------------------------------------- toggles

const qsXML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">
<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.android.systemui" content-desc="" clickable="false" enabled="true" focused="false" bounds="[0,0][1080,2400]">
  <node index="0" text="" resource-id="" class="android.widget.Switch" package="com.android.systemui" content-desc="Flashlight" checkable="true" checked="%s" clickable="true" enabled="true" focused="false" bounds="[40,400][520,560]" />
  <node index="1" text="" resource-id="" class="android.widget.Switch" package="com.android.systemui" content-desc="Internet" checkable="true" checked="true" clickable="true" enabled="true" focused="false" bounds="[560,400][1040,560]" />
</node></hierarchy>`

func TestActionToggles(t *testing.T) {
	r := newActRig(t)
	// dnd: cmd notification, read back zen_mode
	r.on("settings get global zen_mode", "1\n")
	m := r.must("toggle", map[string]any{"what": "dnd", "value": "on"}, false)
	if len(r.ran("cmd notification set_dnd priority")) != 1 || line(m) != "Do Not Disturb on (priority only) (checked)" {
		t.Fatalf("dnd: %q", line(m))
	}
	// a value that does not stick: the work policy, said plainly
	if _, e := r.do("toggle", map[string]any{"what": "dnd", "value": "off"}, false); e == nil || e.Code != "policy_blocked" || !strings.Contains(e.Msg, "policy") {
		t.Fatalf("dnd blocked: %v", e)
	}
	// volume: percent of the media stream's range
	r.on("--get", "[V] volume is 8 in range [0..15]\n")
	m = r.must("toggle", map[string]any{"what": "volume", "value": 50.0}, false)
	if len(r.ran("cmd media_session volume --stream 3 --set 8")) != 1 || line(m) != "media volume 8/15 (53%) (checked)" {
		t.Fatalf("volume: %q %v", line(m), r.ran("media_session"))
	}
	r.must("toggle", map[string]any{"what": "volume", "value": "up"}, false)
	if len(r.ran("--adj raise")) != 1 {
		t.Fatal("volume up")
	}
	// brightness: manual mode + 0..255
	r.on("settings get system screen_brightness", "128\n")
	r.on("settings get system screen_brightness_mode", "0\n")
	m = r.must("toggle", map[string]any{"what": "brightness", "value": "50"}, false)
	if len(r.ran("settings put system screen_brightness 128")) != 1 || !strings.HasPrefix(line(m), "brightness 50%") {
		t.Fatalf("brightness: %q", line(m))
	}
	if _, e := r.do("toggle", map[string]any{"what": "brightness", "value": "10"}, false); e == nil || e.Code != "policy_blocked" {
		t.Fatalf("brightness blocked: %v", e)
	}
	// flashlight: the Quick Settings tile (no shell command), state read back
	r.mu.Lock()
	r.ui = func() string {
		on := len(r.ran("input tap 280 480")) > 0
		return strings.Replace(qsXML, "%s", map[bool]string{true: "true", false: "false"}[on], 1)
	}
	r.mu.Unlock()
	m = r.must("toggle", map[string]any{"what": "flashlight", "value": "on"}, false)
	if len(r.ran("cmd statusbar expand-settings")) != 1 || len(r.ran("input tap 280 480")) != 1 || len(r.ran("cmd statusbar collapse")) != 1 {
		t.Fatalf("flashlight: %v", r.cmds[len(r.cmds)-5:])
	}
	if line(m) != "flashlight on (through the Quick Settings tile: Android has no shell command for the torch; checked)" {
		t.Fatalf("line: %q", line(m))
	}
	// already on: no tap
	m = r.must("toggle", map[string]any{"what": "flashlight", "value": "on"}, false)
	if len(r.ran("input tap 280 480")) != 1 || !strings.Contains(line(m), "already on") {
		t.Fatalf("already: %q", line(m))
	}
	if _, e := r.do("toggle", map[string]any{"what": "wifi", "value": "on"}, false); e == nil || e.Code != "bad_args" {
		t.Fatal("wifi is not a toggle here")
	}
}

func TestActionLockedAndUnknown(t *testing.T) {
	r := newActRig(t)
	if _, e := r.do("teleport", map[string]any{}, false); e == nil || e.Code != "bad_args" {
		t.Fatal("unknown action")
	}
	r.on("KeyguardShowing", "mKeyguardShowing=true\n  mWakefulness=Awake\n")
	r.b.device().power(true)
	if _, e := r.do("alarm", map[string]any{"time": "06:30"}, false); e == nil || e.Code != "locked" {
		t.Fatalf("locked: %v", e)
	}
	if len(r.ran("SET_ALARM")) != 0 {
		t.Fatal("nothing runs on a locked phone")
	}
}

// Part B's vocabulary (server/phoneaction.ts ACTION_PARAMS on ws/b19-app-actions) works on the bridge too.
func TestActionAppVocabulary(t *testing.T) {
	for _, c := range []struct {
		action string
		params map[string]any
		want   string
		wantP  map[string]any
	}{
		{"sms", map[string]any{"contact": "Asha", "text": "hi"}, "message", map[string]any{"contact": "Asha", "text": "hi", "app": "sms"}},
		{"whatsapp", map[string]any{"number": "+91 1", "text": "hi"}, "message", map[string]any{"number": "+91 1", "text": "hi", "app": "whatsapp"}},
		{"play_music", map[string]any{"query": "lofi", "artist": "Nujabes"}, "play", map[string]any{"query": "lofi Nujabes"}},
		{"flashlight", map[string]any{"on": true}, "toggle", map[string]any{"what": "flashlight", "value": "on"}},
		{"dnd", map[string]any{"on": false}, "toggle", map[string]any{"what": "dnd", "value": "off"}},
		{"volume", map[string]any{"level": 40.0}, "toggle", map[string]any{"what": "volume", "value": "40", "stream": "music"}},
		{"volume", map[string]any{"stream": "ring", "change": "unmute"}, "toggle", map[string]any{"what": "volume", "value": "unmute", "stream": "ring"}},
		{"reminder", map[string]any{"title": "Bank", "at": "2026-11-10T07:00", "minutes_before": 5.0}, "reminder", map[string]any{"text": "Bank", "when": "2026-11-10T07:00", "minutes": 5.0}},
		{"navigate", map[string]any{"destination": "X", "mode": "bicycling"}, "navigate", map[string]any{"destination": "X", "mode": "bike"}},
		{"alarm", map[string]any{"time": "06:30"}, "alarm", map[string]any{"time": "06:30"}},
	} {
		a, p := normalizeAction(c.action, c.params)
		if a != c.want || fmt.Sprint(p) != fmt.Sprint(c.wantP) {
			t.Fatalf("%s %v → %s %v", c.action, c.params, a, p)
		}
	}
	r := newActRig(t)
	if _, e := r.do("open_app", map[string]any{"app": "Maps"}, false); e == nil || e.Code != "not_supported" || !strings.Contains(e.Msg, "device_open") {
		t.Fatalf("open_app: %v", e)
	}
	// the ring stream, unmute
	r.on("--stream 2 --get", "[V] volume is 7 in range [0..7]\n")
	r.on("--stream 2 --set", "")
	r.must("volume", map[string]any{"stream": "ring", "level": 100.0}, false)
	if len(r.ran("cmd media_session volume --stream 2 --set 7")) != 1 {
		t.Fatalf("ring: %v", r.ran("media_session"))
	}
	// the app's sms goes through the same approval guard
	r.on("content query --uri content://com.android.contacts/data/phones", contactRows)
	m := r.must("sms", map[string]any{"contact": "Asha Kumar", "text": "hi"}, false)
	if m["needsApproval"] != true || len(r.ran("SENDTO")) != 0 {
		t.Fatalf("sms unapproved: %v", m)
	}
}
