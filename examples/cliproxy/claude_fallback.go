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

// Only reviewed IDs from the pinned Claude catalog have a family. The tests
// hold this list, Gateway's and that catalog to testdata/claude-models.json.
var claudeFamilies = map[string]string{
	"claude-opus-4-20250514":     "opus",
	"claude-opus-4-1-20250805":   "opus",
	"claude-opus-4-5-20251101":   "opus",
	"claude-opus-4-6":            "opus",
	"claude-opus-4-7":            "opus",
	"claude-opus-4-8":            "opus",
	"claude-opus-5":              "opus",
	"claude-opus-5-5":            "opus",
	"claude-opus-5-6":            "opus",
	"claude-3-7-sonnet-20250219": "sonnet",
	"claude-sonnet-4-20250514":   "sonnet",
	"claude-sonnet-4-5-20250929": "sonnet",
	"claude-sonnet-4-6":          "sonnet",
	"claude-sonnet-5":            "sonnet",
	"claude-sonnet-5-5":          "sonnet",
	"claude-sonnet-5-6":          "sonnet",
	"claude-fable-5":             "fable",
	"claude-fable-5-1":           "fable",
	"claude-fable-5-2":           "fable",
	"claude-3-5-haiku-20241022":  "other",
	"claude-haiku-4-5-20251001":  "other",
	"claude-haiku-5-5":           "other",
}

// An unknown spelling keeps every family's week.
func claudeBinds(model, name string) bool {
	switch name {
	case "seven_day_opus", "seven_day_sonnet", "seven_day_fable":
		family, known := claudeFamilies[model]
		return !known || name == "seven_day_"+family
	}
	return true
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
	return zero && seen["five_hour"] != r.NoSession && seen["seven_day"] != r.NoWeek && a.claudeFingerprint(r, model) == proof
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
	if e := a.quota.evidence(); e != nil && e.refuses(model, a.clock.time().UnixMilli()) {
		// Something closed it after that reading was handed out.
		return credential{}, nil, unavailable
	}
	if err != nil || stale || version != a.reading.version || !a.fallbackMatches(a.reading, a.clock.time().UnixMilli(), model, proofs[0]) {
		return credential{}, nil, unavailable
	}
	a.limitBackoff(c.Expires)
	return c, a.hold(version, end), nil
}
