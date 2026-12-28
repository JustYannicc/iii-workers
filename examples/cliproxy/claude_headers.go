package main

import (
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
	return words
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
