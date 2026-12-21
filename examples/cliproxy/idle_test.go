package main

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"testing/synctest"
	"time"
)

func TestUsagePauseCoversBothReaders(t *testing.T) {
	for _, source := range []string{"active", "observer", "snapshot disabled"} {
		t.Run(source, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				calls := 0
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					calls++
					switch calls {
					case 2:
						w.Header().Set("Retry-After", "180")
						w.WriteHeader(http.StatusTooManyRequests)
					case 3:
						w.WriteHeader(http.StatusTooManyRequests)
					case 4:
						w.Header().Set("Retry-After", time.Now().Add(5*time.Minute).UTC().Format(http.TimeFormat))
						w.WriteHeader(http.StatusServiceUnavailable)
					default:
						fmt.Fprint(w, quotaBody("codex", 20))
					}
				})
				ctx := t.Context()
				if source != "snapshot disabled" {
					f.enableSnapshot("1")
				}
				a.probe(ctx)
				time.Sleep(75 * time.Second)
				passive := func() {
					if source != "snapshot disabled" {
						a.scheduleObservation(ctx)
						synctest.Wait()
					}
				}
				if source == "observer" {
					passive()
				} else {
					a.probe(ctx)
				}
				for i, delay := range []time.Duration{3 * time.Minute, 4 * time.Minute, 5 * time.Minute} {
					time.Sleep(delay - time.Millisecond)
					passive()
					if a.probe(ctx).Healthy || calls != i+2 {
						t.Fatal("read during a provider pause", calls)
					}
					time.Sleep(time.Millisecond)
					a.probe(ctx)
					if calls != i+3 {
						t.Fatal("pause extended by a skipped read", calls)
					}
				}
				if !a.reading.Healthy {
					t.Fatal("did not recover")
				}
			})
		})
	}
}

func TestMinuteInventoryAndObserverShareUsage(t *testing.T) {
	for _, seconds := range []int{1, 25, 45, 55, 60} {
		t.Run(fmt.Sprint(seconds), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				calls := 0
				f, a := quotaSlot(t, "codex", func(w http.ResponseWriter, _ *http.Request) {
					calls++
					fmt.Fprint(w, quotaBody("codex", 20))
				})
				raw, c, err := a.read(t.Context())
				if err != nil {
					t.Fatal(err)
				}
				c.Expires = time.Now().Add(8 * time.Hour)
				if _, err = a.swap(t.Context(), raw, c, signIn); err != nil {
					t.Fatal(err)
				}
				f.enableSnapshot("1")
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				f.inventory(ctx)
				go f.observeUsage(ctx)
				synctest.Wait()
				for sec := 1; sec < 3600; sec++ {
					time.Sleep(time.Second)
					synctest.Wait()
					if sec >= seconds && (sec-seconds)%60 == 0 {
						f.inventory(ctx)
					}
					if (sec-seconds-26)%60 == 0 {
						row := getSnapshot(t, f.pool).Inventory[0]
						if !row.Healthy || time.Now().UnixMilli()-row.ObservedAt >= 120000 {
							t.Fatal("missing or stale minute", sec)
						}
					}
				}
				if calls < 60 || calls > 61 {
					t.Fatal("unexpected usage reads including bootstrap", calls)
				}
			})
		})
	}
}
