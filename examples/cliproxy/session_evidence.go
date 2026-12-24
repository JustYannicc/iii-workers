package main

import (
	"bytes"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"
)

const sessionMs int64 = 5 * 60 * 60 * 1000

// An answer can show an empty session and still be refused for another
// reason, such as a malformed week. Read the session on its own, field by
// field, so that a later answer without one cannot hide it. A session that
// is listed without a readable balance counts as empty.
func (a *slot) exhaustedSession(data []byte, now int64) sessionZero {
	var until int64
	switch a.Provider {
	case "claude":
		until = claudeEmptySession(data, now)
	case "codex":
		until = codexEmptySession(data, now)
	}
	if until == 0 {
		return sessionZero{}
	}
	return sessionZero{at: now, until: until}
}

func claudeEmptySession(data []byte, now int64) (until int64) {
	var body map[string]json.RawMessage
	_ = json.Unmarshal(data, &body)
	var sessions, limits []json.RawMessage
	for name, raw := range body {
		if sessionField(name, raw) {
			sessions = append(sessions, raw)
		}
	}
	_ = json.Unmarshal(body["limits"], &limits)
	for _, raw := range limits {
		var row struct {
			Kind  json.RawMessage `json:"kind"`
			Group json.RawMessage `json:"group"`
		}
		_ = json.Unmarshal(raw, &row)
		if namesSession(string(row.Kind), row.Group) {
			sessions = append(sessions, raw)
		}
	}
	for _, raw := range sessions {
		row := claudeBalance(raw)
		used, first := readNumber(row.Used)
		percent, second := readNumber(row.Percent)
		if (first || second) && !spent(max(used, percent)) {
			continue
		}
		var reset int64
		var at time.Time
		if json.Unmarshal(row.Reset, &at) == nil && !at.IsZero() {
			reset = at.UnixMilli()
		}
		until = max(until, sessionEnd(now, sessionMs, reset))
	}
	return until
}

// A refusal that no full week explains counts against the session, unless
// the answer says that there is none.
func codexEmptySession(data []byte, now int64) (until int64) {
	var body struct {
		Rate struct {
			Primary   json.RawMessage `json:"primary_window"`
			Secondary json.RawMessage `json:"secondary_window"`
			Reached   json.RawMessage `json:"limit_reached"`
			Allowed   json.RawMessage `json:"allowed"`
		} `json:"rate_limit"`
	}
	// A field of the wrong type leaves the others readable.
	_ = json.Unmarshal(data, &body)
	rate := body.Rate
	var explained bool
	var other int64
	for _, raw := range []json.RawMessage{rate.Primary, rate.Secondary} {
		if explicitNull(raw) {
			continue
		}
		if raw == nil {
			other = max(other, now+sessionMs)
			continue
		}
		var w struct {
			Used    json.RawMessage `json:"used_percent"`
			Seconds json.RawMessage `json:"limit_window_seconds"`
			Reset   json.RawMessage `json:"reset_at"`
		}
		_ = json.Unmarshal(raw, &w)
		percent, known := readNumber(w.Used)
		period := readSeconds(w.Seconds)
		if period >= weekMs {
			explained = explained || known && spent(percent)
			continue
		}
		if period == 0 {
			period = sessionMs
		}
		end := sessionEnd(now, period, readSeconds(w.Reset))
		if !known || spent(percent) {
			until = max(until, end)
		} else {
			other = max(other, end)
		}
	}
	refused := refuses(rate.Reached, "false") || refuses(rate.Allowed, "true")
	if until == 0 && refused && !explained {
		return other
	}
	return until
}

// Anything but null, no value or the harmless one is a refusal.
func refuses(verdict json.RawMessage, harmless string) bool {
	return verdict != nil && !explicitNull(verdict) && string(verdict) != harmless
}

type claudeSession struct {
	Used    json.RawMessage `json:"utilization"`
	Percent json.RawMessage `json:"percent"`
	Reset   json.RawMessage `json:"resets_at"`
}

func claudeBalance(raw json.RawMessage) (row claudeSession) {
	_ = json.Unmarshal(raw, &row)
	return row
}

// A new name needs a balance to count. Other fields can describe a session
// without limiting it.
func sessionField(name string, raw json.RawMessage) bool {
	if explicitNull(raw) || !namesSession(name, nil) {
		return false
	}
	row := claudeBalance(raw)
	return name == "five_hour" || row.Used != nil || row.Percent != nil
}

func readNumber(raw json.RawMessage) (float64, bool) {
	var text string
	if json.Unmarshal(raw, &text) != nil {
		text = string(raw)
	}
	n, err := strconv.ParseFloat(strings.TrimSpace(text), 64)
	return n, err == nil && n >= 0 && !math.IsInf(n, 0)
}

// In milliseconds, or zero if the value is no plausible time.
func readSeconds(raw json.RawMessage) int64 {
	n, ok := readNumber(raw)
	if !ok || n > 1e11 {
		return 0
	}
	return int64(n * 1000)
}

// Rounds as a reported balance does.
func spent(percent float64) bool { return math.Ceil(percent*100) >= 10000 }

// Without a plausible clock a session still ends within its own period. One
// that has just ended can still be listed as empty for a moment.
func sessionEnd(now, period, reset int64) int64 {
	if reset <= now && now-reset <= 60000 {
		return now + 60000
	}
	if reset <= now || reset-now > period+60000 {
		return now + period
	}
	return reset
}

// A renamed session row still contradicts a null session.
func namesSession(kind string, group json.RawMessage) bool {
	name := strings.ToLower(kind + " " + string(group))
	return strings.Contains(name, "session") || strings.Contains(name, "hour")
}

// A repeated name can hide a session behind a null. Its balance is unknown,
// so it counts as empty.
func (u *usageWindows) hidesSession(data []byte) bool {
	if !repeatsNames(data) {
		return false
	}
	seen := u.blocked.session
	u.blocked.session = sessionZero{at: u.now, until: max(seen.until, u.now+sessionMs)}
	return true
}

// The decoder keeps the last of two equal names and ignores their case, so
// a repeated name could replace a limit with null. Data is valid JSON.
func repeatsNames(data []byte) bool {
	return repeatsNamesIn(json.NewDecoder(bytes.NewReader(data)))
}

func repeatsNamesIn(d *json.Decoder) bool {
	token, err := d.Token()
	if err != nil {
		return true
	}
	open, nested := token.(json.Delim)
	if !nested {
		return false
	}
	seen := map[string]bool{}
	for d.More() {
		if open == '{' {
			key, err := d.Token()
			name, _ := key.(string)
			// Both, since some letters share only one of their cases.
			name = strings.ToLower(strings.ToUpper(name))
			if err != nil || seen[name] {
				return true
			}
			seen[name] = true
		}
		if repeatsNamesIn(d) {
			return true
		}
	}
	_, err = d.Token()
	return err != nil
}
