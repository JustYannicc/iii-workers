package main

import (
	"context"
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

func observationPool(names ...string) *pool {
	p := &pool{slots: make(map[string]*slot)}
	for _, name := range names {
		p.slots[name] = &slot{account: account{
			Account: name, Provider: "codex", Bucket: name,
			Models: []model{{Model: "first"}, {Model: "second"}},
		}}
	}
	return p
}

func observedQuota(at time.Time) reading {
	return reading{
		Connected: true, Healthy: true, ObservedAt: at.UnixMilli(),
		Windows: []window{{Bucket: "weekly", Remaining: 0, Limit: 100,
			ObservedAt: at.UnixMilli(), ResetAt: at.Add(time.Hour).UnixMilli()}},
	}
}

func TestCapabilityObservationBudget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := observationPool("slow", "empty", "unreadable", "denied", "cached", "reset", "unknown", "inactive", "unsupported", "service")
		p.slots["inactive"].Inactive = true
		p.slots["unsupported"].Provider = "meta"
		p.slots["service"].Provider = "gemini-api"
		p.slots["service"].meter = testMeter{}
		start := time.Now()
		finished := make(chan struct{})
		ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
		defer cancel()
		got := p.observeCapabilities(ctx, func(a *slot, ctx context.Context) reading {
			switch a.Account {
			case "slow":
				defer close(finished)
				select {
				case <-time.After(12 * time.Second):
					t.Error("probe outlived the response budget")
				case <-ctx.Done():
				}
				return observedQuota(time.Now())
			case "empty":
				return reading{empty: true}
			case "denied":
				return reading{denied: true}
			case "cached":
				return observedQuota(start.Add(-44 * time.Second))
			case "reset":
				r := observedQuota(start)
				r.Windows[0].ResetAt = start.Add(time.Second).UnixMilli()
				return r
			case "service":
				return observedQuota(start)
			case "unknown":
				return reading{Connected: true}
			default:
				return reading{}
			}
		})
		if time.Since(start) != 8*time.Second || ctx.Err() != nil {
			t.Fatalf("elapsed %s, caller error %v", time.Since(start), ctx.Err())
		}
		<-finished
		want := []capability{
			{"codex", "cached", "loopback", "connected"},
			{"codex", "denied", "loopback", "missing_permission"},
			{"codex", "empty", "loopback", "disconnected"},
			{"codex", "inactive", "unavailable", "inactive"},
			{"codex", "reset", "loopback", "unknown_quota"},
			{"gemini-api", "service", "service", "connected"},
			{"codex", "slow", "unavailable", "unavailable"},
			{"codex", "unknown", "loopback", "unknown_quota"},
			{"codex", "unreadable", "unavailable", "unavailable"},
			{"meta", "unsupported", "unavailable", "unsupported"},
		}
		if !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	})
}

func TestCapabilityObservationSharedTimeout(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := observationPool("prompt", "slow")
		for _, a := range p.slots {
			a.Shared, a.Bucket = true, "shared"
		}
		observed := time.Now()
		// A late probe may still be unwinding when the caller stops waiting.
		probe := func(a *slot, _ context.Context) reading {
			if a.Account == "slow" {
				time.Sleep(12 * time.Second)
			}
			return observedQuota(observed)
		}
		start := time.Now()
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		defer cancel()
		got := p.observeCapabilities(ctx, probe)
		if time.Since(start) != 2*time.Second || len(got) != 2 ||
			got[0].Status != "unknown_quota" || got[1].Status != "unavailable" {
			t.Fatalf("elapsed %s, capabilities %v", time.Since(start), got)
		}
		// The full inventory still waits for both slots.
		start = time.Now()
		rows := p.collectInventory(t.Context(), probe, nil)
		if time.Since(start) != 12*time.Second || len(rows) != 4 {
			t.Fatalf("elapsed %s, routes %d", time.Since(start), len(rows))
		}
		for _, r := range rows {
			if !r.Healthy {
				t.Fatal("complete shared observation lost")
			}
		}
	})
}
