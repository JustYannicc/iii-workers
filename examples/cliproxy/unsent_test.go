package main

import (
	"bytes"
	"context"
	"crypto/x509"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// Each case stops a request at another step before a connection to the provider
// is ready for it. The answer says so, whatever the step.
func TestRefusalBeforeSending(t *testing.T) {
	for name, stop := range map[string]func(*testing.T, *lab, *slot){
		"no word on the record":    func(_ *testing.T, f *lab, _ *slot) { f.store.unsure.Store(true) },
		"the record is refused":    func(_ *testing.T, f *lab, _ *slot) { f.store.refuse.Store(true) },
		"the record is replaced":   func(_ *testing.T, f *lab, _ *slot) { f.store.gone.Store(true) },
		"the vault hangs up":       func(_ *testing.T, f *lab, _ *slot) { f.store.drop.Store(100) },
		"another record is stored": func(_ *testing.T, _ *lab, a *slot) { a.reading.version = "another" },
		"the credential changes": func(t *testing.T, _ *lab, a *slot) {
			if !a.gate.enter(t.Context(), true) {
				t.Fatal("the gate is taken")
			}
			t.Cleanup(a.gate.leave)
		},
		"the route is closed": func(_ *testing.T, f *lab, _ *slot) { f.proxy.rejected.Store(true) },
		"the route is gone":   func(_ *testing.T, f *lab, _ *slot) { f.proxy.Close() },
		"the provider is a stranger": func(_ *testing.T, _ *lab, a *slot) {
			transport := a.transport.(*http.Transport).Clone()
			transport.TLSClientConfig.RootCAs = x509.NewCertPool()
			a.transport = transport
		},
	} {
		for _, stream := range []bool{false, true} {
			t.Run(name, func(t *testing.T) {
				f := setup(t)
				a := f.slots["one"]
				loginSlot(t, a)
				if f.request("one", stream).Code != 200 || f.hits.Load() != 1 {
					t.Fatal("the slot does not serve")
				}
				stop(t, f, a)
				w := f.request("one", stream)
				if w.Code != 503 || w.Header().Get(unsentHeader) != "1" || w.Header().Get(refusalHeader) != "" || f.hits.Load() != 1 {
					t.Errorf("got %d, %q after %d requests", w.Code, w.Header(), f.hits.Load())
				}
			})
		}
	}
}

// Once the transport has the request nobody can know, unless it is Go's own and
// had no connection. Nor can the provider say it for the proxy.
func TestNoClaimAfterSending(t *testing.T) {
	respond := func(status int, header http.Header, body string) transportFunc {
		return func(r *http.Request) (*http.Response, error) {
			io.Copy(io.Discard, r.Body)
			return &http.Response{StatusCode: status, Header: header, Request: r, Body: io.NopCloser(strings.NewReader(body))}, nil
		}
	}
	claim := http.Header{unsentHeader: {"1"}, "Content-Type": {"application/json"}}
	for name, transport := range map[string]transportFunc{
		"no word from it": func(*http.Request) (*http.Response, error) { return nil, errors.New("refused") },
		"cut after the body": func(r *http.Request) (*http.Response, error) {
			io.Copy(io.Discard, r.Body)
			return nil, io.ErrUnexpectedEOF
		},
		"an empty answer":      respond(200, http.Header{"Content-Type": {"text/event-stream"}}, ""),
		"the provider's claim": respond(503, claim, `{"error":{"message":"x"}}`),
		"a claim and a wait":   respond(429, claim, `{"error":{"message":"x"}}`),
		"a claim, no fault":    respond(200, claim, `{"id":"resp"}`),
	} {
		for _, account := range []string{"one", "three"} {
			for _, stream := range []bool{false, true} {
				t.Run(name+"/"+account, func(t *testing.T) {
					f := setup(t)
					a := f.slots[account]
					loginSlot(t, a)
					var sent atomic.Int32
					a.transport = transportFunc(func(r *http.Request) (*http.Response, error) {
						sent.Add(1)
						return transport(r)
					})
					var w *httptest.ResponseRecorder
					func() {
						// A stream that breaks after output is cut off instead.
						defer func() {
							if cut := recover(); cut != nil && cut != http.ErrAbortHandler {
								panic(cut)
							}
						}()
						w = f.request(account, stream)
					}()
					if w == nil {
						return
					}
					if sent.Load() != 1 || w.Header().Get(unsentHeader) != "" || w.Code == 503 {
						t.Errorf("got %d, %q after %d requests", w.Code, w.Header(), sent.Load())
					}
				})
			}
		}
	}
}

// The real transport had a connection, and the provider closed it at once.
func TestNoClaimAfterAConnection(t *testing.T) {
	var arrived atomic.Int32
	var f *lab
	f = setupWithHandler(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/backend-api/codex/responses" {
			f.vendor(w, r)
			return
		}
		arrived.Add(1)
		if c, _, err := http.NewResponseController(w).Hijack(); err == nil {
			c.Close()
		}
	}))
	loginSlot(t, f.slots["one"])
	for i, stream := range []bool{false, true} {
		w := f.request("one", stream)
		if arrived.Load() != int32(i+1) || w.Code != 502 || w.Header().Get(unsentHeader) != "" {
			t.Errorf("got %d, %q after %d requests", w.Code, w.Header(), arrived.Load())
		}
	}
}

func wireRequest(t *testing.T, ctx context.Context) *http.Request {
	t.Helper()
	r, err := http.NewRequestWithContext(ctx, "POST", "https://api.anthropic.com/v1/messages", bytes.NewReader([]byte(`{"model":"m"}`)))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer test")
	return r
}

// The transport never gets a request that was cut first, or one that asks for
// something other than what was admitted. Only the cut is no fault of the
// request, so only that one may go to another account.
func TestStoppedRightBeforeSending(t *testing.T) {
	for name, model := range map[string]string{"cut": "m", "another model": "n"} {
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if name == "cut" {
				cancel()
			}
			turn := &attempt{model: model, credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: transportFunc(func(*http.Request) (*http.Response, error) {
				t.Error("the request was sent")
				return nil, unavailable
			})}}
			if _, err := turn.RoundTrip(wireRequest(t, ctx)); err == nil {
				t.Error("the request was answered")
			}
			w := httptest.NewRecorder()
			turn.failure(w, unavailable)
			want, claim := 502, ""
			if name == "cut" {
				want, claim = 503, "1"
			}
			if w.Code != want || w.Header().Get(unsentHeader) != claim {
				t.Errorf("got %d, %q", w.Code, w.Header())
			}
		})
	}
}

// The executor can give up on a cut request while the transport's turn is still
// to come, here because the body is still being read.
func TestNothingLeavesAfterTheClaim(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	turn := &attempt{model: "m", credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: transportFunc(func(*http.Request) (*http.Response, error) {
		t.Error("the request left after the answer")
		return nil, unavailable
	})}}
	body, more := io.Pipe()
	// Without the cut's own check, only the claim is left to stop it.
	request := wireRequest(t, context.WithoutCancel(ctx))
	request.Body = body
	late := make(chan error, 1)
	go func() {
		_, err := turn.RoundTrip(request)
		late <- err
	}()
	io.WriteString(more, `{"model":`)
	cancel()
	w := httptest.NewRecorder()
	turn.failure(w, context.Cause(ctx))
	if w.Code != 503 || w.Header().Get(unsentHeader) != "1" {
		t.Errorf("got %d, %q", w.Code, w.Header())
	}
	io.WriteString(more, `"m"}`)
	more.Close()
	if <-late == nil {
		t.Error("the late request was answered")
	}
}

// The other way round: the transport still has the request, so the answer
// can't know, even if the call fails in the end.
func TestNoClaimWhileTheTransportHasIt(t *testing.T) {
	has, fail := make(chan struct{}), make(chan struct{})
	turn := &attempt{model: "m", credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: transportFunc(func(*http.Request) (*http.Response, error) {
		close(has)
		<-fail
		return nil, context.Canceled
	})}}
	request := wireRequest(t, t.Context())
	ended := make(chan struct{})
	go func() {
		defer close(ended)
		turn.RoundTrip(request)
	}()
	<-has
	w := httptest.NewRecorder()
	turn.failure(w, context.Canceled)
	if w.Code != 502 || w.Header().Get(unsentHeader) != "" {
		t.Errorf("got %d, %q", w.Code, w.Header())
	}
	close(fail)
	<-ended
}

// The answer and a late request can meet. Whichever comes first excludes the
// other, so no answer says "unsent" about a request that leaves after it.
func TestClaimAndSendExcludeEachOther(t *testing.T) {
	var sent, claimed int
	for range 2000 {
		var left atomic.Bool
		turn := &attempt{model: "m", credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: transportFunc(func(*http.Request) (*http.Response, error) {
			left.Store(true)
			return nil, unavailable
		})}}
		request := wireRequest(t, t.Context())
		w := httptest.NewRecorder()
		var both sync.WaitGroup
		both.Go(func() { turn.RoundTrip(request) })
		both.Go(func() { turn.failure(w, context.Canceled) })
		both.Wait()
		claims := w.Header().Get(unsentHeader) != ""
		if claims == left.Load() {
			t.Fatalf("claimed %t, sent %t", claims, left.Load())
		}
		if claims {
			claimed++
		} else {
			sent++
		}
	}
	t.Logf("sent %d, claimed %d", sent, claimed)
}
