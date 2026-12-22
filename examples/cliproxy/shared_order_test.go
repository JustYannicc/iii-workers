package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// The provider response can be dated before another one yet reach the
// group after it. Exercise both publication orders with the same samples.
func TestSharedOverlappingBalances(t *testing.T) {
	for _, shortZero := range []bool{false, true} {
		for _, first := range []bool{false, true} {
			t.Run(fmt.Sprintf("short-zero=%t/side-first=%t", shortZero, first), func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					_, a, b, _ := sharedCodex(t)
					side, ordinary := b.beginObservation(), b.beginObservation()
					sample := func(body string) reading {
						at := time.Now().UnixMilli()
						windows, _ := b.windows([]byte(body), at)
						if len(windows) != 2 {
							t.Fatal("invalid observation")
						}
						return reading{Connected: true, Healthy: true, ObservedAt: at, Windows: windows}
					}
					week := sample(quotaBody("codex", 100))
					time.Sleep(time.Millisecond)
					other := sample(quotaBody("codex", 10))
					if shortZero {
						other.Windows[0].Remaining = 0
						other.Windows[0].ResetAt = time.Now().Add(time.Second).UnixMilli()
					}
					if first {
						b.quota.publish(side.active, other)
					}
					b.quota.publish(ordinary.active, week)
					if !first {
						b.quota.publish(side.active, other)
					}
					checkAdmission(t, a, false)
					time.Sleep(time.Second)
					checkAdmission(t, a, false)
					// A read started after both publications can replace both.
					positive := sample(quotaBody("codex", 10))
					for i := range positive.Windows {
						positive.Windows[i].ResetAt = a.reading.Windows[i].ResetAt
					}
					b.quota.publish(b.beginObservation().active, positive)
					checkAdmission(t, a, true)
				})
			})
		}
	}
}

func TestSharedVacancyReadAlreadyStarted(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		f, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, quotaBody("codex", 10)) })
		a.probe(ctx)
		time.Sleep(time.Second)
		b.probe(ctx)
		checkAdmission(t, a, false)
		original := b.vault.client.Transport
		waiting, resume := make(chan struct{}), make(chan struct{})
		b.vault.client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
			close(waiting)
			<-resume
			return original.RoundTrip(r)
		})
		done := make(chan bool, 1)
		go func() { done <- b.readable(ctx, "") }()
		<-waiting
		if !b.forget(ctx) {
			t.Fatal("forget failed")
		}
		f.store.data[b.Account] = "pool-v1.empty." + strings.Repeat("a", 64)
		close(resume)
		if !<-done {
			t.Fatal("vacancy not received")
		}
		b.vault.client.Transport = original
		checkAdmission(t, a, true)
	})
}

func TestSharedLostReplacementReply(t *testing.T) {
	for _, forgotten := range []bool{false, true} {
		t.Run(fmt.Sprint("forgotten=", forgotten), func(t *testing.T) {
			lostReplacementReply(t, forgotten)
		})
	}
}

// The writer can exclude the slot after a lost sign-in reply and before it
// clears the record. A probe in that gap still reads the replacement.
func lostReplacementReply(t *testing.T, forgotten bool) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		_, a, b, set := sharedCodex(t)
		time.Sleep(time.Second)
		set(true)
		b.probe(ctx)
		checkAdmission(t, a, false)
		raw, c, err := b.read(ctx)
		if err != nil {
			t.Fatal("missing peer")
		}
		original := b.vault.client.Transport
		b.vault.client.Transport = withoutReply(original)
		if _, err := b.swap(ctx, raw, c, signIn); err != unconfirmed {
			t.Fatal("expected missing reply")
		}
		b.vault.client.Transport = original
		if forgotten && !b.forget(ctx) {
			t.Fatal("cannot forget")
		}
		time.Sleep(time.Second)
		set(false)
		if !b.probe(ctx).usable() {
			t.Fatal("replacement not applied")
		}
		checkAdmission(t, b, true)
		checkAdmission(t, a, false)
		time.Sleep(43 * time.Second)
		a.probe(ctx)
		checkAdmission(t, a, true)
	})
}
