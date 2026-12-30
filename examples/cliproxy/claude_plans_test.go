package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

const opusModel = "claude-opus-5-6"

// A reading that starts now, for tests in which the order does not matter.
func (a *slot) windows(data []byte, now int64) ([]window, usageBlocks) {
	return a.windowsSince(data, now, a.quota.begin())
}

// Made-up answers in the shapes that public reports describe. Each names what
// the proxy may believe: a limit that is absent, one nobody used, or neither.
func TestClaudePlans(t *testing.T) {
	now := time.Now()
	at := func(d time.Duration) string { return now.Add(d).UTC().Format(time.RFC3339) }
	hour, day := at(time.Hour), at(24*time.Hour)
	counter := func(used int, reset string) string {
		return fmt.Sprintf(`{"utilization":%d,"resets_at":%q}`, used, reset)
	}
	row := func(kind string, used int, reset, scope string) string {
		return fmt.Sprintf(`{"kind":%q,"percent":%d,"resets_at":%q,"scope":%s}`, kind, used, reset, scope)
	}
	model := func(name string) string { return fmt.Sprintf(`{"model":{"display_name":%q}}`, name) }
	session, week := row("session", 40, hour, "null"), row("weekly_all", 10, day, "null")
	fable := row("weekly_scoped", 20, day, model("Fable"))
	five, seven := `"five_hour":`+counter(40, hour), `"seven_day":`+counter(10, day)
	const noFive, noSeven = `"five_hour":null`, `"seven_day":null`
	const usual, seat = "five_hour=6000 seven_day=9000", "five_hour=6000 seven_day_fable=8000"
	limits := func(rows ...string) string { return `"limits":[` + strings.Join(rows, ",") + `]` }
	for _, tc := range []struct {
		name              string
		fields            []string
		want              string
		noSession, noWeek bool
		code              string
	}{
		{"both", []string{five, seven, limits(session, week)}, usual, false, false, ""},
		{"idle since the reset", []string{`"five_hour":{"utilization":0,"resets_at":null}`, `"seven_day":{"utilization":0,"resets_at":null}`}, "five_hour=10000 seven_day=10000", false, false, ""},
		{"no session", []string{noFive, seven, limits(week, fable)}, "seven_day=9000 seven_day_fable=8000", true, false, ""},

		{"no week", []string{five, noSeven, limits(session, fable)}, seat, false, true, ""},
		{"no week, full model", []string{five, noSeven, limits(session, row("weekly_scoped", 100, day, model("Fable")))}, "five_hour=6000 seven_day_fable=0", false, true, ""},
		{"no week, session only in the list", []string{noFive, noSeven, limits(session, fable)}, seat, false, true, ""},

		{"only in the list", []string{noFive, noSeven, limits(session, week)}, usual, false, false, ""},
		{"only in the list, with a model", []string{noFive, noSeven, limits(session, week, fable)}, usual + " seven_day_fable=8000", false, false, ""},
		{"session only in the list", []string{noFive, seven, limits(session, week)}, usual, false, false, ""},
		{"week only in the list", []string{five, noSeven, limits(session, week)}, usual, false, false, ""},

		{"nothing", []string{noFive, noSeven}, "", false, false, "no_limits"},
		{"nothing listed", []string{noFive, noSeven, limits()}, "", false, false, "no_limits"},
		{"nothing but null", []string{noFive, noSeven, `"limits":null`}, "", false, false, "no_limits"},
		{"only a model", []string{noFive, noSeven, limits(fable)}, "", false, false, "week_unclear"},

		{"null week without a list", []string{five, noSeven}, "", false, false, "week_unclear"},
		{"null week, empty list", []string{five, noSeven, limits()}, "", false, false, "week_unclear"},
		{"null week, only the session", []string{five, noSeven, limits(session)}, "", false, false, "week_unclear"},
		{"null week, unnamed model", []string{five, noSeven, limits(session, fable, row("weekly_scoped", 5, day, "null"))}, "", false, false, "week_unclear"},
		{"null week, new kind", []string{five, noSeven, limits(session, fable, row("weekly_team", 5, day, "null"))}, "", false, false, "week_unclear"},
		{"null week, broken row for it", []string{five, noSeven, limits(session, fable, `{"kind":"weekly_all","percent":null}`)}, "", false, false, "week_unclear"},
		{"null week, broken row for a model", []string{five, noSeven, limits(session, `{"kind":"weekly_scoped","percent":null,"scope":`+model("Fable")+`}`)}, "", false, false, "week_unclear"},
		{"null week, balance under another name", []string{five, noSeven, `"seven_day_overage_included":` + counter(5, day), limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, unknown field with a balance", []string{five, noSeven, `"tangelo":` + counter(97, day), limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, unknown field without one", []string{five, noSeven, `"tangelo":{}`, `"label":""`, limits(session, fable)}, seat, false, true, "unknown_field"},
		{"null week, row for all models by name", []string{five, noSeven, limits(session, fable, row("weekly_scoped", 5, day, model("All models")))}, "", false, false, "week_unclear"},
		{"null week, model nobody knows", []string{five, noSeven, limits(session, row("weekly_scoped", 5, day, model("Opus 5.6")))}, "", false, false, "week_unclear"},
		{"null week, model on one surface", []string{five, noSeven, limits(session, row("weekly_scoped", 5, day, `{"model":{"display_name":"Fable"},"surface":"web"}`))}, "", false, false, "week_unclear"},
		{"null week, model without a date", []string{five, noSeven, limits(session, `{"kind":"weekly_scoped","percent":0,"resets_at":null,"scope":`+model("Fable")+`}`)}, "", false, false, "week_unclear"},
		{"null week, shares of a week", []string{five, noSeven, `"weekly_scoped_shares":[{"allowance_percent_of_weekly":50}]`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, spending on", []string{five, noSeven, `"spend":{"enabled":true,"percent":3}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, spending off", []string{five, noSeven, `"spend":{"enabled":false,"percent":0}`, limits(session, fable)}, seat, false, true, ""},
		{"null week, something switched on", []string{five, noSeven, `"overage":{"enabled":true}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, something switched off", []string{five, noSeven, `"overage":{"enabled":false}`, limits(session, fable)}, seat, false, true, "unknown_field"},
		{"null week, meter with a balance", []string{five, noSeven, `"meter":{"utilization":97}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, named meter", []string{five, noSeven, `"meter":"standard"`, limits(session, fable)}, seat, false, true, ""},
		{"null week, date under a new name", []string{five, noSeven, `"seven_day_resets_at":"` + day + `"`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, number as text", []string{five, noSeven, `"weekly":{"utilization":"97"}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, cloud credit", []string{five, noSeven, `"iguana_necktie":{"dollar_limit":100,"dollar_usage":3}`, limits(session, fable)}, seat, false, true, ""},
		{"null week, a word nobody knows", []string{five, noSeven, `"billing":"usage_based"`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, limit inside the cloud credit", []string{five, noSeven, `"iguana_necktie":{"dollar_limit":100,"weekly":{"utilization":97}}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, second switch for spending", []string{five, noSeven, `"spend":{"enabled":false,"overage_enabled":true}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, second switch for extra use", []string{five, noSeven, `"extra_usage":{"is_enabled":false,"overage_enabled":true}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, extra use null", []string{five, noSeven, `"extra_usage":null`, limits(session, fable)}, seat, false, true, ""},
		{"null week, extra use not mentioned", []string{five, noSeven, limits(session, fable)}, seat, false, true, ""},
		{"null week, extra use off", []string{five, noSeven, `"extra_usage":{"is_enabled":false,"utilization":0}`, limits(session, fable)}, seat, false, true, ""},
		{"null week, meter by use", []string{five, noSeven, `"meter":"usage_based"`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, dashboard with a balance", []string{five, noSeven, `"member_dashboard_available":{"utilization":97}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, dashboard", []string{five, noSeven, `"member_dashboard_available":true`, limits(session, fable)}, seat, false, true, ""},
		{"null week, second limit inside a row", []string{five, noSeven, limits(session, strings.Replace(fable, "{", `{"is_active":true,"parent":{"kind":"weekly_all","percent":97},`, 1))}, "", false, false, "week_unclear"},
		{"null week, plain fields in a row", []string{five, noSeven, limits(session, strings.Replace(fable, "{", `{"is_active":true,"severity":"normal","group":"weekly",`, 1))}, seat, false, true, ""},
		{"week only in the list, for another scope", []string{noFive, noSeven, limits(row("weekly_all", 10, day, `{"workspace":"x"}`))}, "", false, false, "invalid_usage"},
		{"week only in the list, scope named twice", []string{noFive, noSeven, limits(row("weekly_all", 10, day, `{"model":{"display_name":"Fable"},"model":null}`))}, "", false, false, "invalid_usage"},
		{"null week, cloud credit that bills", []string{five, noSeven, `"iguana_necktie":{"dollar_limit":100,"dollar_usage":3,"metered_usage_enabled":true}`, limits(session, fable)}, "", false, false, "week_unclear"},
		{"null week, session for one model", []string{noFive, noSeven, limits(row("session", 40, hour, model("Fable")), fable)}, "", false, false, "week_unclear"},
		{"session row for one model", []string{noFive, seven, limits(row("session", 40, hour, model("Fable")), week)}, "", false, false, "invalid_usage"},
		{"week row for one model", []string{five, noSeven, limits(session, row("weekly_all", 10, day, model("Fable")))}, "", false, false, "invalid_usage"},
		{"week only in a list with a fault", []string{noFive, noSeven, limits(`{"kind":"weekly_all","percent":100,"resets_at":"soon"}`, week)}, "", false, false, "invalid_usage"},
		{"null week, no shares", []string{five, noSeven, `"weekly_scoped_shares":[]`, limits(session, fable)}, seat, false, true, ""},
		{"null week, model named twice", []string{five, noSeven, limits(session, `{"kind":"weekly_scoped","percent":5,"resets_at":"`+day+`","scope":{"model":null,"model":{"display_name":"Fable"}}}`)}, "", false, false, "invalid_usage"},
		{"no session, week only in the list", []string{noFive, noSeven, limits(week)}, "seven_day=9000", true, false, ""},
		{"week named twice", []string{five, seven, noSeven, limits(session, fable)}, "", false, false, "invalid_usage"},
		{"week missing", []string{five, limits(session, fable)}, "", false, false, "invalid_usage"},
		{"week damaged", []string{five, `"seven_day":{}`, limits(session, fable)}, "", false, false, "invalid_usage"},
		{"session missing", []string{noSeven, limits(fable)}, "", false, false, "invalid_usage"},
		{"broken session row beside null", []string{noFive, seven, limits(`{"kind":"session","percent":null}`, week)}, "", false, false, "invalid_usage"},

		{"no week, but paid", []string{five, noSeven, limits(session, fable), `"extra_usage":{"is_enabled":true}`}, "", false, false, "extra_usage_enabled"},
		{"billed by use", []string{noFive, noSeven, limits(), `"extra_usage":{"is_enabled":true}`}, "", false, false, "extra_usage_enabled"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := &slot{account: account{Provider: "claude", Bucket: "one"}}
			windows, blocked := a.windows([]byte("{"+strings.Join(tc.fields, ",")+"}"), now.UnixMilli())
			var got []string
			for _, w := range windows {
				got = append(got, fmt.Sprintf("%s=%d", strings.TrimPrefix(w.Bucket, "one-"), w.Remaining))
			}
			if strings.Join(got, " ") != tc.want || blocked.noSession != tc.noSession || blocked.noWeek != tc.noWeek {
				t.Errorf("windows=%v noSession=%t noWeek=%t", got, blocked.noSession, blocked.noWeek)
			}
			header := usageHeader([]route{{Provider: "claude", Billing: "quota", reading: reading{blocked: blocked}}})
			codes := strings.Split(strings.Split(header, ";")[1], ",")[1:]
			if tc.code == "" && len(codes) != 0 || tc.code != "" && !strings.Contains(","+strings.Join(codes, ",")+",", ","+tc.code+",") {
				t.Errorf("codes %v", codes)
			}
		})
	}
}

// A full week of one family stops that family alone. A model without a row of
// its own has only the session as its limit.
func TestClaudeSeatWithoutAWeekLimitsEachFamily(t *testing.T) {
	now := time.Now()
	reset := now.Add(time.Hour).UTC().Format(time.RFC3339)
	for name, full := range map[string]string{"Opus": opusModel, "Sonnet": sonnetModel, "Fable": fableModel} {
		body := fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":null,"limits":[{"kind":"session","percent":10,"resets_at":%[1]q},{"kind":"weekly_scoped","percent":100,"resets_at":%[1]q,"scope":{"model":{"display_name":%[2]q}}}]}`, reset, name)
		a := &slot{account: account{Provider: "claude", Account: "one", Bucket: "one"}}
		windows, blocked := a.windows([]byte(body), now.UnixMilli())
		r := reading{blocked: blocked, Connected: true, Healthy: true, ObservedAt: now.UnixMilli(), Windows: windows, NoWeek: blocked.noWeek}
		for _, model := range []string{opusModel, sonnetModel, fableModel} {
			if got := a.fallbackMatches(r, now.UnixMilli(), model, a.claudeFingerprint(r, model)); got != (model != full) {
				t.Errorf("%s full: %s allowed=%t", name, model, got)
			}
		}
	}
}

// Nobody has to use the account first. The reading that runs every minute
// anyway asks again after a refused answer and takes the next good one.
func TestClaudeAccountReturnsWithTheNextGoodReading(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const nothing = `{"five_hour":null,"seven_day":null,"limits":[]}`
		const idle = `{"five_hour":{"utilization":0,"resets_at":null},"seven_day":{"utilization":0,"resets_at":null}}`
		body, asked := nothing, 0
		_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet || r.URL.Path != "/api/oauth/usage" {
				t.Errorf("unexpected provider request %s %s", r.Method, r.URL.Path)
			}
			asked++
			fmt.Fprint(w, body)
		})
		for minute := range 3 {
			if r := a.probe(t.Context()); r.Healthy || !r.Connected || asked != minute+1 {
				t.Fatalf("minute %d: healthy=%t connected=%t asked=%d", minute, r.Healthy, r.Connected, asked)
			}
			time.Sleep(time.Minute)
		}
		body = idle
		if r := a.probe(t.Context()); !r.Healthy || r.NoWeek || r.NoSession || len(r.Windows) != 2 {
			t.Fatalf("did not return: %+v", r)
		}
	})
}

// Nothing else stands behind a week that vanishes from the answers of such a
// seat, so the one last seen empty holds. A new sign-in can be another seat.
func TestClaudeSeatRemembersAnEmptyWeek(t *testing.T) {
	now := time.Now()
	reset, day := now.Add(time.Hour).UTC().Format(time.RFC3339), now.Add(24*time.Hour)
	counter := func(used int, at time.Time) string {
		return fmt.Sprintf(`{"utilization":%d,"resets_at":%q}`, used, at.UTC().Format(time.RFC3339))
	}
	model := func(name string, used int) string {
		return fmt.Sprintf(`{"kind":"weekly_scoped","percent":%d,"resets_at":%q,"scope":{"model":{"display_name":%q}}}`, used, day.UTC().Format(time.RFC3339), name)
	}
	answer := func(week, extra string, rows ...string) string {
		session := fmt.Sprintf(`{"kind":"session","percent":10,"resets_at":%q}`, reset)
		return fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":%s%s,"limits":[%s]}`, reset, week, extra, strings.Join(append([]string{session}, rows...), ","))
	}
	seat := answer("null", "", model("Opus", 5))
	for _, tc := range []struct {
		name, before  string
		after         time.Duration
		signIn        bool
		fable, others bool
	}{
		{"no week was empty", answer("null", "", model("Fable", 50)), time.Minute, false, true, true},
		{"the common week was empty", answer(counter(100, day), "", model("Fable", 5)), time.Minute, false, false, false},
		{"the common week was empty in a paid answer", answer(counter(100, day), `,"extra_usage":{"is_enabled":true}`), time.Minute, false, false, false},
		{"the common week was empty in a broken answer", answer(counter(100, day), `,"seven_day_cowork":5`), time.Minute, false, false, false},
		{"that week has ended", answer(counter(100, day), ""), 25 * time.Hour, false, true, true},
		{"another sign-in", answer(counter(100, day), ""), time.Minute, true, true, true},
		{"one family was empty", answer("null", "", model("Fable", 100)), time.Minute, false, false, true},
		{"that family's week has ended", answer("null", "", model("Fable", 100)), 25 * time.Hour, false, true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, member := sessionTestMember()
			a := &slot{account: account{Provider: "claude", Account: "one", Bucket: "one"}, quota: member}
			a.windows([]byte(tc.before), now.UnixMilli())
			if tc.signIn {
				member.fence(member.begin(), true)
			}
			at := now.Add(tc.after)
			body := strings.ReplaceAll(seat, reset, at.Add(time.Hour).UTC().Format(time.RFC3339))
			body = strings.ReplaceAll(body, day.UTC().Format(time.RFC3339), at.Add(24*time.Hour).UTC().Format(time.RFC3339))
			windows, blocked := a.windows([]byte(body), at.UnixMilli())
			if blocked.denies(fableModel) == tc.fable || blocked.denies(opusModel) == tc.others || (len(windows) > 0) != tc.others {
				t.Fatalf("windows=%d blocked=%+v", len(windows), blocked)
			}
		})
	}
}

// Reads can overlap. One that began before a sign-in speaks for another seat,
// and one that began before an empty week was seen cannot take it back.
func TestEmptyWeekFollowsTheOrderOfReads(t *testing.T) {
	now := time.Now()
	at := func(d time.Duration) string { return now.Add(d).UTC().Format(time.RFC3339) }
	answer := func(week int, families ...string) []byte {
		rows := []string{fmt.Sprintf(`{"kind":"session","percent":10,"resets_at":%q}`, at(time.Hour))}
		for i := 0; i < len(families); i += 2 {
			rows = append(rows, fmt.Sprintf(`{"kind":"weekly_scoped","percent":%s,"resets_at":%q,"scope":{"model":{"display_name":%q}}}`, families[i+1], at(24*time.Hour), families[i]))
		}
		common := "null"
		if week >= 0 {
			common = fmt.Sprintf(`{"utilization":%d,"resets_at":%q}`, week, at(24*time.Hour))
		}
		return fmt.Appendf(nil, `{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":%s,"limits":[%s]}`, at(time.Hour), common, strings.Join(rows, ","))
	}
	seat := answer(-1, "Opus", "5")
	start := func() (*slot, *quotaMember) {
		_, member := sessionTestMember()
		return &slot{account: account{Provider: "claude", Account: "one", Bucket: "one"}, quota: member}, member
	}
	denied := func(a *slot, model string) bool {
		_, blocked := a.windows(seat, now.UnixMilli())
		return blocked.denies(model)
	}

	a, member := start()
	early := member.begin()
	member.fence(member.begin(), true)
	a.windowsSince(answer(100), now.UnixMilli(), early)
	if denied(a, opusModel) {
		t.Error("the seat signed out before holds the new one")
	}

	a, member = start()
	early = member.begin()
	a.windows(answer(-1, "Opus", "5", "Fable", "100"), now.UnixMilli())
	a.windowsSince(answer(-1, "Opus", "5", "Fable", "99"), now.UnixMilli(), early)
	if !denied(a, fableModel) || denied(a, opusModel) {
		t.Error("an earlier read took an empty week back")
	}
	a.windows(answer(-1, "Opus", "5", "Fable", "3"), now.UnixMilli())
	if denied(a, fableModel) {
		t.Error("a later read with room did not end it")
	}

	a, member = start()
	a.windows(answer(-1, "Opus", "5", "Sonnet", "100"), now.UnixMilli())
	if !denied(a, "claude-3-7-sonnet-20250219") || !denied(a, sonnetModel) || denied(a, opusModel) {
		t.Error("the family's older names were left out")
	}

	a, member = start()
	a.windows(answer(-1, "Opus", "5", "All models", "100"), now.UnixMilli())
	if !denied(a, opusModel) || !denied(a, fableModel) {
		t.Error("a full limit nobody can place was forgotten")
	}

	a, member = start()
	early = member.begin()
	member.fence(member.begin(), false)
	a.windowsSince(answer(-1, "Opus", "5", "Fable", "100"), now.UnixMilli(), early)
	if !denied(a, fableModel) {
		t.Error("a renewal discarded an empty week read before it")
	}

	a, member = start()
	ended := strings.ReplaceAll(string(answer(100)), at(24*time.Hour), at(-time.Minute))
	a.windows([]byte(ended), now.UnixMilli())
	if denied(a, opusModel) {
		t.Error("a week that has ended still holds")
	}

	a, member = start()
	a.windows(answer(-1, "Opus", "5", "Opus 5.6", "100"), now.UnixMilli())
	if !denied(a, opusModel) {
		t.Error("the limit of a single version was forgotten")
	}

	a, member = start()
	peer := &slot{account: a.account, quota: &quotaMember{group: member.group, index: 1}}
	peer.windows(answer(100), now.UnixMilli())
	if !denied(a, opusModel) {
		t.Error("a key of the same seat did not count")
	}
	peer.quota.forget()
	if denied(a, opusModel) {
		t.Error("a key signed out still counts")
	}
}

// The order of a read is taken before the provider is asked, so an answer that
// arrives after a sign-in still counts for the seat before it.
func TestLateAnswerSpeaksForTheSeatBefore(t *testing.T) {
	reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	var a *slot
	signIn := func() {}
	_, a = quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
		signIn()
		fmt.Fprintf(w, `{"five_hour":{"utilization":1,"resets_at":%[1]q},"seven_day":{"utilization":100,"resets_at":%[1]q}}`, reset)
	})
	_, a.quota = sessionTestMember()
	seat := fmt.Appendf(nil, `{"five_hour":{"utilization":1,"resets_at":%[1]q},"seven_day":null,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%[1]q,"scope":{"model":{"display_name":"Opus"}}}]}`, reset)
	for _, late := range []bool{false, true} {
		if late {
			signIn = func() { a.quota.fence(a.quota.begin(), true) }
		}
		a.observe(t.Context(), "", credential{}, false, a.quota.begin())
		if _, blocked := a.windows(seat, time.Now().UnixMilli()); blocked.all == late {
			t.Fatalf("sign-in during the read=%t: blocked=%t", late, blocked.all)
		}
	}
}

// A renewal reads once more. An answer that closes the account ends the older
// reading that still showed room.
func TestClosingAnswerReplacesAnOlderReading(t *testing.T) {
	now := time.Now().UnixMilli()
	had := reading{version: "one", Connected: true, Healthy: true, ObservedAt: now, Windows: []window{{Bucket: "one-seven_day", Remaining: 9000, PeriodMs: weekMs, ResetAt: now + weekMs}}}
	if got := new(slot).settle(had, reading{version: "one", Connected: true, closedAt: now}); got.Healthy {
		t.Fatal("the older reading stayed")
	}
	if got := new(slot).settle(had, reading{version: "one", Connected: true}); !got.Healthy {
		t.Fatal("a failed read ended the older one")
	}
}

// Keys of one seat are read a moment apart. Their row carries one time, and
// the mark goes with the windows.
func TestSharedClaudeSeatWithoutAWeek(t *testing.T) {
	now := time.Now().UnixMilli()
	makeSlot := func(id string) *slot {
		return &slot{account: account{Provider: "claude", Account: id, Bucket: "shared", Shared: true, Models: []model{{Model: opusModel}}}}
	}
	a, b := makeSlot("one"), makeSlot("two")
	p := &pool{slots: map[string]*slot{"one": a, "two": b}, order: []string{"one", "two"}}
	observed := func(at int64, healthy bool) reading {
		if !healthy {
			return reading{Connected: true, Windows: []window{}}
		}
		limit := func(name string, period int64) window {
			return window{Cadence: "fixed", Bucket: "shared-" + name, Unit: "basis_points", Kind: "quota", Limit: 10000, Remaining: 9000, PeriodMs: period, ResetAt: now + sessionMs, ObservedAt: at, Shared: true}
		}
		return reading{Connected: true, Healthy: true, NoWeek: true, ObservedAt: at, Windows: []window{limit("five_hour", sessionMs), limit("seven_day_fable", weekMs)}}
	}
	for _, healthy := range []bool{true, false} {
		for _, row := range p.routes(map[string]reading{"one": observed(now, true), "two": observed(now+2, healthy)}, time.UnixMilli(now+2)) {
			if row.Healthy != healthy || row.NoWeek != healthy || (len(row.Windows) == 2) != healthy {
				t.Fatalf("%+v", row)
			}
			for _, w := range row.Windows {
				if w.ObservedAt != row.ObservedAt {
					t.Fatalf("times differ: %+v", row)
				}
			}
		}
	}
}

// Under traffic every request could ask again and get the reads paused.
func TestAnswerWithoutLimitsIsReusedBriefly(t *testing.T) {
	for name, body := range map[string]string{
		"no limits":                      `{"five_hour":null,"seven_day":null}`,
		"week unclear":                   `{"five_hour":{"utilization":1,"resets_at":null},"seven_day":null}`,
		"week unclear, unknown and full": `{"five_hour":{"utilization":1,"resets_at":null},"seven_day":null,"tangelo":{"utilization":100}}`,
	} {
		t.Run(name, func(t *testing.T) { testBriefReuse(t, body) })
	}
}

// The seat's own answer is fine, but an empty common week is still known.
func TestSeatHeldByAnEmptyWeekIsReusedBriefly(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		at := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
		hour, day := at(time.Hour), at(24*time.Hour)
		asked, week := 0, fmt.Sprintf(`{"utilization":100,"resets_at":%q}`, day)
		_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
			asked++
			fmt.Fprintf(w, `{"five_hour":{"utilization":1,"resets_at":%q},"seven_day":%s,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%q,"scope":{"model":{"display_name":"Opus"}}}]}`, hour, week, day)
		})
		_, a.quota = sessionTestMember()
		a.probe(t.Context())
		week = "null"
		time.Sleep(time.Minute)
		for range 5 {
			if r := a.probe(t.Context()); r.Healthy {
				t.Fatalf("the empty week was forgotten: %+v", r)
			}
		}
		if asked != 2 {
			t.Fatalf("asked %d times", asked)
		}
	})
}

func testBriefReuse(t *testing.T, body string) {
	synctest.Test(t, func(t *testing.T) {
		asked := 0
		_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
			asked++
			fmt.Fprint(w, body)
		})
		for range 5 {
			if r := a.probe(t.Context()); r.Healthy || r.paid() != 0 || r.paidAt != 0 {
				t.Fatalf("%+v", r)
			}
		}
		if asked != 1 {
			t.Fatalf("asked %d times", asked)
		}
		time.Sleep(46 * time.Second)
		if a.probe(t.Context()); asked != 2 {
			t.Fatalf("asked %d times", asked)
		}
	})
}
