package main

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// The selected request starts first. Its vault read must not keep the peer
// from publishing, and the selected slot must see that update on return.
func TestSharedAdmissionDuringVaultRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		_, a, b, set := sharedCodex(t)
		set(true)
		original := a.vault.client.Transport
		var first atomic.Bool
		waiting, resume := make(chan struct{}), make(chan struct{})
		a.vault.client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
			if first.CompareAndSwap(false, true) {
				close(waiting)
				<-resume
			}
			return original.RoundTrip(r)
		})
		done := make(chan struct{})
		go func() { defer close(done); checkAdmission(t, a, false) }()
		<-waiting
		r := b.probe(t.Context())
		close(resume)
		<-done
		if !r.Healthy || r.usable() {
			t.Fatal("peer did not publish exhaustion")
		}
	})
}

func hammerShared(t *testing.T, a, b *slot, want bool) {
	t.Helper()
	var wg sync.WaitGroup
	var unexpected atomic.Int32
	start := make(chan struct{})
	for _, s := range []*slot{a, b} {
		for range 4 {
			wg.Go(func() {
				<-start
				for range 25 {
					if _, _, err := s.admit(t.Context(), nil); (err == nil) != want {
						unexpected.Add(1)
					}
				}
			})
		}
	}
	close(start)
	wg.Wait()
	if n := unexpected.Load(); n != 0 {
		t.Fatalf("%d unexpected admissions or refusals", n)
	}
}

func TestSharedConcurrentAdmission(t *testing.T) {
	for _, marker := range []string{"empty", "pool-v1.empty." + strings.Repeat("a", 64)} {
		synctest.Test(t, func(t *testing.T) {
			ctx := t.Context()
			positive, zero := quotaBody("codex", 10), quotaBody("codex", 100)
			waiting, resume := make(chan struct{}), make(chan struct{})
			var calls atomic.Int32
			f, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
				if calls.Add(1) == 3 {
					close(waiting)
					<-resume
					fmt.Fprint(w, zero)
					return
				}
				fmt.Fprint(w, positive)
			})
			b.probe(ctx)
			time.Sleep(time.Second)
			a.probe(ctx)
			hammerShared(t, a, b, true)
			time.Sleep(44 * time.Second)
			done := make(chan struct{})
			go func() { defer close(done); b.probe(ctx) }()
			<-waiting
			// A slow peer cannot hold up an otherwise healthy request.
			checkAdmission(t, a, true)
			close(resume)
			<-done
			hammerShared(t, a, b, false)
			var wg sync.WaitGroup
			wg.Go(func() {
				if !b.forget(ctx) {
					t.Error("forget failed")
					return
				}
				f.store.mu.Lock()
				f.store.data[b.Account] = marker
				f.store.mu.Unlock()
				if !b.probe(ctx).empty {
					t.Error("expected confirmed disconnection")
				}
			})
			hammerShared(t, a, b, false)
			wg.Wait()
			hammerShared(t, a, b, false)
			time.Sleep(time.Second)
			a.probe(ctx)
			checkAdmission(t, a, true)
			checkAdmission(t, b, false)
		})
	}
}

func TestSharedRefreshClaimAndCommit(t *testing.T) {
	for _, exhausted := range []bool{false, true} {
		t.Run(fmt.Sprint("exhausted=", exhausted), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				f, a, b, set := sharedCodex(t)
				time.Sleep(time.Second)
				set(exhausted)
				prior := b.probe(ctx)
				if !prior.Healthy || prior.usable() == exhausted {
					t.Fatal("bad initial peer reading")
				}
				time.Sleep(time.Second)
				raw, c, err := b.read(ctx)
				if err != nil || !b.gate.enter(ctx, false) {
					t.Fatal("cannot start refresh")
				}
				view := newRotation(raw, c, prior)
				b.gate.rotatingAs(view)
				b.vault.patient.Transport = b.vault.client.Transport
				claim, commit := make(chan struct{}), make(chan struct{})
				f.store.hold, f.store.commitHold, f.store.commitReached = claim, commit, make(chan struct{})
				done := make(chan struct{})
				go func() {
					defer close(done)
					defer b.gate.leave()
					next, err := b.claim(ctx, raw, c, view)
					if err != nil {
						t.Error("claim failed")
						return
					}
					if _, err := b.commit(ctx, next, c, c, refreshCommit); err != nil {
						t.Error("commit failed")
					}
				}()
				synctest.Wait()
				time.Sleep(time.Second)
				checkAdmission(t, a, !exhausted)
				if exhausted {
					hammerShared(t, a, b, false)
				}
				close(claim)
				<-f.store.commitReached
				checkAdmission(t, a, !exhausted)
				if exhausted {
					hammerShared(t, a, b, false)
				}
				close(commit)
				<-done
				checkAdmission(t, a, !exhausted)
				time.Sleep(time.Second)
				set(false)
				b.probe(ctx)
				hammerShared(t, a, b, true)
			})
		})
	}
}

func TestSharedLateRotationResponse(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		positive, zero := quotaBody("codex", 10), quotaBody("codex", 100)
		pause, resume := make(chan struct{}), make(chan struct{})
		var calls atomic.Int32
		_, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			if calls.Add(1) == 3 {
				close(pause)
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
		<-pause
		b.answered(ctx, view, notRotated)
		b.gate.leave()
		if _, err = b.swap(ctx, raw, c, refreshCommit); err != nil {
			t.Fatal("replacement failed")
		}
		close(resume)
		<-done
		checkAdmission(t, a, true)
	})
}

// A drain's active read can be newer than the slot cache. Neither a
// refused drain nor a cache hit should bring the old balance back.
func TestSharedDrainObservation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		f, a, b, set := sharedCodex(t)
		f.enableSnapshot("1")
		prior := b.probe(ctx)
		raw, c, err := b.read(ctx)
		if err != nil || !b.gate.enter(ctx, false) {
			t.Fatal("cannot start refresh")
		}
		view := newRotation(raw, c, prior)
		b.gate.rotatingAs(view)
		time.Sleep(time.Second)
		set(true)
		view.mu.Lock()
		done := b.readAgain(view)
		view.mu.Unlock()
		<-done
		checkAdmission(t, a, false)
		b.answered(ctx, view, notRotated)
		b.gate.leave()
		if !b.probe(ctx).usable() {
			t.Fatal("control requires the ordinary cache to stay positive")
		}
		hammerShared(t, a, b, false)
	})
}
