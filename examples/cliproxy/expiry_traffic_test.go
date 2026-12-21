package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestRefreshUnderTraffic(t *testing.T) {
	if lastProbeLead < 80*time.Second+2*claimDeadline+2*lastReadCap+finishDeadline+expiryFloor || finalWindow-lastProbeLead < 30*time.Second {
		t.Fatal("too little time for the watch, final probe, both claims and commit")
	}
	for _, lifetime := range []time.Duration{time.Hour, 8 * time.Hour, 24 * time.Hour} {
		for _, traffic := range []string{"one hour", "overlapping"} {
			for _, drain := range []time.Duration{90 * time.Second, 2*time.Minute - time.Millisecond} {
				t.Run(fmt.Sprint(lifetime, "/", traffic, "/", drain), func(t *testing.T) {
					synctest.Test(t, func(t *testing.T) {
						runTraffic(t, lifetime, drain, traffic == "overlapping")
					})
				})
			}
		}
	}
}

func runTraffic(t *testing.T, lifetime, drain time.Duration, overlap bool) {
	key := strings.Repeat("a", 64)
	vault, err := newVault("", key, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	lab := &lab{store: &store{data: map[string]string{}}}
	slot := &slot{account: account{Account: "one", Provider: "codex", Bucket: "one"}, vault: vault, watchTimes: defaultWatch}
	vault.client.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		recorder := httptest.NewRecorder()
		lab.store.ServeHTTP(recorder, req)
		return recorder.Result(), nil
	})
	vault.patient.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		if slot.liveCount() > 0 {
			lab.store.refuse.Store(true)
			time.Sleep(drain)
			lab.store.refuse.Store(false)
		}
		if slot.liveCount() > 0 {
			refuseDrains(lab, drainRefusal, "claim")
			defer refuseDrains(lab, "", "")
		}
		return vault.client.Transport.RoundTrip(req)
	})
	slot.transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		recorder := httptest.NewRecorder()
		lab.vendor(recorder, req)
		if req.URL.Path == "/oauth/token" {
			body := strings.Replace(recorder.Body.String(), `"expires_in":3600`, fmt.Sprintf(`"expires_in":%d`, lifetime/time.Second), 1)
			recorder.Body.Reset()
			recorder.Body.WriteString(body)
		}
		return recorder.Result(), nil
	})
	grant := credential{Access: "old", Refresh: "grant", Subject: "fake", Issued: time.Now(), Expires: time.Now().Add(lifetime)}
	if _, err := slot.swap(t.Context(), "empty", grant, signIn); err != nil {
		t.Fatal(err)
	}
	for cycle := range 3 {
		start := grant.Expires.Add(-min(lifetime/2, refreshLead) - time.Minute)
		time.Sleep(time.Until(start))
		cuts := 0
		for lab.grants.Load() == int32(cycle) {
			if time.Until(grant.Expires) <= expiryFloor {
				t.Fatal("held requests ran the credential into its last minute")
			}
			go func() {
				if !slot.probe(t.Context()).usable() {
					t.Error("a probe lost the slot")
				}
			}()
			synctest.Wait()
			if lab.grants.Load() != int32(cycle) {
				break
			}
			if time.Now().Equal(start) || overlap && slot.gate.during() == nil {
				_, release, err := slot.admit(t.Context(), func(error) {
					if time.Until(grant.Expires) > finalWindow {
						t.Error("request ended with time for another drain")
					}
					cuts++
				})
				if err != nil {
					t.Fatal("not admitted between drains", err)
				}
				turn := time.Hour
				if overlap {
					turn = 3 * time.Minute
				}
				time.AfterFunc(turn, func() { release() })
			}
			time.Sleep(time.Minute)
			synctest.Wait()
		}
		if (cuts > 0) != (overlap || lifetime == time.Hour) || slot.liveCount() != 0 {
			t.Fatal("unexpected cuts or remaining holds", cuts, slot.liveCount())
		}
		_, next, err := slot.read(t.Context())
		if err != nil || next.Expires.Sub(next.Issued) < lifetime-time.Second || !next.Issued.Before(grant.Expires.Add(-expiryFloor)) {
			t.Fatal("refresh did not commit before the floor", err)
		}
		grant = next
	}
}
