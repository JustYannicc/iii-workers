package main

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

// An answer of the page that nobody can use.
const senseless = `{"five_hour":{"utilization":700}}`

// If Claude ever changes the form of its page, every answer is like that. The
// accounts serve on by what the answers to requests say, and somebody hears of it.
func TestAPageThatStaysUnusable(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		heard := a.quota.evidence().page.heard.UnixMilli()
		c.set(func() { c.oddAlways, c.cost = senseless, 0.01 })
		// The page is asked every ten minutes, and each time costs a minute.
		if got := f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second); got.served < got.wanted*8/10 || got.served == got.wanted {
			t.Errorf("%+v", got)
		}
		if want := fmt.Sprintf("v1;one=silent,%d", heard); f.usagePages(time.Now()) != want {
			t.Errorf("got %s, want %s", f.usagePages(time.Now()), want)
		}
		c.set(func() { c.oddAlways = "" })
		if got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second); got.served < got.wanted-35 || f.usagePages(time.Now()) != "v1" {
			t.Errorf("%+v, %s", got, f.usagePages(time.Now()))
		}
	})
}

// The same again moves nothing. What closes for longer does.
func TestAnUnusablePageThatTurnsWorse(t *testing.T) {
	for name, odd := range map[string]func(*strictClaude) string{
		"all use could be paid": func(*strictClaude) string { return `{"five_hour":null,"seven_day":null,"limits":[]}` },
		"used up without an end": func(c *strictClaude) string {
			return fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"limits":[{"kind":"future","percent":100}]}`, stamp(c.sessionEnd), stamp(c.weekEnd))
		},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
				c.set(func() { c.oddAlways = senseless })
				f.live(t, a, sonnetModel, time.Hour, 20*time.Second)
				c.set(func() { c.oddAlways = odd(c) })
				f.live(t, a, sonnetModel, 11*time.Minute, 20*time.Second)
				c.set(func() { c.oddAlways = senseless })
				before := c.posts
				if f.live(t, a, sonnetModel, 6*time.Hour, 20*time.Second); c.posts != before {
					t.Fatalf("%d requests that could all be paid", c.posts-before)
				}
			})
		})
	}
	t.Run("used up until later", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.row(t, sonnetModel)
			e, start := a.quota.evidence(), time.Now()
			until := func(b usageBlocks) time.Duration {
				time.Sleep(time.Minute)
				now := time.Now()
				e.settled(reading{Connected: true, blocked: b}, usageAnswer{status: 200}, e.generation, now, now)
				return time.Duration(e.out.until-momentOf(start).run) * time.Millisecond
			}
			plain := usageBlocks{flags: invalidUsage}
			later := usageBlocks{all: true, held: []heldLimit{{until: start.Add(3 * time.Hour).UnixMilli()}}}
			for i, step := range []struct {
				says usageBlocks
				want time.Duration
			}{{plain, 2 * time.Minute}, {plain, 2 * time.Minute}, {later, 3*time.Hour + time.Minute}, {plain, 3*time.Hour + time.Minute}} {
				if got := until(step.says); got != step.want {
					t.Errorf("answer %d: may be tried after %s, want %s", i+1, got, step.want)
				}
			}
		})
	})
}

// Whoever tries beside such a page still meets what is known to be empty.
func TestAnUnusablePageOpensNoEmptyLimit(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.session = 100
		end := c.sessionEnd
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() { c.oddAlways = senseless })
		f.live(t, a, sonnetModel, time.Until(end)-time.Minute, 20*time.Second)
		if c.posts != 0 {
			t.Fatalf("%d requests to an empty account", c.posts)
		}
		if got := f.live(t, a, sonnetModel, time.Hour, 20*time.Second); got.served < 120 || c.sentEmpty != 0 {
			t.Fatalf("after its end: %+v, %d at an empty account", got, c.sentEmpty)
		}
	})
	t.Run("never a complete answer", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			c.oddAlways = senseless
			begun := time.Now().UnixMilli()
			f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
			if want := fmt.Sprintf("v1;one=never,%d", begun); c.posts != 0 || f.usagePages(time.Now()) != want {
				t.Fatalf("%d requests, got %s, want %s", c.posts, f.usagePages(time.Now()), want)
			}
		})
	})
}

// The page itself refuses the sign-in, again and again. Nobody tries it then.
func TestAPageThatGoesOnRefusingTheSignIn(t *testing.T) {
	for _, status := range []int{401, 403} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
				c.set(func() { c.pageStatus = status })
				f.live(t, a, sonnetModel, 36*time.Minute, 20*time.Second)
				before := c.posts
				if f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second); c.posts != before {
					t.Fatalf("%d requests on it", c.posts-before)
				}
			})
		})
	}
}

// One of two keys is signed out, and the other one still waits for the page's
// first answer. Every look finds the empty key again, which is no news.
func TestAnEmptyKeyDoesNotDriveThePage(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictClaude()
		f, a, b := sharedPair(t, "claude", c.ServeHTTP)
		usualPace(a)
		signInFor(t, a, 1000*time.Hour)
		c.refuseFor(24 * time.Hour)
		if !b.forget(t.Context()) {
			t.Fatal("cannot sign out")
		}
		f.store.mu.Lock()
		f.store.data["two"] = "pool-v1.empty." + strings.Repeat("c", 64)
		f.store.mu.Unlock()
		look := func(minutes int) {
			for range minutes {
				f.inventory(t.Context())
				time.Sleep(time.Minute)
			}
		}
		look(120)
		if n := len(c.asked); n < 2 || n > 5 {
			t.Fatalf("asked %d times in two hours of refusals", n)
		}
		c.refuseFor(0)
		look(40)
		if row := f.inventory(t.Context())[0]; row.Account != "one" || !serves(row, time.Now()) {
			t.Fatalf("the page answers, and the key is still out: %+v", row.reading)
		}
	})
}

// Extra usage was switched on by mistake, and the page shows it a little later
// than the answers. That alone is no contradiction.
func TestAPageThatLagsOnExtraUsage(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 15*time.Minute, 20*time.Second)
		c.set(func() { c.extra, c.pageHidesExtra = true, true })
		f.row(t, sonnetModel)
		f.send(t, a, sonnetModel)
		f.live(t, a, sonnetModel, 30*time.Second, 5*time.Second)
		c.set(func() { c.pageHidesExtra = false })
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() { c.extra = false })
		if got := f.live(t, a, sonnetModel, 30*time.Minute, 20*time.Second); got.served < 55 || c.paid != 0 {
			t.Fatalf("%+v, %d paid, %s", got, c.paid, leftOutHeader(f.inventory(t.Context())))
		}
	})
}

// Answers overlap, on extra usage too. Only the order in which their requests
// left says which of them is newer.
func TestLateWordsOnExtraUsage(t *testing.T) {
	possible, off := unified("overage-status", "allowed"), unified("overage-status", "rejected")
	for name, tc := range map[string]struct {
		lateOff bool
		want    string
	}{
		"a late off ends no doubt":           {true, "v1;one=extra_usage_unclear"},
		"a late word is no second one of it": {false, "v1;one=extra_usage_enabled"},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.row(t, sonnetModel)
				early := time.Now()
				time.Sleep(5 * time.Second)
				ran(a, sonnetModel, time.Now(), possible)
				if tc.lateOff {
					ran(a, sonnetModel, early, off)
				}
				time.Sleep(12 * time.Minute)
				if !serves(f.row(t, sonnetModel), time.Now()) {
					t.Fatal("the page says that it is off")
				}
				last := time.Now()
				if !tc.lateOff {
					last = early
				}
				ran(a, sonnetModel, last, possible)
				if got := leftOutHeader(f.inventory(t.Context())); got != tc.want {
					t.Errorf("got %s, want %s", got, tc.want)
				}
			})
		})
	}
}

// Nobody has tried an account that is out. Every report says so until then, also
// once a request may.
func TestReportsOnAnAccountThatMayBeTried(t *testing.T) {
	for name, tc := range map[string]struct {
		odd, status, says string
	}{
		"unusable": {senseless, "unknown_quota", "invalid_usage"},
		"refused":  {"401", "unavailable", "one=refused"},
		"denied":   {"403", "missing_permission", "one=denied"},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
				c.set(func() { c.oddOnce = tc.odd })
				f.live(t, a, sonnetModel, 2*time.Hour, 0)
				rows := f.inventory(t.Context())
				if c.oddOnce != "" || !serves(rows[0], time.Now()) {
					t.Fatalf("a request may try by now: %+v", rows[0].reading)
				}
				if got := f.capabilities(t.Context())[0].Status; got != tc.status {
					t.Errorf("shown as %s, want %s", got, tc.status)
				}
				if got := usageHeader(rows) + accountsOutHeader(rows); !strings.Contains(got, tc.says) {
					t.Errorf("the reports lost the reason: %s", got)
				}
				f.send(t, a, sonnetModel)
				if got := f.capabilities(t.Context())[0].Status; got != "connected" {
					t.Errorf("shown as %s after it worked", got)
				}
			})
		})
	}
}

// Few requests, and all of them are forbidden. A good answer of the page in
// between does not hide that.
func TestFewRequestsThatAreAllForbidden(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() { c.status = 403 })
		named := 0
		for range 24 {
			if serves(f.row(t, sonnetModel), time.Now()) {
				f.send(t, a, sonnetModel)
			}
			if strings.Contains(accountsOut(t, f), "one=denied") {
				named++
			}
			f.live(t, a, sonnetModel, 5*time.Minute, 0)
		}
		if named < 5 {
			t.Errorf("named as out %d times in two hours", named)
		}
		c.set(func() { c.status = 0 })
		if got := f.live(t, a, sonnetModel, time.Hour, 20*time.Second); got.served < 140 {
			t.Errorf("never came back: %+v", got)
		}
	})
}

// While one request tries, an answer to an older one lets no other through.
func TestOnlyItsOwnAnswerFreesTheOneThatTries(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		e := a.quota.evidence()
		run := func() int64 { return momentOf(time.Now()).run }
		served := unified("5h-utilization", "0.4", "7d-utilization", "0.2", "overage-status", "rejected")
		early := run()
		time.Sleep(time.Second)
		e.leave(outDenied, run(), 0, momentOf(time.Now()))
		time.Sleep(61 * time.Second)
		if _, _, ok := e.alone(momentOf(time.Now())); !ok {
			t.Fatal("one may try")
		}
		time.Sleep(time.Second)
		e.hear(e.generation, sonnetModel, 200, served, early, time.Now())
		if _, _, ok := e.alone(momentOf(time.Now())); ok || e.out.why != outDenied {
			t.Error("an older answer let another one through")
		}
		e.hear(e.generation, sonnetModel, 200, served, run(), time.Now())
		if _, _, ok := e.alone(momentOf(time.Now())); !ok || e.out.why != inService {
			t.Error("its own answer has to end it")
		}
	})
}

// After a renewal the page is asked at once, and what is still said of the
// credential before it moves nothing.
func TestWhatARenewalLeavesBehind(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() { c.status, c.pageStatus = 401, 401 })
		f.live(t, a, sonnetModel, 25*time.Minute, 20*time.Second)
		early := momentOf(time.Now()).run
		time.Sleep(time.Second)
		version, renewed, err := a.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		renewed.Access = "renewed"
		before := len(c.asked)
		if _, err := a.swap(t.Context(), version, renewed, refreshCommit); err != nil {
			t.Fatal(err)
		}
		e := a.quota.evidence()
		until := e.out.until
		e.hear(e.generation, sonnetModel, 401, http.Header{}, early, time.Now())
		if e.out.until != until {
			t.Error("a refusal of the old credential keeps the new one out")
		}
		c.set(func() { c.status, c.pageStatus = 0, 0 })
		if row := f.row(t, sonnetModel); len(c.asked) != before+1 || !serves(row, time.Now()) {
			t.Errorf("asked %d times: %+v", len(c.asked)-before, row.reading)
		}
	})
}

// Which finished requests a figure includes: an answer those from two seconds
// before its own request, the page those from a minute before the question.
func TestWhatAFigureIncludes(t *testing.T) {
	for _, tc := range []struct {
		from, lag int64
		want      int
	}{{11_999, answerLagMs, 1}, {12_000, answerLagMs, 0}, {69_999, pageLagMs, 1}, {70_000, pageLagMs, 0}} {
		l := claudeLimit{open: []int64{10_000}}
		if l.covered(tc.from, tc.lag); len(l.open) != tc.want {
			t.Errorf("from %d with a lag of %d: %d left over, want %d", tc.from, tc.lag, len(l.open), tc.want)
		}
	}
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		e := a.quota.evidence()
		due := e.page.next
		for _, before := range []time.Duration{90 * time.Second, 30 * time.Second} {
			time.Sleep(time.Until(due) - before)
			e.over(e.generation, sonnetModel, nil, false, time.Now())
		}
		time.Sleep(time.Until(due) + time.Second)
		row := f.row(t, sonnetModel)
		if len(c.asked) != 2 || left(row.reading, "five_hour") != 5900 || slices.ContainsFunc(row.Windows, func(w window) bool { return w.Remaining == 0 }) {
			t.Errorf("after %d questions: %+v", len(c.asked), row.Windows)
		}
	})
}
