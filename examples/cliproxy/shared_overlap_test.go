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
	for _, scenario := range []string{"claim", "unconfirmed", "refused", "refused-tie", "refused-late-positive"} {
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
				} else if scenario == "unconfirmed" {
					b.answered(ctx, view, unconfirmed)
					b.gate.leave()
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
				if !r.Healthy || r.usable() != (scenario == "refused-late-positive" || scenario == "unconfirmed") {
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

// Readiness can read a vacancy before a new sign-in and return after
// the new credential reports zero. It must not retire that credential.
func TestSharedDelayedVacancy(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		f, a, b, set := sharedCodex(t)
		raw, c, err := b.read(ctx)
		if err != nil || raw == "" {
			t.Fatal("missing peer")
		}
		time.Sleep(44 * time.Second)
		f.store.data[b.Account] = "empty"
		original := b.vault.client.Transport
		var first atomic.Bool
		waiting, resume := make(chan struct{}), make(chan struct{})
		b.vault.client.Transport = transportFunc(func(r *http.Request) (*http.Response, error) {
			response, err := original.RoundTrip(r)
			if first.CompareAndSwap(false, true) {
				close(waiting)
				<-resume
			}
			return response, err
		})
		done := make(chan bool, 1)
		go func() { done <- b.readable(ctx, "") }()
		<-waiting
		if _, err = b.swap(ctx, "empty", c, signIn); err != nil {
			t.Fatal("replacement failed")
		}
		set(true)
		b.probe(ctx)
		time.Sleep(time.Second)
		set(false)
		a.probe(ctx)
		checkAdmission(t, a, false)
		close(resume)
		if !<-done {
			t.Fatal("vacancy was not received")
		}
		checkAdmission(t, a, false)
	})
}
