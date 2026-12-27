package main

import "encoding/json"

// Codex goes on with credits by itself once the plan is used up, and OpenAI
// has no switch for that. A request between two readings, or an answer still
// running, can pass the limit. So an account that can spend any is not used,
// like a Claude subscription with extra usage.
//
// The names come from the generated models in openai/codex (codex-rs,
// codex-backend-openapi-models). No real answer has confirmed them. A missing
// or null field therefore changes nothing, and one in another form keeps the
// account out under a code of its own.
func codexCredits(credits, control json.RawMessage) usageFlags {
	if absent(credits) {
		return spendingLimit(control)
	}
	var c struct {
		Has       *bool `json:"has_credits"`
		Unlimited *bool `json:"unlimited"`
	}
	if json.Unmarshal(credits, &c) != nil || c.Has == nil || c.Unlimited == nil {
		return creditsUnclear
	}
	if *c.Has || *c.Unlimited {
		return creditsAvailable
	}
	return 0
}

// An answer can leave the credits out and still show what the account may
// spend in a month, as in a test of openai/codex. Until that is reached, use
// beyond the plan is paid.
func spendingLimit(control json.RawMessage) usageFlags {
	if absent(control) {
		return 0
	}
	var c struct {
		Reached *bool           `json:"reached"`
		Limit   json.RawMessage `json:"individual_limit"`
	}
	if json.Unmarshal(control, &c) != nil {
		return creditsUnclear
	}
	if absent(c.Limit) {
		return 0
	}
	var limit map[string]json.RawMessage
	if c.Reached == nil || json.Unmarshal(c.Limit, &limit) != nil {
		return creditsUnclear
	}
	if *c.Reached {
		return 0
	}
	return creditsAvailable
}

func absent(raw json.RawMessage) bool { return raw == nil || explicitNull(raw) }
