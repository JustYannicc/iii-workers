package main

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// A made-up ChatGPT usage page that somebody can put in trouble.
type troubledPage struct {
	asked   atomic.Int32
	trouble atomic.Value // of func(http.ResponseWriter, *http.Request)
}

func (p *troubledPage) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.asked.Add(1)
	if trouble, _ := p.trouble.Load().(func(http.ResponseWriter, *http.Request)); trouble != nil {
		trouble(w, r)
		return
	}
	fmt.Fprint(w, farBody())
}

func (p *troubledPage) set(trouble func(http.ResponseWriter, *http.Request)) {
	p.trouble.Store(trouble)
}

// Limits that end long after any of these tests.
func farBody() string {
	return fmt.Sprintf(`{"rate_limit":{"primary_window":null,"secondary_window":{"used_percent":10,"limit_window_seconds":604800,"reset_at":%d}}}`, time.Now().Add(6*24*time.Hour).Unix())
}

func withStatus(status int) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }
}

func saying(body string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) }
}

func troubles() map[string]func(http.ResponseWriter, *http.Request) {
	return map[string]func(http.ResponseWriter, *http.Request){
		"500":        withStatus(500),
		"401":        withStatus(401),
		"no answer":  func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() },
		"empty":      saying("{}"),
		"broken":     saying(`{"rate_limit":`),
		"an old one": func(w http.ResponseWriter, _ *http.Request) { w.Header().Set("Age", "90"); fmt.Fprint(w, farBody()) },
	}
}

func troubledSlot(t *testing.T) (*lab, *slot, *troubledPage) {
	t.Helper()
	p := &troubledPage{}
	f, a := quotaSlot(t, "codex", p.ServeHTTP)
	// Claims of a renewal go through the patient client.
	a.vault.patient.Transport = a.vault.client.Transport
	signInFor(t, a, 100*time.Hour)
	if !a.probe(t.Context()).Healthy || p.asked.Load() != 1 {
		t.Fatal("no first reading")
	}
	return f, a, p
}

// The writer looks once a minute and before every request of a member. How
// many members there are must not matter to a page that is in trouble.
func TestMembersDoNotAskATroubledPageMore(t *testing.T) {
	for name, trouble := range troubles() {
		t.Run(name, func(t *testing.T) {
			questions := map[int][2]int32{}
			for _, members := range []int{0, 1, 20} {
				synctest.Test(t, func(t *testing.T) {
					f, a, p := troubledSlot(t)
					time.Sleep(time.Minute)
					p.set(trouble)
					var hours [2]int32
					started := time.Now()
					look := func() { f.inventory(t.Context()) }
					every := time.Minute
					if members > 0 {
						// Each member sends a request every ten seconds.
						every = 10 * time.Second / time.Duration(members)
					}
					before := p.asked.Load()
					for time.Since(started) < 2*time.Hour {
						if time.Since(started) == time.Hour {
							synctest.Wait()
							hours[0], before = p.asked.Load()-before, p.asked.Load()
						}
						if time.Since(started)%time.Minute == 0 {
							go look()
						}
						if members > 0 {
							go look()
						}
						time.Sleep(every)
					}
					hours[1] = p.asked.Load() - before
					questions[members] = hours
					p.set(nil)
					back := time.Now()
					for !a.probe(t.Context()).Healthy {
						if time.Since(back) > time.Minute {
							t.Fatalf("%d members: still out a minute after the page came back", members)
						}
						time.Sleep(time.Second)
					}
					time.Sleep(20 * time.Second)
				})
			}
			t.Logf("questions in the first and the second hour: %v with no members, %v with one, %v with twenty", questions[0], questions[1], questions[20])
			// The early repeats are all that work may add, and only at first.
			for _, members := range []int{0, 1, 20} {
				if got := questions[members]; got[0] > 63 || got[1] > 60 || got[0] < 45 || got[1] < 45 {
					t.Fatalf("%d members made it %v questions", members, got)
				}
			}
			if questions[0] != [2]int32{60, 60} {
				t.Fatalf("an idle pool asked %v times, want once a minute", questions[0])
			}
		})
	}
}

// Two readers at once, and callers who give up, are no reason either.
func TestNobodyGetsAroundThePause(t *testing.T) {
	for name, tc := range map[string]struct {
		observer bool
		patience time.Duration
	}{"with the scheduled reader": {true, time.Minute}, "callers who give up": {false, time.Second}, "both": {true, time.Second}} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f, a, p := troubledSlot(t)
				p.set(troubles()["no answer"])
				ctx, stop := context.WithCancel(t.Context())
				defer time.Sleep(20 * time.Second)
				defer stop()
				if tc.observer {
					f.enableSnapshot("1")
					a.remember(a.reading)
					go f.observeUsage(ctx)
				}
				// Until the first look after the last good reading.
				time.Sleep(time.Minute)
				before := p.asked.Load()
				for range 3600 {
					go func() {
						ctx, cancel := context.WithTimeout(ctx, tc.patience)
						defer cancel()
						f.inventory(ctx)
					}()
					time.Sleep(time.Second)
				}
				got := p.asked.Load() - before
				t.Logf("%d questions", got)
				if got > 64 || got < 55 {
					t.Fatalf("%d questions in an hour", got)
				}
			})
		})
	}
}

// What one reader hears ends the reading for all, and a later error does not
// bring it back.
func TestAnEndedReadingStaysEnded(t *testing.T) {
	for name, ends := range map[string]func(http.ResponseWriter, *http.Request){
		"401":     withStatus(401),
		"no use":  saying("{}"),
		"credits": saying(`{"credits":{"has_credits":true,"unlimited":false}}`),
		"empty": func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, strings.Replace(farBody(), `"used_percent":10`, `"used_percent":100`, 1))
		},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				_, a, p := troubledSlot(t)
				version, c, err := a.read(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				time.Sleep(40 * time.Second)
				p.set(ends)
				// As a renewal reads beside the slot's own reading.
				a.observe(t.Context(), version, c, false, a.beginObservation().active)
				p.set(withStatus(500))
				time.Sleep(10 * time.Second)
				if a.probe(t.Context()).Healthy {
					t.Fatal("the reading from before counts again")
				}
			})
		})
	}
	for name, body := range map[string]func() string{
		"credits": func() string {
			return strings.TrimSuffix(farBody(), "}") + `,"credits":{"has_credits":true,"unlimited":false}}`
		},
		"empty":                func() string { return strings.Replace(farBody(), `"used_percent":10`, `"used_percent":100`, 1) },
		"empty, two limits":    func() string { return quotaBody("codex", 100) },
		"harmless":             farBody,
		"harmless, two limits": func() string { return quotaBody("codex", 90) },
	} {
		t.Run("an old answer, "+name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				_, a, p := troubledSlot(t)
				p.set(func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Age", "10")
					fmt.Fprint(w, body())
				})
				time.Sleep(46 * time.Second)
				if got := a.probe(t.Context()).Healthy; got != strings.HasPrefix(name, "harmless") {
					t.Fatalf("serves=%t", got)
				}
			})
		})
	}
}

// A renewal ends a scheduled look. That is no trouble of the page.
func TestAnEndedLookStartsNoPause(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, a, p := troubledSlot(t)
		f.enableSnapshot("1")
		a.remember(a.reading)
		p.set(troubles()["no answer"])
		time.Sleep(76 * time.Second)
		a.scheduleObservation(t.Context())
		time.Sleep(7 * time.Second)
		a.gate.mu.Lock()
		a.gate.cancelObservation()
		a.gate.mu.Unlock()
		synctest.Wait()
		p.set(nil)
		if !a.probe(t.Context()).Healthy {
			t.Fatal("the page was not asked")
		}
	})
}

// The reading before an error counts for as long as it would have anyway.
func TestAnErrorCostsNoReading(t *testing.T) {
	for name, tc := range map[string]struct {
		trouble func(http.ResponseWriter, *http.Request)
		lasts   bool
	}{
		"500":    {withStatus(500), true},
		"429":    {withStatus(429), true},
		"401":    {withStatus(401), false},
		"403":    {withStatus(403), false},
		"no use": {saying("{}"), false},
		"an empty limit": {func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, strings.Replace(farBody(), `"used_percent":10`, `"used_percent":100`, 1))
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f, a, p := troubledSlot(t)
				f.enableSnapshot("1")
				a.remember(a.reading)
				serves := func() bool {
					f.inventory(t.Context())
					_, _, err := a.admit(t.Context(), nil)
					return err == nil
				}
				status := func() string {
					f.publishSnapshot()
					return getSnapshot(t, f.pool).Capabilities[0].Status
				}
				p.set(tc.trouble)
				time.Sleep(45 * time.Second)
				if serves() != tc.lasts || (status() == "connected") != (tc.lasts || name == "an empty limit") {
					t.Fatalf("after the error it serves=%t and is %q", !tc.lasts, status())
				}
				if !tc.lasts {
					return
				}
				time.Sleep(15 * time.Second)
				if !serves() {
					t.Fatal("the reading ended before its 60 seconds")
				}
				time.Sleep(time.Millisecond)
				if serves() || status() != "unknown_quota" {
					t.Fatalf("a reading of more than 60 seconds still counts, %q", status())
				}
			})
		})
	}
	t.Run("back at the first repeat", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			f, a, p := troubledSlot(t)
			for second := range 120 {
				switch second {
				case 45:
					p.set(withStatus(502))
				case 46:
					p.set(nil)
				}
				f.inventory(t.Context())
				if _, _, err := a.admit(t.Context(), nil); err != nil {
					t.Fatalf("refused in second %d", second)
				}
				time.Sleep(time.Second)
			}
		})
	})
}

// What ends a pause early, and what does not.
func TestWhatEndsAPause(t *testing.T) {
	for name, tc := range map[string]struct {
		trouble             func(http.ResponseWriter, *http.Request)
		renewed, signedInTo bool
	}{
		"500": {withStatus(500), false, true},
		"401": {withStatus(401), true, true},
		"403": {withStatus(403), true, true},
		"429": {withStatus(429), false, false},
		"503 with a time": {func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Retry-After", "600")
			w.WriteHeader(503)
		}, false, false},
	} {
		for _, operation := range []mutation{refreshCommit, signIn} {
			t.Run(fmt.Sprintf("%s/%v", name, operation == signIn), func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					_, a, p := troubledSlot(t)
					p.set(tc.trouble)
					time.Sleep(time.Minute)
					a.probe(t.Context())
					version, c, err := a.read(t.Context())
					if err != nil {
						t.Fatal(err)
					}
					c.Access = "another"
					if operation == refreshCommit {
						if version, err = a.swap(t.Context(), version, credential{Subject: c.Subject}, refreshClaim); err != nil {
							t.Fatal(err)
						}
					}
					if _, err := a.swap(t.Context(), version, c, operation); err != nil {
						t.Fatal(err)
					}
					want := tc.renewed
					if operation == signIn {
						want = tc.signedInTo
					}
					before := p.asked.Load()
					a.probe(t.Context())
					a.probe(t.Context())
					if got := p.asked.Load() - before; (got == 1) != want || got > 1 {
						t.Fatalf("asked %d times right after the change, want one=%t", got, want)
					}
				})
			})
		}
	}
	t.Run("a date far away", func(t *testing.T) {
		synctest.Test(t, func(t *testing.T) {
			_, a, p := troubledSlot(t)
			p.set(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Retry-After", "4000000000")
				w.WriteHeader(503)
			})
			time.Sleep(time.Minute)
			a.probe(t.Context())
			p.set(nil)
			time.Sleep(6*time.Hour - time.Second)
			if a.probe(t.Context()).Healthy {
				t.Fatal("asked before the longest wait was over")
			}
			time.Sleep(time.Second)
			if !a.probe(t.Context()).Healthy {
				t.Fatal("waited for more than six hours")
			}
		})
	})
}
