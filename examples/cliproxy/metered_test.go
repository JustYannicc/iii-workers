package main

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

type testMeter struct{}

func (testMeter) Supports(model string) bool                                  { return model == "example" }
func (testMeter) SameProject(other meteredProvider) bool                      { return true }
func (testMeter) Executor(string, string) (auth.ProviderExecutor, *auth.Auth) { return nil, nil }
func (testMeter) Validate(*http.Request, string, string, []byte) bool         { return false }
func (testMeter) Probe(context.Context, string, http.RoundTripper, string, bool) ([]window, error) {
	now := time.Now().UnixMilli()
	var windows []window
	for _, shared := range []bool{false, true} {
		for kind, unit := range map[string]string{"rate": "requests", "spend": "micros"} {
			windows = append(windows, window{Kind: kind, Unit: unit, Shared: shared, Limit: 100, Remaining: 100, ObservedAt: now, ResetAt: now + 60000, PeriodMs: 60000})
		}
	}
	return windows, nil
}
func TestServiceActivation(t *testing.T) {
	f := setup(t)
	previous := meteredFactory
	defer func() { meteredFactory = previous }()
	a := f.slots["one"]
	a.account = account{Account: "service", Provider: "gemini-api", Bucket: "shared", Shared: true, Service: true, Models: []model{{Model: "example", Aliases: []string{}, Restriction: json.RawMessage("null")}}, Metered: json.RawMessage("{}"), MaxStreams: 1}
	meter := testMeter{}
	data, _ := json.Marshal([]account{a.account})
	meterFactory := func(string, string, json.RawMessage) (meteredProvider, error) { return meter, nil }
	meteredFactory = nil
	if _, err := configure(data, f.key, a.vault, a.transport); err == nil {
		t.Fatal("missing provider")
	}
	meteredFactory = meterFactory
	p, err := configure(data, f.key, a.vault, a.transport)
	if err != nil {
		t.Fatal(err)
	}
	a = p.slots["service"]
	setKey := func(k string) { f.store.mu.Lock(); defer f.store.mu.Unlock(); f.store.service = k }
	ctx := t.Context()
	if a.enroll(ctx, session) == nil {
		t.Fatal("no grant")
	}
	setKey("synthetic-one")
	if a.probe(ctx).Connected || a.enroll(ctx, "") == nil {
		t.Fatal("implicit activation")
	}
	if _, err = a.start(ctx, session); err == nil {
		t.Fatal("OAuth fallback")
	}
	if err = a.enroll(ctx, session); err != nil || !a.probe(ctx).usable() {
		t.Fatal("enroll")
	}
	if _, err = a.authorize(ctx); err != nil {
		t.Fatal("activation lost")
	}
	setKey("synthetic-two")
	if _, err = a.authorize(ctx); err == nil {
		t.Fatal("key changed")
	}
	if err = a.enroll(ctx, session); err != nil || !a.probe(ctx).usable() {
		t.Fatal("renew")
	}
	a.MaxStreams++
	if a.probe(ctx).Connected {
		t.Fatal("changed config")
	}
	a.MaxStreams--
	setKey("")
	if a.probe(ctx).Connected {
		t.Fatal("revoked grant")
	}
}
