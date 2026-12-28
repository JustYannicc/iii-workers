package main

import (
	"fmt"
	"strconv"
	"testing"
	"time"
)

// Nobody dated the week, so the wait of the refusal is its end. That gives way
// to a date of the week itself, and never opens or closes it for anything else.
func TestTheWaitOfARefusalIsOnlyAnEstimate(t *testing.T) {
	const real, short = 33 * time.Hour, 10 * time.Hour
	page := func(c *strictClaude, date string) {
		c.set(func() {
			c.oddAlways = fmt.Sprintf(`{"five_hour":{"utilization":40,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"seven_day_fable":{"utilization":0,"resets_at":%s},"extra_usage":{"is_enabled":false}}`, stamp(c.sessionEnd), stamp(c.weekEnd), date)
		})
	}
	// Returns how long the caller is told to wait.
	refuse := func(t *testing.T, a *slot, wait time.Duration) time.Duration {
		t.Helper()
		h := unified("5h-utilization", "0.4", "7d-utilization", "0.3", "7d_oi-status", "rejected", "overage-status", "rejected")
		h.Set("Retry-After", fmt.Sprint(int(wait.Seconds())))
		e, now := a.quota.evidence(), time.Now()
		e.hear(e.generation, fableModel, 429, h, momentOf(now).run, now)
		until, alone := e.familyAlone(e.generation, fableModel, h, now)
		if !alone {
			t.Fatal("the family is not out alone")
		}
		return time.UnixMilli(until).Sub(now)
	}
	for name, tc := range map[string]struct {
		happen func(t *testing.T, c *strictClaude, f *lab, a *slot)
		until  time.Duration
	}{
		"nothing else": {func(t *testing.T, _ *strictClaude, _ *lab, a *slot) { refuse(t, a, short) }, short},
		"a late answer with the date": {func(t *testing.T, c *strictClaude, _ *lab, a *slot) {
			refuse(t, a, short)
			told(a, fableModel, 200, unified("5h-utilization", "0.4", "7d-utilization", "0.3", "7d_oi-utilization", "0.99", "7d_oi-reset", seconds(c.weekEnd), "overage-status", "rejected"))
		}, real},
		"a short wait, then a long one": {func(t *testing.T, _ *strictClaude, _ *lab, a *slot) {
			refuse(t, a, time.Minute)
			refuse(t, a, short)
		}, short},
		"a long wait, then a short one": {func(t *testing.T, _ *strictClaude, _ *lab, a *slot) {
			refuse(t, a, short)
			if told := refuse(t, a, time.Minute); !about(told, short) {
				t.Errorf("the second caller was told %s", told)
			}
		}, short},
	} {
		for _, listed := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, listed=%t", name, listed), func(t *testing.T) {
				withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
					c.weekEnd = time.Now().Add(real).Truncate(time.Minute)
					if listed {
						page(c, "null")
					}
					f.row(t, fableModel)
					c.refuseFor(48 * time.Hour)
					time.Sleep(time.Second)
					end := time.Now().Add(tc.until)
					tc.happen(t, c, f, a)
					for _, look := range []struct {
						at   time.Time
						open bool
					}{{time.Now().Add(5 * time.Minute), false}, {end.Add(-2 * time.Minute), false}, {end.Add(3 * time.Minute), true}} {
						time.Sleep(time.Until(look.at))
						if got := serves(f.row(t, fableModel), time.Now()); got != look.open {
							t.Errorf("%s from the end: serves=%t", time.Since(end), got)
						}
					}
				})
			})
		}
	}
	// The page is asked just after the refusal, still shows room, and has a date.
	t.Run("a page that lags", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			c.weekEnd = time.Now().Add(real).Truncate(time.Minute)
			page(c, "null")
			f.row(t, fableModel)
			due := a.quota.evidence().page.next
			time.Sleep(time.Until(due) - 20*time.Second)
			refuse(t, a, short)
			f.row(t, fableModel)
			page(c, strconv.Quote(stamp(c.weekEnd)))
			time.Sleep(time.Until(due) + 30*time.Second)
			f.row(t, fableModel)
			if len(c.asked) != 2 {
				t.Fatalf("the page was asked %d times", len(c.asked))
			}
			c.refuseFor(48 * time.Hour)
			time.Sleep(short + time.Hour)
			if serves(f.row(t, fableModel), time.Now()) {
				t.Error("the wait counted for more than the page's date")
			}
			time.Sleep(time.Until(c.weekEnd) + 2*time.Minute)
			if !serves(f.row(t, fableModel), time.Now()) {
				t.Error("the family never came back")
			}
		})
	})
	// The plan has no common week any more, and its page doesn't list Fable's.
	t.Run("a week that vanishes from the page", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			c.weekEnd = time.Now().Add(real).Truncate(time.Minute)
			page(c, "null")
			f.row(t, fableModel)
			due := a.quota.evidence().page.next
			time.Sleep(time.Until(due) - 5*time.Minute)
			end := time.Now().Add(short)
			refuse(t, a, short)
			c.set(func() {
				c.oddAlways = fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":null,"limits":[{"kind":"weekly_scoped","percent":20,"resets_at":%q,"scope":{"model":{"display_name":"Sonnet"}}}],"extra_usage":{"is_enabled":false}}`, stamp(c.sessionEnd), stamp(c.weekEnd))
			})
			time.Sleep(time.Until(due) + 30*time.Second)
			if row := f.row(t, sonnetModel); len(c.asked) != 2 || !row.NoWeek || !serves(row, time.Now()) {
				t.Fatalf("no such plan after %d questions: %+v", len(c.asked), row.reading)
			}
			c.refuseFor(48 * time.Hour)
			if serves(f.row(t, fableModel), time.Now()) {
				t.Error("the week vanished, and the family is back")
			}
			time.Sleep(time.Until(end) - 2*time.Minute)
			if serves(f.row(t, fableModel), time.Now()) {
				t.Error("the family came back too early")
			}
			time.Sleep(5 * time.Minute)
			if !serves(f.row(t, fableModel), time.Now()) {
				t.Error("the family never came back")
			}
		})
	})
	// The host's clock is corrected after the refusal, by a year or by hours.
	for _, by := range []time.Duration{-365 * 24 * time.Hour, -3 * time.Hour, 3 * time.Hour} {
		t.Run(fmt.Sprintf("clock moved by %s", by), func(t *testing.T) {
			withStrict(t, func(t *testing.T, _ *strictClaude, f *lab, a *slot) {
				f.row(t, fableModel)
				refuse(t, a, short)
				e, now := a.quota.evidence(), time.Now()
				for after, open := range map[time.Duration]bool{short - time.Minute: false, short + 2*time.Minute: true} {
					at := now.Add(after + by).UnixMilli()
					// On a copy, since looking ends what is over.
					later := &claudeEvidence{claudeState: e.claudeState}
					r, _ := later.standing("v", false, moment{at, momentOf(now.Add(after)).run}, false)
					if got := !r.blocked.denies(fableModel); got != open {
						t.Errorf("%s after the refusal: open=%t", after, got)
					}
				}
			})
		})
	}
}
