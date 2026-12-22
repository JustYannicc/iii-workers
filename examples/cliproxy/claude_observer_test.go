package main

import (
	"context"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// A passive GET can start with no fresh active reading, then finish
// after the next active probe. Snapshot publication uses start order.
func TestClaudeFallbackObserver(t *testing.T) {
	for _, ordinary := range []bool{false, true} {
		t.Run(fmt.Sprintf("ordinary=%t", ordinary), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				observerCtx, stop := context.WithCancel(ctx)
				defer stop()
				started, finish := make(chan struct{}), make(chan struct{})
				var calls atomic.Int32
				f, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
					opus, sonnet := 100, 10
					if ordinary {
						opus = 10
					}
					if calls.Add(1) == 2 {
						close(started)
						<-finish
						sonnet = 100
					}
					reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
					fmt.Fprintf(w, `{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},"seven_day_opus":{"utilization":%[2]d,"resets_at":%[1]q},"seven_day_sonnet":{"utilization":%[3]d,"resets_at":%[1]q}}`, reset, opus, sonnet)
				})
				a.watchTimes = defaultWatch
				if err := f.enableSnapshot("1"); err != nil {
					t.Fatal(err)
				}
				prior := a.probe(ctx)
				go f.observeUsage(observerCtx)
				time.Sleep(74 * time.Second)
				synctest.Wait()
				if calls.Load() != 1 || prior.fresh(time.Now().UnixMilli()) {
					t.Fatal("expected expired active evidence before the first scheduled GET")
				}
				time.Sleep(time.Second)
				synctest.Wait()
				select {
				case <-started:
				default:
					t.Fatal("scheduled GET did not start at 75 seconds")
				}
				cached := a.probe(ctx)
				const model = "claude-sonnet-4-6"
				check := func(r reading, want bool) {
					t.Helper()
					var proofs []string
					if !ordinary {
						proof := a.claudeFingerprint(r, model)
						if !a.fallbackMatches(r, time.Now().UnixMilli(), model, proof) {
							t.Fatal("expected otherwise eligible fallback")
						}
						proofs = []string{proof}
					}
					request, cancel := context.WithCancelCause(ctx)
					defer cancel(nil)
					_, release, err := a.admitRequest(request, cancel, model, proofs)
					if err == nil {
						release()
					}
					// An ordinary retry carries no proof, even after a fallback.
					// It must agree with the original admission check.
					if ordinary {
						_, _, direct := a.admit(ctx, nil)
						if (direct == nil) != (err == nil) {
							t.Fatal("proofless retry differs from ordinary admission")
						}
					}
					if (err == nil) != want {
						t.Errorf("admitted = %t, want %t", err == nil, want)
					}
				}
				check(cached, ordinary)
				time.Sleep(time.Millisecond)
				close(finish)
				synctest.Wait()
				if calls.Load() != 3 || a.gate.observer.latest.ObservedAt != cached.ObservedAt || cached.Windows[3].Remaining != 9000 {
					t.Fatal("later-started active reading should win publication")
				}
				// Its zero still refuses ordinary dispatch, through cache hits.
				check(a.probe(ctx), false)
				time.Sleep(45*time.Second - 2*time.Millisecond)
				check(a.probe(ctx), false)
				if calls.Load() != 3 {
					t.Fatal("expected reuse until 45 seconds")
				}
				time.Sleep(time.Millisecond)
				check(a.probe(ctx), true)
				if calls.Load() != 4 {
					t.Fatal("expected one independent active fill")
				}
				stop()
				synctest.Wait()
				if ordinary {
					check(a.reading, true)
					a.reading.Windows[3].Remaining = 0
					check(a.reading, false)
				}
				time.Sleep(defaultWatch.every)
				synctest.Wait()
			})
		})
	}
}
