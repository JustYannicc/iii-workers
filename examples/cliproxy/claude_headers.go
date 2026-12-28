package main

import (
	"encoding/json"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const unifiedPrefix = "Anthropic-Ratelimit-Unified-"

// What an answer to a request says about one limit. The figures are from
// before that request.
type limitWord struct {
	// In basis points, or -1 if the answer gives no share.
	remaining int
	// Zero without a date.
	resetAt int64
}

// What an answer says about use beyond the plan.
type extraWord int

const (
	extraUnsaid extraWord = iota
	extraOff
	extraPossible
)

type claudeWords struct {
	limits map[string]limitWord
	extra  extraWord
}

// The limits that somebody has seen a header for. What is counted on another one
// no answer could ever correct.
func hasHeader(name string) bool {
	return name == "five_hour" || name == "seven_day" || name == "seven_day_fable"
}

// Whether an answer used a limit without saying how much is left of it. Some
// weeks have no header that anybody has seen. They count only beside an answer
// that names no limit at all, or they would close a busy account for nothing.
func (w claudeWords) leavesOut(name string) bool {
	if word, named := w.limits[name]; named && word.remaining >= 0 {
		return false
	}
	if hasHeader(name) {
		return true
	}
	return !w.anyFigure()
}

func (w claudeWords) anyFigure() bool {
	for _, word := range w.limits {
		if word.remaining >= 0 {
			return true
		}
	}
	return false
}

// Claude names a limit's window, never the models it covers. The week of a
// single family is only on answers to that family, so the request says which.
func claudeLimitName(window, model string) string {
	switch window {
	case "5h":
		return "five_hour"
	case "7d":
		return "seven_day"
	case "7d_oi":
		if family := claudeFamilies[model]; family != "" && family != "other" {
			return "seven_day_" + family
		}
	case "7d_opus", "7d_sonnet", "7d_fable":
		return "seven_day_" + strings.TrimPrefix(window, "7d_")
	}
	return ""
}

// Workers/gateway/src/limits.ts reads the same headers for personal accounts.
func readClaudeWords(h http.Header, model string) claudeWords {
	words := claudeWords{limits: map[string]limitWord{}, extra: readExtraWord(h)}
	for header := range h {
		rest, ok := strings.CutPrefix(header, unifiedPrefix)
		window, field := "", ""
		if at := strings.LastIndex(rest, "-"); ok && at > 0 {
			window, field = strings.ToLower(rest[:at]), rest[at+1:]
		}
		// A window starts with a digit. The others describe the whole answer.
		if window == "" || window[0] < '0' || window[0] > '9' {
			continue
		}
		name := claudeLimitName(window, model)
		if name == "" {
			// Nobody knows what it covers. It counts for this model alone.
			name = model
		}
		word, seen := words.limits[name]
		if !seen {
			word.remaining = -1
		}
		value := strings.TrimSpace(h.Get(header))
		switch field {
		case "Utilization":
			// A share of one, which can pass one. Rounded first, since 0.34 is
			// a little more than 0.34 to a computer.
			if used, err := strconv.ParseFloat(value, 64); err == nil && used >= 0 && !math.IsInf(used, 0) {
				left := max(0, 10000-int(math.Ceil(math.Round(min(used, 1)*1e8)/1e4)))
				if word.remaining != 0 {
					word.remaining = left
				}
			}
		case "Reset":
			if seconds, err := strconv.ParseInt(value, 10, 64); err == nil && seconds > 0 && seconds < 1<<40 {
				word.resetAt = evenReset(time.Unix(seconds, 0))
			}
		case "Status":
			if strings.EqualFold(value, "rejected") {
				word.remaining = 0
			}
		}
		words.limits[name] = word
	}
	words.addClaim(h, model)
	return words
}

// addClaim takes a refusal that names its limit only as the claim it stands for.
func (w claudeWords) addClaim(h http.Header, model string) {
	get := func(name string) string { return strings.ToLower(strings.TrimSpace(h.Get(unifiedPrefix + name))) }
	if get("Status") != "rejected" {
		return
	}
	for _, word := range w.limits {
		if word.remaining == 0 {
			return
		}
	}
	name := get("Representative-Claim")
	switch name {
	case "five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet":
	case "seven_day_overage_included":
		if name = claudeLimitName("7d_oi", model); name == "" {
			return
		}
	default:
		// The claim "overage" ends with the month, and is no limit of the plan.
		return
	}
	word := w.limits[name]
	word.remaining = 0
	if word.resetAt == 0 {
		if seconds, err := strconv.ParseInt(get("Reset"), 10, 64); err == nil && seconds > 0 && seconds < 1<<40 {
			word.resetAt = evenReset(time.Unix(seconds, 0))
		}
	}
	w.limits[name] = word
}

// The page's own word on it. Without the field, or with null in it, it says
// nothing.
func pageExtraWord(data []byte) extraWord {
	var body struct {
		Extra struct {
			Enabled *bool `json:"is_enabled"`
		} `json:"extra_usage"`
	}
	switch _ = json.Unmarshal(data, &body); {
	case body.Extra.Enabled == nil:
		return extraUnsaid
	case *body.Extra.Enabled:
		return extraPossible
	}
	return extraOff
}

func readExtraWord(h http.Header) extraWord {
	get := func(name string) string { return strings.ToLower(strings.TrimSpace(h.Get(unifiedPrefix + name))) }
	status := get("Overage-Status")
	switch {
	case get("Overage-In-Use") == "true", status == "allowed", status == "allowed_warning",
		get("Representative-Claim") == "overage" && status != "rejected":
		return extraPossible
	case status == "rejected", get("Overage-Disabled-Reason") != "":
		return extraOff
	}
	return extraUnsaid
}
