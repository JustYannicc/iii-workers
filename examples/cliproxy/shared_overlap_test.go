package main

import (
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// The rotation accepts the side read until the final read finishes.
// After a refused drain it can even overlap a new ordinary probe.
func TestSharedOverlappingUsageReads(t *testing.T) {
	for _, scenario := range []string{"claim", "refused", "refused-tie", "refused-late-positive"} {
		t.Run(scenario, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				ctx := t.Context()
				positive, zero := quotaBody("codex", 10), quotaBody("codex", 100)
				started, release := make(chan struct{}), make(chan struct{})
				last, resume := make(chan struct{}), make(chan struct{})
				var calls atomic.Int32
				_, a, b := sharedPair(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					body := positive
					switch calls.Add(1) {
					case 3:
						close(started)
						<-release
						if scenario != "refused-late-positive" {
							body = zero
						}
					case 4:
						if scenario == "claim" {
							close(last)
							<-resume
						}
						if scenario == "refused-late-positive" {
							body = zero
						}
					}
					fmt.Fprint(w, body)
				})
				prior := b.probe(ctx)
				a.probe(ctx)
				raw, c, err := b.read(ctx)
				if err != nil || !b.gate.enter(ctx, false) {
					t.Fatal("cannot start refresh")
				}
				view := newRotation(raw, c, prior)
				b.gate.rotatingAs(view)
				time.Sleep(45 * time.Second)
				result := make(chan reading, 1)
				go func() { result <- b.probe(ctx) }()
				<-started
				finished := make(chan struct{})
				if scenario == "claim" {
					b.vault.patient.Transport = b.vault.client.Transport
					go func() {
						defer close(finished)
						if _, err := b.claim(ctx, raw, c, view); err != nil {
							t.Error("claim failed")
						}
					}()
					<-last
				} else {
					b.answered(ctx, view, notRotated)
					b.look(ctx, raw, c)
					b.gate.leave()
					if scenario != "refused-tie" {
						time.Sleep(time.Millisecond)
					}
				}
				close(release)
				r := <-result
				if !r.Healthy || r.usable() != (scenario == "refused-late-positive") {
					t.Error("wrong active rotation result")
				}
				checkAdmission(t, a, false)
				if scenario == "claim" {
					close(resume)
					<-finished
					b.gate.leave()
				}
			})
		})
	}
}
