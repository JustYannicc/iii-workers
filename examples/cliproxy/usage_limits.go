package main

import (
	"cmp"
	"encoding/json"
	"io"
	"math"
	"slices"
	"strings"
	"time"
)

const weekMs int64 = 7 * 24 * 60 * 60 * 1000

// How far past one full period a reset may lie. The provider's clock can run
// ahead of ours, and its list can round a reset to the minute. The Gateway
// has the same bound: RESET_LEAD_MS in packages/pool-routing.
const resetLeadMs int64 = 60000

// Only exhaustion is portable across unknown limits. Keep it off the wire
// and out of the capture, without inventing a balance for a common window.
type usageBlocks struct {
	flags usageFlags
	all   bool
	// Every model is out, but the balances are known and shown.
	shutAll bool
	// Models that are out by themselves, without others whose names begin alike.
	single    []string
	models    []string
	noSession bool
	noWeek    bool
	session   sessionZero
	// Says why models are out, never whether.
	held []heldLimit
}

// A limit that was seen empty, that the answers no longer name, and that is
// still counted as empty. A scope is "" for all models, as in refuse.
type heldLimit struct {
	scope string
	until int64
	// The provider gave no reset, so this is the end of a full period.
	estimated bool
	// The scope is this one model.
	single bool
}

// The held limit that keeps a model out the longest, or none.
func (b usageBlocks) heldFor(model string) heldLimit {
	var last heldLimit
	for _, h := range b.held {
		var own usageBlocks
		own.refuseFamily(h.scope)
		if h.single {
			own = usageBlocks{single: []string{h.scope}}
		}
		if h.until > last.until && own.denies(model) {
			last = h
		}
	}
	return last
}

// after leaves out what held limits refused that have ended since.
func (b usageBlocks) after(now int64) usageBlocks {
	var over usageBlocks
	b.models, b.held = slices.Clone(b.models), slices.Clone(b.held)
	b.held = slices.DeleteFunc(b.held, func(h heldLimit) bool {
		if h.until+endSlackMs > now {
			return false
		}
		over.refuseFamily(h.scope)
		return true
	})
	b.models = slices.DeleteFunc(b.models, func(name string) bool { return slices.Contains(over.models, name) })
	return b
}

// heldOnly keeps of the closed models those that a held limit closed.
func (b usageBlocks) heldOnly() usageBlocks {
	var held usageBlocks
	for _, h := range b.held {
		held.refuseFamily(h.scope)
	}
	b.models = held.models
	return b
}

// closedUntil says from when on a request may try an account that an unusable
// answer closed. An answer that says so for a limit without an end, or that
// could mean that every request is paid, is never tried.
func (b usageBlocks) closedUntil(now int64) int64 {
	var until int64
	for _, h := range b.held {
		until = max(until, h.until+endSlackMs)
	}
	if until == 0 && (b.all || b.flags&(noLimits|weekUnclear|unknownExhausted) != 0) {
		return math.MaxInt64
	}
	return max(until, now+int64(endedRetry/time.Millisecond))
}

func (b usageBlocks) denies(model string) bool {
	if b.all || b.shutAll || model == "" && len(b.models)+len(b.single) > 0 || slices.Contains(b.single, model) {
		return true
	}
	id := strings.ToLower(model)
	for _, name := range b.models {
		if id == name || strings.HasPrefix(id, name+"-") {
			return true
		}
	}
	return false
}

func (b *usageBlocks) refuse(name string) {
	if name == "" {
		b.all = true
		return
	}
	b.models = append(b.models, name)
}

// shut keeps the models of a scope out beside balances that are still shown.
func (b *usageBlocks) shut(scope string) {
	if scope == "" {
		b.shutAll = true
		return
	}
	b.refuseFamily(scope)
}

type usageWindows struct {
	slot    *slot
	now     int64
	result  []window
	blocked usageBlocks
	listed  sessionListing
	// The answer names a limit twice, so a null may have replaced a value.
	repeated bool
	// It names the models of a row twice.
	scopeRepeated bool
	// Buckets that read zero only because another one is full.
	implied []string
	// Claude's session end as it was given, before it was evened out.
	sessionEnd int64
}

// The order is the one the read took before the provider was asked.
func (a *slot) windowsSince(data []byte, now int64, order uint64) ([]window, usageBlocks) {
	u := usageWindows{slot: a, now: now}
	var ok, repeated bool
	u.listed, repeated = listing(a.Provider, data)
	u.repeated = repeated
	u.scopeRepeated = a.Provider == "claude" && repeatsAny(data, scopeNames)
	switch a.Provider {
	case "claude":
		ok = u.claude(data)
		a.rememberWeeks(data, &u, ok, order)
		slices.SortFunc(u.result, func(a, b window) int { return cmp.Compare(a.Bucket, b.Bucket) })
	case "codex":
		ok = u.codex(data)
	}
	u.rememberSession(ok && u.blocked.flags&(invalidUsage|unknownExhausted) == 0, u.listed, repeated)
	// An early refusal may have skipped another field. Keep any warnings
	// we saw, but only a complete pass can clear previous ones.
	if ok {
		u.blocked.flags |= usageChecked
	} else if u.blocked.flags&paidUsage == 0 {
		u.blocked.flags |= invalidUsage
	}
	if !ok || u.blocked.all {
		return nil, u.blocked
	}
	return u.result, u.blocked
}

func (u *usageWindows) notice(flag usageFlags) {
	u.blocked.flags |= flag
	if u.slot.report != nil && u.slot.usageNotice.CompareAndSwap(false, true) {
		io.WriteString(u.slot.report, "pool-proxy: unrecognized or inconsistent usage data\n")
	}
}

func (u *usageWindows) add(name string, percent *float64, period, reset int64) bool {
	return u.addAt(name, percent, period, reset, false)
}

func (u *usageWindows) addAt(name string, percent *float64, period, reset int64, allowMissingReset bool) bool {
	if percent == nil || *percent < 0 || *percent > 100 || period <= 0 || period > 31*86400000 || reset == 0 && !allowMissingReset || reset != 0 && (reset <= u.now || reset-u.now > period+resetLeadMs) {
		return false
	}
	bucket := u.slot.Bucket + "-" + name
	remaining := 10000 - int(math.Ceil(*percent*100))
	for i, w := range u.result {
		if w.Bucket != bucket {
			continue
		}
		// The list can round a reset to the minute. The required legacy
		// counter supplies the clock when common resets disagree by more.
		clockConflict := reset != 0 && w.ResetAt != 0 && max(reset, w.ResetAt)-min(reset, w.ResetAt) > 60000
		termsConflict := w.PeriodMs != period
		if clockConflict || termsConflict {
			u.notice(conflictingWindows)
			if name != "five_hour" && name != "seven_day" {
				return false
			}
		}
		if max(remaining, w.Remaining)-min(remaining, w.Remaining) > 100 {
			u.notice(conflictingWindows)
		}
		u.result[i].Remaining = min(w.Remaining, remaining)
		mergedReset := knownReset(w.ResetAt, reset)
		if clockConflict || termsConflict {
			mergedReset = w.ResetAt
		}
		u.result[i].ResetAt = mergedReset
		return true
	}
	u.result = append(u.result, window{Cadence: "fixed", Bucket: bucket, Unit: "basis_points", Kind: "quota", Limit: 10000, Remaining: remaining, PeriodMs: period, ResetAt: reset, ObservedAt: u.now, Shared: u.slot.Shared})
	return true
}

// Two provider fields can describe one counter. Keep the clock if either
// field supplies it, and use the earlier clock when both do.
func knownReset(a, b int64) int64 {
	if a == 0 {
		return b
	}
	if b == 0 {
		return a
	}
	return min(a, b)
}

// How far from a whole minute a Claude date still means that minute. Watch
// has the same bound: `resetNoiseMs` in workers/watch/src/capture-format.ts.
const resetNoise = 5 * time.Second

// Claude works the end of a limit out anew for every answer. The date moves by
// up to about a second while the limit stays the same, and every end we know
// of lies on a whole minute. Without this, two answers about one period would
// contradict each other. A date further away stays as it is.
func evenReset(at time.Time) int64 {
	whole := at.Round(time.Minute)
	if at.Sub(whole).Abs() > resetNoise {
		return at.UnixMilli()
	}
	return whole.UnixMilli()
}

func (u *usageWindows) addClaude(name string, percent *float64, period int64, raw json.RawMessage) bool {
	var reset int64
	if len(raw) != 0 && strings.TrimSpace(string(raw)) != "null" {
		var at time.Time
		if err := json.Unmarshal(raw, &at); err != nil {
			return false
		}
		reset = evenReset(at)
		if reset == 0 {
			return false
		}
		if period == sessionMs {
			u.sessionEnd = max(u.sessionEnd, at.UnixMilli())
		}
	}
	return u.addAt(name, percent, period, reset, true)
}

func (u *usageWindows) claude(data []byte) bool {
	var body map[string]json.RawMessage
	if json.Unmarshal(data, &body) != nil {
		return false
	}
	// Fields come in any order. Whatever another one holds, this one decides.
	if raw := body["extra_usage"]; raw != nil && string(raw) != "null" {
		var extra struct {
			Enabled *bool `json:"is_enabled"`
		}
		if json.Unmarshal(raw, &extra) != nil || extra.Enabled == nil {
			return false
		}
		if *extra.Enabled {
			u.blocked.flags |= extraEnabled
			return false
		}
	}
	common := 0
	for name, raw := range body {
		if string(raw) == "null" {
			continue
		}
		period := weekMs
		switch name {
		case "five_hour":
			period = sessionMs
			common++
		case "seven_day":
			common++
		case "seven_day_opus", "seven_day_sonnet", "seven_day_fable", "seven_day_oauth_apps", "seven_day_cowork":
		case "extra_usage", "limits":
			continue
		default:
			u.extraField(name, raw)
			continue
		}
		var w struct {
			Used  *float64        `json:"utilization"`
			Reset json.RawMessage `json:"resets_at"`
		}
		if json.Unmarshal(raw, &w) != nil || !u.addClaude(name, w.Used, period, w.Reset) {
			if model := familyScope(name); model != "" {
				u.notice(invalidUsage)
				u.blocked.refuse(model)
				continue
			}
			return false
		}
	}
	if raw := body["limits"]; raw != nil && !u.claudeLimits(raw) {
		return false
	}
	// Every counted common limit was valid, or this would have returned.
	if common == 2 {
		return true
	}
	// A missing name can also mean that the answer changed.
	if body["five_hour"] == nil || body["seven_day"] == nil || u.repeated {
		return false
	}
	session, week := u.has("five_hour"), u.has("seven_day")
	if (session && explicitNull(body["five_hour"]) || week && explicitNull(body["seven_day"])) && !u.listSpeaks(body["limits"]) {
		if !week {
			u.blocked.flags |= weekUnclear
		}
		return false
	}
	switch {
	case week && u.listed == sessionNull:
		u.blocked.noSession = true
	case session && week:
		return true
	case session && u.weekAbsent(body):
		u.blocked.noWeek = true
	case !session && !week && emptyList(body["limits"]):
		u.blocked.flags |= noLimits
		return false
	case !week:
		u.blocked.flags |= weekUnclear
		return false
	default:
		return false
	}
	return true
}

func (u *usageWindows) has(name string) bool {
	return slices.ContainsFunc(u.result, func(w window) bool { return w.Bucket == u.slot.Bucket+"-"+name })
}

func familyScope(name string) string {
	switch name {
	case "seven_day_opus", "seven_day_sonnet", "seven_day_fable":
		return "claude-" + strings.TrimPrefix(name, "seven_day_")
	}
	return ""
}

type claudeScope struct {
	Model *struct {
		Name string `json:"display_name"`
	} `json:"model"`
}

func (s claudeScope) model() string {
	if s.Model == nil {
		return ""
	}
	return claudeModelScope(s.Model.Name)
}

func claudeModelScope(label string) string {
	name := strings.ToLower(strings.TrimSpace(label))
	switch name {
	case "":
		return ""
	case "fable 5", "fable 5.1", "fable 5.2":
		return "claude-fable"
	}
	return "claude-" + strings.TrimPrefix(strings.NewReplacer(" ", "-", ".", "-").Replace(name), "claude-")
}

func (u *usageWindows) claudeLimits(raw json.RawMessage) bool {
	var rows []json.RawMessage
	if json.Unmarshal(raw, &rows) != nil {
		return false
	}
	for _, entry := range rows {
		var row struct {
			Kind  string      `json:"kind"`
			Scope claudeScope `json:"scope"`
		}
		if json.Unmarshal(entry, &row) != nil || row.Kind == "" {
			return false
		}
		name, model, period := "", "", weekMs
		switch row.Kind {
		case "session":
			name, period = "five_hour", sessionMs
		case "weekly_all":
			name = "seven_day"
		case "weekly_scoped":
			model = row.Scope.model()
			switch model {
			case "claude-opus", "claude-sonnet", "claude-fable":
				name = "seven_day_" + strings.TrimPrefix(model, "claude-")
			}
		}
		if name == "" {
			u.extraField("", entry)
			continue
		}
		var w struct {
			Percent *float64        `json:"percent"`
			Reset   json.RawMessage `json:"resets_at"`
		}
		if json.Unmarshal(entry, &w) != nil || !u.addClaude(name, w.Percent, period, w.Reset) {
			u.notice(invalidUsage)
			if model == "" {
				// The percentage can still tighten a valid mandatory window
				// even if its duplicate has no usable clock.
				for _, legacy := range u.result {
					if legacy.Bucket == u.slot.Bucket+"-"+name {
						u.addAt(name, w.Percent, period, legacy.ResetAt, true)
						break
					}
				}
				continue
			}
			u.blocked.refuse(model)
		}
	}
	return true
}

// Look only for explicit exhaustion. New descriptive fields and model
// labels never become public bucket names.
func (u *usageWindows) checkExtra(value any, inherited string) {
	switch entry := value.(type) {
	case []any:
		for _, row := range entry {
			u.checkExtra(row, inherited)
		}
	case map[string]any:
		if raw, ok := entry["scope"]; ok {
			scope, _ := raw.(map[string]any)
			model, _ := scope["model"].(map[string]any)
			label, _ := model["display_name"].(string)
			inherited = claudeModelScope(label)
		}
		// A future metadata field may use a different type. Only explicit
		// evidence of exhaustion should disqualify the account.
		percent, _ := entry["percent"].(float64)
		used, _ := entry["utilization"].(float64)
		usedPercent, _ := entry["used_percent"].(float64)
		remaining, hasRemaining := entry["remaining"].(float64)
		if max(percent, used, usedPercent) >= 100 || entry["limit_reached"] == true || entry["exhausted"] == true || entry["allowed"] == false || hasRemaining && remaining <= 0 {
			u.notice(unknownField | unknownExhausted)
			u.blocked.refuse(inherited)
			return
		}
		for _, child := range entry {
			u.checkExtra(child, inherited)
		}
	}
}
