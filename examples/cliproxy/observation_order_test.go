package main

import (
	"fmt"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

func TestSnapshotOverlappingAnswers(t *testing.T) {
	for _, slowStatus := range []int{200, 503} {
		t.Run(fmt.Sprint(slowStatus), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				unblock := make(chan struct{})
				var calls int
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, r *http.Request) {
					calls++
					switch calls {
					case 2:
						<-unblock
						w.WriteHeader(slowStatus)
					case 3:
						if slowStatus == 200 {
							w.WriteHeader(403)
							return
						}
					}
					fmt.Fprint(w, quotaBody("codex", 20))
				})
				f.enableSnapshot("1")
				a.probe(t.Context())
				time.Sleep(75 * time.Second)
				a.scheduleObservation(t.Context())
				synctest.Wait()
				time.Sleep(time.Second)
				active := a.probe(t.Context())
				at := time.Now().UnixMilli()
				time.Sleep(time.Second)
				close(unblock)
				synctest.Wait()
				f.publishSnapshot()
				got := getSnapshot(t, f.pool)
				if calls != 3 || got.Capabilities[0].ObservedAt != at || got.Inventory[0].Healthy != active.Healthy {
					t.Fatal("late observation replaced active evidence")
				}
				if slowStatus == 200 && got.Capabilities[0].Status != "missing_permission" {
					t.Fatal("lost refusal")
				}
				time.Sleep(time.Minute)
				a.scheduleObservation(t.Context())
				synctest.Wait()
				if calls != 3 {
					t.Fatal("retried after rejection or during pause")
				}
			})
		})
	}
}

func TestSnapshotLateRotationRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		release := make(chan struct{})
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			if calls == 2 {
				<-release
			}
			fmt.Fprint(w, quotaBody("codex", 20))
		})
		f.enableSnapshot("1")
		first := a.probe(t.Context())
		if !a.gate.enter(t.Context(), false) {
			t.Fatal("cannot rotate")
		}
		raw, c, err := a.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		view := newRotation(raw, c, first)
		a.gate.rotatingAs(view)
		view.mu.Lock()
		done := a.readAgain(view)
		view.mu.Unlock()
		synctest.Wait()
		a.answered(t.Context(), view, notRotated)
		a.gate.leave()
		time.Sleep(time.Second)
		if _, err := a.swap(t.Context(), raw, c, signIn); err != nil {
			t.Fatal(err)
		}
		latest := a.probe(t.Context())
		time.Sleep(time.Second)
		close(release)
		<-done
		f.publishSnapshot()
		if got := getSnapshot(t, f.pool); got.Capabilities[0].ObservedAt != latest.ObservedAt {
			t.Fatal("old credential replaced newer reading")
		}
	})
}

func TestSnapshotLimitsConcurrentReads(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, quotaBody("codex", 10))
		})
		f.slots["peer"] = &slot{}
		f.enableSnapshot("1")
		a.probe(t.Context())
		time.Sleep(75 * time.Second)
		permits := a.gate.observer.permits
		if cap(permits) != 8 || f.slots["peer"].gate.observer.permits != permits {
			t.Fatal("expected one pool-wide observation limit")
		}
		for range cap(permits) {
			permits <- struct{}{}
		}
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if !a.gate.observer.next.IsZero() {
			t.Fatal("no room on bridge")
		}
		<-permits
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if a.gate.observer.next.IsZero() || len(permits) != cap(permits)-1 {
			t.Fatal("lost observation permit")
		}
	})
}

func TestSnapshotWatchDuringActiveProbe(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		unblock := make(chan struct{})
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			if calls == 2 {
				<-unblock
			}
			fmt.Fprint(w, quotaBody("codex", calls))
		})
		f.enableSnapshot("1")
		initial := a.probe(t.Context())
		time.Sleep(time.Minute)
		go a.probe(t.Context())
		synctest.Wait()
		if calls != 2 {
			t.Fatal("active probe did not start")
		}
		a.stopObservationUnless("empty")
		close(unblock)
		synctest.Wait()
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		f.publishSnapshot()
		if calls != 2 || getSnapshot(t, f.pool).Inventory[0].ObservedAt != initial.ObservedAt {
			t.Fatal("superseded probe revived the old credential")
		}
		a.probe(t.Context())
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 4 {
			t.Fatal("new active probe did not restore observation")
		}
	})
}

func TestSnapshotOverlappingThrottle(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		unblock := make(chan struct{})
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			switch calls {
			case 2:
				<-unblock
			case 3, 4:
				w.WriteHeader(429)
				return
			}
			fmt.Fprint(w, quotaBody("codex", 20))
		})
		f.enableSnapshot("1")
		a.probe(t.Context())
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		a.probe(t.Context())
		close(unblock)
		synctest.Wait()
		time.Sleep(2 * time.Minute)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 4 {
			t.Fatal("missing second throttle")
		}
		time.Sleep(4*time.Minute - time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 4 {
			t.Fatal("late success reset throttling")
		}
		time.Sleep(time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 5 {
			t.Fatal("did not recover from throttle")
		}
	})
}

func TestSnapshotLateReadDuringRefusedDrain(t *testing.T) {
	for _, slow := range []string{"side read", "post-refusal"} {
		t.Run(slow, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				release := make(chan struct{})
				var calls int
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					calls++
					switch calls {
					case 2:
						<-release
					case 3:
						w.WriteHeader(403)
						return
					}
					fmt.Fprint(w, quotaBody("codex", 20))
				})
				f.enableSnapshot("1")
				first := a.probe(t.Context())
				time.Sleep(time.Minute)
				if !a.gate.enter(t.Context(), false) {
					t.Fatal("cannot rotate")
				}
				raw, c, err := a.read(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				view := newRotation(raw, c, first)
				a.gate.rotatingAs(view)
				if slow == "side read" {
					view.mu.Lock()
					a.readAgain(view)
					view.mu.Unlock()
					synctest.Wait()
					a.answered(t.Context(), view, notRotated)
					a.look(t.Context(), raw, c)
				} else {
					a.answered(t.Context(), view, notRotated)
					go a.look(t.Context(), raw, c)
					synctest.Wait()
					if !a.probe(t.Context()).denied {
						t.Fatal("expected a refusal during rotation")
					}
				}
				rejected := time.Now().UnixMilli()
				close(release)
				synctest.Wait()
				a.gate.leave()
				time.Sleep(75 * time.Second)
				a.scheduleObservation(t.Context())
				synctest.Wait()
				f.publishSnapshot()
				got := getSnapshot(t, f.pool).Capabilities[0]
				if calls != 3 || got.Status != "missing_permission" || got.ObservedAt != rejected {
					t.Fatal("late GET erased newer rejection")
				}
			})
		})
	}
}
