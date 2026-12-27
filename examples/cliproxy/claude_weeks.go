package main

import (
	"encoding/json"
	"strings"
	"time"
)

type claudeRow struct {
	Kind  string          `json:"kind"`
	Used  *float64        `json:"percent"`
	Reset json.RawMessage `json:"resets_at"`
	Scope struct {
		claudeScope
		Surface json.RawMessage `json:"surface"`
	} `json:"scope"`
}

// A Claude seat can have no weekly limit for all models. Its answer then gives
// that week as null and lists weeks of single models only. The same null can
// mean that nobody used the account yet, or that every request is billed. So
// the seat has to prove it in every answer: a dated week of a known family,
// and nothing that could be a common week under another name.
func (u *usageWindows) weekAbsent(body map[string]json.RawMessage) bool {
	if u.blocked.flags&(invalidUsage|unknownExhausted|conflictingWindows) != 0 || !explicitNull(body["seven_day"]) {
		return false
	}
	for name, raw := range body {
		if explicitNull(raw) {
			continue
		}
		var value any
		if json.Unmarshal(raw, &value) != nil {
			return false
		}
		switch name {
		case "five_hour", "seven_day_opus", "seven_day_sonnet", "seven_day_fable", "limits", "extra_usage":
			continue
		case "spend", "iguana_necktie", "meter", "member_dashboard_available":
			// Spending that is switched on is no longer mere metadata.
			if !claudeMetadata(name, value) {
				return false
			}
			continue
		case "weekly_scoped_shares":
			// Shares of a common week.
			if !emptyList(raw) {
				return false
			}
			continue
		}
		if measures(value) {
			return false
		}
	}
	var rows []claudeRow
	if json.Unmarshal(body["limits"], &rows) != nil {
		return false
	}
	proven := false
	for _, row := range rows {
		if row.Kind == "session" {
			continue
		}
		if row.Kind != "weekly_scoped" || !knownFamily(row.Scope.model()) || row.Scope.Surface != nil && !explicitNull(row.Scope.Surface) {
			return false
		}
		proven = proven || row.Reset != nil && !explicitNull(row.Reset)
	}
	return proven
}

func knownFamily(scope string) bool {
	return scope == "claude-opus" || scope == "claude-sonnet" || scope == "claude-fable"
}

func emptyList(raw json.RawMessage) bool {
	var rows []json.RawMessage
	return raw == nil || json.Unmarshal(raw, &rows) == nil && len(rows) == 0
}

// Whether an unfamiliar field holds anything that could count or date a limit.
func measures(value any) bool {
	switch value := value.(type) {
	case float64:
		return true
	case []any:
		for _, entry := range value {
			if measures(entry) {
				return true
			}
		}
	case map[string]any:
		for name, entry := range value {
			if strings.Contains(name, "reset") && entry != nil || measures(entry) {
				return true
			}
		}
	}
	return false
}

// Weeks an answer shows as used up, with the end of each, even in an answer
// that is refused for something else. Without a usable date a week lasts for
// its whole period.
func emptyWeeks(data []byte, now int64) map[string]int64 {
	var body map[string]json.RawMessage
	if json.Unmarshal(data, &body) != nil {
		return nil
	}
	weeks := map[string]int64{}
	note := func(name string, used *float64, reset json.RawMessage) {
		if used == nil || !spent(*used) {
			return
		}
		until := now + weekMs
		var at time.Time
		if json.Unmarshal(reset, &at) == nil && at.UnixMilli() > now && at.UnixMilli() < until {
			until = at.UnixMilli()
		}
		weeks[name] = max(weeks[name], until)
	}
	for _, name := range []string{"seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable"} {
		var w struct {
			Used  *float64        `json:"utilization"`
			Reset json.RawMessage `json:"resets_at"`
		}
		if json.Unmarshal(body[name], &w) == nil {
			note(name, w.Used, w.Reset)
		}
	}
	var rows []json.RawMessage
	_ = json.Unmarshal(body["limits"], &rows)
	for _, entry := range rows {
		var row claudeRow
		if json.Unmarshal(entry, &row) != nil {
			continue
		}
		switch model := row.Scope.model(); {
		case row.Kind == "weekly_all":
			note("seven_day", row.Used, row.Reset)
		case row.Kind == "weekly_scoped" && knownFamily(model):
			note("seven_day_"+strings.TrimPrefix(model, "claude-"), row.Used, row.Reset)
		}
	}
	return weeks
}

// On a seat without a common week nothing stands behind a week that vanishes
// from the answers. One that was seen empty holds until it ends, or until this
// key's own answer shows it again. A new sign-in starts anew, since it can be
// another seat. All of this is local to the process, like the session's zero.
func (a *slot) rememberWeeks(data []byte, u *usageWindows, ok bool) {
	if a.quota == nil {
		return
	}
	g := a.quota.group
	g.mu.Lock()
	defer g.mu.Unlock()
	own := g.weeks[a.quota.index]
	if own == nil {
		own = map[string]int64{}
	}
	if ok {
		for _, w := range u.result {
			delete(own, strings.TrimPrefix(w.Bucket, a.Bucket+"-"))
		}
	}
	for name, until := range emptyWeeks(data, u.now) {
		own[name] = until
	}
	if g.weeks == nil {
		g.weeks = map[int]map[string]int64{}
	}
	g.weeks[a.quota.index] = own
	if !ok || !u.blocked.noWeek {
		return
	}
	for _, weeks := range g.weeks {
		for name, until := range weeks {
			if until > u.now && !u.has(name) {
				u.blocked.refuse(familyScope(name))
			}
		}
	}
}
