package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
)

const fallbackHeader = "X-Pool-Claude-Fallback"

// Match only reviewed IDs from the pinned Claude catalog.
func claudeBinds(model, name string) bool {
	switch model {
	case "claude-opus-4-20250514", "claude-opus-4-1-20250805", "claude-opus-4-5-20251101", "claude-opus-4-6", "claude-opus-4-7", "claude-opus-4-8", "claude-opus-5", "claude-opus-5-5":
		return name != "seven_day_sonnet" && name != "seven_day_fable"
	case "claude-3-7-sonnet-20250219", "claude-sonnet-4-20250514", "claude-sonnet-4-5-20250929", "claude-sonnet-4-6", "claude-sonnet-5", "claude-sonnet-5-5":
		return name != "seven_day_opus" && name != "seven_day_fable"
	case "claude-3-5-haiku-20241022", "claude-haiku-4-5-20251001", "claude-haiku-5-5":
		return name != "seven_day_opus" && name != "seven_day_sonnet" && name != "seven_day_fable"
	case "claude-fable-5", "claude-fable-5-1", "claude-fable-5-2":
		return name != "seven_day_opus" && name != "seven_day_sonnet"
	default:
		return true
	}
}

// V1 fixes the unit, cadence, ceiling and ownership. Each balance must
// come from the same observation. Include even the excluded family.
func (a *slot) claudeFingerprint(r reading, model string) string {
	terms := make([]string, 0, len(r.Windows))
	for _, w := range r.Windows {
		applies := 0
		if claudeBinds(model, strings.TrimPrefix(w.Bucket, a.Bucket+"-")) {
			applies = 1
		}
		terms = append(terms, fmt.Sprintf("%s:%d:%d:%d:%d", w.Bucket, w.PeriodMs, w.ResetAt, w.Remaining, applies))
	}
	slices.Sort(terms)
	fields := fmt.Sprintf("v1|%s|%s|%s|%d|%s", a.Provider, a.Account, model, r.ObservedAt, strings.Join(terms, "|"))
	sum := sha256.Sum256([]byte(fields))
	return hex.EncodeToString(sum[:])
}

func (a *slot) fallbackMatches(r reading, now int64, model, proof string) bool {
	if r.blocked.denies(model) || a.Provider != "claude" || a.Shared || a.Inactive || a.meter != nil || len(proof) != 64 || len(r.Windows) > 7 || !r.fresh(now) || r.NoSession && a.sessionExhausted(now) {
		return false
	}
	seen := map[string]bool{}
	zero := false
	for _, w := range r.Windows {
		name, ok := strings.CutPrefix(w.Bucket, a.Bucket+"-")
		if !ok || seen[name] || w.Shared || w.Cadence != "fixed" || w.TimeZone != "" || w.Unit != "basis_points" || w.Kind != "quota" || w.Limit != 10000 || w.Remaining > w.Limit || w.ObservedAt != r.ObservedAt || w.ResetAt-w.ObservedAt > w.PeriodMs+resetLeadMs {
			return false
		}
		seen[name] = true
		switch name {
		case "five_hour":
			if w.PeriodMs != sessionMs {
				return false
			}
		case "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_fable", "seven_day_oauth_apps", "seven_day_cowork":
			if w.PeriodMs != 604800000 {
				return false
			}
		default:
			return false
		}
		if w.Remaining == 0 {
			if claudeBinds(model, name) {
				return false
			}
			zero = true
		}
	}
	return zero && seen["five_hour"] != r.NoSession && seen["seven_day"] && a.claudeFingerprint(r, model) == proof
}

func (a *slot) admitRequest(ctx context.Context, end context.CancelCauseFunc, model string, proofs []string) (credential, func() bool, error) {
	if len(proofs) == 0 {
		return a.admitModel(ctx, end, model)
	}
	if len(proofs) != 1 || len(proofs[0]) != 64 || !a.gate.enter(ctx, false) {
		return credential{}, nil, unavailable
	}
	defer a.gate.leave()
	version, c, err := a.current(ctx, false)
	// Holding the slot excludes new rotation and scheduled reads.
	// Completion of an outstanding read cannot restore eligibility.
	a.gate.mu.Lock()
	stale := a.gate.fallbackStale
	a.gate.mu.Unlock()
	if err != nil || stale || version != a.reading.version || !a.fallbackMatches(a.reading, a.clock.time().UnixMilli(), model, proofs[0]) {
		return credential{}, nil, unavailable
	}
	a.limitBackoff(c.Expires)
	return c, a.hold(version, end), nil
}
