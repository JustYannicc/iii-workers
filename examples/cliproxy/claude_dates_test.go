package main

import (
	"fmt"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

// Claude works the end of a limit out anew for every answer. These are the
// ways one and the same end was seen to be written.
var movedDates = []struct {
	name   string
	by     time.Duration
	layout string
}{
	{"whole minute", 0, "2006-01-02T15:04:05Z07:00"},
	{"whole minute with an offset", 0, "2006-01-02T15:04:05-07:00"},
	{"microseconds late", 57 * time.Microsecond, "2006-01-02T15:04:05.000000-07:00"},
	{"microseconds early", -57 * time.Microsecond, "2006-01-02T15:04:05.000000-07:00"},
	{"0.7 s late", 700 * time.Millisecond, "2006-01-02T15:04:05.000000-07:00"},
	{"0.7 s early", -700 * time.Millisecond, "2006-01-02T15:04:05.000Z07:00"},
	{"a second late", time.Second, "2006-01-02T15:04:05Z07:00"},
	{"a second early", -time.Second, "2006-01-02T15:04:05-07:00"},
}

func movedDate(end time.Time, i int) string {
	how := movedDates[i%len(movedDates)]
	return end.UTC().Add(how.by).Format(how.layout)
}

func TestClaudeDatesThatMoveNameOneEnd(t *testing.T) {
	const body = `{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},` +
		`"seven_day_opus":{"utilization":30,"resets_at":%q},"seven_day_sonnet":{"utilization":40,"resets_at":%q},"limits":[` +
		`{"kind":"session","percent":10,"resets_at":%q},{"kind":"weekly_all","percent":20,"resets_at":%q},` +
		`{"kind":"weekly_scoped","percent":50,"resets_at":%q,"scope":{"model":{"display_name":"Fable"}}}]}`
	for i, how := range movedDates {
		t.Run(how.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				_, a := quotaSlot(t, "claude", http.NotFound)
				now := time.Now()
				read := func(session, week time.Time) map[string]int64 {
					t.Helper()
					// The list beside the fields can write each end in yet another way.
					data := fmt.Sprintf(body, movedDate(session, i), movedDate(week, i), movedDate(week, i+1), movedDate(week, i+2), movedDate(session, i+3), movedDate(week, i+4), movedDate(week, i))
					windows, blocked := a.windows([]byte(data), now.UnixMilli())
					if len(windows) != 5 || blocked.flags&(invalidUsage|conflictingWindows) != 0 {
						t.Fatalf("windows=%d flags=%d", len(windows), blocked.flags)
					}
					ends := map[string]int64{}
					for _, w := range windows {
						ends[w.Bucket] = w.ResetAt
					}
					return ends
				}
				check := func(session, week time.Time) {
					t.Helper()
					for bucket, end := range read(session, week) {
						want := week
						if bucket == "one-five_hour" {
							want = session
						}
						if end != want.UnixMilli() {
							t.Errorf("%s ends at %d, want %d", bucket, end, want.UnixMilli())
						}
					}
				}
				check(now.Add(3*time.Hour), now.Add(50*time.Hour))
				// Another end is another end, even one minute later.
				check(now.Add(3*time.Hour+time.Minute), now.Add(49*time.Hour))
			})
		})
	}
}

// Only what lies close to a whole minute is one. A provider that dates a limit
// 40 seconds late, or ends it at another second, is read as before.
func TestAClaudeDateAwayFromAWholeMinuteStays(t *testing.T) {
	_, a := quotaSlot(t, "claude", http.NotFound)
	end := time.UnixMilli(1800000000000)
	for by, want := range map[time.Duration]time.Duration{
		5 * time.Second: 0, -5 * time.Second: 0,
		6 * time.Second: 6 * time.Second, -6 * time.Second: -6 * time.Second,
		30 * time.Second: 30 * time.Second, 40 * time.Second: 40 * time.Second,
		59 * time.Second: time.Minute, 61 * time.Second: time.Minute, 90 * time.Second: 90 * time.Second,
	} {
		date := stamp(end.Add(by))
		body := fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q}}`, date)
		windows, _ := a.windows([]byte(body), end.Add(-3*time.Hour).UnixMilli())
		if len(windows) != 2 || windows[0].ResetAt != end.Add(want).UnixMilli() || windows[1].ResetAt != windows[0].ResetAt {
			t.Errorf("%s from a whole minute gave %+v", by, windows)
		}
	}
}

func TestSharedClaudeKeysAgreeOnADateThatMoves(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		session, week := time.Now().Add(3*time.Hour), time.Now().Add(50*time.Hour)
		calls, used := 0, 10
		f, a, b := sharedPair(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprintf(w, `{"five_hour":{"utilization":%d,"resets_at":%q},"seven_day":{"utilization":10,"resets_at":%q}}`, used, movedDate(session, calls), movedDate(week, calls+3))
			calls++
		})
		for range len(movedDates) {
			b.probe(ctx)
			time.Sleep(time.Second)
			for _, r := range f.inventory(ctx) {
				if !r.Healthy || len(r.Windows) != 2 || r.Windows[0].ResetAt != session.UnixMilli() || r.Windows[1].ResetAt != week.UnixMilli() {
					t.Fatalf("after %d answers: %+v", calls, r.reading)
				}
			}
			checkAdmission(t, a, true)
			checkAdmission(t, b, true)
			time.Sleep(time.Minute)
		}
		// What one key sees empty still closes both, while the other one keeps
		// its own reading with room.
		b.probe(ctx)
		f.inventory(ctx)
		checkAdmission(t, a, true)
		time.Sleep(time.Second)
		used = 100
		b.observeActive(ctx, "", credential{}, false, b.beginObservation())
		if !a.reading.usable() {
			t.Fatal("the other key read again, so this proves nothing")
		}
		checkAdmission(t, a, false)
	})
}

// The end that Claude names can lie just before or just after the true one.
func TestNoClaudeRequestAroundTheEndOfAnEmptyLimit(t *testing.T) {
	for _, tc := range []struct {
		name string
		// The date as it is given, and the time of the answer, from the true end.
		by, asked time.Duration
	}{
		{"named early, asked between", -700 * time.Millisecond, -500 * time.Millisecond},
		{"named late, asked before", 800 * time.Millisecond, -300 * time.Millisecond},
		{"named late, asked between", 800 * time.Millisecond, 300 * time.Millisecond},
		{"named late, asked after", 800 * time.Millisecond, time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				end, week := time.Now().Add(10*time.Minute), time.Now().Add(50*time.Hour)
				const answer = `{"five_hour":{"utilization":%d,"resets_at":%s},"seven_day":{"utilization":10,"resets_at":%q}}`
				old := fmt.Sprintf(answer, 100, fmt.Sprintf("%q", end.Add(tc.by).UTC().Format(time.RFC3339Nano)), stamp(week))
				body := old
				_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
				time.Sleep(time.Until(end.Add(tc.asked)))
				a.probe(ctx)
				checkAdmission(t, a, false)
				// No clock refills it. Only an answer that shows room does.
				time.Sleep(3 * time.Second)
				checkAdmission(t, a, false)
				a.probe(ctx)
				checkAdmission(t, a, false)
				time.Sleep(time.Minute)
				body = fmt.Sprintf(answer, 0, "null", stamp(week))
				a.probe(ctx)
				checkAdmission(t, a, true)
			})
		})
	}
}

// Its date can lie after the true end, and so after the answer. The balance in
// it still belongs to the period before.
func TestNoClaudeAnswerCountsForThePeriodAfterItsOwn(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		end, week := time.Now().Add(10*time.Minute), time.Now().Add(50*time.Hour)
		const answer = `{"five_hour":{"utilization":%d,"resets_at":%s},"seven_day":{"utilization":10,"resets_at":%q}}`
		body := fmt.Sprintf(answer, 40, fmt.Sprintf("%q", end.Add(800*time.Millisecond).UTC().Format(time.RFC3339Nano)), stamp(week))
		_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
		time.Sleep(time.Until(end.Add(-300 * time.Millisecond)))
		a.probe(ctx)
		checkAdmission(t, a, true)
		time.Sleep(600 * time.Millisecond)
		checkAdmission(t, a, false)
		// An answer about the period before says nothing. The end has passed, so
		// the limit is whole and has no date until its next use.
		if r := a.probe(ctx); !r.Healthy || left(r, "five_hour") != 10000 || r.Windows[0].ResetAt != 0 {
			t.Errorf("an answer about the period before was taken: %+v", r)
		}
		checkAdmission(t, a, true)
		time.Sleep(time.Minute)
		body = fmt.Sprintf(answer, 0, "null", stamp(week))
		a.probe(ctx)
		checkAdmission(t, a, true)
	})
}

// Nothing but its date ends a limit that was empty and is no longer listed. It
// is held until the later of the date as given and the whole minute.
func TestAnUnlistedClaudeLimitIsHeldToItsLaterEnd(t *testing.T) {
	for _, limit := range []struct{ name, empty, gone string }{
		{"session", `{"five_hour":{"utilization":100,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[2]q}}`, `{"five_hour":null,"seven_day":{"utilization":10,"resets_at":%[2]q}}`},
		{"week of a seat", `{"five_hour":{"utilization":1,"resets_at":%[2]q},"seven_day":{"utilization":100,"resets_at":%[1]q},"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%[2]q,"scope":{"model":{"display_name":"Opus"}}}]}`, `{"five_hour":{"utilization":1,"resets_at":%[2]q},"seven_day":null,"limits":[{"kind":"weekly_scoped","percent":5,"resets_at":%[2]q,"scope":{"model":{"display_name":"Opus"}}}]}`},
	} {
		for _, by := range []time.Duration{-700 * time.Millisecond, 0, 800 * time.Millisecond} {
			t.Run(fmt.Sprintf("%s %s", limit.name, by), func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					ctx := t.Context()
					end, other := time.Now().Add(10*time.Minute), time.Now().Add(4*time.Hour)
					fill := func(form string) string {
						return fmt.Sprintf(form, end.Add(by).UTC().Format(time.RFC3339Nano), stamp(other))
					}
					body := fill(limit.empty)
					_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
					a.probe(ctx)
					checkAdmission(t, a, false)
					body = fill(limit.gone)
					last := end.Add(max(by, 0))
					time.Sleep(time.Until(last.Add(-time.Millisecond)))
					a.probe(ctx)
					checkAdmission(t, a, false)
					time.Sleep(time.Minute)
					a.probe(ctx)
					checkAdmission(t, a, true)
				})
			})
		}
	}
}
