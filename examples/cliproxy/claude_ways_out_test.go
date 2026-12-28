package main

import (
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

// One odd answer of the page, and then silence for a day. What was known before
// is not lost for that long.
func TestAnOddPageAnswerBeforeSilence(t *testing.T) {
	for name, tc := range map[string]struct {
		odd   func(*strictClaude) string
		stays bool
	}{
		"refused":  {func(*strictClaude) string { return "401" }, false},
		"denied":   {func(*strictClaude) string { return "403" }, false},
		"no sense": {func(*strictClaude) string { return `{"five_hour":{"utilization":700}}` }, false},
		// Seats that are billed by use answer like this.
		"no limits": {func(*strictClaude) string { return `{"five_hour":null,"seven_day":null,"limits":[]}` }, true},
		// It says in so many words that something is used up.
		"exhausted": {func(c *strictClaude) string {
			return fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"limits":[{"kind":"future","percent":100}]}`, stamp(c.sessionEnd), stamp(c.weekEnd))
		}, true},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
				c.set(func() { c.oddOnce = tc.odd(c) })
				got := f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
				if c.oddOnce != "" {
					t.Fatal("the page was never asked")
				}
				if tc.stays {
					before := c.posts
					if f.live(t, a, sonnetModel, 6*time.Hour, 20*time.Second); c.posts != before {
						t.Fatalf("%d requests that could all be paid", c.posts-before)
					}
					return
				}
				// A minute out, or ten, and the checks around them.
				if got.served < got.wanted-45 || got.served == got.wanted {
					t.Fatalf("%+v", got)
				}
			})
		})
	}
}

// The page can still show a period that has just ended.
func TestAPageThatShowsThePeriodBefore(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		end := c.sessionEnd
		time.Sleep(time.Until(end) + 10*time.Second)
		old := fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q}}`, stamp(end), stamp(c.weekEnd))
		c.set(func() { c.oddOnce = old })
		asked := len(c.asked)
		row := f.row(t, sonnetModel)
		if len(c.asked) != asked+1 || !serves(row, time.Now()) || left(row.reading, "five_hour") != 10000 {
			t.Fatalf("out because the page lags, after %d questions: %+v", len(c.asked)-asked, row.reading)
		}
		if got := f.live(t, a, sonnetModel, time.Hour, 20*time.Second); got.served != got.wanted {
			t.Fatalf("%+v", got)
		}
	})
}

// One refusal can be about the request. Three in a row are about the account.
func TestForbiddenRequestsEndAnAccount(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(24 * time.Hour)
		forbid := http.Header{}
		told(a, sonnetModel, 403, forbid)
		told(a, sonnetModel, 403, forbid)
		told(a, sonnetModel, 200, unified("7d-utilization", "0.21"))
		told(a, sonnetModel, 403, forbid)
		told(a, sonnetModel, 403, forbid)
		if !serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("out although requests were served in between")
		}
		c.set(func() { c.status = 403 })
		before := c.posts
		f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
		if n := c.posts - before; n < 1 || n > 10 {
			t.Fatalf("%d requests in three hours on an account that is closed", n)
		}
		if row := f.row(t, sonnetModel); row.Connected || row.why != deniedSignIn {
			t.Fatalf("nobody is told: %+v", row.reading)
		}
		c.set(func() { c.status = 0 })
		if got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second); got.served < 150 {
			t.Fatalf("never came back: %+v", got)
		}
	})
}

// No answer names the week of a product. That alone must not close an account.
func TestAWeekThatNoAnswerNames(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.listsApps, c.cost = true, 0.01
		f.live(t, a, sonnetModel, 5*time.Minute, 4*time.Second)
		c.refuseFor(24 * time.Hour)
		got := f.live(t, a, sonnetModel, 2*time.Hour, 4*time.Second)
		if got.served != got.wanted || left(f.row(t, sonnetModel).reading, "seven_day_oauth_apps") != 9700 {
			t.Fatalf("%+v", got)
		}
	})
}

// A zero that is kept against the page's word keeps its end, and the page is
// asked again soon.
func TestAZeroKeptAgainstThePageKeepsItsEnd(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		due, end := a.quota.evidence().page.next, c.sessionEnd
		time.Sleep(time.Until(due) - 20*time.Second)
		told(a, sonnetModel, 429, unified("5h-status", "rejected", "5h-reset", seconds(end)))
		c.set(func() { c.session, c.sessionEnd = 0, time.Time{} })
		time.Sleep(time.Until(due) + 30*time.Second)
		row := f.row(t, sonnetModel)
		i := slices.IndexFunc(row.Windows, func(w window) bool { return w.PeriodMs == sessionMs })
		if len(c.asked) != 2 || row.Windows[i].Remaining != 0 || row.Windows[i].ResetAt != end.UnixMilli() {
			t.Fatalf("after %d questions: %+v", len(c.asked), row.Windows)
		}
		if next := time.Until(a.quota.evidence().page.next); next > 10*time.Minute {
			t.Errorf("asked again only in %s", next)
		}
		c.refuseFor(24 * time.Hour)
		time.Sleep(time.Until(end) + 2*time.Minute)
		if !serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("closed for longer than the limit lasts")
		}
	})
}

// Signing one key out does not take what is known from the other.
func TestASharedKeyThatLeaves(t *testing.T) {
	bubble(t, func(t *testing.T) {
		c := newStrictClaude()
		f, a, b := sharedPair(t, "claude", c.ServeHTTP)
		usualPace(a)
		signInFor(t, a, 1000*time.Hour)
		signInFor(t, b, 1000*time.Hour)
		f.inventory(t.Context())
		c.refuseFor(24 * time.Hour)
		if !b.forget(t.Context()) {
			t.Fatal("cannot sign out")
		}
		f.store.mu.Lock()
		f.store.data["two"] = "pool-v1.empty." + strings.Repeat("c", 64)
		f.store.mu.Unlock()
		for range 120 {
			for _, r := range f.inventory(t.Context()) {
				if r.Account == "one" && !serves(r, time.Now()) {
					t.Fatalf("the other key went out: %+v", r.reading)
				}
			}
			time.Sleep(time.Minute)
		}
		// Without any key left nothing is known.
		if !a.forget(t.Context()) || a.quota.evidence().known {
			t.Fatal("something is still known")
		}
	})
}

// A limit nobody knows, refused once without a date, is no reason for a week.
func TestAnUnknownLimitWithoutADate(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		told(a, fableModel, 429, unified("7d_new-status", "rejected", "7d-utilization", "0.2"))
		if serves(f.row(t, fableModel), time.Now()) || !serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("it has to close the model it refused, and no other")
		}
		if out := accountsOut(t, f); !strings.Contains(out, ",estimated") {
			t.Error("a date nobody gave:", out)
		}
		time.Sleep(62 * time.Minute)
		if !serves(f.row(t, fableModel), time.Now()) {
			t.Error("still closed after an hour")
		}
	})
}

// Two short mistakes, weeks apart, are no contradiction.
func TestExtraUsageSwitchedOnTwice(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 20*time.Minute, 20*time.Second)
		for range 2 {
			c.set(func() { c.extra = true })
			f.row(t, sonnetModel)
			f.send(t, a, sonnetModel)
			c.set(func() { c.extra = false })
			got := f.live(t, a, sonnetModel, 6*time.Hour, 5*time.Minute)
			if got.served < got.wanted-4 || c.paid != 0 {
				t.Fatalf("%+v", got)
			}
		}
	})
}

// A clock that is set back must not leave figures in the future, nor a date that
// makes the reading invalid.
func TestAClaudeReadingAfterTheClockWasSetBack(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		now := time.Now().UnixMilli()
		back := now - 3*sessionMs/5
		r, _ := a.quota.evidence().standing("v", false, moment{back, momentOf(time.Now()).run}, true)
		if !r.usableAt(back) || !r.usableAt(back+1000) {
			t.Fatalf("out after the clock was set back: %+v", r)
		}
		for _, w := range r.Windows {
			if w.ResetAt != 0 && w.ResetAt-w.ObservedAt > w.PeriodMs+resetLeadMs {
				t.Errorf("%s ends too far away", w.Bucket)
			}
		}
	})
}

// Whoever waits for the page's first answer is let go when the sign-in changes.
func TestNobodyWaitsForTheAnswerToAnEarlierSignIn(t *testing.T) {
	e := &claudeEvidence{claudeState: claudeState{page: pageClock{pace: realPace}}}
	now := time.Now()
	ask, generation, _ := e.turn("a", now)
	again, _, out := e.turn("a", now)
	if !ask || again || out == nil {
		t.Fatal("expected one question and one who waits")
	}
	e.clear()
	select {
	case <-out:
	default:
		t.Fatal("still waiting")
	}
	e.settled(reading{Connected: true}, usageAnswer{unread: true}, generation, now, now)
	if ask, _, _ := e.turn("a", now); !ask {
		t.Fatal("the new sign-in was not asked about")
	}
}

func TestTheClockOfThePage(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		serves     bool
		retryAfter string
		least      []time.Duration
	}{
		{true, "0", []time.Duration{30 * time.Minute, time.Hour, 2 * time.Hour, 2 * time.Hour}},
		{false, "0", []time.Duration{30 * time.Minute, 30 * time.Minute, 30 * time.Minute}},
		{false, "2448", []time.Duration{2448 * time.Second}},
		{true, "9000000", []time.Duration{6 * time.Hour}},
	} {
		p := pageClock{pace: realPace}
		for i, least := range tc.least {
			p.refusedAt(now, tc.retryAfter, tc.serves)
			if got := p.next.Sub(now); got < least || got > least+least/10 {
				t.Errorf("serves=%t, %q: refusal %d waits %s, want %s", tc.serves, tc.retryAfter, i+1, got, least)
			}
		}
	}
}

func TestBlocksEndWithWhatHeldThem(t *testing.T) {
	const now = 1_000_000
	var b usageBlocks
	b.refuseFamily("claude-opus")
	b.held = []heldLimit{{scope: "claude-opus", until: now}}
	b.refuse("claude-fable")
	if live := b.after(now); !live.denies(opusModel) || !live.denies(fableModel) {
		t.Error("open before its end")
	}
	if over := b.after(now + endSlackMs); over.denies(opusModel) || !over.denies(fableModel) {
		t.Error("a block outlived what held it, or took another one along")
	}
	if !b.denies(opusModel) || len(b.held) != 1 {
		t.Error("changed the blocks it was asked about")
	}
	for name, tc := range map[string]struct {
		blocked usageBlocks
		want    int64
	}{
		"no sense":              {usageBlocks{flags: invalidUsage}, 0},
		"billed by use perhaps": {usageBlocks{flags: noLimits}, math.MaxInt64},
		"empty without an end":  {usageBlocks{all: true, flags: unknownExhausted}, math.MaxInt64},
		"empty until its end":   {usageBlocks{all: true, held: []heldLimit{{until: now + 9_000_000}}}, now + 9_000_000 + endSlackMs},
	} {
		if got := tc.blocked.closedUntil(moment{now, now}); got != tc.want {
			t.Errorf("%s: may be tried from %d, want %d", name, got, tc.want)
		}
	}
}

// ran gives the slot a request that left and ended at these times, with an
// answer that was heard as it left.
func ran(a *slot, name string, sent time.Time, h http.Header) (end func()) {
	e := a.quota.evidence()
	e.mu.Lock()
	generation := e.generation
	e.mu.Unlock()
	turn := &attempt{account: a, model: name, generation: generation, sent: momentOf(sent).run}
	turn.hear(&http.Response{StatusCode: 200, Header: h})
	return turn.over
}

// An answer's figures are from before its own request. The Gateway books that
// request until a reading is from after its end. From then on it counts here,
// until a figure can include it.
func TestFinishedRequestsThatNoFigureShows(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		say := func(used, extra string) http.Header {
			h := unified("5h-utilization", used, "5h-reset", seconds(c.sessionEnd), "7d-utilization", "0.2", "7d-reset", seconds(c.weekEnd))
			if extra != "" {
				h.Set("anthropic-ratelimit-unified-overage-status", extra)
			}
			return h
		}
		round := func(n int, used, extra string) {
			var ends []func()
			for range n {
				ends = append(ends, ran(a, sonnetModel, time.Now(), say(used, extra)))
			}
			time.Sleep(10 * time.Second)
			for _, end := range ends {
				end()
			}
		}
		check := func(what string, want int, open bool) {
			t.Helper()
			row := f.row(t, sonnetModel)
			if got := left(row.reading, "five_hour"); got != want || serves(row, time.Now()) != open {
				t.Errorf("%s: %d left, serves=%t, want %d and %t", what, got, serves(row, time.Now()), want, open)
			}
		}
		// Let the first reading grow old, since one is used for 45 seconds.
		time.Sleep(time.Minute)
		round(3, "0.92", "rejected")
		check("no longer booked", 500, true)
		time.Sleep(46 * time.Second)
		check("a while later", 500, true)
		// Sent before two of the last round had ended, so it says nothing of them.
		early := time.Now()
		round(2, "0.93", "rejected")
		ran(a, sonnetModel, early, say("0.93", "rejected"))()
		time.Sleep(46 * time.Second)
		check("an answer that left too early", 400, true)
		ran(a, sonnetModel, time.Now(), say("0.94", "rejected"))
		time.Sleep(46 * time.Second)
		check("a later one includes them", 600, true)
		// What is only counted never closes it. One at a time may find out.
		round(9, "0.95", "rejected")
		time.Sleep(46 * time.Second)
		check("counted to nothing", 100, true)
		f.publishSnapshot()
		if got := left(getSnapshot(t, f.pool).Inventory[0].reading, "five_hour"); got != 500 {
			t.Errorf("a capture holds %d instead of what was measured", got)
		}
	})
}

// Without a word on extra usage they count for the stop at five percent, too.
func TestFinishedRequestsCountForTheStop(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		time.Sleep(61 * time.Minute)
		h := unified("5h-utilization", "0.92", "5h-reset", seconds(c.sessionEnd), "7d-utilization", "0.2", "7d-reset", seconds(c.weekEnd))
		for range 3 {
			ran(a, sonnetModel, time.Now(), h)()
		}
		time.Sleep(46 * time.Second)
		if row := f.row(t, sonnetModel); serves(row, time.Now()) {
			t.Errorf("three finished requests count nowhere: %+v", row.reading)
		}
	})
}

// An answer to one family moves the time of every limit. The requests of
// another family that ended before that still count.
func TestAnotherFamilysAnswerCoversNothing(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.showsFable, c.fable = true, 90
		f.row(t, fableModel)
		c.refuseFor(24 * time.Hour)
		both := []string{"5h-utilization", "0.4", "5h-reset", seconds(c.sessionEnd), "7d-utilization", "0.2", "7d-reset", seconds(c.weekEnd), "overage-status", "rejected"}
		for range 4 {
			ran(a, fableModel, time.Now(), unified(append(slices.Clone(both), "7d_oi-utilization", "0.9", "7d_oi-reset", seconds(c.weekEnd))...))()
		}
		time.Sleep(50 * time.Second)
		ran(a, sonnetModel, time.Now(), unified(both...))
		row := f.row(t, fableModel).reading
		if left(row, "seven_day_fable") != 600 || left(row, "five_hour") != 6000 {
			t.Errorf("wrong balances: %+v", row.Windows)
		}
	})
}

func TestAWordWhoseDateCannotBeRight(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		far := seconds(time.Now().Add(20 * 24 * time.Hour))
		for range 3 {
			told(a, sonnetModel, 200, unified("5h-utilization", "0.41", "5h-reset", far, "7d-utilization", "0.21", "7d-reset", seconds(c.weekEnd.Add(-48*time.Hour)), "overage-status", "rejected"))
		}
		time.Sleep(time.Minute)
		row := f.row(t, sonnetModel).reading
		if left(row, "five_hour") != 5700 || left(row, "seven_day") != 7700 {
			t.Errorf("a figure froze: %+v", row.Windows)
		}
		told(a, sonnetModel, 429, unified("7d-status", "rejected", "7d-reset", far))
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("a refusal was thrown away for its date")
		}
		// One about a period that is over closes nothing.
		f2, a2 := strictSlot(t, newStrictClaude(), 1000*time.Hour)
		f2.row(t, sonnetModel)
		told(a2, sonnetModel, 429, unified("5h-status", "rejected", "5h-reset", seconds(time.Now().Add(-time.Minute))))
		if !serves(f2.row(t, sonnetModel), time.Now()) {
			t.Error("closed for a period that is over")
		}
	})
}

// A refusal can name its limit only as the claim it stands for.
func TestARefusalThatNamesOnlyItsClaim(t *testing.T) {
	for claim, want := range map[string]struct{ fable, sonnet bool }{
		"five_hour": {false, false}, "seven_day": {false, false},
		"seven_day_overage_included": {false, true}, "overage": {true, true}, "": {true, true},
	} {
		t.Run(claim, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.row(t, sonnetModel)
				c.refuseFor(24 * time.Hour)
				told(a, fableModel, 429, unified("status", "rejected", "representative-claim", claim, "reset", seconds(c.sessionEnd), "overage-status", "rejected"))
				if serves(f.row(t, fableModel), time.Now()) != want.fable || serves(f.row(t, sonnetModel), time.Now()) != want.sonnet {
					t.Fatal("closed the wrong models")
				}
				time.Sleep(time.Until(c.sessionEnd) + 2*time.Minute)
				if !serves(f.row(t, fableModel), time.Now()) || !serves(f.row(t, sonnetModel), time.Now()) {
					t.Error("closed for longer than the refusal says")
				}
			})
		})
	}
}

// The last resort goes by a reading from a moment ago. What closed since counts.
func TestLastResortAfterAClosure(t *testing.T) {
	for name, h := range map[string]http.Header{
		"extra usage":     unified("overage-status", "allowed"),
		"an empty limit":  unified("5h-status", "rejected"),
		"nothing of note": unified("7d-utilization", "0.3", "overage-status", "rejected"),
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				c.showsFable, c.fable = true, 100
				row := f.row(t, opusModel)
				c.refuseFor(24 * time.Hour)
				told(a, opusModel, 200, h)
				goes := name == "nothing of note"
				if got := f.send(t, a, opusModel, a.claudeFingerprint(row.reading, opusModel)); (got.Code == 200) != goes || (c.posts == 1) != goes {
					t.Fatalf("got %d after %d requests", got.Code, c.posts)
				}
			})
		})
	}
}

// An answer that closes a limit while the page is being asked is newer.
func TestAClosureWhileThePageIsAsked(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, fableModel)
		end := time.Now().Add(26 * time.Hour).Truncate(time.Minute)
		due := a.quota.evidence().page.next
		time.Sleep(time.Until(due) - 20*time.Second)
		told(a, fableModel, 429, unified("7d_oi-status", "rejected", "7d_oi-reset", seconds(end), "7d-utilization", "0.2", "overage-status", "rejected"))
		// Now the page lists that week, with room in it.
		c.set(func() { c.showsFable, c.fable = true, 50 })
		time.Sleep(time.Until(due) + 30*time.Second)
		if row := f.row(t, fableModel); len(c.asked) != 2 || serves(row, time.Now()) {
			t.Fatalf("reopened after %d questions", len(c.asked))
		}
		time.Sleep(36 * time.Minute)
		if !serves(f.row(t, fableModel), time.Now()) {
			t.Error("the next answer of the page has to open it")
		}
	})
}

// An hour without a word on extra usage ends in between two looks.
func TestTheStopComesAtItsMoment(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.session = 96
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		time.Sleep(time.Hour - 2*time.Second)
		if !serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("stopped too early")
		}
		time.Sleep(3 * time.Second)
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("a reading from before the hour was over is still used")
		}
	})
}

// Whoever looks sees that a sign-in is over until a request or the page has
// shown otherwise, also once a request may try.
func TestAnEndedSignInIsNotShownAsGoodUntried(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(24 * time.Hour)
		c.set(func() { c.status = 401 })
		f.row(t, sonnetModel)
		f.send(t, a, sonnetModel)
		for range 10 {
			f.live(t, a, sonnetModel, 30*time.Minute, 0)
			f.publishSnapshot()
			if got := getSnapshot(t, f.pool).Capabilities[0].Status; got == "connected" {
				t.Fatal("shown as good, and nobody tried it")
			}
			if out := accountsOut(t, f); !strings.HasPrefix(out, "v1;one=refused") {
				t.Fatal("the reason is gone:", out)
			}
		}
		c.set(func() { c.status = 0 })
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		f.publishSnapshot()
		if got := getSnapshot(t, f.pool).Capabilities[0].Status; got != "connected" || accountsOut(t, f) != "v1" {
			t.Fatal("still counts as out after it served:", got)
		}
	})
}

// One client can ask for something that is always forbidden. That closes an
// account for a minute, and then one request finds out.
func TestAForbiddenClientClosesAnAccountBriefly(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(24 * time.Hour)
		f.live(t, a, sonnetModel, 40*time.Minute, 20*time.Second)
		for range 3 {
			told(a, sonnetModel, 403, http.Header{})
		}
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("still open")
		}
		if got := f.live(t, a, sonnetModel, 10*time.Minute, 20*time.Second); got.served < 26 {
			t.Fatalf("closed for longer than a minute: %+v", got)
		}
	})
}

// A renewal replaces the credential that was refused.
func TestARenewalAfterARefusedSignIn(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(24 * time.Hour)
		c.set(func() { c.status = 401 })
		f.live(t, a, sonnetModel, 90*time.Minute, 20*time.Second)
		c.set(func() { c.status = 0 })
		version, renewed, err := a.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		renewed.Access = "renewed"
		if _, err := a.swap(t.Context(), version, renewed, refreshCommit); err != nil {
			t.Fatal(err)
		}
		if got := f.live(t, a, sonnetModel, 2*time.Minute, 20*time.Second); got.served != got.wanted {
			t.Fatalf("a good sign-in waits for the old one: %+v", got)
		}
	})
}

// The connection breaks before a word of the answer. Claude may have done the
// work all the same.
func TestARequestWithoutAnyAnswerStillCounts(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		inner := a.transport
		a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
			res, err := inner.RoundTrip(r)
			if r.URL.Path == "/v1/messages" {
				return nil, unavailable
			}
			return res, err
		})
		for range 3 {
			f.row(t, sonnetModel)
			f.send(t, a, sonnetModel)
		}
		time.Sleep(46 * time.Second)
		if got := left(f.row(t, sonnetModel).reading, "five_hour"); got != 5700 {
			t.Errorf("%d left, three requests count nowhere", got)
		}
	})
}

// An answer to a request from before the refusal, and a page that was asked
// before it, say nothing about a sign-in that has ended since.
func TestAnOlderAnswerOpensNoEndedSignIn(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		early := time.Now()
		time.Sleep(30 * time.Second)
		told(a, sonnetModel, 401, http.Header{})
		time.Sleep(30 * time.Second)
		ran(a, sonnetModel, early, unified("5h-utilization", "0.4", "7d-utilization", "0.2", "overage-status", "rejected"))
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("an older answer opened it")
		}
		e := a.quota.evidence()
		e.mu.Lock()
		e.absorb(e.plan, momentOf(early).run, momentOf(time.Now()))
		out, next := e.out.why == outRefused, time.Until(e.page.next)
		e.mu.Unlock()
		if !out || next > 10*time.Minute {
			t.Errorf("an older page: out=%t, asked again in %s", out, next)
		}
		ran(a, sonnetModel, time.Now(), unified("5h-utilization", "0.4", "7d-utilization", "0.2", "overage-status", "rejected"))
		if !serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("a later answer has to open it")
		}
	})
}

// A limit nobody knows is about the model it refused. Another one whose name
// begins alike is not that model.
func TestAnUnknownLimitLeavesSiblingsAlone(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		a.Models = append(a.Models, model{Model: "claude-opus-5", Aliases: []string{}})
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		told(a, "claude-opus-5", 429, unified("7d_new-status", "rejected", "7d-utilization", "0.2"))
		if serves(f.row(t, "claude-opus-5"), time.Now()) || !serves(f.row(t, opusModel), time.Now()) {
			t.Error("closed the wrong models")
		}
		if f.send(t, a, "claude-opus-5").Code != 503 || f.send(t, a, opusModel).Code != 200 {
			t.Error("admission says something else")
		}
	})
}

// One unreadable row of the page closes its family until the page answers
// again, and nobody else.
func TestAnUnreadableRowBeforeSilence(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, fableModel, 5*time.Minute, 20*time.Second)
		c.set(func() {
			c.oddOnce = fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"seven_day_fable":{"utilization":"many"}}`, stamp(c.sessionEnd), stamp(c.weekEnd))
		})
		if got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second); c.oddOnce != "" || got.served != got.wanted {
			t.Fatalf("another family has to go on: %+v", got)
		}
		if serves(f.row(t, fableModel), time.Now()) {
			t.Error("open although nobody knows how that week stands")
		}
		c.refuseFor(0)
		f.live(t, a, sonnetModel, 3*time.Hour, time.Minute)
		if !serves(f.row(t, fableModel), time.Now()) {
			t.Error("a good answer of the page has to open it")
		}
	})
}

// A clock that is set back three hours. What was closed for a time stays closed
// for that time and no longer, and what Claude dated ends at its date.
func TestWhatIsClosedWhenTheClockIsSetBack(t *testing.T) {
	const back = 3 * time.Hour
	type look struct {
		after time.Duration
		open  bool
	}
	for name, tc := range map[string]struct {
		model  string
		undate bool
		happen func(e *claudeEvidence, at time.Time)
		looks  []look
	}{
		"a refused sign-in": {sonnetModel, false, func(e *claudeEvidence, at time.Time) {
			e.hear(e.generation, sonnetModel, 401, http.Header{}, momentOf(at).run, at)
		}, []look{{0, false}, {9 * time.Minute, false}, {11 * time.Minute, true}}},
		"an answer without sense": {sonnetModel, false, func(e *claudeEvidence, at time.Time) {
			e.leave(outUnusable, momentOf(at).run, 0, momentOf(at))
		}, []look{{0, false}, {50 * time.Second, false}, {70 * time.Second, true}}},
		"an empty limit without a date": {sonnetModel, true, func(e *claudeEvidence, at time.Time) {
			e.hear(e.generation, sonnetModel, 429, unified("5h-status", "rejected"), momentOf(at).run, at)
		}, []look{{0, false}, {5*time.Hour + 30*time.Second, false}, {5*time.Hour + 2*time.Minute, true}}},
		"a limit nobody knows": {fableModel, false, func(e *claudeEvidence, at time.Time) {
			e.hear(e.generation, fableModel, 429, unified("7d_new-status", "rejected"), momentOf(at).run, at)
		}, []look{{0, false}, {50 * time.Minute, false}, {62 * time.Minute, true}}},
		// Its date is three hours after the clock was set back, and three more.
		"an empty limit with a date": {sonnetModel, false, func(e *claudeEvidence, at time.Time) {
			e.hear(e.generation, sonnetModel, 429, unified("5h-status", "rejected"), momentOf(at).run, at)
		}, []look{{0, false}, {5*time.Hour + 40*time.Minute, false}, {6*time.Hour + 2*time.Minute, true}}},
		"nothing at all": {sonnetModel, false, func(*claudeEvidence, time.Time) {}, []look{{0, true}, {time.Hour, true}, {9 * time.Hour, true}}},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				if tc.undate {
					c.session, c.sessionEnd = 0, time.Time{}
				}
				f.row(t, tc.model)
				e, now := a.quota.evidence(), time.Now()
				tc.happen(e, now)
				for _, look := range tc.looks {
					at := now.Add(look.after - back).UnixMilli()
					r, _ := e.standing("v", false, moment{at, momentOf(now.Add(look.after)).run}, false)
					if open := r.usableAt(at) && !r.blocked.denies(tc.model); open != look.open {
						t.Errorf("%s after the clock was set back: open=%t, %+v", look.after, open, r)
					}
				}
			})
		})
	}
}

// Finished requests go on counting, and the reading is from now.
func TestFiguresWhenTheClockIsSetBack(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		time.Sleep(time.Minute)
		h := unified("5h-utilization", "0.92", "5h-reset", seconds(c.sessionEnd), "7d-utilization", "0.2", "7d-reset", seconds(c.weekEnd), "overage-status", "rejected")
		for range 3 {
			ran(a, sonnetModel, time.Now(), h)()
		}
		for _, after := range []time.Duration{0, 50 * time.Second} {
			now := time.Now().Add(after)
			at := now.Add(-3 * time.Hour).UnixMilli()
			r, _ := a.quota.evidence().standing("v", false, moment{at, momentOf(now).run}, false)
			if left(r, "five_hour") != 500 || r.ObservedAt != at {
				t.Errorf("%s after: %d left, observed %d ms before", after, left(r, "five_hour"), at-r.ObservedAt)
			}
		}
	})
}

// The stop at five percent counts finished requests. Without a date for the
// limit it ends after a full period, too.
func TestAStopWithoutADateEnds(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.session, c.sessionEnd = 0, time.Time{}
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		time.Sleep(61 * time.Minute)
		for range 3 {
			ran(a, sonnetModel, time.Now(), unified("5h-utilization", "0.92", "7d-utilization", "0.2"))()
		}
		time.Sleep(46 * time.Second)
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("no stop at five percent")
		}
		time.Sleep(5*time.Hour - time.Minute)
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("open before a full period is over")
		}
		time.Sleep(3 * time.Minute)
		if !serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("a stop without an end")
		}
	})
}

// The same for one family. The page said that it is used up, so no request tries.
func TestAnExhaustedFamilyIsNotTried(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() {
			c.oddOnce = fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"limits":[{"kind":"future","percent":100,"scope":{"model":{"display_name":"Fable"}}}]}`, stamp(c.sessionEnd), stamp(c.weekEnd))
		})
		if got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second); got.served != got.wanted || c.oddOnce != "" {
			t.Fatalf("another family has to go on: %+v", got)
		}
		if got := f.live(t, a, fableModel, 30*time.Minute, 20*time.Second); got.served != 0 || got.refused != 0 {
			t.Fatalf("the family was tried: %+v", got)
		}
	})
}

// No answer names some weeks. What is counted there nobody could ever correct.
func TestBrokenConnectionsAndAWeekThatNoAnswerNames(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.listsApps = true
		f.row(t, sonnetModel)
		c.refuseFor(24 * time.Hour)
		inner, broken := a.transport, true
		a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
			res, err := inner.RoundTrip(r)
			if broken && r.URL.Path == "/v1/messages" {
				return nil, unavailable
			}
			return res, err
		})
		for range 3 {
			f.row(t, sonnetModel)
			f.send(t, a, sonnetModel)
		}
		time.Sleep(time.Minute)
		if got := left(f.row(t, sonnetModel).reading, "seven_day"); got != 7700 {
			t.Errorf("%d of the common week left, three requests count nowhere", got)
		}
		broken = false
		f.send(t, a, sonnetModel)
		time.Sleep(time.Minute)
		row := f.row(t, sonnetModel).reading
		if left(row, "seven_day_oauth_apps") != 9700 || left(row, "seven_day") != 7900 {
			t.Errorf("wrong balances after an answer: %+v", row.Windows)
		}
	})
}

// Claude names a limit only to somebody whose sign-in it took.
func TestARetryThatMeetsAnEmptyLimit(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.refuseFor(24 * time.Hour)
		c.set(func() { c.status = 401 })
		f.row(t, sonnetModel)
		f.send(t, a, sonnetModel)
		f.live(t, a, sonnetModel, 45*time.Minute, 0)
		c.set(func() { c.status, c.session = 0, 100 })
		f.row(t, sonnetModel)
		if f.send(t, a, sonnetModel).Code != 429 {
			t.Fatal("the retry was to meet an empty limit")
		}
		if out := accountsOut(t, f); strings.Contains(out, "refused") {
			t.Error("Claude took the sign-in, and the report says", out)
		}
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Error("the empty limit is forgotten")
		}
	})
}

// Four requests that were out together are one refusal, not four tries.
func TestRefusalsAtTheSameTimeAreOne(t *testing.T) {
	for status, wait := range map[int]time.Duration{401: 10 * time.Minute, 403: time.Minute} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.row(t, sonnetModel)
				e, sent := a.quota.evidence(), time.Now()
				for range 8 {
					time.Sleep(100 * time.Millisecond)
					e.hear(e.generation, sonnetModel, status, http.Header{}, momentOf(sent).run, time.Now())
				}
				if got := time.Duration(e.out.until-momentOf(sent).run) * time.Millisecond; e.out.why == inService || got > wait+time.Second {
					t.Errorf("tried again after %s, want %s", got, wait)
				}
			})
		})
	}
}

// The page answered just now, and one client's requests are forbidden.
func TestForbiddenRequestsWhileThePageAnswers(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		time.Sleep(time.Minute)
		for range 3 {
			told(a, sonnetModel, 403, http.Header{})
		}
		if serves(f.row(t, sonnetModel), time.Now()) {
			t.Fatal("still open")
		}
		if got := f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second); got.served < 11 {
			t.Fatalf("closed for longer than a minute: %+v", got)
		}
	})
}

// The page itself refused the old credential. The new one is asked about at once.
func TestARenewalAfterThePageRefusedTheSignIn(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() { c.status, c.pageStatus = 401, 401 })
		f.live(t, a, sonnetModel, 25*time.Minute, 20*time.Second)
		c.set(func() { c.status, c.pageStatus = 0, 0 })
		version, renewed, err := a.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		renewed.Access = "renewed"
		if _, err := a.swap(t.Context(), version, renewed, refreshCommit); err != nil {
			t.Fatal(err)
		}
		if got := f.live(t, a, sonnetModel, 2*time.Minute, 20*time.Second); got.served != got.wanted {
			t.Fatalf("a good sign-in waits for the old one: %+v", got)
		}
	})
}

// A row that makes no sense says nothing about a week that was seen empty.
func TestAnUnreadableRowForgetsNoEmptyWeek(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		c.showsFable, c.fable = true, 100
		f.live(t, a, sonnetModel, 5*time.Minute, 0)
		c.set(func() {
			c.oddOnce = fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"seven_day_fable":{"utilization":"many"}}`, stamp(c.sessionEnd), stamp(c.weekEnd))
		})
		got := f.live(t, a, fableModel, 3*time.Hour, 20*time.Second)
		if c.oddOnce != "" || got.served != 0 || c.posts != 0 {
			t.Fatalf("%d requests to an empty week, %+v", c.posts, got)
		}
		time.Sleep(time.Until(c.weekEnd) + 2*time.Minute)
		if !serves(f.row(t, fableModel), time.Now()) {
			t.Error("closed for longer than the week")
		}
	})
}
