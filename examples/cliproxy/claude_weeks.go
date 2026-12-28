package main

import (
	"encoding/json"
	"slices"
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
	if u.scopeRepeated || u.blocked.flags&invalidUsage != 0 || !plainRows(limits) || json.Unmarshal(limits, &rows) != nil {
		return false
	}
	for _, row := range rows {
		if (row.Kind == "session" || row.Kind == "weekly_all") && row.scoped() {
			return false
		}
	}
	return true
}

// A row describes its own limit in plain fields. An object or a list beside
// them, or a scope of another sort, can hold a second limit or paid use.
func plainRows(limits json.RawMessage) bool {
	var rows []map[string]any
	if json.Unmarshal(limits, &rows) != nil {
		return false
	}
	for _, row := range rows {
		for name, value := range row {
			if name != "scope" && composite(value) {
				return false
			}
		}
		scope, _ := row["scope"].(map[string]any)
		for name, value := range scope {
			if name != "model" && name != "surface" && value != nil {
				return false
			}
		}
	}
	return true
}

func composite(value any) bool {
	switch value := value.(type) {
	case []any:
		return len(value) > 0
	case map[string]any:
		return len(value) > 0
	}
	return false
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
		case "five_hour", "seven_day_opus", "seven_day_sonnet", "seven_day_fable", "limits":
			continue
		case "extra_usage":
			// Whether it is on was judged before. This is about anything beside it.
			if switchedOn(value) {
				return false
			}
			continue
		case "member_dashboard_available":
			if !claudeMetadata(name, value) {
				return false
			}
			continue
		case "spend":
			// Spending that is switched on is no longer mere metadata.
			if !claudeMetadata(name, value) || switchedOn(value) {
				return false
			}
			continue
		case "iguana_necktie":
			if !cloudCredit(value) {
				return false
			}
			continue
		case "meter":
			if value == "standard" {
				continue
			}
		}
		if says(value) {
			return false
		}
	}
	if !plainRows(body["limits"]) {
		return false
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

// The separate credit for cloud sessions counts in dollars, not in a week. It
// is one flat block, so nothing else can hide in it.
func cloudCredit(value any) bool {
	object, _ := value.(map[string]any)
	dollars := false
	for name, entry := range object {
		if entry == true || composite(entry) {
			return false
		}
		dollars = dollars || strings.Contains(name, "dollar")
	}
	return dollars
}

func switchedOn(value any) bool {
	switch value := value.(type) {
	case []any:
		return slices.ContainsFunc(value, switchedOn)
	case map[string]any:
		for name, entry := range value {
			if entry == true && strings.Contains(name, "enabled") || switchedOn(entry) {
				return true
			}
		}
	}
	return false
}

// Whether an unfamiliar field says anything at all. A word can stand for paid
// use as well as a number can for a limit.
func says(value any) bool {
	switch value := value.(type) {
	case nil:
		return false
	case bool:
		return value
	case string:
		return value != ""
	case []any:
		return slices.ContainsFunc(value, says)
	case map[string]any:
		for _, entry := range value {
			if says(entry) {
				return true
			}
		}
		return false
	}
	return true
}

// The weeks an answer lists, by the models they cover, "" for all of them.
// One that is used up carries its end, any other one zero. It reads what it
// can from an answer that is refused for something else. A week that has ended
// says nothing, and one without a usable date lasts for its whole period.
func listedWeeks(data []byte, now int64) map[string]emptyWeek {
	var body map[string]json.RawMessage
	if json.Unmarshal(data, &body) != nil {
		return nil
	}
	weeks := map[string]emptyWeek{}
	note := func(scope string, used *float64, reset json.RawMessage) {
		if used == nil {
			return
		}
		var week emptyWeek
		if spent(*used) {
			week = emptyWeek{until: now + weekMs, estimated: true}
			var at time.Time
			if !explicitNull(reset) && json.Unmarshal(reset, &at) == nil {
				// Only its date ends it later on, so take the later of both.
				end := max(at.UnixMilli(), evenReset(at))
				if end <= now {
					return
				}
				if end <= week.until {
					week = emptyWeek{until: end}
				}
			}
		}
		if week.until >= weeks[scope].until {
			weeks[scope] = week
		}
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
		switch {
		case row.Kind == "session":
		case row.Kind == "weekly_all" && !row.scoped(), row.Kind == "weekly_scoped" && inCatalog(scope):
			note(scope, row.Used, row.Reset)
		case row.Used != nil && spent(*row.Used):
			// Nobody can say which models it covers, so it covers all.
			note("", row.Used, row.Reset)
		}
	}
	return weeks
}

// Whether an answer still names a period that ended in the last two minutes.
func endedJustNow(data []byte, now int64) bool {
	type limit struct {
		Kind  string    `json:"kind"`
		Reset time.Time `json:"resets_at"`
	}
	over := func(raw json.RawMessage) bool {
		var l limit
		if json.Unmarshal(raw, &l) != nil || l.Reset.IsZero() {
			return false
		}
		end := evenReset(l.Reset)
		return end <= now && now-end <= 2*pageLagMs
	}
	var body map[string]json.RawMessage
	if json.Unmarshal(data, &body) != nil {
		return false
	}
	for _, name := range []string{"five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable"} {
		if over(body[name]) {
			return true
		}
	}
	var rows []json.RawMessage
	_ = json.Unmarshal(body["limits"], &rows)
	return slices.ContainsFunc(rows, over)
}

// Whether a scope names a family, or models that the catalog knows.
func inCatalog(scope string) bool {
	if knownFamily(scope) {
		return true
	}
	for model := range claudeFamilies {
		if scope != "" && (model == scope || strings.HasPrefix(model, scope+"-")) {
			return true
		}
	}
	return false
}

// An empty week, and the order of the read that saw it.
type emptyWeek struct {
	until int64
	order uint64
	// The end of a full period, for want of a reset.
	estimated bool
}

// On a seat without a common week nothing stands behind a week that vanishes
// from the answers. One that was seen empty holds until it ends, or until a
// later read with this key shows it with room. A new sign-in starts anew,
// since it can be another seat, but a renewal does not. A read that began
// before the sign-in, or before the empty week was seen, changes nothing. All of this is local to the
// process, like the session's zero.
func (a *slot) rememberWeeks(data []byte, u *usageWindows, ok bool, order uint64) {
	if a.quota == nil {
		return
	}
	g := a.quota.group
	g.mu.Lock()
	defer g.mu.Unlock()
	shown := listedWeeks(data, u.now)
	if order >= a.quota.signedIn {
		for scope, week := range shown {
			if week.until > 0 {
				if g.weeks == nil {
					g.weeks = map[int]map[string]emptyWeek{}
				}
				if g.weeks[a.quota.index] == nil {
					g.weeks[a.quota.index] = map[string]emptyWeek{}
				}
				week.order = a.quota.begin()
				g.weeks[a.quota.index][scope] = week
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
				u.blocked.held = append(u.blocked.held, heldLimit{scope: scope, until: week.until, estimated: week.estimated})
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
