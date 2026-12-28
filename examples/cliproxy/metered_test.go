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

func (testMeter) ValidKey(key string) bool { return key != "" && key != "invalid" }

func (testMeter) Supports(model string) bool                                  { return model == "example" }
func (testMeter) SameProject(other meteredProvider) bool                      { return true }
func (testMeter) Executor(string, string) (auth.ProviderExecutor, *auth.Auth) { return nil, nil }
func (testMeter) Validate(*http.Request, string, string, []byte) bool         { return false }
func (m testMeter) Probe(_ context.Context, _ string, _ http.RoundTripper, _ string, _ bool, at time.Time) ([]window, error) {
	return m.Windows("", at), nil
}
func (testMeter) Windows(_ string, at time.Time) []window {
	now := at.UnixMilli()
	var windows []window
	for _, shared := range []bool{false, true} {
		for kind, unit := range map[string]string{"rate": "requests", "spend": "micros"} {
			windows = append(windows, window{Kind: kind, Unit: unit, Shared: shared, Limit: 100, Remaining: 100, ObservedAt: now, ResetAt: now + 60000, PeriodMs: 60000})
		}
	}
	return windows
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
	other := a.account
	other.Account = "second"
	other.Bucket = "another"
	split, _ := json.Marshal([]account{a.account, other})
	if _, e := configure(split, f.key, a.vault, a.transport); e == nil {
		t.Fatal("multiple budgets for one project")
	}
	rows := p.inventory(t.Context())
	if len(rows) != 1 || rows[0].Healthy || rows[0].Connected || rows[0].QuotaScope != "shared" || len(rows[0].Windows) != 4 {
		t.Fatal("disconnected ceilings")
	}
	whyOut := func() string {
		why, _ := p.inventory(t.Context())[0].whyOut()
		return why
	}
	if why := whyOut(); why != notRead {
		t.Fatalf("a slot without a key: %q", why)
	}
	setKey := func(k string) { f.store.mu.Lock(); defer f.store.mu.Unlock(); f.store.service = k }
	ctx := t.Context()
	if a.enroll(ctx, session) == nil {
		t.Fatal("no grant")
	}
	setKey("synthetic-one")
	if why := whyOut(); why != neverSignedIn {
		t.Fatalf("a slot without an activation: %q", why)
	}
	if a.probe(ctx).Connected || a.enroll(ctx, "") == nil {
		t.Fatal("implicit activation")
	}
	if _, err = a.start(ctx, session); err == nil {
		t.Fatal("OAuth fallback")
	}
	if err = a.enroll(ctx, session); err != nil || !a.probe(ctx).usable() {
		t.Fatal("enroll")
	}
	if _, _, err = a.admit(ctx, nil); err != nil {
		t.Fatal("activation lost")
	}
	setKey("synthetic-two")
	if _, _, err = a.admit(ctx, nil); err == nil {
		t.Fatal("key changed")
	}
	if a.enroll(ctx, session) == nil {
		t.Fatal("activation overwritten without retirement")
	}
	f.store.mu.Lock()
	f.store.data["service"] = "empty"
	f.store.mu.Unlock()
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
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if len(f.store.operations) != 2 || f.store.operations[0] != "account.enroll" || f.store.operations[1] != "account.enroll" {
		t.Fatal("incorrect service activation classification")
	}
}

func TestFinalDestination(t *testing.T) {
	base := "https://generativelanguage.googleapis.com/v1beta/models/example:"
	for _, suffix := range []string{"generateContent", "streamGenerateContent?alt=sse", "countTokens", "generateContent?key=forbidden", "other:generateContent", "streamGenerateContent?alt=sse&other=1"} {
		r, _ := http.NewRequest("POST", base+suffix, nil)
		r.Header.Set("X-Goog-Api-Key", "synthetic")
		want := suffix == "generateContent" || suffix == "streamGenerateContent?alt=sse"
		if paidDestination(r, "example", "synthetic") != want {
			t.Fatal("unexpected destination")
		}
		r.Method = "GET"
		if paidDestination(r, "example", "synthetic") {
			t.Fatal("wrong method")
		}
	}
}

func TestMeteredHeaders(t *testing.T) {
	r, err := http.NewRequest("POST", "https://generativelanguage.googleapis.com/v1beta/models/example:generateContent", nil)
	if err != nil {
		t.Fatal(err)
	}
	valid := http.Header{"Content-Type": {"application/json"}, "X-Goog-Api-Key": {"synthetic"}}
	r.Header = valid
	if !paidDestination(r, "example", "synthetic") {
		t.Fatal("rejected the JSON request with one service key")
	}
	for _, extra := range []http.Header{
		{"Authorization": {"", "Bearer synthetic"}},
		{"authorization": {"Bearer synthetic"}},
		{"X-Goog-Api-Key": {"synthetic", "other"}},
		{"x-goog-api-key": {"other"}},
		{"X-Api-Key": {"other"}},
		{"Content-Type": {"application/json", "text/plain"}},
	} {
		r.Header = valid.Clone()
		for name, values := range extra {
			r.Header[name] = values
		}
		if paidDestination(r, "example", "synthetic") {
			t.Fatal("accepted unexpected metered headers")
		}
	}
}

type wireMeter struct{ testMeter }

func (wireMeter) Validate(r *http.Request, key, _ string, _ []byte) bool {
	r.Header.Set("X-Goog-Api-Key", key)
	return true
}

func TestCredentialOnlyOnWire(t *testing.T) {
	const key = "synthetic"
	target := "https://generativelanguage.googleapis.com/v1beta/models/example:generateContent"
	original, err := http.NewRequest("POST", target, http.NoBody)
	if err != nil {
		t.Fatal(err)
	}
	transport := transportFunc(func(wire *http.Request) (*http.Response, error) {
		if wire == original || wire.Header.Get("X-Goog-Api-Key") != key {
			t.Fatal("incorrect wire credential")
		}
		return &http.Response{StatusCode: 200, Request: wire, Body: http.NoBody}, nil
	})
	turn := &attempt{account: &slot{meter: wireMeter{}, transport: transport}, model: "example", credential: credential{Access: key}}
	response, err := turn.RoundTrip(original)
	if err != nil || response.Request != original || original.Header.Get("X-Goog-Api-Key") != "" {
		t.Fatal("key visible to executor")
	}
}
