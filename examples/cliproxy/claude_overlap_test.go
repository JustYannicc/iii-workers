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

// A side read can outlive the refused drain and the ordinary probe that
// follows it. Neither a cache hit nor equal millisecond timestamps order them.
func TestClaudeFallbackOverlap(t *testing.T) {
	for _, scenario := range []string{"zero", "smaller", "tie", "in-flight", "unchanged", "after-fill"} {
		t.Run(scenario, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				reset := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
				started, finish := make(chan struct{}), make(chan struct{})
				sideCall := int32(2)
				if scenario == "after-fill" {
					sideCall = 3
				}
				var calls atomic.Int32
				_, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
					used := "10"
					if calls.Add(1) == sideCall {
						close(started)
						<-finish
						used = "100"
						if scenario == "smaller" {
							used = "99.5"
						} else if scenario == "unchanged" {
							used = "10"
						}
					}
					fmt.Fprintf(w, `{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":10,"resets_at":%[1]q},"seven_day_opus":{"utilization":100,"resets_at":%[1]q},"seven_day_sonnet":{"utilization":%[2]s,"resets_at":%[1]q}}`, reset, used)
				})
				a.watchTimes = defaultWatch
				prior := a.probe(ctx)
				raw, c, err := a.read(ctx)
				if err != nil || !a.gate.enter(ctx, false) {
					t.Fatal("cannot begin rotation")
				}
				view := newRotation(raw, c, prior)
				a.gate.rotatingAs(view)
				time.Sleep(reuseMs * time.Millisecond)
				result := make(chan reading, 1)
				start := func() {
					go func() { result <- a.probe(ctx) }()
					<-started
				}
				if scenario != "after-fill" {
					start()
				}
				a.answered(ctx, view, notRotated)
				a.refused = raw
				cached := a.look(ctx, raw, c)
				if scenario == "after-fill" {
					start()
				}
				a.gate.leave()
				const model = "claude-sonnet-4-6"
				check := func(r reading, want bool) {
					t.Helper()
					proof := a.claudeFingerprint(r, model)
					if !a.fallbackMatches(r, time.Now().UnixMilli(), model, proof) {
						t.Fatal("cache alone should qualify")
					}
					request, cancel := context.WithCancelCause(ctx)
					defer cancel(nil)
					_, release, err := a.admitRequest(request, cancel, model, []string{proof})
					if err == nil {
						release()
					}
					if (err == nil) != want {
						t.Errorf("fallback admitted = %t, want %t", err == nil, want)
					}
				}
				if scenario == "in-flight" {
					check(cached, false)
				}
				if scenario != "tie" && scenario != "unchanged" {
					time.Sleep(time.Millisecond)
				}
				close(finish)
				late := <-result
				if !late.Healthy || len(late.Windows) != 4 || calls.Load() != 3 {
					t.Fatal("missing detached observation")
				}
				want := 0
				if scenario == "smaller" {
					want = 50
				} else if scenario == "unchanged" {
					want = 9000
				}
				if late.Windows[3].Remaining != want || cached.Windows[3].Remaining != 9000 {
					t.Fatal("unexpected balances")
				}
				check(a.probe(ctx), false)
				if calls.Load() != 3 {
					t.Fatal("expected an ordinary cache hit")
				}
				time.Sleep(reuseMs * time.Millisecond)
				check(a.probe(ctx), true)
				synctest.Wait()
				time.Sleep(defaultWatch.every)
				synctest.Wait()
			})
		})
	}
}
