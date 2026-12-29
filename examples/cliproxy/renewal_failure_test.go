package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"math/big"
	mathrand "math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Where the made-up route or provider gives up on a token request. Each cut
// ends the connection there; an answer is a whole HTTP answer.
type cut string

const (
	hostClosed    cut = "route closed"
	greetingCut   cut = "cut in the SOCKS greeting"
	methodRefused cut = "SOCKS method refused"
	connectCut    cut = "cut before the SOCKS answer"
	nameUnknown   cut = "SOCKS says host unreachable"
	connectionNo  cut = "SOCKS says connection refused"
	replyCut      cut = "cut inside the SOCKS answer"
	beforeTLS     cut = "cut after SOCKS, before TLS"
	insideTLS     cut = "cut inside the TLS handshake"
	wrongName     cut = "another host's certificate"
	afterTLS      cut = "cut right after TLS"
	insideRequest cut = "cut inside the request"
	afterRequest  cut = "cut after the whole request"
	insideStatus  cut = "cut inside the status line"
	insideHeaders cut = "cut inside the headers"
	insideBody    cut = "503 cut inside its body"
	insideGrant   cut = "200 cut inside its body"
)

// A route whose token host misbehaves as told, after a number of good
// connections (the look before the claim is one). Other hosts always answer.
type brokenRoute struct {
	net.Listener
	config *tls.Config
	other  *tls.Config
	at     atomic.Value // cut, or "" for an answer
	answer atomic.Value // the whole HTTP answer
	good   atomic.Int32 // token connections let through first
	dials  atomic.Int32
	asked  atomic.Int32 // whole token requests that arrived
	usage  http.Handler
}

func serverCert(t *testing.T, names ...string) (tls.Certificate, *x509.Certificate) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: names, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, parsed
}

// breakRoute puts the lab's slots behind a route that can fail at any point.
func breakRoute(t *testing.T, f *lab) *brokenRoute {
	t.Helper()
	good, root := serverCert(t, "chatgpt.com", "auth.openai.com", "platform.claude.com", "api.anthropic.com")
	bad, badRoot := serverCert(t, "example.com")
	roots := x509.NewCertPool()
	roots.AddCert(root)
	roots.AddCert(badRoot)
	b := &brokenRoute{Listener: listener(t), usage: http.HandlerFunc(f.vendor),
		config: &tls.Config{Certificates: []tls.Certificate{good}}, other: &tls.Config{Certificates: []tls.Certificate{bad}}}
	b.at.Store(cut(""))
	b.answer.Store("")
	transport, err := providerTransport(socket(b.Addr().String()), roots)
	if err != nil {
		t.Fatal(err)
	}
	for _, a := range f.slots {
		a.transport = transport
	}
	go func() {
		for {
			c, err := b.Accept()
			if err != nil {
				return
			}
			go b.serve(c)
		}
	}()
	return b
}

func (b *brokenRoute) serve(c net.Conn) {
	defer c.Close()
	at := b.at.Load().(cut)
	var buf [260]byte
	if at == hostClosed && b.good.Load() <= 0 {
		b.dials.Add(1)
		return
	}
	if _, err := io.ReadFull(c, buf[:3]); err != nil {
		return
	}
	// The host is only known later: these two hit every host.
	if b.good.Load() <= 0 && at == greetingCut {
		return
	}
	if b.good.Load() <= 0 && at == methodRefused {
		c.Write([]byte{5, 255})
		return
	}
	c.Write([]byte{5, 0})
	if _, err := io.ReadFull(c, buf[:5]); err != nil {
		return
	}
	n := int(buf[4])
	if _, err := io.ReadFull(c, buf[:n+2]); err != nil {
		return
	}
	host := string(buf[:n])
	token := host == "auth.openai.com" || host == "platform.claude.com"
	if token && at != "" && b.good.Add(-1) >= 0 {
		at = ""
	} else if !token {
		at = ""
	}
	if token {
		b.dials.Add(1)
	}
	switch at {
	case connectCut:
		return
	case nameUnknown:
		c.Write([]byte{5, 4, 0, 1, 0, 0, 0, 0, 0, 0})
		return
	case connectionNo:
		c.Write([]byte{5, 5, 0, 1, 0, 0, 0, 0, 0, 0})
		return
	case replyCut:
		c.Write([]byte{5, 0, 0, 1, 0})
		return
	}
	c.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
	switch at {
	case beforeTLS:
		return
	case insideTLS:
		c.Read(buf[:])
		c.Write([]byte{22, 3, 3, 0, 90, 2})
		return
	}
	config := b.config
	if at == wrongName {
		config = b.other
	}
	s := tls.Server(c, config)
	if s.Handshake() != nil {
		return
	}
	switch at {
	case afterTLS:
		return
	case insideRequest:
		s.Read(buf[:40])
		return
	}
	r, err := http.ReadRequest(bufio.NewReader(s))
	if err != nil {
		return
	}
	body, _ := io.ReadAll(r.Body)
	r.Body = io.NopCloser(bytes.NewReader(body))
	if token {
		b.asked.Add(1)
	}
	switch at {
	case afterRequest:
		return
	case insideStatus:
		io.WriteString(s, "HTTP/1.1 50")
		return
	case insideHeaders:
		io.WriteString(s, "HTTP/1.1 503 Service Unavailable\r\nContent-")
		return
	case insideBody:
		io.WriteString(s, "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 90\r\n\r\nbusy")
		return
	case insideGrant:
		io.WriteString(s, "HTTP/1.1 200 OK\r\nContent-Length: 900\r\n\r\n{\"access_token\"")
		return
	}
	if answer := b.answer.Load().(string); token && answer != "" {
		io.WriteString(s, answer)
		return
	}
	w := &plainAnswer{header: http.Header{}, status: 200}
	b.usage.ServeHTTP(w, r)
	fmt.Fprintf(s, "HTTP/1.1 %d OK\r\nContent-Length: %d\r\n", w.status, w.body.Len())
	w.header.Write(s)
	io.WriteString(s, "\r\n")
	s.Write(w.body.Bytes())
}

type plainAnswer struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func (w *plainAnswer) Header() http.Header         { return w.header }
func (w *plainAnswer) WriteHeader(status int)      { w.status = status }
func (w *plainAnswer) Write(p []byte) (int, error) { return w.body.Write(p) }

func whole(status int, headers, body string) string {
	return fmt.Sprintf("HTTP/1.1 %d Made up\r\n%sContent-Length: %d\r\n\r\n%s", status, headers, len(body), body)
}

// dueSlot signs a slot in and makes its credential due, still valid.
func dueSlot(t *testing.T, f *lab, name string) *slot {
	t.Helper()
	a := f.slots[name]
	loginSlot(t, a)
	plant(t, a, "old", time.Time{}, time.Hour)
	// The SDK remembers a refused refresh token for the whole process.
	raw, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	c.Refresh = "grant-of-" + t.Name()
	if _, err := a.swap(t.Context(), raw, c, refreshCommit); err != nil {
		t.Fatal(err)
	}
	return a
}

func (s *store) stepsSince(n int) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.steps[n:], ",")
}

// retryNow lets the next probe try again without waiting for the backoff.
func retryNow(a *slot) {
	a.claimAfter = time.Time{}
	a.reading.ObservedAt = 0
}

func TestARequestThatNeverLeftKeepsTheSignIn(t *testing.T) {
	for _, name := range []string{"one", "three"} {
		for _, at := range []cut{hostClosed, greetingCut, methodRefused, connectCut, nameUnknown, connectionNo, replyCut, beforeTLS, insideTLS, wrongName} {
			t.Run(name+" "+string(at), func(t *testing.T) {
				f := setup(t)
				a := dueSlot(t, f, name)
				b := breakRoute(t, f)
				b.at.Store(at)
				// Past the look: the route breaks after the claim.
				b.good.Store(1)
				before, asked := f.store.writesNow(), f.grants.Load()
				if at == hostClosed || at == greetingCut || at == methodRefused {
					// These break every host, so hold them until the claim.
					b.good.Store(1 << 20)
					hold := make(chan struct{})
					f.store.mu.Lock()
					f.store.hold = hold
					f.store.mu.Unlock()
					done := make(chan struct{})
					go func() { defer close(done); a.probe(context.Background()) }()
					waitFor(t, "the claim", func() bool { return f.store.writesNow() > before })
					b.good.Store(0)
					close(hold)
					<-done
					f.store.mu.Lock()
					f.store.hold = nil
					f.store.mu.Unlock()
				} else {
					a.probe(t.Context())
				}
				if steps := f.store.stepsSince(before); steps != "claim,commit" {
					t.Fatal("the sign-in was not given back once", steps)
				}
				if f.grants.Load() != asked || b.asked.Load() != 0 {
					t.Fatal("a token request arrived")
				}
				_, c, err := a.read(t.Context())
				if err != nil || c.Access != "old" || c.Refresh == "" {
					t.Fatal("the old sign-in is not in force", err)
				}
				// The route is back: the account serves, and renews later.
				b.at.Store(cut(""))
				a.reading.ObservedAt = 0
				a.forgetFailedLooks() // the pause after the failed look is over
				writes := f.store.writesNow()
				if !a.probe(t.Context()).usable() || f.store.writesNow() != writes {
					t.Fatal("the account does not serve, or renewed without waiting")
				}
				retryNow(a)
				if !a.probe(t.Context()).usable() || f.grants.Load() != asked+1 {
					t.Fatal("the renewal was not tried again")
				}
				if _, c, err = a.read(t.Context()); err != nil || c.Access == "old" {
					t.Fatal("the renewal did not land", err)
				}
			})
		}
	}
}

func TestNobodyKnowsKeepsTheSlotOut(t *testing.T) {
	for _, name := range []string{"one", "three"} {
		for _, at := range []cut{afterTLS, insideRequest, afterRequest, insideStatus, insideHeaders, insideBody, insideGrant} {
			t.Run(name+" "+string(at), func(t *testing.T) {
				f := setup(t)
				a := dueSlot(t, f, name)
				b := breakRoute(t, f)
				b.at.Store(at)
				b.good.Store(1)
				before := f.store.writesNow()
				if a.probe(t.Context()).Connected {
					t.Fatal("the account still serves")
				}
				if steps := f.store.stepsSince(before); steps != "claim" {
					t.Fatal("an unknown outcome was written over", steps)
				}
				dials := b.dials.Load()
				b.at.Store(cut(""))
				retryNow(a)
				if a.probe(t.Context()).Connected || b.dials.Load() != dials || f.store.writesNow() != before+1 {
					t.Fatal("an unknown outcome was tried again")
				}
			})
		}
	}
}

func TestAnAnswerDecidesWhetherTheSignInComesBack(t *testing.T) {
	refused := `{"error":"invalid_grant","error_description":"private marker"}`
	for _, tc := range []struct {
		name, answer string
		back         bool
		atLeast      time.Duration
	}{
		{"429", whole(429, "", "busy"), true, 0},
		{"429 with Retry-After", whole(429, "Retry-After: 600\r\n", "busy"), true, 10 * time.Minute},
		{"500", whole(500, "", "broken"), true, 0},
		{"502", whole(502, "", "broken"), true, 0},
		{"503", whole(503, "", ""), true, 0},
		{"503 with a date", whole(503, "Retry-After: "+time.Now().Add(20*time.Minute).UTC().Format(http.TimeFormat)+"\r\n", ""), true, 19 * time.Minute},
		{"504", whole(504, "", ""), true, 0},
		{"529", whole(529, "", "overloaded"), true, 0},
		{"400 invalid_grant", whole(400, "", refused), false, 0},
		{"401 invalid_grant", whole(401, "", refused), false, 0},
		{"401 reused, as an object, invalid_grant", whole(401, "", `{"error":{"message":"private marker","code":"refresh_token_reused"}}`), false, 0},
		{"400 invalid_grant beside a number", whole(400, "", `{"error":"invalid_grant","code":400}`), false, 0},
		{"401 expired beside a number, invalid_grant", whole(401, "", `{"error":{"code":"refresh_token_expired","type":7},"code":401}`), false, 0},
		{"400 with a byte order mark, invalid_grant", whole(400, "", "\xef\xbb\xbf"+refused), false, 0},
		{"429 naming invalid_grant", whole(429, "", refused), true, 0},
		{"401 without a word", whole(401, "", "no"), true, 0},
		{"400 invalid_client", whole(400, "", `{"error":"invalid_client"}`), true, 0},
		{"403 with a page", whole(403, "Content-Type: text/html\r\n", "<html>private marker</html>"), true, 0},
		{"408", whole(408, "", ""), true, 0},
		{"503 naming invalid_grant in a page", whole(503, "", "<p>invalid_grant</p>"), true, 0},
		{"302", whole(302, "Location: https://example.com/\r\n", ""), true, 0},
		{"200 without a sign-in", whole(200, "", "{}"), false, 0},
		{"200 that is no JSON", whole(200, "", "ok"), false, 0},
	} {
		for _, name := range []string{"one", "three"} {
			t.Run(name+" "+tc.name, func(t *testing.T) {
				f := setup(t)
				a := dueSlot(t, f, name)
				var said bytes.Buffer
				a.report = &said
				b := breakRoute(t, f)
				b.answer.Store(tc.answer)
				before := f.store.writesNow()
				got := a.probe(t.Context())
				if got.Connected != tc.back || tc.back && !got.usable() {
					t.Fatal("wrong reading", got.Connected, got.Healthy)
				}
				if b.asked.Load() != 1 {
					t.Fatal("the provider was asked more than once", b.asked.Load())
				}
				want := "claim"
				if tc.back {
					want = "claim,commit"
				}
				if steps := f.store.stepsSince(before); steps != want {
					t.Fatal("wrong writes", steps)
				}
				if tc.back && time.Until(a.claimAfter) < max(tc.atLeast-time.Second, 10*time.Second) {
					t.Fatal("tried again too soon", time.Until(a.claimAfter))
				}
				if strings.Contains(said.String(), "marker") || strings.Contains(said.String(), "grant-") {
					t.Fatal("a private word was reported")
				}
				if ended := strings.Contains(said.String(), "ended this sign-in"); ended != (!tc.back && !strings.HasPrefix(tc.name, "200")) {
					t.Fatal("wrong advice", said.String())
				}
			})
		}
	}
}

func TestNoClaimWhileTheRouteIsClosed(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	b := breakRoute(t, f)
	b.at.Store(nameUnknown)
	before := f.store.writesNow()
	if !a.probe(t.Context()).usable() {
		t.Fatal("the account stopped serving")
	}
	if f.store.writesNow() != before || b.dials.Load() != 1 {
		t.Fatal("claimed with the route closed")
	}
	first := time.Until(a.claimAfter)
	retryNow(a)
	a.probe(t.Context())
	if second := time.Until(a.claimAfter); f.store.writesNow() != before || second <= first {
		t.Fatal("the waits do not grow", first, second)
	}
}

// The access ran out while the provider was busy: out, then back by itself.
func TestAnExpiredSignInComesBackByItself(t *testing.T) {
	f := setup(t)
	a := f.slots["one"]
	loginSlot(t, a)
	plant(t, a, "old", time.Now().Add(-time.Hour), 30*time.Second)
	b := breakRoute(t, f)
	b.answer.Store(whole(503, "", ""))
	before := f.store.writesNow()
	if a.probe(t.Context()).Connected {
		t.Fatal("an expired credential serves")
	}
	if steps := f.store.stepsSince(before); steps != "claim,commit" {
		t.Fatal("the sign-in was not given back", steps)
	}
	b.answer.Store("")
	retryNow(a)
	if !a.probe(t.Context()).usable() {
		t.Fatal("the account did not come back")
	}
}

// Nothing the SDK still does in the background may use a sign-in given back.
func TestNoTokenRequestAfterTheVerdict(t *testing.T) {
	e := &exchange{}
	sent := 0
	send := transportFunc(func(*http.Request) (*http.Response, error) { sent++; return nil, unavailable })
	r, _ := http.NewRequest("POST", "https://auth.openai.com/oauth/token", nil)
	if e.settle() != neverSent {
		t.Fatal("nothing was sent")
	}
	if _, err := e.send(send, r); err == nil || sent != 0 {
		t.Fatal("a request went out after the verdict")
	}
	running := &exchange{}
	reached, leave := make(chan struct{}), make(chan struct{})
	go running.send(transportFunc(func(*http.Request) (*http.Response, error) {
		close(reached)
		<-leave
		return nil, unavailable
	}), r)
	<-reached
	if running.settle() != unknown {
		t.Fatal("a call still running counted as never sent")
	}
	close(leave)
	// One attempt that may have been taken outweighs any later one.
	both := &exchange{}
	both.note(unknown, answerLost, 0)
	both.note(undecided, providerBusy, 0)
	if both.settle() != unknown {
		t.Fatal("a later answer hid an unknown one")
	}
}

// A sign-out or a second owner between the claim and the write-back wins.
func TestAGivenBackSignInNeverOverwritesANewerRecord(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	b := breakRoute(t, f)
	b.answer.Store(whole(503, "", ""))
	f.store.mu.Lock()
	reached, hold := make(chan struct{}), make(chan struct{})
	f.store.commitReached, f.store.commitHold = reached, hold
	f.store.mu.Unlock()
	done := make(chan reading)
	go func() { done <- a.probe(context.Background()) }()
	<-reached
	f.store.mu.Lock()
	marker := "pool-v1.empty." + strings.Repeat("c", 64)
	f.store.data["one"] = marker
	f.store.mu.Unlock()
	close(hold)
	if (<-done).Connected {
		t.Fatal("a signed-out account serves")
	}
	f.store.mu.Lock()
	defer f.store.mu.Unlock()
	if f.store.data["one"] != marker {
		t.Fatal("a signed-out account came back")
	}
}

func TestTwoProxiesNeverRenewTogether(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	b := breakRoute(t, f)
	b.answer.Store(whole(503, "", ""))
	other := &slot{account: a.account, vault: a.vault, transport: a.transport, quota: a.quota}
	f.store.mu.Lock()
	reached, hold := make(chan struct{}), make(chan struct{})
	f.store.commitReached, f.store.commitHold = reached, hold
	f.store.mu.Unlock()
	done := make(chan struct{})
	go func() { defer close(done); a.probe(context.Background()) }()
	<-reached
	asked := b.asked.Load()
	other.probe(t.Context())
	if b.asked.Load() != asked {
		t.Fatal("a second proxy renewed while the first held the claim")
	}
	close(hold)
	<-done
	if _, c, err := a.read(t.Context()); err != nil || c.Access != "old" {
		t.Fatal("the sign-in was not given back", err)
	}
}

// An access that does not end soon, so nothing is urgent.
var never = time.Now().Add(1000 * time.Hour)

// An hour, and a day, of a provider that only answers 503, asked by fourteen
// accounts that are all due and probed every minute. A try is two writes.
func TestAnOutageCostsFewTries(t *testing.T) {
	for _, tc := range []struct {
		span time.Duration
		most int
	}{{time.Hour, 18}, {24 * time.Hour, 100}} {
		synctest.Test(t, func(t *testing.T) {
			host := &renewals{}
			var slots []*slot
			for i := range 14 {
				slots = append(slots, &slot{account: account{Account: fmt.Sprintf("slot-%d", i)}, renewals: host})
			}
			c := credential{Expires: time.Now().Add(2 * time.Hour)}
			tries := 0
			for start := time.Now(); time.Since(start) < tc.span; time.Sleep(time.Minute) {
				var going []*slot
				for _, a := range slots {
					if !time.Now().Before(a.claimAfter) && host.begin(a.tries, c.Expires, time.Now()) {
						going = append(going, a)
					}
				}
				for _, a := range going {
					tries++
					host.undecided(a.Account, 0)
					a.postpone(providerBusy, c, 0)
					host.done()
				}
			}
			t.Logf("%d tries in %s", tries, tc.span)
			if tries > tc.most || tries < 5 {
				t.Fatal("tries", tries)
			}
			// The first new sign-in lets the others go.
			host.renewed()
			if !host.begin(0, never, time.Now()) || !host.begin(0, never, time.Now()) {
				t.Fatal("the others still wait")
			}
		})
	}
}

// Once an answer was lost, the next account does not follow it at once.
func TestALostAnswerHoldsTheOthersBack(t *testing.T) {
	host := &renewals{}
	now := time.Now()
	if !host.begin(0, never, now) {
		t.Fatal("the first may go")
	}
	host.lost("one")
	host.done()
	if host.begin(0, never, now) {
		t.Fatal("a second account risked its sign-in at once")
	}
	later := now.Add(time.Hour)
	if !host.begin(0, never, later) || host.begin(0, never, later) {
		t.Fatal("later, one account tries for all")
	}
}

// One account the provider refuses is its own trouble. A second one in a row
// may be somebody else answering for the provider.
func TestRefusalsInARowHoldTheOthersBack(t *testing.T) {
	host, now := &renewals{}, time.Now()
	host.refused("one")
	host.refused("one")
	if !host.begin(0, never, now) {
		t.Fatal("one refused account held the others back")
	}
	host.done()
	host.refused("two")
	if host.begin(0, never, now) || !host.begin(0, never, now.Add(time.Hour)) {
		t.Fatal("the third account did not wait")
	}
	// A third one makes it an hour, however few minutes two of them cost.
	host.done()
	host.refused("three")
	if host.begin(0, never, now.Add(55*time.Minute)) || !host.begin(0, never, now.Add(61*time.Minute)) {
		t.Fatal("the fourth account did not wait an hour")
	}
	host.done()
	host.renewed()
	host.refused("four")
	if !host.begin(0, never, now) {
		t.Fatal("a renewal did not clear the row of refusals")
	}
	// An account that was signed out no longer counts.
	host.done()
	host.lost("four")
	host.forget("four")
	if !host.begin(0, never, time.Now()) {
		t.Fatal("a signed-out account still holds the others back")
	}
}

// Accounts that never get a decision, some told to wait an hour, beside healthy
// ones that meet a passing fault now and then, or lose one answer a day, and
// are then signed in anew. Or the route closes for 15 minutes, or the proxy
// restarts, every seven hours. No healthy access may
// run out behind the others. With other seeds one still can, after three faults
// of its own in a row.
func TestBrokenAccountsDoNotHoldUpHealthyOnes(t *testing.T) {
	for _, tc := range []struct {
		healthy, broken int
		life, after     time.Duration
	}{
		{13, 1, time.Hour, 0}, {12, 2, time.Hour, 0}, {1, 3, time.Hour, 0},
		{12, 2, 8 * time.Hour, 0}, {1, 5, 8 * time.Hour, 0}, {1, 1, 8 * time.Hour, time.Hour}, {1, 2, 8 * time.Hour, 0},
		{1, 2, 8 * time.Hour, time.Hour}, {2, 3, 8 * time.Hour, 0}, {12, 2, 240 * time.Hour, 0},
	} {
		for _, event := range []string{"no fault", "passing faults", "a lost answer a day", "a closed route", "restarts"} {
			t.Run(fmt.Sprintf("%d and %d, %s, %s, %s", tc.healthy, tc.broken, tc.life, tc.after, event), func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					// With this seed one ran out after a closed route, before an
					// account about to run out was let past the others.
					random := mathrand.New(mathrand.NewPCG(14, 2))
					type one struct {
						*slot
						c       credential
						healthy bool
					}
					host := &renewals{}
					var all []*one
					for i := range tc.healthy + tc.broken {
						issued := time.Now().Add(-time.Duration(random.Int64N(int64(tc.life / 2))))
						all = append(all, &one{&slot{account: account{Account: fmt.Sprintf("slot-%d", i)}, renewals: host}, credential{Issued: issued, Expires: issued.Add(tc.life)}, i < tc.healthy})
					}
					fresh := func(a *one) {
						a.tries, a.looks, a.claimAfter = 0, 0, time.Time{}
						a.c = credential{Issued: time.Now(), Expires: time.Now().Add(tc.life)}
					}
					shortest, lost, faults := tc.life, time.Now(), 0
					for start := time.Now(); time.Since(start) < 60*24*time.Hour; time.Sleep(time.Minute) {
						since := time.Since(start) % (7 * time.Hour)
						if event == "restarts" && since == 0 {
							faults++
							*host = renewals{}
							for _, a := range all {
								a.tries, a.looks, a.claimAfter = 0, 0, time.Time{}
							}
						}
						var going []*one
						for _, i := range random.Perm(len(all)) {
							a, now := all[i], time.Now()
							if refreshDue(a.c, now.Add(-stagger(a.Account, a.c))) && !now.Before(a.claimAfter) && host.begin(a.tries, a.c.Expires, now) {
								going = append(going, a)
							}
						}
						for _, a := range going {
							switch {
							case event == "a closed route" && since < 15*time.Minute:
								faults++
								a.lookAgain(a.c)
							case !a.healthy:
								host.undecided(a.Account, tc.after)
								a.postpone(providerBlocks, a.c, tc.after)
							case event == "passing faults" && random.IntN(50) == 0:
								faults++
								host.undecided(a.Account, 0)
								a.postpone(providerBusy, a.c, 0)
							case event == "a lost answer a day" && time.Since(lost) > 24*time.Hour:
								faults++
								lost = time.Now()
								host.lost(a.Account)
								// Somebody signs it in anew. The others still wait.
								fresh(a)
							default:
								shortest = min(shortest, time.Until(a.c.Expires))
								host.renewed()
								fresh(a)
							}
							host.done()
						}
					}
					t.Logf("%d faults, the closest a healthy account came to its end: %s", faults, shortest)
					if shortest < 5*time.Minute || event != "no fault" && faults == 0 {
						t.Fatal("a healthy account was held up")
					}
				})
			})
		}
	}
}

func TestAccountsDueTogetherSpreadOut(t *testing.T) {
	now := time.Now()
	c := credential{Issued: now.Add(-6 * time.Hour), Expires: now.Add(2 * time.Hour)}
	at := map[time.Duration]bool{}
	for i := range 20 {
		late := stagger(fmt.Sprintf("slot-%d", i), c)
		if late < 0 || late > refreshLead/8 {
			t.Fatal("out of range", late)
		}
		at[late.Truncate(time.Minute)] = true
	}
	if len(at) < 8 {
		t.Fatal("accounts due together renew together", len(at))
	}
}

// The writer learns which account serves on borrowed time, why and until when.
func TestTheInventoryNamesWhatCannotRenew(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	b := breakRoute(t, f)
	header := func() string {
		r := httptest.NewRequestWithContext(t.Context(), "POST", "/inventory", nil)
		r.Header.Set("Authorization", "Bearer "+f.key)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		return w.Header().Get(renewalsHeader)
	}
	_, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	is := func(reason string) {
		t.Helper()
		want := "v1"
		if reason != "" {
			want = fmt.Sprintf("v1;one=%s,%d", reason, c.Expires.UnixMilli())
		}
		// An inventory does not wait for the try it starts.
		header()
		waitFor(t, "the end of the try", func() bool { return a.gate.during() == nil })
		if got := header(); got != want {
			t.Fatal("got", got, "want", want)
		}
	}
	b.answer.Store(whole(503, "", "private marker"))
	is(providerBusy)
	b.at.Store(nameUnknown)
	retryNow(a)
	is(routeClosed)
	b.at.Store(cut(""))
	f.store.unsent.Store(true)
	retryNow(a)
	is(storeRefuses)
	f.store.unsent.Store(false)
	// Refused: it is out, and said until a new sign-in serves, also when that
	// sign-in's own reply was lost.
	b.answer.Store(whole(400, "", `{"error":"invalid_grant"}`))
	retryNow(a)
	header()
	waitFor(t, "the end of the try", func() bool { return a.gate.during() == nil })
	if got := header(); !strings.HasPrefix(got, "v1;one=lost,") {
		t.Fatal("got", got)
	}
	f.store.mu.Lock()
	claim := f.store.data["one"]
	f.store.mu.Unlock()
	fresh := credential{Access: "new", Refresh: "new", Subject: c.Subject, Issued: time.Now(), Expires: time.Now().Add(8 * time.Hour)}
	left := a.trouble.Load()
	if _, err := a.swap(t.Context(), claim, fresh, signIn); err != nil {
		t.Fatal(err)
	}
	a.trouble.Store(left)
	header()
	is("")
}

// The old sign-in goes back and the store's answer is no yes. The writer may
// still be at it, so this is not called lost, and a readable sign-in ends it.
func TestAWriteBackInDoubtIsNotCalledLost(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	b := breakRoute(t, f)
	b.answer.Store(whole(503, "", ""))
	f.store.mu.Lock()
	f.store.drain, f.store.drainStep = "gone", "commit"
	f.store.mu.Unlock()
	if a.probe(t.Context()).Connected {
		t.Fatal("it serves without a sign-in")
	}
	if got := f.troubles(); !strings.HasPrefix(got, "v1;one=unconfirmed,") {
		t.Fatal("got", got)
	}
	// The writer got it through after all.
	f.store.mu.Lock()
	claim := f.store.data["one"]
	f.store.drain, f.store.drainStep = "", ""
	f.store.mu.Unlock()
	late := credential{Access: "old", Refresh: "old", Subject: "fake", Expires: time.Now().Add(time.Hour)}
	if _, err := a.swap(t.Context(), claim, late, refreshCommit); err != nil {
		t.Fatal(err)
	}
	if !a.probe(t.Context()).usable() || f.troubles() != "v1" {
		t.Fatal("got", f.troubles())
	}
}

// The writer refuses the claim outright, again and again. The record stays
// readable, which is no news, so the account stays in the list.
func TestARefusedClaimStaysInTheList(t *testing.T) {
	f := setup(t)
	a := dueSlot(t, f, "one")
	breakRoute(t, f)
	f.store.mu.Lock()
	f.store.drain, f.store.drainStep = "gone", "claim"
	f.store.mu.Unlock()
	for range 3 {
		a.probe(t.Context())
		if got := f.troubles(); !strings.HasPrefix(got, "v1;one=unconfirmed,") {
			t.Fatal("got", got)
		}
		a.reading.ObservedAt = 0
		a.current(t.Context(), false)
		if got := f.troubles(); !strings.HasPrefix(got, "v1;one=unconfirmed,") {
			t.Fatal("a look took it off the list")
		}
	}
	f.store.mu.Lock()
	f.store.drain, f.store.drainStep = "", ""
	f.store.mu.Unlock()
	if !a.probe(t.Context()).usable() || f.troubles() != "v1" {
		t.Fatal("got", f.troubles())
	}
}
