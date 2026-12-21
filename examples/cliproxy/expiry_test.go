package main

import (
	"fmt"
	"net/http"
	"sync"
	"testing"
	"time"
)

func trafficSlot(t *testing.T, left time.Duration) (*watchLab, *slot) {
	t.Helper()
	fixture := watchSetup(t, defaultWatch)
	slot := fixture.slots["one"]
	plant(t, slot, "old", time.Time{}, left)
	raw, cred, err := slot.read(t.Context())
	if err != nil || !slot.look(t.Context(), raw, cred).usable() {
		t.Fatal("no initial reading")
	}
	return fixture, slot
}

func TestFinalDrain(t *testing.T) {
	for _, early := range []bool{false, true} {
		t.Run(fmt.Sprintf("before_output=%t", early), func(t *testing.T) {
			fixture, slot := trafficSlot(t, finalWindow)
			fixture.up.early = early
			provider := slot.transport
			slot.transport = transportFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.Path == "/oauth/token" {
					view := slot.gate.during()
					view.mu.Lock()
					open := view.open
					view.mu.Unlock()
					if open {
						t.Error("the retry left the old credential open during exchange")
					}
				}
				return provider.RoundTrip(req)
			})
			release := sync.OnceFunc(func() { close(fixture.up.release) })
			defer release()
			_, other := fixture.open(t, "two")
			_, first := fixture.open(t, "one")
			_, second := fixture.open(t, "one")
			grants := fixture.grants.Load()
			client := slot.vault.patient
			transport := client.Transport
			attempts := 0
			client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
				attempts++
				view := slot.gate.during()
				if view == nil || req.Header.Get("X-Pool-Step") != "claim" {
					t.Fatal("the slot reopened between claims")
				}
				if _, _, err := slot.admit(t.Context(), nil); err == nil {
					t.Fatal("a new request slipped into the drain")
				}
				if shown := slot.probe(t.Context()); !shown.usable() || shown.ObservedAt != view.current().ObservedAt {
					t.Fatal("a waiting claim lost or redated its reading")
				}
				switch attempts {
				case 1:
					if slot.liveCount() != 2 {
						t.Fatal("requests cut before the drain timed out")
					}
					refuseDrains(fixture.lab, drainRefusal, "claim")
				case 2:
					if slot.liveCount() != 0 || !view.current().notRotated {
						t.Fatal("retry before the refused drain released its requests")
					}
					refuseDrains(fixture.lab, "", "")
				default:
					t.Fatal("extra retry")
				}
				return transport.RoundTrip(req)
			})
			if !slot.probe(t.Context()).usable() || attempts != 2 || fixture.grants.Load() != grants+1 {
				t.Fatal("did not refresh exactly once after the drain")
			}
			for _, done := range []chan answer{first, second} {
				if !fixture.ending(t).gone {
					t.Fatal("the provider request was not cancelled")
				}
				if !early {
					broken(t, done)
				} else if result := <-done; result.err == nil || result.err.Error() != "status 502" {
					t.Fatal("expected a 502 before output", result.err)
				}
			}
			if fixture.said.String() != "pool-proxy: ended live requests on slot one: refresh\n" {
				t.Fatal("the slot was not cut exactly once", fixture.said.String())
			}
			release()
			if fixture.ending(t).gone {
				t.Fatal("another slot was cut")
			}
			clean(t, other)
		})
	}
}

func TestOnlyAFinalDrainTimeoutCuts(t *testing.T) {
	for _, scenario := range []string{"outside window", "other conflict", "shutdown"} {
		t.Run(scenario, func(t *testing.T) {
			left := finalWindow
			if scenario == "outside window" {
				left += time.Second * 10
			}
			fixture, slot := trafficSlot(t, left)
			release := sync.OnceFunc(func() { close(fixture.up.release) })
			defer release()
			_, done := fixture.open(t, "one")
			refuseDrains(fixture.lab, drainRefusal, "claim")
			switch scenario {
			case "other conflict":
				refuseDrains(fixture.lab, `{"status":"not_rotated","reason":"other"}`, "claim")
			case "shutdown":
				slot.rotations = &rotations{}
				transport := slot.vault.patient.Transport
				slot.vault.patient.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
					res, err := transport.RoundTrip(req)
					slot.rotations.stopClaims()
					return res, err
				})
			}
			slot.probe(t.Context())
			if slot.liveCount() != 1 || fixture.said.String() != "" {
				t.Fatal("cut a request without a retryable final timeout")
			}
			if scenario == "outside window" && !slot.claimAfter.Equal(timeForFinalProbe(t, slot)) {
				t.Fatal("ordinary backoff skipped the last safe probe")
			}
			release()
			clean(t, done)
		})
	}
}

func timeForFinalProbe(t *testing.T, slot *slot) time.Time {
	t.Helper()
	_, grant, err := slot.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return grant.Expires.Add(-lastProbeLead)
}

func TestAdmissionDuringBackoffReservesTheFinalProbe(t *testing.T) {
	fixture, slot := trafficSlot(t, 10*time.Minute)
	refuseDrains(fixture.lab, drainRefusal, "claim")
	slot.probe(t.Context())
	latest := timeForFinalProbe(t, slot)
	if !slot.claimAfter.After(latest) {
		t.Fatal("idle slot lost its ordinary backoff")
	}
	_, release, err := slot.admit(t.Context(), func(error) {})
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if !slot.claimAfter.Equal(latest) {
		t.Fatal("a request admitted during backoff can miss the final drain")
	}
}

func TestRequestFinishesAsTimeoutArrives(t *testing.T) {
	fixture, slot := trafficSlot(t, finalWindow)
	_, release, err := slot.admit(t.Context(), func(error) { t.Error("cut a finished request") })
	if err != nil {
		t.Fatal(err)
	}
	refuseDrains(fixture.lab, drainRefusal, "claim")
	transport := slot.vault.patient.Transport
	slot.vault.patient.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		response, err := transport.RoundTrip(req)
		if err == nil && response.StatusCode == http.StatusConflict {
			release()
			refuseDrains(fixture.lab, "", "")
		}
		return response, err
	})
	before := fixture.grants.Load()
	if !slot.probe(t.Context()).usable() || fixture.grants.Load() != before+1 {
		t.Fatal("a request completing in transit reopened admission instead of retrying")
	}
}

func TestFinalRetryStillNeedsTheVault(t *testing.T) {
	fixture, slot := trafficSlot(t, finalWindow)
	defer close(fixture.up.release)
	_, done := fixture.open(t, "one")
	before, grants := storedRecord(fixture.lab), fixture.grants.Load()
	refuseDrains(fixture.lab, drainRefusal, "claim")
	fixture.store.mu.Lock()
	writes := fixture.store.writes
	fixture.store.mu.Unlock()
	shown := slot.probe(t.Context())
	broken(t, done)
	if !shown.usable() || !shown.notRotated || storedRecord(fixture.lab) != before || fixture.grants.Load() != grants {
		t.Fatal("a refused retry changed or lost the credential")
	}
	fixture.store.mu.Lock()
	defer fixture.store.mu.Unlock()
	if fixture.store.writes != writes+2 {
		t.Fatal("the final drain must retry exactly once")
	}
}
