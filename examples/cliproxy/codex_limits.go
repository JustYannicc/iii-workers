package main

import (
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

type codexRate struct {
	Primary   codexWindow  `json:"primary_window"`
	Secondary *codexWindow `json:"secondary_window"`
	Reached   *bool        `json:"limit_reached"`
	Allowed   *bool        `json:"allowed"`
}

func (r codexRate) denied() bool {
	return r.Reached != nil && *r.Reached || r.Allowed != nil && !*r.Allowed
}

func (r codexRate) positive(now int64) bool {
	if r.Allowed == nil || r.Reached == nil || r.denied() {
		return false
	}
	for _, w := range []*codexWindow{&r.Primary, r.Secondary} {
		if w != nil && (!w.valid(now) || *w.Used >= 100) {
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
		if json.Unmarshal(raw, &extra) != nil || strings.TrimSpace(extra.Name) == "" || !extra.Rate.positive(u.now) {
			// Other display names can refer to a feature, not a model.
			model := ""
			if strings.EqualFold(extra.Name, "gpt-5.3-codex-spark") {
				model = "gpt-5.3-codex-spark"
			}
			u.blocked.flags |= additionalBlocked
			u.blocked.refuse(model)
		}
	}
	for i, w := range []*codexWindow{&body.Rate.Primary, body.Rate.Secondary} {
		if w == nil || !w.valid(u.now) || !u.add([]string{"primary", "secondary"}[i], w.Used, w.Seconds*1000, w.Reset*1000) {
			return false
		}
		if body.Rate.denied() {
			u.result[i].Remaining = 0
		}
	}
	return true
}
