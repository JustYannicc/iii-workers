package main

import (
	"net/http"
	"testing"
	"time"
)

const offeredID = "00000000-1234-4abc-8abc-123456789abc"

func TestGatewayOnlyDrain(t *testing.T) {
	for _, scenario := range []string{"final", "early", "legacy gateway", "malformed", "wrong refusal", "takeover"} {
		t.Run(scenario, func(t *testing.T) {
			left := finalWindow
			if scenario == "early" {
				left = 10 * time.Minute
			}
			fixture, slot := trafficSlot(t, left)
			before := fixture.grants.Load()
			claims := 0
			transport := slot.vault.patient.Transport
			slot.vault.patient.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
				claims++
				if slot.liveCount() != 0 || req.Header.Get("X-Pool-Step") != "claim" {
					t.Fatal("unexpected hold or operation")
				}
				flag := req.Header.Get(finalRetryHeader)
				switch claims {
				case 1:
					if flag != "" {
						t.Fatal("first claim carried a retry")
					}
					body := drainRefusal
					if scenario == "wrong refusal" {
						body = "{}"
					}
					refuseDrains(fixture.lab, body, "claim")
				case 2:
					if flag != offeredID || slot.gate.during() == nil {
						t.Fatal("retry did not echo the offer under the gate")
					}
					if scenario != "takeover" {
						refuseDrains(fixture.lab, "", "")
					}
				default:
					t.Fatal("more than one retry")
				}
				response, err := transport.RoundTrip(req)
				if err == nil && claims == 1 && scenario != "legacy gateway" {
					response.Header.Set(finalRetryHeader, offeredID)
					if scenario == "malformed" {
						response.Header.Add(finalRetryHeader, "another")
					}
				}
				return response, err
			})
			reading := slot.probe(t.Context())
			want := 1
			if scenario == "final" || scenario == "takeover" {
				want = 2
			}
			if claims != want || (fixture.grants.Load() == before+1) != (scenario == "final") {
				t.Fatal("unexpected claims or exchanges", claims, fixture.grants.Load()-before)
			}
			if scenario == "early" && !slot.claimAfter.Equal(timeForFinalProbe(t, slot)) {
				t.Fatal("gateway-only hold missed the final probe")
			}
			if scenario == "takeover" && (!reading.notRotated || !reading.usable()) {
				t.Fatal("a refused retry lost the old reading")
			}
		})
	}
}

func TestNoRetryHeaderOutsideTheClaim(t *testing.T) {
	fixture, slot := trafficSlot(t, finalWindow)
	plain := slot.vault.client.Transport
	slot.vault.client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get(finalRetryHeader) != "" {
			t.Error("retry id escaped to a read or commit")
		}
		return plain.RoundTrip(req)
	})
	patient := slot.vault.patient.Transport
	slot.vault.patient.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get(finalRetryHeader) == "" {
			refuseDrains(fixture.lab, drainRefusal, "claim")
			defer refuseDrains(fixture.lab, "", "")
		}
		response, err := patient.RoundTrip(req)
		if err == nil {
			response.Header.Set(finalRetryHeader, offeredID)
		}
		return response, err
	})
	before := fixture.grants.Load()
	if !slot.probe(t.Context()).usable() || fixture.grants.Load() != before+1 {
		t.Fatal("expected one refresh, got", fixture.grants.Load()-before)
	}
}
