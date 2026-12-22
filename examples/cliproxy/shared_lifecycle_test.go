package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// Use fixed resets across probes, including probes of different slots.
func sharedCodex(t *testing.T) (*lab, *slot, *slot, func(bool)) {
	t.Helper()
	positive, zero := quotaBody("codex", 10), quotaBody("codex", 100)
	body := positive
	f, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
	if !a.probe(t.Context()).usable() {
		t.Fatal("bad initial reading")
	}
	return f, a, b, func(exhausted bool) {
		body = positive
		if exhausted {
			body = zero
		}
	}
}

func TestSharedIdlePeer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		_, a, b, _ := sharedCodex(t)
		if !b.probe(t.Context()).usable() {
			t.Fatal("bad peer reading")
		}
		for range 14 {
			time.Sleep(45 * time.Second)
			a.probe(t.Context())
			checkAdmission(t, a, true)
		}
	})
}

func TestSharedUncertainPeer(t *testing.T) {
	for _, exhausted := range []bool{false, true} {
		t.Run(fmt.Sprint("exhausted=", exhausted), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f, a, b, set := sharedCodex(t)
				time.Sleep(time.Second)
				set(exhausted)
				b.probe(t.Context())
				time.Sleep(time.Second)
				f.store.refuse.Store(true)
				if b.probe(t.Context()).Connected {
					t.Fatal("vault failure did not take effect")
				}
				f.store.refuse.Store(false)
				time.Sleep(time.Second)
				checkAdmission(t, a, !exhausted)
			})
		})
	}
}

func TestSharedDeparture(t *testing.T) {
	for _, mode := range []string{"empty", "retired", "replacement", "idle"} {
		t.Run(mode, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f, a, b, set := sharedCodex(t)
				ctx := t.Context()
				time.Sleep(time.Second)
				set(true)
				if r := b.probe(ctx); !r.Healthy || r.usable() {
					t.Fatal("bad exhausted reading")
				}
				checkAdmission(t, a, false)
				set(false)
				switch mode {
				case "empty", "retired":
					if !b.forget(ctx) {
						t.Fatal("forget failed")
					}
					marker := "empty"
					if mode == "retired" {
						marker = "pool-v1.empty." + strings.Repeat("a", 64)
					}
					f.store.data[b.Account] = marker
					if !b.probe(ctx).empty {
						t.Fatal("missing disconnect")
					}
				case "replacement":
					raw, c, err := b.read(ctx)
					if err != nil {
						t.Fatal("missing test slot")
					}
					if _, err = b.swap(ctx, raw, c, signIn); err != nil {
						t.Fatal("replacement failed")
					}
					time.Sleep(time.Second)
					if !b.probe(ctx).usable() {
						t.Fatal("replacement did not read positive")
					}
					checkAdmission(t, b, true)
				}
				checkAdmission(t, a, false)
				time.Sleep(45*time.Second - time.Since(time.UnixMilli(a.reading.ObservedAt)))
				a.probe(ctx)
				checkAdmission(t, a, mode != "idle")
				time.Sleep(16 * time.Second)
				if mode == "idle" {
					checkAdmission(t, a, false)
				}
				time.Sleep(time.Millisecond)
				checkAdmission(t, a, true)
			})
		})
	}
}

func TestSharedReset(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		reset := time.Now().Add(time.Second).Unix()
		body := strings.ReplaceAll(quotaBody("codex", 10), fmt.Sprint(time.Now().Add(time.Hour).Unix()), fmt.Sprint(reset))
		_, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
		a.probe(t.Context())
		body = strings.Replace(body, `"used_percent":10`, `"used_percent":100`, 1)
		b.probe(t.Context())
		checkAdmission(t, a, false)
		time.Sleep(time.Second)
		checkAdmission(t, a, false)
		body = quotaBody("codex", 10)
		a.probe(t.Context())
		checkAdmission(t, a, true)
	})
}

func TestSharedIncompatiblePeer(t *testing.T) {
	for _, source := range []string{"admit", "start", "readiness", "watch"} {
		t.Run(source, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				f, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, quotaBody("codex", 10)) })
				a.probe(t.Context())
				time.Sleep(time.Second)
				b.probe(t.Context())
				checkAdmission(t, a, false)
				checkAdmission(t, b, false)
				for _, c := range f.capabilities(t.Context()) {
					if c.Status != "unknown_quota" {
						t.Fatal("inconsistent reset was hidden")
					}
				}
				if !b.forget(t.Context()) {
					t.Fatal("forget failed")
				}
				f.store.data[b.Account] = "pool-v1.empty." + strings.Repeat("b", 64)
				switch source {
				case "admit":
					checkAdmission(t, b, false)
				case "start":
					if _, err := b.start(t.Context(), session); err != nil {
						t.Fatal("could not start sign-in")
					}
				case "readiness":
					if !b.readable(t.Context(), "") {
						t.Fatal("retired slot unreadable")
					}
				case "watch":
					b.poll(t.Context(), time.Second, time.Now(), make(chan look, 1))
				}
				checkAdmission(t, a, true)
			})
		})
	}
}

func TestSharedPassiveZeroRefusesUntilActiveRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, a, b, set := sharedCodex(t)
		f.enableSnapshot("1")
		b.probe(t.Context())
		time.Sleep(75 * time.Second)
		a.probe(t.Context())
		set(true)
		b.scheduleObservation(t.Context())
		synctest.Wait()
		f.publishSnapshot()
		if getSnapshot(t, f.pool).Inventory[0].Windows[1].Remaining != 0 {
			t.Fatal("passive read did not observe zero")
		}
		checkAdmission(t, a, false)
		// A positive passive read restores nothing.
		set(false)
		time.Sleep(time.Second)
		b.gate.observer.next = time.Time{}
		b.scheduleObservation(t.Context())
		synctest.Wait()
		f.publishSnapshot()
		if getSnapshot(t, f.pool).Inventory[0].Windows[1].Remaining == 0 {
			t.Fatal("passive read did not observe the recovery")
		}
		checkAdmission(t, a, false)
		// An independent active read of the same slot does.
		if !b.probe(t.Context()).usable() {
			t.Fatal("missing active recovery")
		}
		checkAdmission(t, a, true)
	})
}

func TestSharedSuccessiveDepartures(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		positive := quotaBody("codex", 10)
		empty := quotaBody("codex", 100)
		body := positive
		_, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, body) })
		a.probe(ctx)
		replace := func() {
			t.Helper()
			r := b.probe(ctx)
			if !r.Healthy || r.usable() {
				t.Fatal("expected zero")
			}
			raw, c, err := b.read(ctx)
			if err != nil {
				t.Fatal("missing peer")
			}
			if _, err = b.swap(ctx, raw, c, signIn); err != nil {
				t.Fatal("replacement failed")
			}
		}
		time.Sleep(time.Second)
		body = empty
		replace()
		time.Sleep(time.Second)
		body = strings.ReplaceAll(empty, fmt.Sprint(a.reading.Windows[1].ResetAt/1000), fmt.Sprint(time.Now().Add(time.Second).Unix()))
		replace()
		time.Sleep(time.Second)
		// The second reset has passed, the first zero is still fresh.
		checkAdmission(t, a, false)
		time.Sleep(42 * time.Second)
		body = positive
		a.probe(ctx)
		checkAdmission(t, a, true)
	})
}
