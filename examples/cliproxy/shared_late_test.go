package main

import (
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// B's detached usage read on its old credential returns after B's record
// changed. A late answer never raises what the group believes, but a late
// zero bounds every reading older than it until that slot reads again.
func TestSharedLateOldCredentialRead(t *testing.T) {
	positive, zero := quotaBody("codex", 10), quotaBody("codex", 100)
	for _, c := range []struct {
		name, late, after string
		operation         mutation
	}{
		{"zero after refresh", zero, positive, refreshCommit},
		{"positive after refresh", positive, zero, refreshCommit},
		{"zero after another account signs in", zero, positive, signIn},
	} {
		t.Run(c.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				body := positive
				pause, resume := make(chan struct{}), make(chan struct{})
				var calls atomic.Int32
				_, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					if calls.Add(1) == 3 {
						close(pause)
						<-resume
						fmt.Fprint(w, c.late)
						return
					}
					fmt.Fprint(w, body)
				})
				a.probe(ctx)
				prior := b.probe(ctx)
				raw, old, err := b.read(ctx)
				if err != nil || !b.gate.enter(ctx, false) {
					t.Fatal("cannot start refresh")
				}
				view := newRotation(raw, old, prior)
				b.gate.rotatingAs(view)
				view.mu.Lock()
				done := b.readAgain(view)
				view.mu.Unlock()
				<-pause
				b.answered(ctx, view, notRotated)
				b.gate.leave()
				next := old
				if c.operation == signIn {
					next.Subject = "other"
				}
				if _, err = b.swap(ctx, raw, next, c.operation); err != nil {
					t.Fatal("replacement failed")
				}
				time.Sleep(time.Millisecond)
				body = c.after
				if r := b.probe(ctx); !r.Healthy || r.usable() != (c.after == positive) {
					t.Fatal("replacement not read")
				}
				time.Sleep(time.Millisecond)
				close(resume)
				<-done
				checkAdmission(t, a, false)
				// The sidecar cannot tell another account from a refresh of the
				// same one, so B's own older reading is bounded the same way.
				checkAdmission(t, b, false)
				time.Sleep(45 * time.Second)
				body = positive
				a.probe(ctx)
				b.probe(ctx)
				checkAdmission(t, a, true)
				checkAdmission(t, b, true)
			})
		})
	}
}
