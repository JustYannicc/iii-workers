package main

import (
	"bytes"
	"encoding/json"
	"math"
	"strings"
	"time"
)

const sessionMs int64 = 5 * 60 * 60 * 1000

// An answer can show an empty session and still be refused for another
// reason, such as a malformed week. Read the session on its own, so that a
// later answer without one cannot hide it.
func (a *slot) exhaustedSession(data []byte, now int64) sessionZero {
	var until int64
	switch a.Provider {
	case "claude":
		until = claudeEmptySession(data, now)
	case "codex":
		var body struct {
			Rate codexRate `json:"rate_limit"`
		}
		// A field of the wrong type leaves the others readable.
		_ = json.Unmarshal(data, &body)
		until = body.Rate.emptySession(now)
	}
	if until == 0 {
		return sessionZero{}
	}
	return sessionZero{at: now, until: until}
}

func claudeEmptySession(data []byte, now int64) (until int64) {
	var body struct {
		Session json.RawMessage   `json:"five_hour"`
		Limits  []json.RawMessage `json:"limits"`
	}
	_ = json.Unmarshal(data, &body)
	for i, raw := range append([]json.RawMessage{body.Session}, body.Limits...) {
		var row struct {
			Kind    json.RawMessage `json:"kind"`
			Group   json.RawMessage `json:"group"`
			Used    json.RawMessage `json:"utilization"`
			Percent json.RawMessage `json:"percent"`
			Reset   json.RawMessage `json:"resets_at"`
		}
		if json.Unmarshal(raw, &row) != nil || i > 0 && !namesSession(string(row.Kind), row.Group) {
			continue
		}
		var used, percent float64
		_ = json.Unmarshal(row.Used, &used)
		_ = json.Unmarshal(row.Percent, &percent)
		if !spent(max(used, percent)) {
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

// Rounds as a reported balance does.
func spent(percent float64) bool { return math.Ceil(percent*100) >= 10000 }

// Without a plausible clock a session still ends within its own period.
func sessionEnd(now, period, reset int64) int64 {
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
