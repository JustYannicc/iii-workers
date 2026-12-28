package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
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

// A request was admitted, and before it leaves an answer to another one says that
// extra usage can be spent. It stays here, and another account may have it.
func TestNothingLeavesAfterTheWord(t *testing.T) {
	for _, said := range []bool{false, true} {
		t.Run(fmt.Sprintf("said=%t", said), func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.row(t, sonnetModel)
				_, own, err := a.read(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				turn := &attempt{account: a, credential: own, model: sonnetModel, generation: a.quota.evidence().generation}
				if said {
					ran(a, sonnetModel, time.Now(), unified("overage-status", "allowed"))
				}
				req, _ := http.NewRequestWithContext(t.Context(), "POST", "https://api.anthropic.com/v1/messages", strings.NewReader(fmt.Sprintf(`{"model":%q}`, sonnetModel)))
				req.Header.Set("Authorization", "Bearer "+own.Access)
				res, err := turn.RoundTrip(req)
				if !said {
					if err != nil || c.posts != 1 {
						t.Fatal("a good request has to leave:", err)
					}
					res.Body.Close()
					return
				}
				w := httptest.NewRecorder()
				turn.failure(w, err)
				if err == nil || c.posts != 0 || w.Code != 503 || w.Header().Get(unsentHeader) != "1" {
					t.Errorf("%d left, answered %d", c.posts, w.Code)
				}
			})
		})
	}
}

// Two keys share a subscription, and nobody can tell whether extra usage is off.
// That one of them comes or goes settles nothing. New sign-ins of all of them
// start anew, as with a single key.
func TestSharedKeysKeepTheWordOnExtraUsage(t *testing.T) {
	type step struct {
		key   int
		leave bool
	}
	for name, tc := range map[string]struct {
		steps []step
		stays bool
	}{
		"two signs in anew, one leaves":     {[]step{{1, false}, {0, true}}, true},
		"one signs in anew, two leaves":     {[]step{{0, false}, {1, true}}, true},
		"one signs in anew twice":           {[]step{{0, false}, {0, false}}, true},
		"two signs in anew twice":           {[]step{{1, false}, {1, false}}, true},
		"one leaves":                        {[]step{{0, true}}, true},
		"two leaves":                        {[]step{{1, true}}, true},
		"both sign in anew, one first":      {[]step{{0, false}, {1, false}}, false},
		"both sign in anew, two first":      {[]step{{1, false}, {0, false}}, false},
		"one leaves, and two signs in anew": {[]step{{0, true}, {1, false}}, false},
		"two leaves, and one signs in anew": {[]step{{1, true}, {0, false}}, false},
	} {
		t.Run(name, func(t *testing.T) {
			bubble(t, func(t *testing.T) {
				c := newStrictClaude()
				f, a, b := sharedPair(t, "claude", c.ServeHTTP)
				usualPace(a)
				keys, names := []*slot{a, b}, []string{"one", "two"}
				for _, key := range keys {
					signInFor(t, key, 1000*time.Hour)
				}
				f.inventory(t.Context())
				possible := unified("overage-status", "allowed")
				ran(a, "test", time.Now(), possible)
				time.Sleep(12 * time.Minute)
				f.inventory(t.Context())
				ran(b, "test", time.Now(), possible)
				e := a.quota.evidence()
				if f.inventory(t.Context()); e.extra.is != spendUnclear {
					t.Fatal("it was to be unclear")
				}
				for _, s := range tc.steps {
					time.Sleep(time.Minute)
					if s.leave {
						if !keys[s.key].forget(t.Context()) {
							t.Fatal("cannot sign out")
						}
						f.store.mu.Lock()
						f.store.data[names[s.key]] = "pool-v1.empty." + strings.Repeat("c", 64)
						f.store.mu.Unlock()
					} else {
						signInFor(t, keys[s.key], 1000*time.Hour)
					}
					f.inventory(t.Context())
				}
				for range 40 {
					time.Sleep(time.Minute)
					f.inventory(t.Context())
				}
				if stays := e.extra.is == spendUnclear; stays != tc.stays {
					t.Errorf("still unclear=%t, want %t", stays, tc.stays)
				}
				open := false
				for _, r := range f.inventory(t.Context()) {
					open = open || serves(r, time.Now())
				}
				if open == tc.stays {
					t.Errorf("serves=%t", open)
				}
			})
		})
	}
}

// The page's figures are of no use, since it lags or its answer is an old one.
// That extra usage is on counts all the same, and that it is off does not.
func TestTheWordOnAPageThatIsOtherwiseNoUse(t *testing.T) {
	for name, header := range map[string][2]string{
		"a period that has just ended": {},
		"an old answer":                {"Age", "30"},
		"a date long past":             {"Date", "Mon, 02 Jan 2006 15:04:05 GMT"},
		"no date at all":               {"Date", "soon"},
	} {
		for _, on := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s, on=%t", name, on), func(t *testing.T) {
				withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
					f.row(t, sonnetModel)
					if !on {
						ran(a, sonnetModel, time.Now(), unified("overage-status", "allowed"))
					}
					inner := a.transport
					a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
						res, err := inner.RoundTrip(r)
						if err == nil && r.URL.Path == "/api/oauth/usage" && header[0] != "" {
							res.Header.Set(header[0], header[1])
						}
						return res, err
					})
					time.Sleep(40 * time.Minute)
					ended := time.Now().Add(-20 * time.Second).Truncate(time.Second)
					if header[0] != "" {
						ended = c.sessionEnd
					}
					c.set(func() {
						c.oddOnce = fmt.Sprintf(`{"five_hour":{"utilization":41,"resets_at":%q},"seven_day":{"utilization":20,"resets_at":%q},"extra_usage":{"is_enabled":%t}}`, stamp(ended), stamp(c.weekEnd), on)
					})
					row := f.row(t, sonnetModel)
					if c.oddOnce != "" || serves(row, time.Now()) || a.quota.evidence().extra.is != spendOn {
						t.Errorf("asked=%t, serves=%t", c.oddOnce == "", serves(row, time.Now()))
					}
				})
			})
		}
	}
}

// A page without its word on extra usage says nothing about it. It opens
// nothing, and it closes nothing.
func TestAPageWithoutItsWordOnExtraUsage(t *testing.T) {
	for _, field := range []string{"null", "-"} {
		t.Run(field+", after it was on", func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
				ran(a, sonnetModel, time.Now(), unified("overage-status", "allowed"))
				c.set(func() { c.extraField = field })
				before := c.posts
				if f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second); c.posts != before {
					t.Fatalf("%d requests, and nobody said that it is off", c.posts-before)
				}
				c.set(func() { c.extraField = "" })
				if got := f.live(t, a, sonnetModel, time.Hour, 20*time.Second); got.served < 90 {
					t.Errorf("the page says that it is off: %+v", got)
				}
			})
		})
		t.Run(field+", and answers do not say either", func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				c.extraField, c.overage, c.extra, c.cost = field, "-", true, 0.3
				got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second)
				if c.paid != 0 || c.session < 94 || c.session > 97 {
					t.Errorf("%d paid, %v used, %+v", c.paid, c.session, got)
				}
			})
		})
		t.Run(field+", and answers say off", func(t *testing.T) {
			withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
				c.extraField = field
				if got := f.live(t, a, sonnetModel, 2*time.Hour, 20*time.Second); got.served != got.wanted {
					t.Errorf("%+v", got)
				}
			})
		})
	}
}

// The word is there, and nobody can read it. One request tries now and then, as
// with any page that is of no use, unless extra usage was on.
func TestAnUnreadableWordOnExtraUsage(t *testing.T) {
	for _, field := range []string{`"no"`, `{}`, `{"enabled":false}`, `{"is_enabled":"no"}`} {
		for _, on := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, on=%t", field, on), func(t *testing.T) {
				withStrict(t, func(t *testing.T, c *strictClaude, f *lab, a *slot) {
					f.live(t, a, sonnetModel, 5*time.Minute, 20*time.Second)
					c.set(func() { c.extraField = field })
					if on {
						ran(a, sonnetModel, time.Now(), unified("overage-status", "allowed"))
					}
					got := f.live(t, a, sonnetModel, 3*time.Hour, 20*time.Second)
					if on && got.served != 0 || !on && got.served < got.wanted*8/10 {
						t.Errorf("%+v", got)
					}
				})
			})
		}
	}
}
