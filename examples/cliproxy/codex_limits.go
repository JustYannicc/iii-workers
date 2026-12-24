package main

import (
	"cmp"
	"encoding/json"
	"strings"
)

type codexWindow struct {
	Used    *float64 `json:"used_percent"`
	Seconds int64    `json:"limit_window_seconds"`
	Reset   int64    `json:"reset_at"`
}

func (w codexWindow) valid(now int64) bool {
	return w.Used != nil && *w.Used >= 0 && *w.Used <= 100 && w.Seconds >= 1 && w.Seconds <= 31*86400 && w.Reset > 0 && w.Reset <= 1e11 && w.Reset*1000 > now && w.Reset*1000-now <= w.Seconds*1000+60000
}

// Keep a null window apart from a missing one. Only null says that the plan
// has no such limit. A missing name can also mean that the answer changed.
type codexRate struct {
	Primary   json.RawMessage `json:"primary_window"`
	Secondary json.RawMessage `json:"secondary_window"`
	Reached   *bool           `json:"limit_reached"`
	Allowed   *bool           `json:"allowed"`
}

func explicitNull(raw json.RawMessage) bool { return string(raw) == "null" }

// Ok is false if either position holds anything but a valid window, null or
// nothing at all.
func (r codexRate) windows(now int64) (primary, secondary *codexWindow, ok bool) {
	read := func(raw json.RawMessage) (*codexWindow, bool) {
		if raw == nil || explicitNull(raw) {
			return nil, true
		}
		var w codexWindow
		if json.Unmarshal(raw, &w) != nil || !w.valid(now) {
			return nil, false
		}
		return &w, true
	}
	primary, first := read(r.Primary)
	secondary, second := read(r.Secondary)
	return primary, secondary, first && second
}

// The week on its own, in either position, when the other one is null.
func (r codexRate) weekAlone(primary, secondary *codexWindow) *codexWindow {
	w := cmp.Or(primary, secondary)
	other := r.Secondary
	if primary == nil {
		other = r.Primary
	}
	if w == nil || w.Seconds*1000 != weekMs || !explicitNull(other) {
		return nil
	}
	return w
}

// A refusal without a full window does not say which limit caused it, so it
// counts against the session. One explained by a full week does not.
func (r codexRate) emptySession(now int64) (until int64) {
	var full, session bool
	for _, raw := range []json.RawMessage{r.Primary, r.Secondary} {
		var w codexWindow
		if json.Unmarshal(raw, &w) != nil || w.Used == nil {
			continue
		}
		full = full || spent(*w.Used)
		if w.Seconds < 1 || w.Seconds*1000 >= weekMs {
			continue
		}
		session = session || spent(*w.Used)
		until = max(until, sessionEnd(now, w.Seconds*1000, w.Reset*1000))
	}
	if session || r.denied() && !full {
		return until
	}
	return 0
}

func (r codexRate) denied() bool {
	return r.Reached != nil && *r.Reached || r.Allowed != nil && !*r.Allowed
}

func (r codexRate) positive(now int64) bool {
	if r.Allowed == nil || r.Reached == nil || r.denied() {
		return false
	}
	primary, secondary, ok := r.windows(now)
	if !ok || primary == nil && r.weekAlone(primary, secondary) == nil {
		return false
	}
	for _, w := range []*codexWindow{primary, secondary} {
		if w != nil && *w.Used >= 100 {
			return false
		}
	}
	return true
}

func (u *usageWindows) codex(data []byte) bool {
	var body struct {
		Rate  codexRate         `json:"rate_limit"`
		Extra []json.RawMessage `json:"additional_rate_limits"`
	}
	if json.Unmarshal(data, &body) != nil {
		return false
	}
	for _, raw := range body.Extra {
		u.notice(additionalLimit)
		var extra struct {
			Name string    `json:"limit_name"`
			Rate codexRate `json:"rate_limit"`
		}
		if json.Unmarshal(raw, &extra) != nil || strings.TrimSpace(extra.Name) == "" || !extra.Rate.positive(u.now) || explicitNull(extra.Rate.Primary) && repeatsNames(raw) {
			// Other display names can refer to a feature, not a model.
			model := ""
			if strings.EqualFold(extra.Name, "gpt-5.3-codex-spark") {
				model = "gpt-5.3-codex-spark"
			}
			u.blocked.flags |= additionalBlocked
			u.blocked.refuse(model)
		}
	}
	primary, secondary, ok := body.Rate.windows(u.now)
	if !ok {
		return false
	}
	if week := body.Rate.weekAlone(primary, secondary); week != nil && !repeatsNames(data) {
		primary, secondary = nil, week
		u.blocked.noSession = true
	} else if primary == nil || secondary == nil {
		return false
	} else if primary.Seconds*1000 == weekMs && secondary.Seconds < primary.Seconds {
		// The name follows the week, not its position. History, holds and
		// the declared inventory all refer to a counter by this name.
		primary, secondary = secondary, primary
	}
	for i, w := range []*codexWindow{primary, secondary} {
		if w == nil {
			continue
		}
		if !u.add([]string{"primary", "secondary"}[i], w.Used, w.Seconds*1000, w.Reset*1000) {
			return false
		}
		if body.Rate.denied() {
			u.result[len(u.result)-1].Remaining = 0
		}
	}
	return true
}
