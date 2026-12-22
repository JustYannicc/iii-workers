package main

import (
	"errors"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// A zero is replaced by another just before expiry. Admission must not
// age the first view past expiry without observing its replacement.
func TestSharedClockDuringUpdate(t *testing.T) {
	for _, exhausted := range []bool{false, true} {
		t.Run(fmt.Sprint("exhausted=", exhausted), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				_, a, b, set := sharedCodex(t)
				set(exhausted)
				b.probe(ctx)
				time.Sleep(45 * time.Second)
				set(false)
				a.probe(ctx)
				set(exhausted)
				time.Sleep(14 * time.Second)
				var once sync.Once
				a.clock = &readingClock{now: func() time.Time {
					once.Do(func() {
						if r := b.probe(ctx); !r.Healthy || r.usable() == exhausted {
							t.Fatal("missing peer update")
						}
						time.Sleep(2 * time.Second)
					})
					return time.Now()
				}}
				checkAdmission(t, a, !exhausted)
			})
		})
	}
}

func withoutReply(original http.RoundTripper) http.RoundTripper {
	return transportFunc(func(r *http.Request) (*http.Response, error) {
		res, err := original.RoundTrip(r)
		if err != nil {
			return nil, err
		}
		res.Body.Close()
		return nil, unavailable
	})
}

func TestSharedFailedSignInThenUnconfirmedClaim(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		f, a, b, set := sharedCodex(t)
		raw, c, err := b.read(ctx)
		if err != nil {
			t.Fatal("missing peer")
		}
		f.store.denied = true
		if _, err = b.swap(ctx, raw, c, signIn); err != unconfirmed {
			t.Fatal("expected rejected sign-in")
		}
		f.store.denied = false
		set(true)
		b.probe(ctx)
		time.Sleep(45 * time.Second)
		set(false)
		a.probe(ctx)
		checkAdmission(t, a, false)
		b.vault.patient.Transport = withoutReply(b.vault.client.Transport)
		if _, err = b.swap(ctx, raw, credential{Subject: c.Subject}, refreshClaim); err != unconfirmed {
			t.Fatal("expected missing claim reply")
		}
		if b.probe(ctx).Healthy {
			t.Fatal("claim cannot serve")
		}
		checkAdmission(t, a, false)
	})
}

func TestSharedLostRefreshReply(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		positive, zero := quotaBody("codex", 10), quotaBody("codex", 100)
		waiting, resume := make(chan struct{}), make(chan struct{})
		var calls atomic.Int32
		_, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			if calls.Add(1) == 3 {
				close(waiting)
				<-resume
				fmt.Fprint(w, zero)
				return
			}
			fmt.Fprint(w, positive)
		})
		a.probe(ctx)
		prior := b.probe(ctx)
		raw, c, err := b.read(ctx)
		if err != nil || !b.gate.enter(ctx, false) {
			t.Fatal("cannot start refresh")
		}
		view := newRotation(raw, c, prior)
		b.gate.rotatingAs(view)
		view.mu.Lock()
		done := b.readAgain(view)
		view.mu.Unlock()
		<-waiting
		original := b.vault.client.Transport
		b.vault.patient.Transport = original
		claim, err := b.claim(ctx, raw, c, view)
		if err != nil {
			t.Fatal("claim failed")
		}
		b.vault.client.Transport = withoutReply(original)
		_, err = b.commit(ctx, claim, c, c, refreshCommit)
		b.vault.client.Transport = original
		b.gate.leave()
		if err != unconfirmed {
			t.Fatal("expected missing commit reply")
		}
		time.Sleep(time.Millisecond)
		if !b.probe(ctx).usable() {
			t.Fatal("replacement not read")
		}
		close(resume)
		<-done
		// Neither cached reading is newer than the late zero.
		checkAdmission(t, a, false)
		checkAdmission(t, b, false)
		time.Sleep(45 * time.Second)
		a.probe(ctx)
		b.probe(ctx)
		checkAdmission(t, a, true)
		checkAdmission(t, b, true)
	})
}

func TestSharedClockRepeatedUpdates(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		_, a, b, _ := sharedCodex(t)
		peer := b.probe(t.Context())
		calls := 0
		a.clock = &readingClock{now: func() time.Time {
			calls++
			b.quota.publish(b.beginObservation().active, peer)
			return time.Now()
		}}
		_, _, err := a.admit(t.Context(), nil)
		if refused, ok := errors.AsType[quotaRefusal](err); !ok || refused.wait != 1 {
			t.Fatal("contention should ask for a short wait")
		}
		if calls != 2 {
			t.Fatal("unexpected admission retries")
		}
		a.clock = nil
		checkAdmission(t, a, true)
	})
}
