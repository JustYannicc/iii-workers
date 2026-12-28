package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func unified(pairs ...string) http.Header {
	h := http.Header{}
	for i := 0; i < len(pairs); i += 2 {
		h.Set("anthropic-ratelimit-unified-"+pairs[i], pairs[i+1])
	}
	return h
}

func seconds(at time.Time) string { return fmt.Sprint(at.Unix()) }

// told gives the slot an answer to a request, as if it had just arrived.
func told(a *slot, name string, status int, h http.Header) {
	e := a.quota.evidence()
	e.mu.Lock()
	generation := e.generation
	e.mu.Unlock()
	(&attempt{account: a, model: name, generation: generation}).hear(&http.Response{StatusCode: status, Header: h})
}

func TestReadClaudeWords(t *testing.T) {
	at := time.Unix(1790000040, 0)
	reset := at.Round(time.Minute).UnixMilli()
	for name, tc := range map[string]struct {
		model string
		h     http.Header
		want  map[string]limitWord
		extra extraWord
	}{
		"whole answer": {sonnetModel, unified("status", "allowed", "5h-utilization", "0.34", "5h-reset", seconds(at), "5h-status", "allowed", "7d-utilization", "0.6", "7d-reset", seconds(at), "representative-claim", "five_hour", "reset", seconds(at)),
			map[string]limitWord{"five_hour": {6600, reset}, "seven_day": {4000, reset}}, extraUnsaid},
		"every hundredth is exact": {sonnetModel, unified("5h-utilization", "0.07", "7d-utilization", "0.29"),
			map[string]limitWord{"five_hour": {9300, 0}, "seven_day": {7100, 0}}, extraUnsaid},
		"a part of a percent counts": {sonnetModel, unified("5h-utilization", "0.12345"), map[string]limitWord{"five_hour": {8765, 0}}, extraUnsaid},
		"past the end":               {sonnetModel, unified("7d-utilization", "1.02"), map[string]limitWord{"seven_day": {0, 0}}, extraUnsaid},
		"refused without a share":    {sonnetModel, unified("7d-status", "rejected", "7d-reset", seconds(at)), map[string]limitWord{"seven_day": {0, reset}}, extraUnsaid},
		"refused beside a share":     {sonnetModel, unified("7d-status", "rejected", "7d-utilization", "0.99"), map[string]limitWord{"seven_day": {0, 0}}, extraUnsaid},
		"no figure":                  {sonnetModel, unified("5h-utilization", "many", "7d-utilization", "-1", "7d-reset", "soon"), map[string]limitWord{"five_hour": {-1, 0}, "seven_day": {-1, 0}}, extraUnsaid},
		"not a number":               {sonnetModel, unified("5h-utilization", "NaN"), map[string]limitWord{"five_hour": {-1, 0}}, extraUnsaid},
		"the family's own week":      {fableModel, unified("7d_oi-utilization", "0.09"), map[string]limitWord{"seven_day_fable": {9100, 0}}, extraUnsaid},
		"a week nobody knows":        {"claude-haiku-5-5", unified("7d_new-status", "rejected"), map[string]limitWord{"claude-haiku-5-5": {0, 0}}, extraUnsaid},
		"off":                        {sonnetModel, unified("overage-status", "rejected", "overage-disabled-reason", "org_level_disabled"), map[string]limitWord{}, extraOff},
		"off, by its reason alone":   {sonnetModel, unified("overage-disabled-reason", "org_level_disabled"), map[string]limitWord{}, extraOff},
		"possible":                   {sonnetModel, unified("overage-status", "allowed", "overage-in-use", "false"), map[string]limitWord{}, extraPossible},
		"nearly spent":               {sonnetModel, unified("overage-status", "allowed_warning"), map[string]limitWord{}, extraPossible},
		"being paid":                 {sonnetModel, unified("overage-in-use", "true"), map[string]limitWord{}, extraPossible},
		"billed by use":              {sonnetModel, unified("representative-claim", "overage", "reset", seconds(at)), map[string]limitWord{}, extraPossible},
		"the family's week, no more": {fableModel, unified("representative-claim", "seven_day_overage_included", "overage-status", "rejected"), map[string]limitWord{}, extraOff},
		"nothing at all":             {sonnetModel, http.Header{"Retry-After": {"60"}}, map[string]limitWord{}, extraUnsaid},
	} {
		got := readClaudeWords(tc.h, tc.model)
		if fmt.Sprint(got.limits) != fmt.Sprint(tc.want) || got.extra != tc.extra {
			t.Errorf("%s: got %v and %d, want %v and %d", name, got.limits, got.extra, tc.want, tc.extra)
		}
	}
}

// Answers overlap. One can arrive after a later one, name the period before, or
// show a use only a minute later. None of them gives anything back.
func TestAFigureNeverFallsThroughAnAnswer(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		end, week := c.sessionEnd, c.weekEnd
		say := func(used string, end time.Time) {
			time.Sleep(time.Second)
			told(a, sonnetModel, 200, unified("5h-utilization", used, "5h-reset", seconds(end), "7d-utilization", "0.2", "7d-reset", seconds(week), "overage-status", "rejected"))
		}
		check := func(what string, want int) {
			t.Helper()
			// A row is used for 45 seconds.
			time.Sleep(46 * time.Second)
			if got := left(f.row(t, sonnetModel).reading, "five_hour"); got != want {
				t.Errorf("%s: %d left, want %d", what, got, want)
			}
		}
		time.Sleep(time.Minute)
		say("0.5", end)
		check("a use", 5000)
		say("0.44", end)
		say("0.5", end.Add(-2*time.Second))
		check("a late answer", 5000)
		say("0.1", end.Add(-3*time.Hour))
		check("an answer about the period before", 5000)
		time.Sleep(time.Minute)
		say("0.62", end)
		check("a use shown a minute late", 3800)

		time.Sleep(time.Until(end) + time.Second)
		check("a new period", 10000)
		say("0.62", end)
		check("a late answer about the old period", 10000)
		next := time.Now().Add(5 * time.Hour).Truncate(10 * time.Minute)
		say("0.03", next)
		check("its first use", 9700)
		say("0.02", next)
		check("a late answer within it", 9700)
	})
}

// Only a question that started later may raise a figure again, as when Claude
// empties a limit ahead of time.
func TestOnlyALaterPageRaisesAFigure(t *testing.T) {
	for _, during := range []bool{true, false} {
		t.Run(fmt.Sprintf("answer while the page is asked=%t", during), func(t *testing.T) {
			bubble(t, func(t *testing.T) {
				hold, asked := make(chan struct{}), 0
				c := newStrictClaude()
				c.session, c.sessionEnd = 40, time.Now().Add(3*time.Hour)
				_, a := strictSlot(t, c, 1000*time.Hour)
				inner := a.transport
				a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
					if r.URL.Path == "/api/oauth/usage" {
						if asked++; asked == 2 {
							c.set(func() { c.session = 10 })
							res, err := inner.RoundTrip(r)
							<-hold
							return res, err
						}
					}
					return inner.RoundTrip(r)
				})
				a.probe(t.Context())
				say := func() {
					told(a, sonnetModel, 200, unified("5h-utilization", "0.7", "5h-reset", seconds(c.sessionEnd)))
				}
				if !during {
					say()
				}
				time.Sleep(36 * time.Minute)
				go a.probe(t.Context())
				synctest.Wait()
				time.Sleep(time.Second)
				if during {
					say()
				}
				close(hold)
				synctest.Wait()
				want := 9000
				if during {
					want = 3000
				}
				if got := left(a.probe(t.Context()), "five_hour"); asked != 2 || got != want {
					t.Errorf("%d left after %d questions, want %d", got, asked, want)
				}
			})
		})
	}
}

// A limit that an answer used and does not name still costs something, until an
// answer or the page names it.
func TestAnUnnamedLimitIsCounted(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.set(func() { c.showsFable, c.silentAnswers = true, true })
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		for range 3 {
			time.Sleep(time.Second)
			if f.send(t, a, sonnetModel).Code != 200 {
				t.Fatal("not served")
			}
		}
		time.Sleep(time.Minute)
		r := f.row(t, sonnetModel).reading
		if left(r, "five_hour") != 5700 || left(r, "seven_day") != 7700 || left(r, "seven_day_fable") != 10000 {
			t.Errorf("wrong balances: %+v", r.Windows)
		}
		c.set(func() { c.silentAnswers = false })
		f.send(t, a, sonnetModel)
		time.Sleep(time.Minute)
		// What was counted stays until the page answers. The figure is from
		// before that request, which counts beside it.
		if got := left(f.row(t, sonnetModel).reading, "five_hour"); got != 5600 {
			t.Errorf("%d left once it is named", got)
		}
		// It can end the account, never open it.
		c.set(func() { c.silentAnswers, c.cost = true, 0 })
		for range 70 {
			if serves(f.row(t, sonnetModel), time.Now()) {
				f.send(t, a, sonnetModel)
			}
			time.Sleep(20 * time.Second)
		}
		if row := f.row(t, sonnetModel); serves(row, time.Now()) || left(row.reading, "five_hour") != 0 {
			t.Errorf("still serves on a guess: %+v", row.reading)
		}
	})
}

// The page lists no such limit, and an answer refuses because of it.
func TestARefusalForALimitThePageDoesNotList(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		end := time.Now().Add(26 * time.Hour).Truncate(time.Minute)
		told(a, fableModel, 429, unified("7d_oi-status", "rejected", "7d_oi-utilization", "1.02", "7d_oi-reset", seconds(end), "overage-status", "rejected"))
		if serves(f.row(t, fableModel), time.Now()) || !serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("the family's week has to close that family alone")
		}
		if got := f.send(t, a, fableModel); got.Code != 503 || c.posts != 0 {
			t.Fatal("sent all the same", got.Code)
		}
		if out := accountsOut(t, f); out != "v1;one=empty_limit,"+fmt.Sprint(end.UnixMilli())+",partly" {
			t.Error("told", out)
		}
		time.Sleep(time.Until(end) + 2*time.Minute)
		if !serves(f.row(t, fableModel), time.Now()) {
			t.Error("never came back")
		}
	})
}

// The worst cases, each with the number of requests that somebody would pay.
func TestClaudeMoney(t *testing.T) {
	burst := func(t *testing.T, f *lab, a *slot, n int) (served int) {
		t.Helper()
		// The writer's cached row still shows the account, so all are sent.
		for range n {
			if f.send(t, a, sonnetModel).Code == 200 {
				served++
			}
		}
		return served
	}
	t.Run("switched on while there is room: nobody pays", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
			c.refuseFor(24 * time.Hour)
			c.set(func() { c.extra = true })
			before := c.posts
			if burst(t, f, a, 10) != 1 || c.posts != before+1 || c.paid != 0 {
				t.Fatalf("%d sent, %d paid", c.posts-before, c.paid)
			}
			// It stays out for as long as the page says nothing.
			got := f.live(t, a, sonnetModel, 6*time.Hour, 20*time.Second)
			if got.served != 0 || got.blind != 0 && got.blind != got.captures || c.posts != before+1 {
				t.Fatalf("%+v", got)
			}
			if !strings.Contains(leftOutHeader(f.inventory(t.Context())), "one=extra_usage_enabled") {
				t.Error("nobody is told why")
			}
		})
	})
	t.Run("switched on and used up by its owner: one pays", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
			c.refuseFor(24 * time.Hour)
			c.set(func() { c.extra, c.session = true, 100 })
			burst(t, f, a, 10)
			f.live(t, a, sonnetModel, time.Hour, 20*time.Second)
			if c.paid != 1 {
				t.Fatalf("%d paid", c.paid)
			}
		})
	})
	t.Run("the same with requests at the same moment: those that were out", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
			c.refuseFor(24 * time.Hour)
			c.set(func() { c.extra, c.session = true, 100 })
			inner := a.transport
			a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
				res, err := inner.RoundTrip(r)
				time.Sleep(2 * time.Second)
				return res, err
			})
			for range a.MaxStreams {
				go f.send(t, a, sonnetModel)
			}
			time.Sleep(5 * time.Second)
			burst(t, f, a, 10)
			if c.paid != a.MaxStreams {
				t.Fatalf("%d paid, %d at a time", c.paid, a.MaxStreams)
			}
		})
	})
	t.Run("after an hour without a word: one, even at the same moment", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 5*time.Minute, 0)
			c.refuseFor(24 * time.Hour)
			f.live(t, a, sonnetModel, 2*time.Hour, 0)
			c.set(func() { c.extra, c.session, c.sessionEnd = true, 100, time.Now().Add(time.Hour) })
			inner := a.transport
			a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
				res, err := inner.RoundTrip(r)
				time.Sleep(2 * time.Second)
				return res, err
			})
			// The writer asks for the inventory before every request.
			if !serves(f.row(t, sonnetModel), time.Now()) {
				t.Fatal("an idle account went out by itself")
			}
			for range 5 {
				go f.send(t, a, sonnetModel)
			}
			time.Sleep(5 * time.Second)
			burst(t, f, a, 10)
			if c.paid != 1 {
				t.Fatalf("%d paid", c.paid)
			}
		})
	})
	t.Run("answers never say anything about it: none, it stops before the end", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			c.overage = "-"
			f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
			c.refuseFor(24 * time.Hour)
			c.set(func() { c.extra, c.cost = true, 0.3 })
			got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second)
			if c.paid != 0 || c.session < 94 || c.session > 97 || got.blind != 0 {
				t.Fatalf("%d paid, %v used, %+v", c.paid, c.session, got)
			}
		})
	})
	t.Run("the page says it is off, answers say it is possible: out after one more try", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			c.extra, c.pageHidesExtra = true, true
			got := f.live(t, a, sonnetModel, 12*time.Hour, 20*time.Second)
			if c.posts != 2 || c.paid != 0 {
				t.Fatalf("%d sent, %d paid, %+v", c.posts, c.paid, got)
			}
			if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=extra_usage_unclear" {
				t.Error("told", out)
			}
			// The page has to say that it is on, and later that it is off.
			c.set(func() { c.pageHidesExtra = false })
			f.live(t, a, sonnetModel, time.Hour, 20*time.Second)
			c.set(func() { c.extra = false })
			got = f.live(t, a, sonnetModel, time.Hour, 20*time.Second)
			if got.served < 100 {
				t.Fatalf("never came back: %+v", got)
			}
		})
	})
	for name, odd := range map[string]func(*strictClaude){
		"refuses the sign-in": func(c *strictClaude) { c.pageStatus = 401 },
		"denies access":       func(c *strictClaude) { c.pageStatus = 403 },
		"cannot be used":      func(c *strictClaude) { c.oddAlways = senseless },
	} {
		t.Run("the two contradict each other, and then the page "+name+" for an hour: none", func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				c.extra, c.pageHidesExtra = true, true
				f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second)
				c.set(func() { odd(c) })
				before := c.posts
				f.live(t, a, sonnetModel, time.Hour, 20*time.Second)
				c.set(func() { c.pageStatus, c.oddAlways, c.session, c.sessionEnd = 0, "", 99, time.Now().Add(4*time.Hour) })
				f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
				if c.posts != before || c.paid != 0 {
					t.Fatalf("%d sent, %d paid", c.posts-before, c.paid)
				}
				if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=extra_usage_unclear" {
					t.Error("told", out)
				}
			})
		})
	}
	t.Run("switched on by mistake and off again: back within minutes", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 20*time.Minute, 20*time.Second)
			c.set(func() { c.extra = true })
			f.send(t, a, sonnetModel)
			c.set(func() { c.extra = false })
			got := f.live(t, a, sonnetModel, 30*time.Minute, 20*time.Second)
			if got.served < 55 || c.paid != 0 {
				t.Fatalf("%+v", got)
			}
		})
	})
}

func TestAnEndedClaudeSignIn(t *testing.T) {
	t.Run("the page says so too", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
			c.set(func() { c.status, c.pageStatus = 401, 401 })
			before := c.posts
			got := f.live(t, a, sonnetModel, 90*time.Minute, 20*time.Second)
			if c.posts != before+1 || got.served != 0 {
				t.Fatalf("%d requests on an ended sign-in", c.posts-before)
			}
		})
	})
	t.Run("nobody uses it", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, time.Minute, 0)
			c.set(func() { c.pageStatus = 401 })
			f.live(t, a, sonnetModel, 36*time.Minute, 0)
			if row := f.row(t, sonnetModel); row.Connected {
				t.Fatal("still counts as signed in after 36 minutes")
			}
		})
	})
	t.Run("one odd refusal while the page is silent", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
			c.refuseFor(24 * time.Hour)
			c.set(func() { c.status = 401 })
			f.send(t, a, sonnetModel)
			if serves(f.row(t, sonnetModel), time.Now()) {
				t.Fatal("still serves")
			}
			before := c.posts
			f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
			if n := c.posts - before; n < 2 || n > 6 {
				t.Fatalf("tried %d times in three hours", n)
			}
			c.set(func() { c.status = 0 })
			if got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second); got.served < 150 {
				t.Fatalf("a good sign-in stays out: %+v", got)
			}
		})
	})
}

// A new sign-in may be another account, so it starts from nothing and may ask
// once, even in a refusal. A renewal is the same account.
func TestANewClaudeSignInStartsAnew(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(3 * time.Hour)
		// The page is asked once in this time, and not again soon.
		f.live(t, a, sonnetModel, 40*time.Minute, 20*time.Second)
		before := len(c.asked)
		version, old, err := a.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		renewed := old
		renewed.Access = "renewed"
		if version, err = a.swap(t.Context(), version, renewed, refreshCommit); err != nil {
			t.Fatal(err)
		}
		if !serves(f.row(t, sonnetModel), time.Now()) || len(c.asked) != before {
			t.Fatal("a renewal lost what was known")
		}
		if _, err := a.swap(t.Context(), version, old, signIn); err != nil {
			t.Fatal(err)
		}
		for range 5 {
			if serves(f.row(t, sonnetModel), time.Now()) {
				t.Fatal("served on what the account before had")
			}
			time.Sleep(time.Minute)
		}
		if len(c.asked) != before+1 {
			t.Fatalf("asked %d times", len(c.asked)-before)
		}
		// An answer to a request of the sign-in before says nothing here.
		(&attempt{account: a, model: sonnetModel}).hear(&http.Response{StatusCode: 200, Header: unified("5h-utilization", "0.1")})
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("served on an answer to the sign-in before")
		}
		c.refuseFor(0)
		if got := f.live(t, a, sonnetModel, 40*time.Minute, 20*time.Second); got.served == 0 {
			t.Fatal("never came back")
		}
	})
}

// A row says when it was put together, so the Gateway books what ended later. A
// capture says when the account was looked at.
func TestTheTimeOfAStandingReading(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		start := time.Now().UnixMilli()
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		for _, tc := range []struct{ after, want int64 }{{10_000, 0}, {44_000, 0}, {50_000, 50_000}, {200_000, 200_000}} {
			time.Sleep(time.Until(time.UnixMilli(start + tc.after)))
			r := f.row(t, sonnetModel).reading
			if r.ObservedAt != start+tc.want || slices.ContainsFunc(r.Windows, func(w window) bool { return w.ObservedAt != r.ObservedAt }) {
				t.Errorf("after %d ms: observed after %d ms, want %d", tc.after, r.ObservedAt-start, tc.want)
			}
			f.publishSnapshot()
			got := getSnapshot(t, f.pool)
			if now := time.Now().UnixMilli(); got.Capabilities[0].ObservedAt != now || got.Inventory[0].ObservedAt != now || got.Inventory[0].Windows[0].ObservedAt != now {
				t.Errorf("after %d ms: the capture is older", tc.after)
			}
		}
		time.Sleep(time.Second)
		f.send(t, a, sonnetModel)
		at := time.Now().UnixMilli()
		time.Sleep(20 * time.Second)
		if row := f.row(t, sonnetModel); row.ObservedAt >= at || left(row.reading, "five_hour") != 6000 {
			t.Errorf("a request ended at %d, and a row from %d counts it", at, row.ObservedAt)
		}
		time.Sleep(25 * time.Second)
		if row := f.row(t, sonnetModel); row.ObservedAt <= at || left(row.reading, "five_hour") != 5900 {
			t.Errorf("a request ended at %d, and a row from %d does not count it: %+v", at, row.ObservedAt, row.Windows)
		}
	})
}

// With Fable's week empty the others go on as a last resort, while answers to
// them keep coming in between the writer's check and its request.
func TestLastResortBesideTraffic(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.showsFable, c.fable = true, 100
		row := f.row(t, opusModel)
		if row.usableAt(time.Now().UnixMilli()) || left(row.reading, "seven_day_fable") != 0 {
			t.Fatal("the family's week was to be empty")
		}
		c.refuseFor(24 * time.Hour)
		sent := 0
		for range 200 {
			row := f.row(t, opusModel)
			proof := a.claudeFingerprint(row.reading, opusModel)
			// Another request's answer arrives in between.
			told(a, opusModel, 200, unified("5h-utilization", "0.41", "5h-reset", seconds(c.sessionEnd), "7d-utilization", "0.21", "7d-reset", seconds(c.weekEnd), "overage-status", "rejected"))
			if f.send(t, a, opusModel, proof).Code == 200 {
				sent++
			}
			time.Sleep(7 * time.Second)
		}
		if sent != 200 {
			t.Errorf("%d of 200 last resorts went out", sent)
		}
		if f.send(t, a, fableModel).Code != 503 {
			t.Error("the empty family was sent")
		}
	})
}

// Every key of a subscription goes by one clock and one set of figures.
func TestSharedClaudeKeysKnowTheSame(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictClaude()
		f, a, b := sharedPair(t, "claude", c.ServeHTTP)
		usualPace(a)
		signInFor(t, a, 1000*time.Hour)
		signInFor(t, b, 1000*time.Hour)
		f.inventory(t.Context())
		if len(c.asked) != 1 {
			t.Fatalf("asked %d times for one subscription", len(c.asked))
		}
		c.refuseFor(24 * time.Hour)
		for range 180 {
			for _, r := range f.inventory(t.Context()) {
				if !r.Healthy || !r.usableAt(time.Now().UnixMilli()) {
					t.Fatalf("%s is out: %+v", r.Account, r.reading)
				}
			}
			time.Sleep(time.Minute)
		}
		told(b, "test", 429, unified("7d-status", "rejected", "7d-reset", seconds(c.weekEnd)))
		checkAdmission(t, a, false)
		checkAdmission(t, b, false)
		f.inventory(t.Context())
		checkAdmission(t, a, false)
	})
}

// Who runs the pool can see that a page is silent, and since when.
func TestSilentUsagePagesAreNamed(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		pages := func() string { return f.usagePages(time.Now()) }
		if pages() != "v1" {
			t.Fatal("named before anybody asked:", pages())
		}
		c.refuseFor(3 * time.Hour)
		begun := time.Now().UnixMilli()
		f.row(t, sonnetModel)
		if want := fmt.Sprintf("v1;one=never,%d", begun); pages() != want {
			t.Fatalf("got %s, want %s", pages(), want)
		}
		f.live(t, a, sonnetModel, 5*time.Hour, 0)
		if pages() != "v1" {
			t.Fatal("still named after an answer:", pages())
		}
		c.refuseFor(24 * time.Hour)
		f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second)
		e := a.quota.evidence()
		if want := fmt.Sprintf("v1;one=silent,%d", e.page.heard.UnixMilli()); pages() != want {
			t.Fatalf("got %s, want %s", pages(), want)
		}
		r := httptest.NewRequestWithContext(t.Context(), "POST", "/inventory", nil)
		r.Header.Set("Authorization", "Bearer "+f.key)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		if w.Header().Get(usagePagesName) != pages() {
			t.Error("the writer is not told")
		}
	})
}

// The page can lag behind the answers. It must not open an account that an
// answer closed a moment ago, but the next one may.
func TestALaggingPageOpensNothing(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		due := a.quota.evidence().page.next
		time.Sleep(time.Until(due) - 20*time.Second)
		told(a, sonnetModel, 429, unified("5h-utilization", "1", "5h-status", "rejected", "5h-reset", seconds(c.sessionEnd)))
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("an empty limit serves")
		}
		// The page still says 40 percent. It is asked once the reading is old.
		time.Sleep(time.Until(due) + 30*time.Second)
		row := f.row(t, sonnetModel)
		if len(c.asked) != 2 || serves(row, time.Now()) || left(row.reading, "five_hour") != 0 {
			t.Fatalf("a page that lags opened it after %d questions: %+v", len(c.asked), row.reading)
		}
		if f.send(t, a, sonnetModel).Code != 503 || c.posts != 0 {
			t.Fatal("sent to an empty account")
		}
		// Half an hour later it says so still, so there is room after all.
		time.Sleep(36 * time.Minute)
		if row := f.row(t, sonnetModel); len(c.asked) != 3 || !serves(row, time.Now()) || left(row.reading, "five_hour") != 6000 {
			t.Fatalf("never opened again: %+v", row.reading)
		}
	})
}

// Claude can empty everybody's limits ahead of time. An answer shows that only
// by a later date. With the same date it could be an old answer as well.
func TestALimitEmptiedAheadOfTime(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.week = 80
		f.row(t, sonnetModel)
		c.refuseFor(3 * time.Hour)
		say := func(end time.Time) int {
			time.Sleep(time.Minute)
			told(a, sonnetModel, 200, unified("5h-utilization", "0.4", "5h-reset", seconds(c.sessionEnd), "7d-utilization", "0.01", "7d-reset", seconds(end), "overage-status", "rejected"))
			return left(f.row(t, sonnetModel).reading, "seven_day")
		}
		if got := say(c.weekEnd); got != 2000 {
			t.Errorf("%d left on the word of an answer with the same date", got)
		}
		if got := say(c.weekEnd.Add(48 * time.Hour)); got != 9900 {
			t.Errorf("%d left after an answer with a later date", got)
		}
		// With the same date the page says it, as soon as it answers.
		c.set(func() { c.session = 1 })
		time.Sleep(6 * time.Hour)
		if got := left(f.row(t, sonnetModel).reading, "seven_day"); got != 2000 {
			t.Errorf("%d left on the page's word", got)
		}
	})
}

// If Claude ever left its limits out of the answers, a pool would close on what
// it counts, while its page is silent. How long 14 busy accounts last like that,
// and that somebody can see why.
func TestFourteenAccountsWithoutAWordOnTheirLimits(t *testing.T) {
	bubble(t, func(t *testing.T) {
		byToken := map[string]*strictClaude{}
		f, seed := quotaSlot(t, "claude", func(w http.ResponseWriter, r *http.Request) {
			byToken[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")].ServeHTTP(w, r)
		})
		var accounts []string
		for i := range 14 {
			accounts = append(accounts, fmt.Sprintf(`{"account":"a%d","provider":"claude","bucket":"b%[1]d","shared":false,"maxStreams":3,"models":[{"model":%q,"aliases":[],"restriction":null}]}`, i, sonnetModel))
		}
		p, err := configure([]byte("["+strings.Join(accounts, ",")+"]"), f.key, seed.vault, seed.transport)
		if err != nil {
			t.Fatal(err)
		}
		f.pool = p
		for i, name := range p.order {
			a, c := p.slots[name], newStrictClaude()
			usualPace(a)
			c.silentAnswers, c.cost = true, 0.05
			token := fmt.Sprintf("token-%d", i)
			byToken[token] = c
			if _, err := a.swap(t.Context(), "empty", credential{Access: token, Refresh: token, Subject: token, Organization: "org", Issued: time.Now(), Expires: time.Now().Add(30 * 24 * time.Hour)}, signIn); err != nil {
				t.Fatal(err)
			}
		}
		t.Cleanup(func() { close(p.slots["a0"].report.(reporter)) })
		f.inventory(t.Context())
		for _, c := range byToken {
			c.refuseFor(24 * time.Hour)
		}
		start, served := time.Now(), 0
		for time.Since(start) < 12*time.Hour {
			var best route
			for _, r := range f.inventory(t.Context()) {
				if serves(r, time.Now()) && (best.Account == "" || left(r.reading, "seven_day") > left(best.reading, "seven_day")) {
					best = r
				}
			}
			if best.Account == "" {
				break
			}
			if f.send(t, p.slots[best.Account], sonnetModel).Code != 200 {
				t.Fatal("refused with room left")
			}
			served++
			time.Sleep(4 * time.Second)
		}
		t.Logf("%d answers in %s, 15 a minute", served, time.Since(start))
		// Without a word on extra usage either, each stops at five percent.
		if served != 14*95 {
			t.Errorf("served %d, want 95 on each account", served)
		}
		if named := f.usagePages(time.Now()); strings.Count(named, ",counted") != 14 {
			t.Error("nobody is told why:", named)
		}
		// The page's next answer opens them again.
		for _, c := range byToken {
			c.refuseFor(0)
		}
		time.Sleep(3 * time.Hour)
		for _, r := range f.inventory(t.Context()) {
			if !serves(r, time.Now()) {
				t.Errorf("%s stays closed: %+v", r.Account, r.reading)
			}
		}
	})
}

// A busy account closes on what is counted within minutes. The reason shows all
// the same, although no answer comes after that.
func TestAnAccountThatClosesOnWhatIsCountedSaysWhy(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.cost = 0.05
		f.live(t, a, sonnetModel, 5*time.Minute, 4*time.Second)
		c.refuseFor(24 * time.Hour)
		c.set(func() { c.silentAnswers = true })
		f.live(t, a, sonnetModel, 2*time.Hour, 4*time.Second)
		if serves(f.row(t, sonnetModel), time.Now()) || !strings.HasSuffix(f.usagePages(time.Now()), ",counted") {
			t.Error("closed, and nobody is told why:", f.usagePages(time.Now()))
		}
	})
}

// An empty limit always ends by itself, however long the page is silent: at its
// date, or without any date after a full period.
func TestAnEmptyLimitEndsWhileThePageIsSilent(t *testing.T) {
	for _, dated := range []bool{true, false} {
		t.Run(fmt.Sprintf("dated=%t", dated), func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				end := c.sessionEnd
				if !dated {
					c.session, c.sessionEnd, end = 0, time.Time{}, time.Now().Add(5*time.Hour+time.Second)
				}
				f.row(t, sonnetModel)
				c.refuseFor(24 * time.Hour)
				time.Sleep(time.Second)
				told(a, sonnetModel, 429, unified("5h-status", "rejected"))
				for _, tc := range []struct {
					at   time.Time
					want bool
				}{{end.Add(-time.Minute), false}, {end.Add(30 * time.Second), false}, {end.Add(2 * time.Minute), true}} {
					time.Sleep(time.Until(tc.at))
					row := f.row(t, sonnetModel)
					if serves(row, time.Now()) != tc.want {
						t.Errorf("%s from the end: serves=%t", time.Since(end), !tc.want)
					}
					if !dated && slices.ContainsFunc(row.Windows, func(w window) bool { return w.PeriodMs == sessionMs && w.ResetAt != 0 }) {
						t.Error("a date nobody gave")
					}
				}
			})
		})
	}
}
