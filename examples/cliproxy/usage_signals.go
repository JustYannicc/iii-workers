package main

import "strings"

// Part of a single observation, including a cached probe. Never derive a
// signal from the last request on a slot or copy provider text into a header.
type usageFlags uint16

const (
	usageChecked usageFlags = 1 << iota
	invalidUsage
	extraEnabled
	unknownField
	unknownExhausted
	conflictingWindows
	additionalLimit
	additionalBlocked
	creditsAvailable
	creditsUnclear
	noLimits
	weekUnclear
)

// A complete answer that keeps the account out, whatever the plan has left.
const paidUsage = extraEnabled | creditsAvailable | creditsUnclear

func usageHeader(rows []route) string {
	parts := []string{"v1"}
	for _, provider := range []string{"claude", "codex"} {
		var flags usageFlags
		incomplete := false
		for _, r := range rows {
			if r.Provider != provider || r.Billing != "quota" || r.Inactive || r.empty || r.retired {
				continue
			}
			flags |= r.blocked.flags
			if r.blocked.flags&usageChecked == 0 {
				incomplete = true
			}
		}
		state := "unchecked"
		if flags&usageChecked != 0 && !incomplete {
			state = "checked"
		}
		for _, code := range []struct {
			flag usageFlags
			name string
		}{
			{invalidUsage, "invalid_usage"}, {extraEnabled, "extra_usage_enabled"},
			{unknownField, "unknown_field"}, {unknownExhausted, "unknown_exhausted"},
			{conflictingWindows, "conflicting_windows"}, {additionalLimit, "additional_limit"},
			{additionalBlocked, "additional_blocked"},
			{creditsAvailable, "credits_available"}, {creditsUnclear, "credits_unclear"},
			{noLimits, "no_limits"}, {weekUnclear, "week_unclear"},
		} {
			if flags&code.flag != 0 {
				state += "," + code.name
			}
		}
		parts = append(parts, provider+"="+state)
	}
	return strings.Join(parts, ";")
}

const leftOutName = "X-Pool-Left-Out"

// Which accounts are read and left out because their use would be paid, and
// why. The operator report names them by position, never by name.
func leftOutHeader(rows []route) string {
	parts := []string{"v1"}
	last := ""
	for _, r := range rows {
		paid := r.paid()
		if paid == 0 || r.Inactive || r.Account == last || len(parts) > troublesAtMost {
			continue
		}
		last = r.Account
		reason := "credits_available"
		if paid&extraEnabled != 0 {
			reason = "extra_usage_enabled"
		}
		parts = append(parts, r.Account+"="+reason)
	}
	return strings.Join(parts, ";")
}
