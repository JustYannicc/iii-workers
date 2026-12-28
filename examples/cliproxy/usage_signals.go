package main

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
)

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
	// The page and the answers contradict each other about it. Never a code of
	// its own, only the reason beside extraEnabled.
	extraDisputed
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
		if r.blocked.flags&extraDisputed != 0 {
			reason = "extra_usage_unclear"
		}
		parts = append(parts, r.Account+"="+reason)
	}
	return strings.Join(parts, ";")
}

const accountsOutName = "X-Pool-Accounts-Out"

// The writer's client refuses an answer with more than 16 KB of headers, and
// the inventory with it. This list stays away before that, never another one.
const headersAtMost = 15000

func nameAccountsOut(header http.Header, rows []route) {
	nameList(header, accountsOutName, accountsOutHeader(rows))
}

func nameList(header http.Header, own, list string) {
	size := len(own) + len(list)
	for name, values := range header {
		for _, value := range values {
			size += len(name) + len(value)
		}
	}
	if size <= headersAtMost {
		header.Set(own, list)
	}
}

// Why a row is out although no code says so. The first reason that applies
// counts. Paid use has a list of its own. What became of a renewal is in
// troubles, which the writer joins with this.
func (r route) whyOut() (string, heldLimit) {
	if r.Inactive || r.paid() != 0 {
		return "", heldLimit{}
	}
	if r.why != "" {
		return r.why, heldLimit{}
	}
	// Left out without a word, an account that is out would pass for a good one.
	if !r.Connected && (r.Billing == "metered" || r.Provider == "codex" || r.Provider == "claude") {
		return notRead, heldLimit{}
	}
	if held := r.blocked.heldFor(r.Model); held.until > 0 {
		return "empty_limit", held
	}
	return "", heldLimit{}
}

// One entry per account: the reason, then words in any order. A number is when
// it ends by itself. The writer skips words it does not know.
func accountsOutHeader(rows []route) string {
	parts := []string{"v1"}
	for len(rows) > 0 {
		account := rows[0].Account
		n := slices.IndexFunc(rows, func(r route) bool { return r.Account != account })
		if n < 0 {
			n = len(rows)
		}
		reason, partly := "", false
		// The first of its models to come back.
		var first heldLimit
		for _, r := range rows[:n] {
			why, held := r.whyOut()
			if why == "" {
				partly = true
				continue
			}
			reason = why
			if first.until == 0 || held.until < first.until {
				first = held
			}
		}
		rows = rows[n:]
		if reason == "" {
			continue
		}
		entry := account + "=" + reason
		if first.until > 0 {
			entry += fmt.Sprintf(",%d", first.until)
		}
		if first.estimated {
			entry += ",estimated"
		}
		if partly {
			entry += ",partly"
		}
		parts = append(parts, entry)
	}
	return strings.Join(parts, ";")
}
