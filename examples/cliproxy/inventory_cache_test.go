package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Serve credential reads and usage probes in memory, without a listener.
func quotaSlot(t *testing.T, provider string, usage http.HandlerFunc) (*lab, *slot) {
	t.Helper()
	key := strings.Repeat("a", 64)
	s := &store{data: map[string]string{}}
	v, err := newVault("", key, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	inMemory := func(h http.Handler) transportFunc {
		return func(req *http.Request) (*http.Response, error) {
			if req.Body != nil {
				defer req.Body.Close()
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, req)
			// A caller that left gets no answer from a real socket either.
			if err := req.Context().Err(); err != nil {
				return nil, err
			}
			return w.Result(), nil
		}
	}
	v.client.Transport = inMemory(s)
	a := &slot{vault: v, transport: inMemory(usage), account: account{
		Provider: provider, Account: "one", Bucket: "one", Models: []model{{Model: "test"}},
	}}
	if _, err := a.swap(t.Context(), "empty", credential{Access: "test", Refresh: "test", Subject: "test", Expires: time.Now().Add(time.Hour), Issued: time.Now()}, signIn); err != nil {
		t.Fatal(err)
	}
	p := &pool{key: key, slots: map[string]*slot{"one": a}, order: []string{"one"}}
	p.linkQuotas()
	return &lab{pool: p, store: s}, a
}

func quotaBody(provider string, used int) string {
	reset := time.Now().Add(time.Hour)
	if provider == "claude" {
		return fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":{"utilization":%d,"resets_at":%q}}`, reset.Format(time.RFC3339), used, reset.Format(time.RFC3339))
	}
	return fmt.Sprintf(`{"rate_limit":{"primary_window":{"used_percent":10,"limit_window_seconds":18000,"reset_at":%d},"secondary_window":{"used_percent":%d,"limit_window_seconds":604800,"reset_at":%d}}}`, reset.Unix(), used, reset.Unix())
}

func checkCapability(t *testing.T, f *lab, provider, method, status string) {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "POST", "/capabilities", nil)
	r.Header.Set("Authorization", "Bearer "+f.key)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	want := fmt.Sprintf(`[{"provider":%q,"account":"one","method":%q,"status":%q}]`+"\n", provider, method, status)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Content-Type") != "application/json" || w.Body.String() != want {
		t.Errorf("capabilities: got %d %s, want 200 %s", w.Code, w.Body.String(), want)
	}
}

func TestQuotaCache(t *testing.T) {
	for _, provider := range []string{"codex", "claude"} {
		for _, used := range []int{20, 100} {
			t.Run(fmt.Sprintf("%s/%d", provider, used), func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					var probes atomic.Int32
					f, a := quotaSlot(t, provider, func(w http.ResponseWriter, r *http.Request) {
						if r.Method != "GET" {
							t.Error("unexpected inference")
							w.WriteHeader(500)
							return
						}
						if probes.Add(1) == 1 {
							fmt.Fprint(w, quotaBody(provider, used))
							return
						}
						w.WriteHeader(403)
					})
					check := func() { checkCapability(t, f, provider, "loopback", "connected") }
					check()
					check()
					if got := probes.Load(); got != 1 {
						t.Fatalf("second call made probe %d", got)
					}
					if !a.reading.Healthy || !a.reading.Connected || len(a.reading.Windows) != 2 || a.reading.Windows[1].Remaining != (100-used)*100 {
						t.Fatal("wrong quota observation")
					}
					if _, _, err := a.admit(t.Context(), nil); (err == nil) != (used < 100) {
						t.Fatal("wrong admission")
					}
					if used == 100 && f.request("one", false).Code != 503 {
						t.Fatal("exhausted request admitted")
					}
					time.Sleep(45*time.Second - time.Millisecond)
					var wg sync.WaitGroup
					for range 8 {
						wg.Go(check)
					}
					wg.Wait()
					if got := probes.Load(); got != 1 {
						t.Fatalf("concurrent cache hits made %d probes", got)
					}
					time.Sleep(time.Millisecond)
					checkCapability(t, f, provider, "loopback", "missing_permission")
					if probes.Load() != 2 || a.reading.Connected || a.reading.Healthy {
						t.Fatal("expired reading hid refusal")
					}
				})
			})
		}
	}
}

func TestQuotaCacheInvalidation(t *testing.T) {
	for _, used := range []int{20, 100} {
		t.Run(fmt.Sprint(used), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var probes atomic.Int32
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					probes.Add(1)
					fmt.Fprint(w, quotaBody("codex", used))
				})
				check := func(want int32) {
					t.Helper()
					checkCapability(t, f, "codex", "loopback", "connected")
					if probes.Load() != want {
						t.Fatalf("got %d probes, want %d", probes.Load(), want)
					}
				}
				check(1)
				a.reading.Windows[1].ResetAt = time.Now().UnixMilli()
				check(2)
				a.reading.ObservedAt++
				check(3)
				// Another writer changes the credential without clearing this slot's cache.
				other := &slot{account: a.account, vault: a.vault}
				next := credential{Access: "replacement", Refresh: "test", Subject: "test", Expires: time.Now().Add(time.Hour), Issued: time.Now()}
				if _, err := other.swap(t.Context(), a.reading.version, next, signIn); err != nil {
					t.Fatal(err)
				}
				if _, _, err := a.admit(t.Context(), nil); err == nil {
					t.Fatal("old version admitted")
				}
				check(4)
				f.store.denied = true
				checkCapability(t, f, "codex", "unavailable", "unavailable")
				if probes.Load() != 4 || a.reading.Healthy {
					t.Fatal("cached a credential failure")
				}
				f.store.denied = false
				check(5)
				time.Sleep(time.Minute)
				if a.reading.usable() != (used < 100) {
					t.Fatal("wrong admission at 60s")
				}
				time.Sleep(time.Millisecond)
				if a.reading.usable() {
					t.Fatal("stale reading admitted")
				}
			})
		})
	}
}

func TestQuotaCacheRecovery(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var probes atomic.Int32
		f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
			switch probes.Add(1) {
			case 1:
				w.WriteHeader(401)
				return
			case 2:
				w.WriteHeader(503)
				return
			case 3:
				fmt.Fprint(w, "{}")
				return
			case 4:
				w.Header().Set("Age", "1")
			case 5:
				w.Header().Set("Date", time.Now().Add(-time.Minute).UTC().Format(http.TimeFormat))
			case 6:
				fmt.Fprint(w, quotaBody("codex", 100))
				return
			}
			fmt.Fprint(w, quotaBody("codex", 20))
		})
		checkCapability(t, f, "codex", "unavailable", "unavailable")
		for want := int32(2); want <= 5; want++ {
			// Asked again only after the pause of the look before.
			if want == 2 {
				checkCapability(t, f, "codex", "unavailable", "unavailable")
			} else {
				checkCapability(t, f, "codex", "loopback", "unknown_quota")
			}
			if probes.Load() != want-1 {
				t.Fatalf("asked during a pause, %d probes", probes.Load())
			}
			time.Sleep(time.Minute)
			checkCapability(t, f, "codex", "loopback", "unknown_quota")
			if probes.Load() != want || a.reading.usable() {
				t.Fatal("unknown quota admitted")
			}
		}
		time.Sleep(time.Minute)
		checkCapability(t, f, "codex", "loopback", "connected")
		if probes.Load() != 6 || a.reading.usable() {
			t.Fatal("exhaustion lost")
		}
		time.Sleep(45 * time.Second)
		checkCapability(t, f, "codex", "loopback", "connected")
		if probes.Load() != 7 || !a.reading.usable() {
			t.Fatal("replenished quota unavailable")
		}
	})
}

func TestAdmissionRefusesExpiredProviderWindow(t *testing.T) {
	for _, provider := range []string{"claude", "codex"} {
		t.Run(provider, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				_, a := quotaSlot(t, provider, func(w http.ResponseWriter, _ *http.Request) {
					fmt.Fprint(w, quotaBody(provider, 20))
				})
				a.probe(t.Context())
				if _, _, err := a.admit(t.Context(), nil); err != nil {
					t.Fatal("fresh provider balance refused", err)
				}
				a.reading.Windows[0].ResetAt = time.Now().UnixMilli()
				if _, _, err := a.admit(t.Context(), nil); err == nil {
					t.Fatal("expired provider balance admitted")
				}
			})
		})
	}
}
