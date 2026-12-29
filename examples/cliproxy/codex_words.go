package main

import (
	"encoding/json"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

// What an answer of ChatGPT to a request says of the plan. The names and forms
// are those of openai/codex (codex-rs, codex-api/src/rate_limits.rs) and of
// answers that people have published. The figures are from before the request.
type codexWords struct {
	// Another limit is meant, for images or a single model.
	other bool
	plan  string
	// Both words on credits are there. One of them alone says nothing, unless
	// it says that some can be spent.
	credits extraWord
	// Every limit named could be read, and there is one at least.
	readable bool
	limits   map[string]limitWord
	periods  map[string]int64
}

const codexPrefix = "X-Codex-"

// A date has to lie ahead of the request, not of its answer: a period can end
// while the answer is on its way.
func readCodexWords(h http.Header, sent, now int64) codexWords {
	// A header that comes twice says nothing.
	get := func(name string) string {
		if values := h.Values(codexPrefix + name); len(values) == 1 {
			return strings.TrimSpace(values[0])
		}
		return ""
	}
	active := strings.ToLower(get("Active-Limit"))
	words := codexWords{
		other: active != "" && active != "premium", plan: strings.ToLower(get("Plan-Type")),
		credits:  codexCreditWord(get("Credits-Has-Credits"), get("Credits-Unlimited")),
		readable: active == "premium", limits: map[string]limitWord{}, periods: map[string]int64{},
	}
	for _, position := range []string{"Primary-", "Secondary-"} {
		used, usedErr := strconv.ParseFloat(get(position+"Used-Percent"), 64)
		minutes, err := strconv.ParseInt(get(position+"Window-Minutes"), 10, 64)
		if usedErr != nil || err != nil || math.IsNaN(used) || used < 0 || minutes < 0 || minutes > 31*24*60 {
			words.readable = false
			continue
		}
		if minutes == 0 {
			// The plan has no such limit. That is no room.
			words.readable = words.readable && used == 0
			continue
		}
		name, period := "primary", minutes*60000
		if period == weekMs {
			name = "secondary"
		}
		seconds, err := strconv.ParseInt(get(position+"Reset-At"), 10, 64)
		reset := seconds * 1000
		if _, twice := words.limits[name]; twice || err != nil || seconds <= 0 || seconds > 1e11 || reset <= sent || reset-now > period+resetLeadMs {
			words.readable = false
			continue
		}
		words.limits[name] = limitWord{remaining: 10000 - int(math.Ceil(min(used, 100)*100)), resetAt: reset}
		words.periods[name] = period
	}
	words.readable = words.readable && len(words.limits) > 0
	return words
}

func codexCreditWord(has, unlimited string) extraWord {
	yes := func(word string) bool { return strings.EqualFold(word, "true") || word == "1" }
	no := func(word string) bool { return strings.EqualFold(word, "false") || word == "0" }
	switch {
	case yes(has), yes(unlimited):
		return extraPossible
	case no(has) && no(unlimited):
		return extraOff
	}
	return extraUnsaid
}

// fits reports whether an answer names the very limits that the page shows.
func (w codexWords) fits(page []window) bool {
	if len(page) == 0 || len(page) != len(w.limits) {
		return false
	}
	return !slices.ContainsFunc(page, func(p window) bool { return w.periods[codexName(p)] != p.PeriodMs })
}

// What a complete answer of the page says beside its limits.
type codexPage struct {
	plan    string
	credits extraWord
	// It says in so many words that nothing can be spent beyond the plan, and
	// shows nothing else that only the page could end.
	clear bool
}

func readCodexPage(data []byte) codexPage {
	var body struct {
		Plan    string `json:"plan_type"`
		Credits *struct {
			Has       *bool `json:"has_credits"`
			Unlimited *bool `json:"unlimited"`
		} `json:"credits"`
		Control *struct {
			Reached *bool           `json:"reached"`
			Limit   json.RawMessage `json:"individual_limit"`
		} `json:"spend_control"`
		Reached json.RawMessage `json:"rate_limit_reached_type"`
	}
	// Why the plan stops. That its own limit is reached is no news here.
	var stop struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(data, &body) != nil {
		return codexPage{}
	}
	page := codexPage{plan: strings.ToLower(strings.TrimSpace(body.Plan))}
	if c := body.Credits; c != nil {
		switch {
		case c.Has != nil && *c.Has, c.Unlimited != nil && *c.Unlimited:
			page.credits = extraPossible
		case c.Has != nil && c.Unlimited != nil:
			page.credits = extraOff
		}
	}
	if json.Unmarshal(body.Reached, &stop) != nil {
		_ = json.Unmarshal(body.Reached, &stop.Type)
	}
	page.clear = page.credits == extraOff && (absent(body.Reached) || stop.Type == "rate_limit_reached") &&
		(body.Control == nil || absent(body.Control.Limit) && body.Control.Reached != nil && !*body.Control.Reached)
	return page
}

// codexRefusal reads the codes of an error that are about the plan or money,
// from the body that the executor passes on.
func codexRefusal(text string) []string {
	type failure struct {
		Type string `json:"type"`
		Code string `json:"code"`
	}
	var body struct {
		failure
		Error    failure         `json:"error"`
		Detail   json.RawMessage `json:"detail"`
		Response struct {
			Error failure `json:"error"`
		} `json:"response"`
	}
	if json.Unmarshal([]byte(text), &body) != nil {
		return nil
	}
	// Often a plain text.
	var detail failure
	_ = json.Unmarshal(body.Detail, &detail)
	var codes []string
	for _, f := range []failure{body.failure, body.Error, body.Response.Error, detail} {
		for _, code := range []string{f.Type, f.Code} {
			code = strings.ToLower(strings.TrimSpace(code))
			switch {
			case code == "usage_limit_reached", code == "insufficient_quota", code == "credit_balance_exhausted",
				code == "usage_not_included", strings.Contains(code, "spend_limit"), strings.HasSuffix(code, "usage_limit_exceeded"):
				codes = append(codes, code)
			}
		}
	}
	return codes
}
