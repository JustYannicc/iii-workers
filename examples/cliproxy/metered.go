package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
)

// Registration is compile-time only. No registered executor means a metered
// configuration fails to load, before the command accepts traffic.
type meteredProvider interface {
	Supports(model string) bool
	ValidKey(key string) bool
	Windows(bucket string, now time.Time) []window
	SameProject(other meteredProvider) bool
	Probe(ctx context.Context, key string, transport http.RoundTripper, bucket string, shared bool, at time.Time) ([]window, error)
	Executor(key, account string) (auth.ProviderExecutor, *auth.Auth)
	Validate(req *http.Request, key, model string, body []byte) bool
}

var meteredFactory func(provider, account string, raw json.RawMessage) (meteredProvider, error)

func serviceFor(a account) (meteredProvider, error) {
	if !a.Service && len(a.Metered) == 0 && a.Provider != "gemini-api" {
		return nil, nil
	}
	if !a.Service || len(a.Metered) == 0 || !a.Shared || a.Provider != "gemini-api" || meteredFactory == nil {
		return nil, unavailable
	}
	m, err := meteredFactory(a.Provider, a.Account, a.Metered)
	if err != nil || m == nil {
		return nil, unavailable
	}
	for _, entry := range a.Models {
		if len(entry.Aliases) > 0 || !m.Supports(entry.Model) {
			return nil, unavailable
		}
	}
	return m, nil
}

// A grant is necessary but insufficient. The operator activates the exact
// key and configuration. A change to either requires another enrollment.
func (a *slot) activation(key string) string {
	config, _ := json.Marshal(a.account)
	h := sha256.New()
	h.Write(config)
	h.Write([]byte{0})
	h.Write([]byte(key))
	return hex.EncodeToString(h.Sum(nil))
}

func (a *slot) enroll(ctx context.Context, session string) error {
	if !a.gate.enter(ctx, true) {
		return unavailable
	}
	defer a.gate.leave()
	if a.Inactive || a.meter == nil || !digest.MatchString(session) {
		return unavailable
	}
	raw, _, err := a.read(ctx)
	if err != nil || raw != "empty" {
		return unavailable
	}
	key, err := a.vault.request(ctx, a.Account, "", "key")
	if err != nil || !a.meter.ValidKey(key) {
		return unavailable
	}
	_, err = a.swap(ctx, raw, credential{Subject: a.activation(key)}, enroll)
	return err
}

func (a *slot) serviceKey(ctx context.Context) (string, credential, error) {
	if a.Inactive {
		return "", credential{}, unavailable
	}
	raw, c, err := a.readHeld(ctx)
	if err != nil {
		return "", credential{}, unavailable
	}
	// The key is never kept, so every use reads it from the store.
	key, err := a.vault.request(ctx, a.Account, "", "key")
	if err == nil && a.meter.ValidKey(key) && raw == "empty" {
		return raw, credential{}, unavailable
	}
	if err != nil || !a.meter.ValidKey(key) || a.activation(key) != c.Subject {
		return "", credential{}, unavailable
	}
	return raw, credential{Access: key}, nil
}

func (a *slot) serviceReading(ctx context.Context, version string, c credential) reading {
	r := reading{version: version, Connected: true, Windows: []window{}}
	at := a.clock.time()
	windows, err := a.meter.Probe(ctx, c.Access, a.transport, a.Bucket, a.Shared, at)
	if err != nil {
		return r
	}
	now := at.UnixMilli()
	spend, rate := map[bool]bool{}, map[bool]bool{}
	for _, w := range windows {
		if w.ResetAt <= now || w.ObservedAt <= 0 || w.ObservedAt > now || w.Limit <= 0 || w.Remaining < 0 || w.Remaining > w.Limit || w.PeriodMs <= 0 {
			return r
		}
		spend[w.Shared] = spend[w.Shared] || w.Kind == "spend" && w.Unit == "micros"
		rate[w.Shared] = rate[w.Shared] || w.Kind == "rate" && (w.Unit == "requests" || w.Unit == "tokens")
	}
	if spend[true] && rate[true] && spend[false] && rate[false] {
		r.Windows = windows
		r.Healthy = true
		r.ObservedAt = now
	}
	return r
}

// Keep the last transport boundary narrow even if a provider's translation
// rules change. Metered requests have no alternate endpoint or paid fallback.
func paidDestination(r *http.Request, model, key string) bool {
	if r.URL == nil || r.URL.Opaque != "" || r.RequestURI != "" || r.URL.ForceQuery || r.URL.Fragment != "" || key == "" || len(r.Header.Values("X-Goog-Api-Key")) != 1 || r.Header.Get("X-Goog-Api-Key") != key {
		return false
	}
	// Validate the actual map keys too. Header.Get only sees the first
	// canonical value, while the transport writes every entry.
	for name, values := range r.Header {
		switch name {
		case "X-Goog-Api-Key":
		case "Content-Type":
			if len(values) != 1 || values[0] != "application/json" {
				return false
			}
		default:
			return false
		}
	}
	base := "generativelanguage.googleapis.com/v1beta/models/" + model + ":"
	return exact(r, "POST", base+"generateContent") && r.URL.RawQuery == "" || exact(r, "POST", base+"streamGenerateContent") && r.URL.RawQuery == "alt=sse"
}
