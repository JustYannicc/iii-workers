package main

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

func sessionTestMember() (*quotaGroup, *quotaMember) {
	group := new(quotaGroup)
	initial := make(quotaView, 1)
	group.view.Store(&initial)
	return group, &quotaMember{group: group, index: 0}
}

func sessionTestReading(at, remaining, reset int64) reading {
	var blocked usageBlocks
	if remaining == 0 {
		blocked.session = sessionZero{at: at, until: reset}
		if reset == 0 {
			blocked.session.until = at + sessionMs
		}
	}
	return reading{
		blocked:    blocked,
		Connected:  true,
		Healthy:    true,
		ObservedAt: at,
		Windows: []window{
			{Bucket: "one-five_hour", PeriodMs: 18000000, Remaining: int(remaining), ResetAt: reset},
			{Bucket: "one-seven_day", PeriodMs: weekMs, Remaining: 9000, ResetAt: at + weekMs},
		},
	}
}

func noSessionTestReading(at int64) reading {
	return reading{
		Connected:  true,
		Healthy:    true,
		NoSession:  true,
		ObservedAt: at,
		Windows:    []window{{Bucket: "one-seven_day", PeriodMs: weekMs, Remaining: 9000, ResetAt: at + weekMs}},
	}
}

func TestClaudeNoSessionNeedsUnambiguousWeeklyEvidence(t *testing.T) {
	now := time.Now().UnixMilli()
	reset := time.UnixMilli(now + int64(time.Hour/time.Millisecond)).UTC().Format(time.RFC3339)
	week := fmt.Sprintf(`"seven_day":{"utilization":10,"resets_at":%q}`, reset)
	session := fmt.Sprintf(`{"kind":"session","percent":10,"resets_at":%q}`, reset)
	fable := fmt.Sprintf(`{"kind":"weekly_scoped","percent":100,"resets_at":%q,"scope":{"model":{"display_name":"Fable"}}}`, reset)
	for _, tc := range []struct {
		name      string
		body      string
		windows   int
		noSession bool
		fableDeny bool
	}{
		{"explicit null", `{"five_hour":null,` + week + `}`, 1, true, false},
		{"missing session field", `{` + week + `}`, 0, false, false},
		{"missing week", `{"five_hour":null}`, 0, false, false},
		{"null week", `{"five_hour":null,"seven_day":null}`, 0, false, false},
		{"malformed week", `{"five_hour":null,"seven_day":{}}`, 0, false, false},
		{"session row contradicts null", `{"five_hour":null,` + week + `,"limits":[` + session + `]}`, 0, false, false},
		{"scoped week keeps balance proof", `{"five_hour":null,` + week + `,"limits":[` + fable + `]}`, 2, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &slot{account: account{Provider: "claude", Bucket: "one"}}
			windows, blocked := a.windows([]byte(tc.body), now)
			if len(windows) != tc.windows || blocked.noSession != tc.noSession || blocked.denies("claude-fable") != tc.fableDeny {
				t.Fatalf("windows=%d noSession=%t blocked=%+v", len(windows), blocked.noSession, blocked)
			}
		})
	}
}

func TestNoSessionInventoryMarkerRequiresUsableWeeklyOnlyReading(t *testing.T) {
	now := time.Now().UnixMilli()
	a := &slot{account: account{Provider: "claude", Bucket: "one"}}
	weekly := window{Bucket: "one-seven_day", PeriodMs: weekMs, Remaining: 9000, ResetAt: now + weekMs}
	row := a.project(model{Model: sonnetModel}, reading{Connected: true, Healthy: true, NoSession: true, ObservedAt: now, Windows: []window{weekly}}, time.UnixMilli(now))
	if !row.NoSession || !row.Healthy || len(row.Windows) != 1 {
		t.Fatalf("valid weekly-only row lost marker: %+v", row)
	}
	encoded, err := json.Marshal(row)
	if err != nil || !json.Valid(encoded) || !containsJSONField(encoded, "noSession") {
		t.Fatalf("valid marker missing from JSON: %s, %v", encoded, err)
	}

	row = a.project(model{Model: sonnetModel}, reading{Connected: true, Healthy: true, NoSession: true, ObservedAt: now, Windows: []window{{Bucket: "one-five_hour", PeriodMs: 18000000, Remaining: 1000}, weekly}}, time.UnixMilli(now))
	if row.NoSession {
		t.Fatal("contradictory session window retained the no-session marker")
	}

	group, member := sessionTestMember()
	a.quota = member
	member.publish(member.begin(), sessionTestReading(now, 0, 0))
	row = a.project(model{Model: sonnetModel}, reading{Connected: true, Healthy: true, NoSession: true, ObservedAt: now + 1, Windows: []window{weekly}}, time.UnixMilli(now+1))
	if row.NoSession || row.Healthy || len(row.Windows) != 0 {
		t.Fatalf("retained exhaustion was advertised as healthy noSession: %+v", row)
	}
	if group.view.Load() == nil {
		t.Fatal("missing quota state")
	}
	encoded, err = json.Marshal(row)
	if err != nil || containsJSONField(encoded, "noSession") {
		t.Fatalf("withheld marker leaked into JSON: %s, %v", encoded, err)
	}
}

func containsJSONField(data []byte, name string) bool {
	var fields map[string]json.RawMessage
	if json.Unmarshal(data, &fields) != nil {
		return false
	}
	_, ok := fields[name]
	return ok
}

func TestSharedNoSessionRowsShareObservationTimeAndHideInconsistency(t *testing.T) {
	now := time.Now().UnixMilli()
	makeSlot := func(id string) *slot {
		return &slot{account: account{Provider: "claude", Account: id, Bucket: "shared", Shared: true, Models: []model{{Model: "test"}}}}
	}
	a, b := makeSlot("one"), makeSlot("two")
	p := &pool{slots: map[string]*slot{"one": a, "two": b}, order: []string{"one", "two"}}
	weekly := func(at int64) window {
		return window{Cadence: "fixed", Bucket: "shared-seven_day", Unit: "basis_points", Kind: "quota", Limit: 10000, Remaining: 9000, PeriodMs: weekMs, ResetAt: now + weekMs, ObservedAt: at, Shared: true}
	}
	rows := p.routes(map[string]reading{
		"one": {Connected: true, Healthy: true, NoSession: true, ObservedAt: now, Windows: []window{weekly(now)}},
		"two": {Connected: true, Healthy: true, NoSession: true, ObservedAt: now + 2, Windows: []window{weekly(now + 2)}},
	}, time.UnixMilli(now+2))
	for _, row := range rows {
		if !row.Healthy || !row.NoSession || row.ObservedAt != now || len(row.Windows) != 1 || row.Windows[0].ObservedAt != row.ObservedAt {
			t.Fatalf("no-session shared time was not reconciled: %+v", row)
		}
	}

	withSession := sessionTestReading(now+2, 9000, now+int64(time.Hour/time.Millisecond))
	withSession.Windows[1] = weekly(now + 2)
	rows = p.routes(map[string]reading{
		"one": {Connected: true, Healthy: true, NoSession: true, ObservedAt: now, Windows: []window{weekly(now)}},
		"two": withSession,
	}, time.UnixMilli(now+2))
	for _, row := range rows {
		if row.Healthy || row.NoSession || len(row.Windows) != 0 {
			t.Fatalf("inconsistent shared inventory advertised a marker: %+v", row)
		}
	}
}

func TestUndatedSessionZeroSurvivesNoSessionAndScheduledRead(t *testing.T) {
	now := time.Now().UnixMilli()
	group, member := sessionTestMember()
	member.publish(member.begin(), sessionTestReading(now, 0, 0))
	member.publish(member.begin(), noSessionTestReading(now+1))
	if !memberSessionExhausted(member, now+1000) {
		t.Fatal("a later null cleared an undated session zero")
	}

	scheduled := sessionTestReading(now+2, 9000, now+int64(time.Hour/time.Millisecond))
	scheduled.Windows[1].Remaining = 0
	member.veto(member.begin(), scheduled)
	if !memberSessionExhausted(member, now+1000) {
		t.Fatal("a scheduled positive session cleared an undated zero")
	}
	member.publish(member.begin(), noSessionTestReading(now+3))
	view := *group.view.Load()
	for _, r := range []reading{noSessionTestReading(now + 3), sessionTestReading(now-1, 9000, now+int64(time.Hour/time.Millisecond))} {
		if view.allows(r, now+4, sonnetModel) {
			t.Fatal("admission ignored retained session exhaustion")
		}
	}
}

func TestOverlappingPositiveCannotClearNewerSessionZero(t *testing.T) {
	now := time.Now().UnixMilli()
	_, member := sessionTestMember()
	zeroOrder := member.begin()
	positiveOrder := member.begin()
	member.publish(zeroOrder, sessionTestReading(now, 0, 0))
	member.publish(positiveOrder, sessionTestReading(now+1, 9000, now+int64(time.Hour/time.Millisecond)))
	if !memberSessionExhausted(member, now+2) {
		t.Fatal("an overlapping positive read cleared a newer session zero")
	}
}

func TestOverlappingZeroSurvivesLaterNoSession(t *testing.T) {
	now := time.Now().UnixMilli()
	_, member := sessionTestMember()
	zeroOrder := member.begin()
	positiveOrder := member.begin()
	member.publish(positiveOrder, sessionTestReading(now+1, 9000, now+int64(time.Hour/time.Millisecond)))
	member.publish(zeroOrder, sessionTestReading(now, 0, 0))
	member.publish(member.begin(), noSessionTestReading(now+2))
	if !memberSessionExhausted(member, now+3) {
		t.Fatal("an overlapping zero was lost across a later null")
	}
}

func TestDatedSessionZeroLastsUntilResetWithoutASession(t *testing.T) {
	now := time.Now().UnixMilli()
	reset := now + int64(2*time.Minute/time.Millisecond)
	group, member := sessionTestMember()
	member.publish(member.begin(), sessionTestReading(now, 0, reset))
	for at := now + 1; at < reset; at += 30000 {
		member.publish(member.begin(), noSessionTestReading(at))
	}
	view := *group.view.Load()
	last := noSessionTestReading(reset - 1)
	if view.allows(last, reset-1, sonnetModel) || !view.allows(last, reset, sonnetModel) {
		t.Fatal("dated session exhaustion did not end exactly at its reset")
	}
}

// A provider can restore a session before its published reset. Only an
// answer that reports the session can show that.
func TestLaterActiveSessionClearsAnEarlierZero(t *testing.T) {
	now := time.Now().UnixMilli()
	later := now + int64(time.Hour/time.Millisecond)
	for _, reset := range []int64{0, later} {
		_, member := sessionTestMember()
		member.publish(member.begin(), sessionTestReading(now, 0, reset))
		member.veto(member.begin(), sessionTestReading(now+1, 0, later))
		if !memberSessionExhausted(member, later-1) {
			t.Fatal("missing session zero")
		}
		member.publish(member.begin(), sessionTestReading(now+2, 9000, later))
		if memberSessionExhausted(member, now+3) {
			t.Fatal("a later active session reading did not clear the zero")
		}
	}
}

// A dated zero observed after an undated one supplies its missing end.
func TestLaterActiveZeroReplacesAnUndatedOne(t *testing.T) {
	now := time.Now().UnixMilli()
	reset := now + int64(time.Hour/time.Millisecond)
	_, member := sessionTestMember()
	member.publish(member.begin(), sessionTestReading(now, 0, 0))
	member.publish(member.begin(), sessionTestReading(now+1, 0, reset))
	member.publish(member.begin(), noSessionTestReading(now+2))
	if !memberSessionExhausted(member, reset-1) || memberSessionExhausted(member, reset) {
		t.Fatal("the later zero did not supply the end of the earlier one")
	}
}

// A sign-in is often the same subscription again. An undated session ends
// at most five hours after it was seen, so a different one is not stranded.
func TestSessionZeroSurvivesSignInButNotItsPeriod(t *testing.T) {
	now := time.Now().UnixMilli()
	for _, late := range []bool{false, true} {
		_, member := sessionTestMember()
		order := member.begin()
		if !late {
			member.publish(order, sessionTestReading(now, 0, 0))
		}
		member.fence(member.begin(), true)
		if late {
			// The answer to a read of the replaced sign-in.
			member.publish(order, sessionTestReading(now, 0, 0))
		}
		member.publish(member.begin(), noSessionTestReading(now+1))
		if !memberSessionExhausted(member, now+18000000-1) || memberSessionExhausted(member, now+18000000) {
			t.Fatal("wrong end of an undated session zero")
		}
	}
}

// One member's old zero must not outlast the shared balance another member
// has read since. A reading without a session cannot vouch for it.
func TestSharedSessionZeroNeedsSessionEvidence(t *testing.T) {
	now := time.Now().UnixMilli()
	reset := now + int64(time.Hour/time.Millisecond)
	group := new(quotaGroup)
	initial := make(quotaView, 2)
	group.view.Store(&initial)
	one, two := &quotaMember{group: group, index: 0}, &quotaMember{group: group, index: 1}
	one.publish(one.begin(), sessionTestReading(now, 0, reset))
	later := now + quotaAgeMs + 2
	session, week := sessionTestReading(later, 9000, reset), noSessionTestReading(later)
	two.publish(two.begin(), session)
	if !(*group.view.Load()).allows(session, later, sonnetModel) {
		t.Fatal("an expired peer zero refused a newer session balance")
	}
	two.publish(two.begin(), week)
	if (*group.view.Load()).allows(week, later, sonnetModel) {
		t.Fatal("a reading without a session cleared a peer's session zero")
	}
	a := &slot{account: account{Provider: "claude", Account: "two", Bucket: "one", Shared: true}, quota: two}
	if row := a.project(model{}, week, time.UnixMilli(later)); row.Healthy || row.NoSession || len(row.Windows) != 0 {
		t.Fatalf("inventory offered a refused shared session: %+v", row)
	}
}

func TestFallbackRejectsRetainedSessionExhaustion(t *testing.T) {
	now := time.Now().UnixMilli()
	a := &slot{account: account{Provider: "claude", Account: "one", Bucket: "one"}}
	_, member := sessionTestMember()
	a.quota = member
	r := reading{Connected: true, Healthy: true, NoSession: true, ObservedAt: now, Windows: []window{
		{Cadence: "fixed", Bucket: "one-seven_day", Unit: "basis_points", Kind: "quota", Limit: 10000, Remaining: 9000, PeriodMs: weekMs, ResetAt: now + weekMs, ObservedAt: now},
		{Cadence: "fixed", Bucket: "one-seven_day_opus", Unit: "basis_points", Kind: "quota", Limit: 10000, Remaining: 0, PeriodMs: weekMs, ResetAt: now + weekMs, ObservedAt: now},
	}}
	proof := a.claudeFingerprint(r, sonnetModel)
	if !a.fallbackMatches(r, now, sonnetModel, proof) {
		t.Fatal("valid weekly-only fallback was rejected without retained exhaustion")
	}
	unconfirmed := r
	unconfirmed.NoSession = false
	if a.fallbackMatches(unconfirmed, now, sonnetModel, a.claudeFingerprint(unconfirmed, sonnetModel)) {
		t.Fatal("fallback took a missing session for a plan without one")
	}
	member.publish(member.begin(), sessionTestReading(now, 0, 0))
	if a.fallbackMatches(r, now, sonnetModel, proof) {
		t.Fatal("fallback ignored retained session exhaustion")
	}
}

func memberSessionExhausted(member *quotaMember, now int64) bool {
	return (*member.group.view.Load())[member.index].session.until > now
}
