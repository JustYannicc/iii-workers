package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

type deadlineRecorder struct {
	*httptest.ResponseRecorder
	deadline time.Time
}

func (w *deadlineRecorder) SetWriteDeadline(t time.Time) error {
	w.deadline = t
	return nil
}

func getSnapshot(t *testing.T, p *pool) snapshot {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), "POST", "/snapshot", nil)
	req.Header.Set("Authorization", "Bearer "+p.key)
	w := &deadlineRecorder{ResponseRecorder: httptest.NewRecorder()}
	start := time.Now()
	p.ServeHTTP(w, req)
	var got snapshot
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Content-Type") != "application/json" ||
		w.deadline.Before(start) || time.Until(w.deadline) > time.Second || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		t.Fatal("invalid snapshot reply", w.Code)
	}
	return got
}

func TestSnapshotBoundary(t *testing.T) {
	f, a := quotaSlot(t, "codex", nil)
	check := func(key, path, body string, want int) {
		t.Helper()
		req := httptest.NewRequest("POST", path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, req)
		if w.Code != want || w.Body.Len() != 0 {
			t.Fatalf("expected empty %d, got %d", want, w.Code)
		}
	}
	if f.enableSnapshot("") != nil || f.enableSnapshot("yes") == nil || a.gate.observer != nil {
		t.Fatal("unexpected opt-in")
	}
	check(f.key, "/snapshot", "", 503)
	if err := f.enableSnapshot("1"); err != nil {
		t.Fatal(err)
	}
	check(f.key, "/snapshot", "", 503)
	f.publishSnapshot()
	check("", "/snapshot", "", 403)
	check(f.key, "/snapshot?probe", "", 403)
	check(f.key, "/snapshot", "{}", 400)
	cold := getSnapshot(t, f.pool)
	if cold.Capabilities[0].Status != "unavailable" || cold.Capabilities[0].ObservedAt != 0 || cold.Inventory[0].Windows == nil {
		t.Fatal("vault-only slot invented a reading")
	}
	a.Models[0].Aliases = []string{strings.Repeat("a", 8<<20)}
	f.publishSnapshot()
	check(f.key, "/snapshot", "", 503)
}

func TestSnapshotIsPassive(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls atomic.Int32
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, r *http.Request) {
			if calls.Add(1) == 1 {
				fmt.Fprint(w, quotaBody("codex", 25))
				return
			}
			<-r.Context().Done()
		})
		f.enableSnapshot("1")
		original := a.probe(t.Context())
		f.publishSnapshot()
		first := getSnapshot(t, f.pool)
		time.Sleep(46 * time.Second)
		now := time.Now()
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		a.scheduleObservation(ctx)
		synctest.Wait()
		if calls.Load() != 2 {
			t.Fatal("no observation in flight")
		}
		if !a.gate.enter(t.Context(), false) {
			t.Fatal("observer took admission gate")
		}
		defer a.gate.leave()
		for _, change := range []bool{false, true} {
			if change {
				a.gate.rotating()
			}
			f.publishSnapshot()
			if got := getSnapshot(t, f.pool); !reflect.DeepEqual(got, first) {
				t.Fatal("reading changed under contention")
			}
			req := httptest.NewRequestWithContext(ctx, "POST", "/snapshot", nil)
			req.Header.Set("Authorization", "Bearer "+f.key)
			cancel()
			w := httptest.NewRecorder()
			f.ServeHTTP(w, req)
			if w.Body.Len() != 0 {
				t.Fatal("wrote after cancellation")
			}
		}
		synctest.Wait()
		if time.Since(now) != 0 || calls.Load() != 2 || f.store.readsOf("one") != 1 || f.store.writes != 1 || !reflect.DeepEqual(a.reading, original) {
			t.Fatal("snapshot waited, contacted a dependency, or changed admission")
		}
	})
}

func TestSnapshotEvidence(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, a := quotaSlot(t, "claude", func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, quotaBody("claude", 25))
		})
		a.Shared = true
		a.Models = append(a.Models, model{Model: "restricted", Aliases: []string{"alias"}, Restriction: json.RawMessage(`{"group":"ops"}`)})
		b := &slot{account: a.account}
		b.Account = "two"
		f.slots[b.Account] = b
		f.enableSnapshot("1")
		r := a.probe(t.Context())
		time.Sleep(time.Second)
		later := time.Now().UnixMilli()
		r.Windows = append([]window{}, r.Windows...)
		for i := range r.Windows {
			r.Windows[i].Remaining--
			r.Windows[i].ObservedAt = later
		}
		r.ObservedAt, r.notRotated = later, true
		b.remember(r)
		a.probe(t.Context())
		time.Sleep(70 * time.Second)
		f.publishSnapshot()
		got := getSnapshot(t, f.pool)
		if len(got.Capabilities) != 2 || len(got.Inventory) != 4 || got.Capabilities[0].ObservedAt != later-1000 ||
			got.Capabilities[1].ObservedAt != later || got.Capabilities[1].Status != "connected" {
			t.Fatal("wrong capability times or count")
		}
		for _, row := range got.Inventory {
			if row.ObservedAt != got.Capabilities[map[string]int{"one": 0, "two": 1}[row.Account]].ObservedAt ||
				row.Windows[0].Remaining != r.Windows[0].Remaining || row.Windows[0].ObservedAt != later-1000 {
				t.Fatal("wrong shared observation")
			}
		}
		b.remember(reading{empty: true})
		emptyAt := time.Now().UnixMilli()
		time.Sleep(time.Second)
		f.publishSnapshot()
		got = getSnapshot(t, f.pool)
		if got.Capabilities[1].Status != "disconnected" || got.Capabilities[1].ObservedAt != emptyAt || got.Capabilities[0].Status != "unknown_quota" || len(got.Inventory[0].Windows) != 0 {
			t.Fatal("missing peer did not withhold shared quota")
		}
	})
}

func TestSnapshotStaticAndMetered(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		inactive := strings.Replace(strings.Replace(geminiSlot, "slot-a", "slot-b", 1), `"service":true`, `"service":true,"inactive":true`, 1)
		inert := `{"provider":"meta","bucket":"unused","account":"slot-c","models":[{"model":"test","aliases":[],"restriction":null}],"maxStreams":1}`
		p, err := configure([]byte("["+geminiSlot+","+inactive+","+inert+"]"), strings.Repeat("a", 64), nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer close(p.slots["slot-a"].report.(reporter))
		p.enableSnapshot("1")
		now := time.Now()
		p.slots["slot-a"].remember(reading{Connected: true, Healthy: true, ObservedAt: now.UnixMilli()})
		time.Sleep(time.Minute)
		ctx, cancel := context.WithCancel(t.Context())
		go p.observeUsage(ctx)
		synctest.Wait()
		cancel()
		got := getSnapshot(t, p)
		for i, status := range []string{"connected", "inactive", "unsupported"} {
			c := got.Capabilities[i]
			if c.Status != status || (i == 0 && (c.ObservedAt != now.UnixMilli() || got.Inventory[i].ObservedAt != c.ObservedAt)) || (i > 0 && c.ObservedAt != time.Now().UnixMilli()) {
				t.Fatal("bad slot evidence", i)
			}
			if i < 2 && (len(got.Inventory[i].Windows) != 8 || got.Inventory[i].Windows[0].ObservedAt != time.Now().UnixMilli()) {
				t.Fatal("missing project or account ceilings")
			}
		}
	})
}

func TestSnapshotEmpty(t *testing.T) {
	f, a := quotaSlot(t, "codex", nil)
	f.enableSnapshot("1")
	f.store.data["one"] = "empty"
	a.probe(t.Context())
	f.publishSnapshot()
	c := getSnapshot(t, f.pool).Capabilities[0]
	if c.Status != "disconnected" || c.ObservedAt <= 0 {
		t.Fatal("missing explicit empty observation")
	}
}

func TestSnapshotWarmupAndInvalidation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var calls int
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			calls++
			fmt.Fprint(w, quotaBody("codex", calls))
		})
		f.enableSnapshot("1")
		initial := a.probe(t.Context())
		time.Sleep(44 * time.Second)
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 1 {
			t.Fatal("duplicated a young reading")
		}
		time.Sleep(time.Second)
		a.stopObservationUnless("empty")
		a.scheduleObservation(t.Context())
		synctest.Wait()
		if calls != 1 {
			t.Fatal("observed a superseded record")
		}
		a.probe(t.Context())
		f.publishSnapshot()
		if calls != 2 || getSnapshot(t, f.pool).Inventory[0].ObservedAt <= initial.ObservedAt {
			t.Fatal("fresh probe did not restore observation")
		}
	})
}
