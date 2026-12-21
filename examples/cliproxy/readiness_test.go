package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestReadinessTicket(t *testing.T) {
	f := setup(t)
	ticket := strings.Repeat("b", 64)
	check := func(want int, headers ...string) {
		t.Helper()
		r := httptest.NewRequest("POST", "/vault-ready", nil)
		r.Header.Set("Authorization", "Bearer "+f.key)
		for _, header := range headers {
			r.Header.Add("X-Pool-Probe", header)
		}
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		if w.Code != want || strings.Contains(w.Body.String(), ticket) {
			t.Fatalf("unexpected readiness reply, status %d", w.Code)
		}
	}
	check(200)
	check(503, ticket) // A refused probe cannot fall back to an ordinary read.
	f.store.mu.Lock()
	f.store.wantProbe = ticket
	f.store.mu.Unlock()
	check(503)
	check(503, ticket, ticket)
	check(200, ticket)
}

func TestReadiness(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	s := f.slots["two"]
	s.Service = true
	s.Provider = "gemini-api"
	s.meter = testMeter{}
	request := func(path, key string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", path, nil)
		r.Header.Set("Authorization", "Bearer "+key)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		return w
	}
	for _, path := range []string{"/slots", "/vault-ready", "/accounting"} {
		if request(path, "bad").Code != 403 {
			t.Fatal("unauthenticated read")
		}
	}
	if request("/slots", f.key).Code != 200 || request("/vault-ready", f.key).Code != 503 {
		t.Fatal("missing service grant")
	}
	setKey := func(key string) { f.store.mu.Lock(); defer f.store.mu.Unlock(); f.store.service = key }
	setKey("invalid")
	if f.vaultReady(ctx) {
		t.Fatal("malformed key")
	}
	setKey("service-marker")
	if err := s.enroll(ctx, session); err != nil {
		t.Fatal(err)
	}
	setKey("new-service-marker")
	if f.vaultReady(ctx) {
		t.Fatal("changed grant accepted without re-enrollment")
	}
	if s.enroll(ctx, session) == nil {
		t.Fatal("activation overwritten without retirement")
	}
	f.store.mu.Lock()
	f.store.data["two"] = "empty"
	f.store.mu.Unlock()
	if err := s.enroll(ctx, session); err != nil || !f.vaultReady(ctx) {
		t.Fatal("new enrollment not honored")
	}
	s.MaxStreams++
	if f.vaultReady(ctx) {
		t.Fatal("old activation accepted after configuration change")
	}
	s.MaxStreams--
	a := f.slots["one"]
	if _, err := a.swap(ctx, "empty", credential{Access: "expired", Refresh: "grant", Expires: time.Now().Add(-time.Hour)}, refreshCommit); err != nil {
		t.Fatal(err)
	}
	res := request("/vault-ready", f.key)
	if res.Code != 200 || strings.Contains(res.Body.String(), "marker") || f.grants.Load() != 0 {
		t.Fatal("readiness contacted provider or disclosed key")
	}
	f.store.mu.Lock()
	f.store.data["three"] = f.store.data["one"]
	f.store.mu.Unlock()
	if f.vaultReady(ctx) {
		t.Fatal("foreign envelope")
	}
	f.store.mu.Lock()
	delete(f.store.data, "three")
	f.store.mu.Unlock()
	s.Inactive = true
	setKey("")
	if f.vaultReady(ctx) {
		t.Fatal("retirement not committed")
	}
	f.store.mu.Lock()
	f.store.data["two"] = "empty"
	reads := f.store.keyReads
	f.store.mu.Unlock()
	if !f.vaultReady(ctx) {
		t.Fatal("inactive key required")
	}
	var rows []route
	if json.Unmarshal(request("/accounting", f.key).Body.Bytes(), &rows) != nil || len(rows) != 1 || !rows[0].Inactive || rows[0].Connected || rows[0].Healthy || len(rows[0].Windows) == 0 {
		t.Fatal("lost offline ceilings")
	}
	if s.enroll(ctx, session) == nil || s.probe(ctx).Connected {
		t.Fatal("inactive slot allowed")
	}
	if _, _, err := s.admit(ctx, nil); err == nil {
		t.Fatal("inactive dispatch")
	}
	if f.grants.Load() != 0 || f.hits.Load() != 0 {
		t.Fatal("external calls")
	}
	f.store.mu.Lock()
	if f.store.keyReads != reads {
		t.Fatal("inactive key read")
	}
	f.store.mu.Unlock()
	s.Inactive = false
	setKey("service-marker")
	if !f.vaultReady(ctx) || s.probe(ctx).Connected {
		t.Fatal("old enrollment recovered")
	}
}
