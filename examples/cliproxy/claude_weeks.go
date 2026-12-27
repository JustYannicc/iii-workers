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

func (r claudeRow) scoped() bool {
	return r.Scope.Model != nil || r.Scope.Surface != nil && !explicitNull(r.Scope.Surface)
}

// The list may speak for a common limit whose own field is null, but only
// without a fault, and with rows that limit every model everywhere.
func (u *usageWindows) listSpeaks(limits json.RawMessage) bool {
	var rows []claudeRow
	if u.blocked.flags&invalidUsage != 0 || json.Unmarshal(limits, &rows) != nil {
		return false
	}
	for _, row := range rows {
		if (row.Kind == "session" || row.Kind == "weekly_all") && row.scoped() {
			return false
		}
	}
	return true
}

// A Claude seat can have no weekly limit for all models. Its answer then gives
// that week as null and lists weeks of single models only. The same null can
// mean that nobody used the account yet, or that every request is billed. So
// the seat has to prove it in every answer: a dated week of a known family,
// and nothing that could be a common week or paid use under another name.
func (u *usageWindows) weekAbsent(body map[string]json.RawMessage) bool {
	if u.scopeRepeated || u.blocked.flags&(invalidUsage|unknownExhausted|conflictingWindows) != 0 || !explicitNull(body["seven_day"]) {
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
		case "five_hour", "seven_day_opus", "seven_day_sonnet", "seven_day_fable", "limits", "extra_usage", "member_dashboard_available":
			continue
		case "spend":
			// Spending that is switched on is no longer mere metadata.
			if !claudeMetadata(name, value) {
				return false
			}
			continue
		case "iguana_necktie":
			if !cloudCredit(value) {
				return false
			}
			continue
		}
		if says(name, value) {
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

// The separate credit for cloud sessions counts in dollars, not in a week.
func cloudCredit(value any) bool {
	object, _ := value.(map[string]any)
	dollars := false
	for name, entry := range object {
		if entry == true {
			return false
		}
		dollars = dollars || strings.Contains(name, "dollar")
	}
	return dollars
}

// Whether an unfamiliar field says anything that could count or date a limit,
// or that something is switched on. A plain word does not.
func says(name string, value any) bool {
	switch value := value.(type) {
	case nil:
		return false
	case bool:
		return value
	case string:
		return value != "" && (strings.ContainsAny(value, "0123456789") || namesLimit(name))
	case []any:
		for _, entry := range value {
			if says(name, entry) {
				return true
			}
		}
		return false
	case map[string]any:
		for inner, entry := range value {
			if says(inner, entry) {
				return true
			}
		}
		return false
	}
	return true
}

func namesLimit(name string) bool {
	name = strings.ToLower(name)
	return strings.Contains(name, "reset") || strings.Contains(name, "week") || strings.Contains(name, "seven_day") || namesSession(name)
}

// The weeks an answer lists, by the models they cover, "" for all of them.
// One that is used up carries its end, any other one zero. It reads what it
// can from an answer that is refused for something else. A week that has ended
// says nothing, and one without a usable date lasts for its whole period.
func listedWeeks(data []byte, now int64) map[string]int64 {
	var body map[string]json.RawMessage
	if json.Unmarshal(data, &body) != nil {
		return nil
	}
	weeks := map[string]int64{}
	note := func(scope string, used *float64, reset json.RawMessage) {
		if used == nil {
			return
		}
		var until int64
		if spent(*used) {
			until = now + weekMs
			var at time.Time
			if !explicitNull(reset) && json.Unmarshal(reset, &at) == nil {
				if at.UnixMilli() <= now {
					return
				}
				until = min(until, at.UnixMilli())
			}
		}
		weeks[scope] = max(weeks[scope], until)
	}
	for _, name := range []string{"seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable"} {
		var w struct {
			Used  *float64        `json:"utilization"`
			Reset json.RawMessage `json:"resets_at"`
		}
		if json.Unmarshal(body[name], &w) == nil {
			note(familyScope(name), w.Used, w.Reset)
		}
	}
	var rows []json.RawMessage
	_ = json.Unmarshal(body["limits"], &rows)
	for _, entry := range rows {
		var row claudeRow
		if json.Unmarshal(entry, &row) != nil {
			continue
		}
		scope := row.Scope.model()
		if row.Kind == "weekly_all" && !row.scoped() || row.Kind == "weekly_scoped" && scope != "" {
			note(scope, row.Used, row.Reset)
		}
	}
	return weeks
}

// An empty week, and the order of the read that saw it.
type emptyWeek struct {
	until int64
	order uint64
}

// On a seat without a common week nothing stands behind a week that vanishes
// from the answers. One that was seen empty holds until it ends, or until a
// later read with this key shows it with room. A new sign-in starts anew,
// since it can be another seat. A read that began before the sign-in or before
// the empty week was seen changes nothing. All of this is local to the
// process, like the session's zero.
func (a *slot) rememberWeeks(data []byte, u *usageWindows, ok bool, order uint64) {
	if a.quota == nil {
		return
	}
	g := a.quota.group
	g.mu.Lock()
	defer g.mu.Unlock()
	shown := listedWeeks(data, u.now)
	if order >= a.quota.fenced {
		for scope, until := range shown {
			if until > 0 {
				if g.weeks == nil {
					g.weeks = map[int]map[string]emptyWeek{}
				}
				if g.weeks[a.quota.index] == nil {
					g.weeks[a.quota.index] = map[string]emptyWeek{}
				}
				g.weeks[a.quota.index][scope] = emptyWeek{until, a.quota.begin()}
			} else if ok && order >= g.weeks[a.quota.index][scope].order {
				delete(g.weeks[a.quota.index], scope)
			}
		}
	}
	if !ok || !u.blocked.noWeek {
		return
	}
	for _, weeks := range g.weeks {
		for scope, week := range weeks {
			if _, listed := shown[scope]; !listed && week.until > u.now {
				u.blocked.refuseFamily(scope)
			}
		}
	}
}

// A family has models whose names do not begin with its own.
func (b *usageBlocks) refuseFamily(scope string) {
	b.refuse(scope)
	for model, family := range claudeFamilies {
		if scope == "claude-"+family && !b.denies(model) {
			b.refuse(model)
		}
	}
}
