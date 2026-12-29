package main

import (
	"context"
	"fmt"
	"math/rand/v2"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

func (d *worstDay) sofar() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.served
}

// Claude's worst day, for ChatGPT: the page is in one kind of trouble after the
// other, sign-ins are renewed, five hours end, answers take up to forty seconds
// and arrive out of order, connections break, a request is refused with 401,
// and the owner uses the account outside the pool. At last credits arrive at the
// very moment in which the owner has used everything up.
func TestTheWorstChatGPTDay(t *testing.T) {
	for run := range uint64(max(2, worstDays/2)) {
		seed, weekOnly := run/2, run%2 == 1
		t.Run(fmt.Sprintf("%d, a week alone=%t", seed, weekOnly), func(t *testing.T) {
			t.Parallel()
			bubble(t, func(t *testing.T) {
				waits := rand.New(rand.NewPCG(seed, 349))
				c := newStrictChatGPT()
				c.cost, c.weekOnly, c.sessionEnd = 0.06, weekOnly, time.Now().Add(time.Hour+time.Duration(seed)*17*time.Minute)
				f, a := chatSlot(t, c, 2*time.Hour)
				a.MaxStreams = 4
				inner, begin := a.transport, time.Now()
				a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
					// The figures are made when the request arrives. The answer comes later.
					res, err := inner.RoundTrip(r)
					if r.URL.Path != "/backend-api/codex/responses" {
						return res, err
					}
					if at := time.Since(begin); at > 5*time.Hour && at < 5*time.Hour+3*time.Minute {
						return nil, unavailable
					}
					c.mu.Lock()
					wait := time.Duration(waits.Int64N(int64(40 * time.Second)))
					c.mu.Unlock()
					time.Sleep(wait)
					return res, err
				})
				ctx, stop := context.WithCancel(t.Context())
				go f.observeUsage(ctx)
				kinds := troubles()
				var d worstDay
				blind, servedSilent := 0, 0
				var before, emptied, bought int
				use := func(session float64) {
					// Everything the owner uses counts for the shorter limit, or the week.
					if weekOnly {
						c.week = session
					} else {
						c.session = session
					}
				}
				const day = 24 * time.Hour
				for at := time.Duration(0); at < day; at += 10 * time.Second {
					switch at {
					case 80 * time.Minute:
						c.set(func() { c.trouble = withStatus(500) })
						before = d.sofar()
					case 6 * time.Hour:
						servedSilent = d.sofar() - before
						c.set(func() { c.trouble = nil })
					case 6*time.Hour + 10*time.Minute:
						c.set(func() { c.trouble = withStatus(429) })
					case 9 * time.Hour:
						c.set(func() { c.status = 401 })
					case 9*time.Hour + 30*time.Second:
						c.set(func() { c.status = 0 })
					case 10 * time.Hour:
						c.set(func() { c.trouble = nil })
					case 11 * time.Hour:
						// An answer without sense. The account has to prove itself anew.
						c.set(func() { c.trouble = kinds["empty"] })
					case 11*time.Hour + 5*time.Minute:
						c.set(func() { c.trouble = nil })
					case 13 * time.Hour:
						c.set(func() { c.trouble = kinds["no answer"] })
					case 14 * time.Hour:
						c.set(func() { use(min(90, c.session+20)) })
					case 16 * time.Hour:
						c.set(func() { use(100) })
						emptied = c.sentEmpty
					case 17 * time.Hour:
						// The plan is whole again, as after a limit reset.
						if c.paid != 0 || c.sentEmpty-emptied > a.MaxStreams {
							t.Errorf("%d requests at an empty limit, %d paid", c.sentEmpty-emptied, c.paid)
						}
						c.set(func() { c.trouble = nil; use(5) })
					case 19 * time.Hour:
						c.set(func() { c.trouble = kinds["an old one"] })
					case 20 * time.Hour:
						c.set(func() { c.credits = true; use(100) })
						bought = c.posts
					case 22 * time.Hour:
						if c.posts-bought > a.MaxStreams || c.paid > a.MaxStreams {
							t.Errorf("%d requests after the credits came, %d paid", c.posts-bought, c.paid)
						}
						c.set(func() { c.credits, c.trouble = false, nil; use(5) })
					}
					if at%time.Minute == 30*time.Second {
						f.inventory(ctx)
					}
					now := time.Now()
					if r := f.row(t, gptModel); d.room(r, now, a.MaxStreams) {
						go d.send(t, f, a, r, gptModel)
					}
					synctest.Wait()
					if at%time.Minute == 0 && at > time.Minute {
						if got := getSnapshot(t, f.pool); now.UnixMilli()-got.Capabilities[0].ObservedAt >= 120000 && a.quota.codex().serves(momentOf(now)) {
							blind++
						}
					}
					time.Sleep(time.Until(begin.Add(at + 10*time.Second)))
				}
				stop()
				time.Sleep(time.Minute)
				synctest.Wait()
				t.Logf("%+v; ChatGPT got %d, %d at an empty limit, %d paid; %d questions, %d renewals; %d served in the first silence",
					struct{ sent, served, refused, notNow, odd int }{d.sent, d.served, d.refused, d.notNow, d.odd}, c.posts, c.sentEmpty, c.paid, len(c.asked), c.tokens, servedSilent)
				if blind != 0 {
					t.Errorf("%d minutes in which it served without a capture", blind)
				}
				if servedSilent < 1200 || c.tokens < 10 {
					t.Errorf("served only %d requests in the first silence, %d renewals", servedSilent, c.tokens)
				}
				if !serves(f.row(t, gptModel), time.Now()) {
					t.Error("never came back")
				}
			})
		})
	}
}
