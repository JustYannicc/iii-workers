package main

import (
	"context"
	"fmt"
	"math/rand/v2"
	"net/http"
	"slices"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// A day on which everything happens at once: the page is silent most of the
// time and odd in between, sign-ins are renewed, five hours end, answers take up
// to forty seconds and arrive out of order, a request is refused with 401, an
// owner uses the account outside the pool, and Fable's week runs out.
//
// The writer is played as it works: it asks for the inventory before every
// request, books 1% for each until a reading is from after its end, and sends
// no more at a time than the account allows.
type worstDay struct {
	mu      sync.Mutex
	running int
	// When requests ended, for the bookings.
	ended                              []int64
	sent, served, refused, notNow, odd int
}

func (d *worstDay) room(r route, now time.Time, streams int) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.ended = slices.DeleteFunc(d.ended, func(at int64) bool { return at < r.ObservedAt })
	booked := 100 * (d.running + len(d.ended))
	if d.running >= streams || !r.Healthy || !r.fresh(now.UnixMilli()) {
		return false
	}
	return !slices.ContainsFunc(r.Windows, func(w window) bool {
		return claudeBinds(r.Model, w.Bucket[len("one-"):]) && w.Remaining-booked < 100
	})
}

func (d *worstDay) send(t *testing.T, f *lab, a *slot, r route, model string) {
	proof := []string{}
	if slices.ContainsFunc(r.Windows, func(w window) bool { return w.Remaining == 0 }) {
		proof = append(proof, a.claudeFingerprint(r.reading, model))
	}
	d.mu.Lock()
	d.running++
	d.sent++
	d.mu.Unlock()
	code := f.send(t, a, model, proof...).Code
	d.mu.Lock()
	defer d.mu.Unlock()
	d.running--
	d.ended = append(d.ended, time.Now().UnixMilli())
	switch code {
	case 200:
		d.served++
	case 429:
		d.refused++
	case 503:
		d.notNow++
	default:
		d.odd++
	}
}

func TestTheWorstClaudeDay(t *testing.T) {
	for run := range uint64(worstDays) {
		// In every second one the page answers again at noon, but nobody can use
		// what it says for the rest of the day.
		seed, unusable := run/2, run%2 == 1
		t.Run(fmt.Sprintf("%d, unusable from noon=%t", seed, unusable), func(t *testing.T) {
			bubble(t, func(t *testing.T) {
				draw, waits := rand.New(rand.NewPCG(seed, 346)), rand.New(rand.NewPCG(seed, 347))
				c := newStrictClaude()
				c.cost, c.showsFable, c.fable, c.week = 0.1, true, 95, 30
				f, a := strictSlot(t, c, 2*time.Hour)
				a.MaxStreams = 4
				inner, begin := a.transport, time.Now()
				a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
					// The figures are made when the request arrives. The answer comes later.
					res, err := inner.RoundTrip(r)
					if at := time.Since(begin); r.URL.Path == "/v1/messages" && at > 9*time.Hour && at < 9*time.Hour+3*time.Minute {
						return nil, unavailable
					}
					if r.URL.Path == "/v1/messages" {
						c.mu.Lock()
						wait := time.Duration(waits.Int64N(int64(40 * time.Second)))
						c.mu.Unlock()
						time.Sleep(wait)
					}
					return res, err
				})
				ctx, stop := context.WithCancel(t.Context())
				go f.observeUsage(ctx)
				var d worstDay
				blind, closedFor, longest := 0, 0, 0
				paidWord, ownerWord := 0, 0
				const day = 24 * time.Hour
				for at := time.Duration(0); at < day; at += 10 * time.Second {
					switch at {
					case 40 * time.Minute:
						c.refuseFor(5 * time.Hour)
					case 2 * time.Hour:
						c.set(func() { c.status = 401 })
					case 2*time.Hour + 30*time.Second:
						c.set(func() { c.status = 0 })
					case 5*time.Hour + 45*time.Minute:
						// One answer without sense, and then silence for the rest.
						c.set(func() { c.oddOnce = `{"five_hour":{"utilization":700}}` })
					case 12 * time.Hour:
						if unusable {
							c.refuseFor(0)
							c.set(func() { c.oddAlways = `{"five_hour":{"utilization":700}}` })
						}
					case 13 * time.Hour:
						// Its owner takes a fifth of five hours outside the pool.
						c.set(func() { c.session = min(99, c.session+20) })
						ownerWord++
					case 20 * time.Hour:
						c.set(func() { c.extra = true })
						paidWord = c.posts
					}
					if at%time.Minute == 30*time.Second {
						f.inventory(ctx)
					}
					model := []string{sonnetModel, sonnetModel, opusModel, fableModel}[draw.IntN(4)]
					now := time.Now()
					// Nobody works for a while after the 401.
					idle := at >= 2*time.Hour+2*time.Minute && at < 4*time.Hour
					if at == 3*time.Hour+30*time.Minute && getSnapshot(t, f.pool).Capabilities[0].Status == "connected" {
						t.Error("an ended sign-in looks good, and nobody tried it")
					}
					if idle {
						f.row(t, model)
					} else if r := f.row(t, model); d.room(r, now, a.MaxStreams) {
						go d.send(t, f, a, r, model)
						closedFor = 0
					} else if model != fableModel {
						closedFor++
						longest = max(longest, closedFor)
					}
					synctest.Wait()
					if at%time.Minute == 0 && at > time.Minute {
						got := getSnapshot(t, f.pool)
						if now.UnixMilli()-got.Capabilities[0].ObservedAt >= 120000 {
							blind++
						}
					}
					time.Sleep(time.Until(begin.Add(at + 10*time.Second)))
				}
				stop()
				time.Sleep(time.Minute)
				synctest.Wait()
				t.Logf("%+v; Claude got %d, %d at an empty account, %d paid; %d questions, %d renewals; longest closed %d looks; Fable %.1f%% used",
					struct{ sent, served, refused, notNow, odd int }{d.sent, d.served, d.refused, d.notNow, d.odd}, c.posts, c.sentEmpty, c.paid, len(c.asked), c.tokens, longest, c.fable)
				// At most one round for each limit and period: five sessions and
				// Fable's week. The owner's use can add one.
				if most := a.MaxStreams * (6 + ownerWord); c.sentEmpty > most {
					t.Errorf("%d requests at an empty account, at most %d", c.sentEmpty, most)
				}
				// Extra usage is switched on at the twentieth hour. The first answer
				// that says so closes the account, so nobody pays after one round.
				if c.paid > a.MaxStreams || c.posts-paidWord > a.MaxStreams+1 {
					t.Errorf("%d requests after extra usage was switched on, %d paid", c.posts-paidWord, c.paid)
				}
				if blind != 0 {
					t.Errorf("%d minutes without a capture", blind)
				}
				// Four sessions of up to a thousand requests come before that. Two
				// hours are idle, and the odd answer costs ten minutes.
				if d.served < 2300 {
					t.Errorf("served only %d requests", d.served)
				}
				// Extra usage is off again and the page as it was.
				c.refuseFor(0)
				c.set(func() { c.extra, c.oddAlways = false, "" })
				if f.live(t, a, sonnetModel, 6*time.Hour, 20*time.Second); !serves(f.row(t, sonnetModel), time.Now()) {
					t.Error("never came back")
				}
			})
		})
	}
}
