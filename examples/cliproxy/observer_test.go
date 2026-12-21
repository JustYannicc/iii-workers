package main

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

func TestSnapshotCadence(t *testing.T) {
	for _, traffic := range []string{"quiet", "held", "overlap"} {
		t.Run(traffic, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var calls atomic.Int32
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, r *http.Request) {
					if r.Method != "GET" || r.URL.Path != "/backend-api/wham/usage" {
						t.Error("unexpected provider operation")
					}
					fmt.Fprint(w, quotaBody("codex", int(calls.Add(1))%80))
				})
				a.watchTimes = defaultWatch
				f.enableSnapshot("1")
				// Keep one credential well outside the final window for an hour.
				version, c, err := a.read(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				c.Expires = time.Now().Add(8 * time.Hour)
				if _, err = a.swap(t.Context(), version, c, signIn); err != nil {
					t.Fatal(err)
				}
				initial := a.probe(t.Context())
				if !initial.Healthy {
					t.Fatal("missing initial evidence")
				}
				ctx, stop := context.WithCancel(t.Context())
				defer time.Sleep(15 * time.Second) // Let the last hold and its watch finish.
				defer stop()
				go f.observeUsage(ctx)
				synctest.Wait()
				if traffic == "held" {
					_, release, err := a.admit(ctx, func(error) { t.Error("cut held request") })
					if err != nil {
						t.Fatal(err)
					}
					defer release()
				}
				var oldest int64
				var last int64
				for second := 1; second <= 3600; second++ {
					if traffic == "overlap" && second%5 == 1 {
						// Continuous requests overlapping for ten seconds apiece.
						a.probe(ctx)
						_, release, err := a.admit(ctx, func(error) { t.Error("cut overlapping request") })
						if err != nil {
							t.Fatal(err)
						}
						time.AfterFunc(10*time.Second, func() { release() })
					}
					time.Sleep(time.Second)
					synctest.Wait()
					got := getSnapshot(t, f.pool)
					stamp := got.Capabilities[0].ObservedAt
					age := time.Now().UnixMilli() - stamp
					if age < 0 || age >= 120000 || got.Inventory[0].ObservedAt != stamp || got.Inventory[0].Windows[0].ObservedAt != stamp || got.Capabilities[0].Status != "connected" || stamp < last {
						t.Fatalf("bad observation at %ds, age %d", second, age)
					}
					last = stamp
					oldest = max(age, oldest)
				}
				stop()
				if traffic != "overlap" && (calls.Load() != 60 || !reflect.DeepEqual(initial, a.reading)) {
					t.Fatal("wrong hourly provider count or admission changed", calls.Load())
				}
				if traffic == "quiet" && (f.store.readsOf("one") != 2 || f.store.writes != 2) {
					t.Fatal("observer touched vault")
				}
				if getSnapshot(t, f.pool).Inventory[0].Windows[1].Remaining == initial.Windows[1].Remaining {
					t.Fatal("real change missing")
				}
				t.Logf("3600 seconds, oldest %d ms, total provider reads %d including active probes", oldest, calls.Load())
			})
		})
	}
}

func TestSnapshotBackoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, r *http.Request) {
			calls++
			switch calls {
			case 2:
				w.Header().Set("Retry-After", "180")
				w.WriteHeader(429)
			case 3:
				w.WriteHeader(429)
			case 4:
				w.Header().Set("Retry-After", time.Now().Add(300*time.Second).UTC().Format(http.TimeFormat))
				w.WriteHeader(503)
			case 5:
				<-r.Context().Done()
			default:
				fmt.Fprint(w, quotaBody("codex", calls))
			}
		})
		f.enableSnapshot("1")
		a.probe(t.Context())
		run := func(wait time.Duration, want int) {
			t.Helper()
			time.Sleep(wait)
			a.scheduleObservation(t.Context())
			synctest.Wait()
			if calls != want {
				t.Fatalf("got %d calls, want %d", calls, want)
			}
		}
		run(75*time.Second, 2)
		f.publishSnapshot()
		failed := getSnapshot(t, f.pool)
		if failed.Capabilities[0].ObservedAt != time.Now().UnixMilli() || failed.Capabilities[0].Status != "unknown_quota" || failed.Inventory[0].ObservedAt != 0 {
			t.Fatal("wrong failure evidence")
		}
		for i, delay := range []time.Duration{180, 240, 300} {
			run((delay-1)*time.Second, i+2)
			run(time.Second, i+3)
		}
		time.Sleep(12 * time.Second)
		synctest.Wait()
		f.publishSnapshot()
		if getSnapshot(t, f.pool).Capabilities[0].ObservedAt != time.Now().UnixMilli() {
			t.Fatal("wrong timeout")
		}
		run(119*time.Second, 5)
		run(time.Second, 6)
		f.publishSnapshot()
		if !getSnapshot(t, f.pool).Inventory[0].Healthy {
			t.Fatal("did not recover")
		}
	})
}

func TestSnapshotChangeAndExpiry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, r *http.Request) {
			calls++
			if calls == 2 {
				<-r.Context().Done()
			}
			fmt.Fprint(w, quotaBody("codex", calls))
		})
		f.enableSnapshot("1")
		initial := a.probe(t.Context())
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if !a.gate.enter(t.Context(), true) {
			t.Fatal("change blocked")
		}
		synctest.Wait()
		if a.gate.observer.cancel != nil {
			t.Fatal("change did not cancel observation")
		}
		time.Sleep(3 * time.Minute)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		f.publishSnapshot()
		if calls != 2 || getSnapshot(t, f.pool).Inventory[0].ObservedAt != initial.ObservedAt {
			t.Fatal("observed during change")
		}
		a.gate.leave()
		a.scheduleObservation(t.Context())
		synctest.Wait()
		f.publishSnapshot()
		if calls != 3 || getSnapshot(t, f.pool).Inventory[0].ObservedAt != time.Now().UnixMilli() {
			t.Fatal("change never recovered")
		}
		time.Sleep(47 * time.Minute)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 3 || f.store.writes != 1 || f.store.readsOf("one") != 1 {
			t.Fatal("used final window")
		}
	})
}

func TestSnapshotDuringRefresh(t *testing.T) {
	f := setup(t)
	f.enableSnapshot("1")
	release := heldClaim(t, f, true)
	f.publishSnapshot()
	before := getSnapshot(t, f.pool)
	if before.Capabilities[0].Status != "connected" {
		t.Fatal("missing pre-claim observation")
	}
	f.slots["one"].scheduleObservation(t.Context())
	release()
	f.publishSnapshot()
	after := getSnapshot(t, f.pool)
	if after.Capabilities[0].Status != "connected" || after.Capabilities[0].ObservedAt != before.Capabilities[0].ObservedAt {
		t.Fatal("drain changed evidence")
	}
}

func TestSnapshotWhileStreaming(t *testing.T) {
	f := watchSetup(t, defaultWatch)
	f.enableSnapshot("1")
	a := f.slots["one"]
	a.remember(a.reading)
	_, done := f.open(t, "one")
	defer func() { close(f.up.release); clean(t, done) }()
	g := &a.gate
	g.mu.Lock()
	g.observer.latest.at -= 75000
	g.observer.activeAt = g.observer.latest.at
	g.observer.latest.ObservedAt = g.observer.latest.at
	g.mu.Unlock()
	before := f.store.readsOf("one")
	start := time.Now()
	a.scheduleObservation(t.Context())
	waitFor(t, "observation during stream", func() bool {
		g.mu.Lock()
		defer g.mu.Unlock()
		return g.observer.latest.at >= start.UnixMilli() && g.observer.cancel == nil
	})
	f.publishSnapshot()
	got := getSnapshot(t, f.pool)
	age := time.Now().UnixMilli() - got.Capabilities[0].ObservedAt
	if got.Capabilities[0].Status != "connected" || age >= 120000 || f.store.readsOf("one") != before || a.liveCount() != 1 {
		t.Fatal("observation interfered with stream")
	}
	t.Logf("streaming age %d ms", age)
}
