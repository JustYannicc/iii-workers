package main

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

func TestSnapshotUnchangedWatchAllowsRecovery(t *testing.T) {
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
		first := a.probe(t.Context())
		f.store.refuse.Store(true)
		if _, _, err := a.admit(t.Context(), nil); err == nil {
			t.Fatal("expected refusal")
		}
		f.store.refuse.Store(false)
		time.Sleep(time.Minute)
		go a.probe(t.Context())
		synctest.Wait()
		a.stopObservationUnless(a.vault.mark(first.version))
		close(unblock)
		synctest.Wait()
		f.publishSnapshot()
		if calls != 2 || getSnapshot(t, f.pool).Inventory[0].ObservedAt != time.Now().UnixMilli() {
			t.Fatal("unchanged watch blocked the successful active read")
		}
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 3 {
			t.Fatal("observer did not recover")
		}
	})
}

func TestSnapshotOtherVaultAnswers(t *testing.T) {
	for _, source := range []string{"start", "readiness"} {
		t.Run(source, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var calls int
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					calls++
					fmt.Fprint(w, quotaBody("codex", 10))
				})
				f.enableSnapshot("1")
				initial := a.probe(t.Context())
				f.store.data["one"] = "empty"
				time.Sleep(74 * time.Second)
				if source == "start" {
					if _, err := a.start(t.Context(), session); err != nil {
						t.Fatal(err)
					}
				} else if !a.readable(t.Context(), "") {
					t.Fatal("expected readable empty slot")
				}
				time.Sleep(time.Second)
				a.scheduleObservation(t.Context())
				synctest.Wait()
				f.publishSnapshot()
				if calls != 1 || getSnapshot(t, f.pool).Capabilities[0].ObservedAt != initial.ObservedAt {
					t.Fatal("scheduled read used a superseded credential")
				}
			})
		})
	}
}

func TestSnapshotBusyAfterScheduling(t *testing.T) {
	var calls int
	f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
		calls++
		fmt.Fprint(w, quotaBody("codex", 10))
	})
	f.enableSnapshot("1")
	first := a.probe(t.Context())
	o := a.gate.observer
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	o.permits <- struct{}{}
	o.cancel = cancel
	if !a.gate.enter(t.Context(), false) {
		t.Fatal("admission failed")
	}
	defer a.gate.leave()
	a.observeOnce(ctx, first.version, o.started)
	if calls != 1 || !o.next.IsZero() {
		t.Fatal("started a scheduled read during admission")
	}
}

func TestSnapshotCanceledFollowUp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			w.WriteHeader(403)
		})
		f.enableSnapshot("1")
		version, c, err := a.read(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		a.look(t.Context(), version, c)
		rejected := time.Now().UnixMilli()
		time.Sleep(time.Second)
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		a.transport = transportFunc(func(req *http.Request) (*http.Response, error) {
			if req.Context().Err() == nil {
				t.Error("reused a rejected credential")
				return nil, unavailable
			}
			return nil, req.Context().Err()
		})
		a.look(ctx, version, c)
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		f.publishSnapshot()
		cap := getSnapshot(t, f.pool).Capabilities[0]
		if calls != 1 || cap.Status != "missing_permission" || cap.ObservedAt != rejected {
			t.Fatal("canceled follow-up erased a rejection")
		}
	})
}

func TestSnapshotWatchExitsBeforeDelivery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			fmt.Fprint(w, quotaBody("codex", 10))
		})
		f.enableSnapshot("1")
		a.probe(t.Context())
		f.store.data["one"] = "empty"
		ctx, cancel := context.WithCancel(t.Context())
		go a.poll(ctx, time.Second, time.Now(), make(chan look))
		synctest.Wait()
		cancel()
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 1 {
			t.Fatal("lost a record change when the watch stopped")
		}
	})
}

func TestSnapshotCanceledFailurePause(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, r *http.Request) {
			calls++
			if calls == 2 {
				w.WriteHeader(503)
				<-r.Context().Done()
				return
			}
			fmt.Fprint(w, quotaBody("codex", 10))
		})
		f.enableSnapshot("1")
		a.probe(t.Context())
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if !a.gate.enter(t.Context(), true) {
			t.Fatal("could not begin change")
		}
		a.gate.leave()
		synctest.Wait()
		time.Sleep(75 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 2 {
			t.Fatal("cancellation erased failure pause")
		}
	})
}
