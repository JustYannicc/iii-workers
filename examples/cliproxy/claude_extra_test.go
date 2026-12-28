package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// renew gives the slot a new credential for the same sign-in.
func renew(t *testing.T, a *slot) {
	t.Helper()
	version, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	c.Access += "-renewed"
	if _, err := a.swap(t.Context(), version, c, refreshCommit); err != nil {
		t.Fatal(err)
	}
}

// Extra usage was switched on, and then something else is said of the account.
// None of that opens it, and a page that lags does not either.
func TestNothingElseEndsExtraUsage(t *testing.T) {
	for name, tc := range map[string]struct {
		during  func(*strictClaude)
		renewed bool
	}{
		"nothing else":                 {func(*strictClaude) {}, false},
		"the page refuses the sign-in": {func(c *strictClaude) { c.pageStatus = 401 }, false},
		"the page denies access":       {func(c *strictClaude) { c.pageStatus = 403 }, false},
		"the page makes no sense":      {func(c *strictClaude) { c.oddAlways = senseless }, false},
		"a renewal":                    {func(*strictClaude) {}, true},
		"a refusal and a renewal":      {func(c *strictClaude) { c.pageStatus = 401 }, true},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.live(t, a, sonnetModel, 15*time.Minute, 20*time.Second)
				f.row(t, sonnetModel)
				c.set(func() { c.extra, c.pageHidesExtra = true, true; tc.during(c) })
				f.send(t, a, sonnetModel)
				before := c.posts
				f.row(t, sonnetModel)
				if tc.renewed {
					renew(t, a)
				}
				c.set(func() { c.pageStatus, c.oddAlways = 0, "" })
				if f.live(t, a, sonnetModel, 50*time.Second, 5*time.Second); c.posts != before {
					t.Fatalf("%d requests after the word that it can be spent", c.posts-before)
				}
				c.set(func() { c.extra, c.pageHidesExtra = false, false })
				if got := f.live(t, a, sonnetModel, 30*time.Minute, 20*time.Second); got.served < 50 {
					t.Errorf("never came back: %+v, %s", got, leftOutHeader(f.inventory(t.Context())))
				}
			})
		})
	}
}

// Nobody can use what the page says any more, and extra usage was on for a
// moment. Then nobody can say that it is off again, so the account stays out,
// and the reports say why.
func TestExtraUsageBesideAPageThatStaysUnusable(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
		c.set(func() { c.oddAlways = senseless })
		f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second)
		c.set(func() { c.extra = true })
		f.live(t, a, sonnetModel, 2*time.Minute, 20*time.Second)
		c.set(func() { c.extra = false })
		before := c.posts
		if f.live(t, a, sonnetModel, 6*time.Hour, 20*time.Second); c.posts != before {
			t.Fatalf("%d requests, and nobody said that it is off", c.posts-before)
		}
		if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=extra_usage_enabled" || !strings.HasPrefix(f.usagePages(time.Now()), "v1;one=silent,") {
			t.Errorf("nobody is told why: %s, %s", out, f.usagePages(time.Now()))
		}
	})
}

// The page was asked just before the answer that contradicted it, and says "on".
// Then the two agree.
func TestThePageAgreesWithALateAnswer(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		possible := unified("overage-status", "allowed")
		ran(a, sonnetModel, time.Now(), possible)
		time.Sleep(12 * time.Minute)
		f.row(t, sonnetModel)
		asked := time.Now()
		time.Sleep(time.Second)
		ran(a, sonnetModel, time.Now(), possible)
		if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=extra_usage_unclear" {
			t.Fatal("told", out)
		}
		e := a.quota.evidence()
		e.settled(reading{Connected: true, paidAt: time.Now().UnixMilli(), blocked: usageBlocks{all: true, flags: extraEnabled}}, usageAnswer{status: 200}, e.generation, asked, time.Now())
		time.Sleep(46 * time.Second)
		if out := leftOutHeader(f.inventory(t.Context())); out != "v1;one=extra_usage_enabled" {
			t.Error("told", out)
		}
		// The page as it is says that it is off.
		if got := f.live(t, a, sonnetModel, time.Hour, 20*time.Second); got.served < 90 {
			t.Errorf("never came back: %+v", got)
		}
	})
}

// A page that nobody can use says nothing about why the account is out already.
func TestAnUnusablePageHidesNoReason(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.live(t, a, sonnetModel, 15*time.Minute, 20*time.Second)
		f.row(t, sonnetModel)
		c.set(func() { c.status, c.oddAlways = 401, senseless })
		f.send(t, a, sonnetModel)
		for range 6 {
			f.live(t, a, sonnetModel, 10*time.Minute, 20*time.Second)
			if out := accountsOut(t, f); !strings.HasPrefix(out, "v1;one=refused") {
				t.Fatal("the reason is gone:", out)
			}
		}
		c.set(func() { c.status = 0 })
		renew(t, a)
		// The page takes it out for a minute once more.
		if got := f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second); got.served < 7 {
			t.Errorf("a good sign-in waits for the old one: %+v", got)
		}
	})
}

// The account is back, and only then the answer to an older request arrives.
func TestAnOlderRefusalAfterTheAccountCameBack(t *testing.T) {
	served := unified("5h-utilization", "0.4", "7d-utilization", "0.2", "overage-status", "rejected")
	for name, back := range map[string]func(*testing.T, *lab, *slot){
		"through the page":  func(t *testing.T, f *lab, _ *slot) { f.row(t, sonnetModel) },
		"through a request": func(_ *testing.T, _ *lab, a *slot) { ran(a, sonnetModel, time.Now(), served) },
		"after a renewal": func(t *testing.T, _ *lab, a *slot) {
			renew(t, a)
			ran(a, sonnetModel, time.Now(), served)
		},
	} {
		t.Run(name, func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.row(t, sonnetModel)
				time.Sleep(12 * time.Minute)
				f.inventory(t.Context())
				e, early := a.quota.evidence(), momentOf(time.Now()).run
				refuse := func(sent int64) {
					e.hear(e.generation, sonnetModel, 401, http.Header{}, sent, time.Now())
				}
				time.Sleep(time.Second)
				refuse(momentOf(time.Now()).run)
				time.Sleep(time.Second)
				back(t, f, a)
				if e.out.why != inService {
					t.Fatal("still out")
				}
				time.Sleep(time.Second)
				if refuse(early); e.out.why != inService {
					t.Error("an older refusal took it out again")
				}
				if refuse(momentOf(time.Now()).run); e.out.why != outRefused {
					t.Error("a new refusal has to take it out")
				}
			})
		})
	}
	t.Run("a renewal while it serves", func(t *testing.T) {
		withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
			f.row(t, sonnetModel)
			e, early := a.quota.evidence(), momentOf(time.Now()).run
			time.Sleep(time.Second)
			renew(t, a)
			if e.hear(e.generation, sonnetModel, 401, http.Header{}, early, time.Now()); e.out.why != inService {
				t.Error("a refusal of the old credential took out the new one")
			}
		})
	})
}

// The page names an end, worked out anew for each answer. A moment more or less
// is the same end.
func TestTheSameEndMovesNothing(t *testing.T) {
	withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
		f.row(t, sonnetModel)
		e, end := a.quota.evidence(), time.Now().Add(3*time.Hour)
		say := func(at time.Time) (since, until int64) {
			now := time.Now()
			e.settled(reading{Connected: true, blocked: usageBlocks{all: true, held: []heldLimit{{until: at.UnixMilli()}}}}, usageAnswer{status: 200}, e.generation, now, now)
			return e.out.since, e.out.until
		}
		since, until := say(end)
		time.Sleep(2*time.Hour + 50*time.Minute)
		if s, u := say(end.Add(time.Millisecond)); s != since || u != until {
			t.Errorf("the same end moved it by %d ms", u-until)
		}
		if _, u := say(end.Add(time.Hour)); u <= until {
			t.Error("a later end has to hold")
		}
		if got := fmt.Sprint(e.out.why); got != fmt.Sprint(outUnusable) {
			t.Error("out for another reason", got)
		}
	})
}
