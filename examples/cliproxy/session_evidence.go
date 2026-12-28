package main

import (
	"bytes"
	"encoding/json"
	"math"
	"slices"
	"strings"
)

const sessionMs int64 = 5 * 60 * 60 * 1000

// What an answer says about the session, apart from its balance. Only an
// answer that lists it as null, with nothing to the contrary, speaks for a
// plan without one. Unclear answers do not mention it, or cannot be read.
type sessionListing int

const (
	sessionUnclear sessionListing = iota
	sessionNull
	sessionShown
)

// An unusable answer can hide an empty session in more ways than a reader
// can list. So do not look for one: unless the answer rules a session out,
// assume that it is empty and has its whole period to go.
func (u *usageWindows) rememberSession(usable bool, listed sessionListing, repeated bool) {
	seen := sessionZero{at: u.now, unclear: listed == sessionUnclear}
	if repeated || !usable && listed != sessionNull {
		seen.until = u.now + sessionMs
		seen.assumed, seen.estimated = true, true
	} else if usable {
		for _, w := range u.result {
			if w.PeriodMs >= weekMs || w.Remaining > 0 || slices.Contains(u.implied, w.Bucket) {
				continue
			}
			// Only its date ends it later on, so take the later of both.
			until := max(w.ResetAt, u.sessionEnd)
			if w.ResetAt == 0 {
				until = u.now + w.PeriodMs
			}
			if until > seen.until {
				seen.until, seen.estimated = until, w.ResetAt == 0
			}
		}
	}
	if seen.until > 0 {
		u.blocked.session = seen
	}
}

func listing(provider string, data []byte) (listed sessionListing, repeated bool) {
	var body map[string]json.RawMessage
	if json.Unmarshal(data, &body) != nil || body == nil {
		return sessionUnclear, false
	}
	if repeatsLimits(data) {
		return sessionShown, true
	}
	for name, raw := range body {
		if namesSession(name) && holdsBalance(raw) {
			return sessionShown, false
		}
	}
	if provider == "claude" {
		return claudeListing(body), false
	}
	return codexListing(body), false
}

func claudeListing(body map[string]json.RawMessage) sessionListing {
	if raw := body["limits"]; raw != nil && !explicitNull(raw) {
		var rows []struct {
			Kind  *string         `json:"kind"`
			Group json.RawMessage `json:"group"`
		}
		if json.Unmarshal(raw, &rows) != nil {
			return sessionShown
		}
		for _, row := range rows {
			var group string
			_ = json.Unmarshal(row.Group, &group)
			if row.Kind == nil || namesSession(*row.Kind) || namesSession(group) {
				return sessionShown
			}
		}
	}
	switch raw := body["five_hour"]; {
	case raw == nil:
		return sessionUnclear
	case explicitNull(raw):
		return sessionNull
	}
	return sessionShown
}

func codexListing(body map[string]json.RawMessage) sessionListing {
	var rate map[string]json.RawMessage
	if json.Unmarshal(body["rate_limit"], &rate) != nil {
		return sessionUnclear
	}
	for name, raw := range rate {
		switch strings.ToLower(name) {
		case "primary_window", "secondary_window", "allowed", "limit_reached":
			continue
		}
		// A new window can be the session under another name.
		if namesSession(name) && holdsBalance(raw) || bytes.ContainsAny(raw, "{[") {
			return sessionShown
		}
	}
	var extra []struct {
		Name string `json:"limit_name"`
	}
	_ = json.Unmarshal(body["additional_rate_limits"], &extra)
	for _, row := range extra {
		if namesSession(row.Name) {
			return sessionShown
		}
	}
	var known codexRate
	_ = json.Unmarshal(body["rate_limit"], &known)
	first, second := explicitNull(known.Primary), explicitNull(known.Secondary)
	if first == second {
		if known.Primary != nil && known.Secondary != nil && !first {
			return sessionShown
		}
		return sessionUnclear
	}
	other := known.Primary
	if first {
		other = known.Secondary
	}
	if other == nil {
		return sessionUnclear
	}
	var w struct {
		Seconds *float64 `json:"limit_window_seconds"`
	}
	// The second position belongs to the week, even if its length is lost.
	if json.Unmarshal(other, &w) == nil && w.Seconds != nil && int64(*w.Seconds*1000) == weekMs || first && w.Seconds == nil {
		return sessionNull
	}
	return sessionShown
}

// Rounds as a reported balance does.
func spent(percent float64) bool { return math.Ceil(percent*100) >= 10000 }

// An identifier or a switch can mention a session without limiting it.
func holdsBalance(raw json.RawMessage) bool {
	text := strings.Trim(string(raw), `" `)
	return text != "" && strings.ContainsRune("{[-0123456789", rune(text[0]))
}

func namesSession(name string) bool {
	name = strings.ToLower(name)
	return strings.Contains(name, "session") || strings.Contains(name, "hour")
}

var limitNames = []string{
	"seven_day", "limits", "kind", "group", "percent", "utilization",
	"rate_limit", "primary_window", "secondary_window", "allowed", "limit_reached",
	"used_percent", "limit_window_seconds", "reset_at", "resets_at",
}

var scopeNames = []string{"scope", "model", "display_name", "surface"}

// The decoder keeps the last of two equal names and can ignore their case,
// so a repeated name could replace a limit with null. Data is valid JSON.
func repeatsLimits(data []byte) bool { return repeatsAny(data, limitNames) }

func repeatsAny(data []byte, names []string) bool {
	return repeatsIn(json.NewDecoder(bytes.NewReader(data)), names)
}

func repeatsIn(d *json.Decoder, names []string) bool {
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
			if err != nil || seen[name] && (namesSession(name) || slices.Contains(names, name)) {
				return true
			}
			seen[name] = true
		}
		if repeatsIn(d, names) {
			return true
		}
	}
	_, err = d.Token()
	return err != nil
}
