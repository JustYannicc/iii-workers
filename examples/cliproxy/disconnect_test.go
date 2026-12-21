package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestDisconnectedVersion(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	put := func(raw string) { f.store.mu.Lock(); defer f.store.mu.Unlock(); f.store.data["one"] = raw }
	marker := "pool-v1.empty." + strings.Repeat("a", 64)
	for _, raw := range []string{marker + "\n", marker + "0", marker[:len(marker)-1], strings.ToUpper(marker), strings.Replace(marker, "empty", "commit", 1), strings.Replace(marker, "v1", "v2", 1)} {
		if _, _, err := a.decodeRecord(raw); err == nil {
			t.Fatal("invalid version accepted")
		}
	}
	service := &slot{meter: testMeter{}, vault: a.vault}
	if _, _, err := service.decodeRecord(marker); err == nil {
		t.Fatal("subscription marker accepted on a service")
	}
	old := startOver(t, f, "one", session)
	sibling := startOver(t, f, "two", otherSession)
	code, body := f.post("/sign-in/forget", "one", "{}")
	wantAnswer(t, "forget", code, body, 204)
	wantPending(t, f, "one", false)
	wantPending(t, f, "two", true)
	put(marker)
	code, body = f.post("/complete", "one", completeBody(session, old))
	wantAnswer(t, "cancelled", code, body, 409)
	if !f.vaultReady(t.Context()) {
		t.Fatal("unreadable after clear")
	}
	caps := f.capabilities(t.Context())
	if caps[0].Status != "admin_disconnected" || caps[0].Method != "loopback" {
		t.Fatal("missing disconnect reason")
	}
	first := startOver(t, f, "one", session)
	if a.pending.Load().version != marker {
		t.Fatal("lost version")
	}
	put("pool-v1.empty." + strings.Repeat("b", 64))
	code, body = f.post("/complete", "one", completeBody(session, first))
	wantAnswer(t, "stale login", code, body, 409)
	if f.grants.Load() != 0 {
		t.Fatal("stale exchange")
	}
	code, body = f.post("/complete", "two", completeBody(otherSession, sibling))
	wantAnswer(t, "sibling", code, body, 204)
	loginSlot(t, a)
	if f.grants.Load() != 2 {
		t.Fatal("unexpected exchanges")
	}
}

func TestForgetWaitsForChange(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	startOver(t, f, "one", session)
	if !a.gate.enter(t.Context(), true) {
		t.Fatal("no gate")
	}
	done := make(chan bool, 1)
	go func() { done <- a.forget(t.Context()) }()
	a.gate.leave()
	if !<-done || a.pending.Load() != nil {
		t.Fatal("pending login survived")
	}
}

func TestForgetJoinsQuotaReads(t *testing.T) {
	for _, scheduled := range []bool{false, true} {
		t.Run(fmt.Sprint("scheduled=", scheduled), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var calls int
				release := make(chan struct{})
				cancelled := make(chan struct{})
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, req *http.Request) {
					calls++
					if calls == 2 {
						<-req.Context().Done()
						close(cancelled)
						<-release
					}
					fmt.Fprint(w, quotaBody("codex", 20))
				})
				f.enableSnapshot("1")
				first := a.probe(t.Context())
				time.Sleep(time.Minute)
				var view *rotation
				if scheduled {
					a.scheduleObservation(t.Context())
				} else {
					if !a.gate.enter(t.Context(), false) {
						t.Fatal("cannot rotate")
					}
					raw, c, err := a.read(t.Context())
					if err != nil {
						t.Fatal(err)
					}
					view = newRotation(raw, c, first)
					a.gate.rotatingAs(view)
					go a.whileRotating(t.Context(), view)
					synctest.Wait()
					a.answered(t.Context(), view, notRotated)
					a.gate.leave()
				}
				synctest.Wait()
				if calls != 2 {
					t.Fatal("read did not start")
				}
				done := make(chan bool, 1)
				go func() { done <- a.forget(t.Context()) }()
				synctest.Wait()
				select {
				case <-cancelled:
				default:
					t.Fatal("read still running")
				}
				if len(done) != 0 {
					t.Fatal("acknowledged before transport stopped")
				}
				close(release)
				if !<-done {
					t.Fatal("forget failed")
				}
				if view != nil {
					time.Sleep(time.Minute)
					a.whileRotating(t.Context(), view)
				}
				if calls != 2 {
					t.Fatal("stale view started another read")
				}
			})
		})
	}
}
