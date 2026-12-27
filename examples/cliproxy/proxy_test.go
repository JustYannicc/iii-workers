package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const configJSON = `[
 {"account":"one","provider":"codex","maxStreams":3,"bucket":"one","models":[{"model":"gpt-5","aliases":[],"restriction":null}]},
 {"account":"two","provider":"codex","maxStreams":3,"bucket":"two","models":[{"model":"gpt-5","aliases":[],"restriction":null}]},
 {"account":"three","provider":"claude","maxStreams":3,"bucket":"three","models":[{"model":"claude-sonnet-4-5","aliases":[],"restriction":null}]}
]`

func listener(t *testing.T) net.Listener {
	t.Helper()
	dir, e := os.MkdirTemp("/tmp", "sock")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	l, e := net.Listen("unix", filepath.Join(dir, "s"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { l.Close() })
	return l
}

type store struct {
	mu         sync.Mutex
	data       map[string]string
	denied     bool
	service    string
	keyReads   int
	failAt     int
	writes     int
	operations []string
	steps      []string
	wantProbe  string
	// Answer writes as a drain the gateway gave up on, with this body; only
	// writes of drainStep when it is set.
	drain, drainStep string
	// When set, a claim waits for it to close before it is answered.
	hold chan struct{}
	// When set, a commit closes commitReached, then waits for commitHold.
	commitHold, commitReached chan struct{}
	// Plain record reads, as the watch makes them: never answered (a frozen
	// gateway), answered late, closed unanswered, or refused (a drain).
	silent, refuse atomic.Bool
	delay          atomic.Int64
	drop           atomic.Int32
	refused        atomic.Int32
	counts         sync.Mutex
	readsBy        map[string]int
	// Records and keys sent in full, as the gateway sends them only after
	// reading the store. A record named by its mark is answered unchanged,
	// unless the gateway knows no marks. limited refuses a ticket's read.
	sent, unchanged int
	noMarks         bool
	limited         bool
	// Plain reads get no word on the record, and claims are not sent.
	unsure, unsent, gone atomic.Bool
}

func (s *store) readsOf(account string) int {
	s.counts.Lock()
	defer s.counts.Unlock()
	return s.readsBy[account]
}

// plain stands in for the gateway's handling of a plain read before it
// reaches the record. It reports whether the read was answered here.
func (s *store) plain(w http.ResponseWriter, r *http.Request, account string) bool {
	s.counts.Lock()
	if s.readsBy == nil {
		s.readsBy = map[string]int{}
	}
	s.readsBy[account]++
	s.counts.Unlock()
	// The server notices the client going away only once the body is read.
	io.Copy(io.Discard, r.Body)
	if s.silent.Load() {
		<-r.Context().Done()
		return true
	}
	if d := s.delay.Load(); d > 0 {
		select {
		case <-time.After(time.Duration(d)):
		case <-r.Context().Done():
			return true
		}
	}
	for n := s.drop.Load(); n > 0; n = s.drop.Load() {
		if s.drop.CompareAndSwap(n, n-1) {
			if c, _, err := http.NewResponseController(w).Hijack(); err == nil {
				c.Close()
			}
			return true
		}
	}
	if s.gone.Load() {
		w.WriteHeader(http.StatusGone)
		return true
	}
	if s.unsure.Load() {
		w.Header().Set(unsureHeader, "1")
		w.WriteHeader(403)
		return true
	}
	if s.refuse.Load() {
		s.refused.Add(1)
		w.WriteHeader(403)
		return true
	}
	return false
}

func (s *store) answer(w http.ResponseWriter, r *http.Request, value string) {
	if s.limited && r.Header.Get("X-Pool-Probe") != "" {
		w.WriteHeader(http.StatusTooManyRequests)
		return
	}
	key := &vault{marking: markingKey(strings.Repeat("a", 64))}
	if known := r.Header.Get(knownHeader); !s.noMarks && known != "" && known == key.mark(value) {
		s.unchanged++
		w.WriteHeader(http.StatusNoContent)
		return
	}
	s.sent++
	io.WriteString(w, value)
}

func (s *store) writesNow() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.writes
}

func (s *store) sentRecords() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sent
}

func (s *store) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var in map[string]string
	decoded := json.NewDecoder(r.Body).Decode(&in) == nil
	if decoded && in["value"] == "" && in["expected"] == "" && r.Header.Get("X-Pool-Probe") == "" && s.plain(w, r, in["account"]) {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if !decoded || s.denied || r.Header.Get("Authorization") != "Bearer "+strings.Repeat("a", 64) || r.Header.Get("X-Pool-Probe") != s.wantProbe {
		w.WriteHeader(403)
		return
	}
	if in["value"] == "key" && in["expected"] == "" {
		s.keyReads++
		if s.service == "" {
			w.WriteHeader(403)
			return
		}
		s.answer(w, r, s.service)
		return
	}
	account := in["account"]
	old := s.data[account]
	if old == "" {
		old = "empty"
	}
	if in["value"] == "" {
		s.answer(w, r, old)
		return
	}
	s.writes++
	s.operations = append(s.operations, r.Header.Get("X-Pool-Operation"))
	s.steps = append(s.steps, r.Header.Get("X-Pool-Step"))
	if hold := s.hold; hold != nil && r.Header.Get("X-Pool-Step") == "claim" {
		s.mu.Unlock()
		// As the gateway does, a drain whose client has gone writes nothing.
		select {
		case <-hold:
		case <-r.Context().Done():
			s.mu.Lock()
			return
		}
		s.mu.Lock()
		if r.Context().Err() != nil {
			return
		}
		if old != s.data[account] && !(old == "empty" && s.data[account] == "") {
			w.WriteHeader(409)
			return
		}
	}
	if hold := s.commitHold; hold != nil && r.Header.Get("X-Pool-Step") == "commit" {
		s.commitHold = nil
		close(s.commitReached)
		s.mu.Unlock()
		select {
		case <-hold:
		case <-r.Context().Done():
		}
		s.mu.Lock()
		old = s.data[account]
	}
	if s.unsent.Load() && r.Header.Get("X-Pool-Step") == "claim" {
		w.WriteHeader(409)
		io.WriteString(w, unsentRefusal)
		return
	}
	if s.drain != "" && (s.drainStep == "" || s.drainStep == r.Header.Get("X-Pool-Step")) {
		w.WriteHeader(409)
		io.WriteString(w, s.drain)
		return
	}
	if old != in["expected"] || s.writes == s.failAt {
		w.WriteHeader(409)
		return
	}
	s.data[account] = in["value"]
	io.WriteString(w, "swapped")
}

// Terminate a real SOCKS handshake before serving TLS entirely in the
// fixture. No DNS, external socket or system trust is needed.
type socksListener struct {
	net.Listener
	rejected atomic.Bool
}

func (l *socksListener) Accept() (net.Conn, error) {
	for {
		c, e := l.Listener.Accept()
		if e != nil {
			return nil, e
		}
		if l.handshake(c) {
			return c, nil
		}
		c.Close()
	}
}
func (l *socksListener) handshake(c net.Conn) bool {
	var buf [260]byte
	if _, e := io.ReadFull(c, buf[:3]); e != nil || !bytes.Equal(buf[:3], []byte{5, 1, 0}) {
		return false
	}
	c.Write([]byte{5, 0})
	if _, e := io.ReadFull(c, buf[:5]); e != nil || !bytes.Equal(buf[:4], []byte{5, 1, 0, 3}) {
		return false
	}
	n := int(buf[4])
	if _, e := io.ReadFull(c, buf[:n+2]); e != nil || binary.BigEndian.Uint16(buf[n:]) != 443 {
		return false
	}
	switch string(buf[:n]) {
	case "auth.openai.com", "chatgpt.com", "platform.claude.com", "api.anthropic.com", "generativelanguage.googleapis.com":
	default:
		return false
	}
	if l.rejected.Load() {
		c.Write([]byte{5, 4, 0, 1, 0, 0, 0, 0, 0, 0})
		return false
	}
	c.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
	return true
}

type lab struct {
	*pool
	store        *store
	proxy        *socksListener
	hits, grants atomic.Int32
	response     atomic.Int32
	credential   atomic.Value
}

func setup(t *testing.T) *lab { return setupWithHandler(t, nil) }
func setupWithHandler(t *testing.T, handler http.Handler) *lab {
	t.Helper()
	s := &store{data: map[string]string{}}
	local := listener(t)
	vaultServer := &http.Server{Handler: s}
	go vaultServer.Serve(local)
	t.Cleanup(func() { vaultServer.Close() })
	key := strings.Repeat("a", 64)
	v, e := newVault(socket(local.Addr().String()), key, make([]byte, 32))
	if e != nil {
		t.Fatal(e)
	}
	sk, e := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{"chatgpt.com", "auth.openai.com", "platform.claude.com", "api.anthropic.com", "generativelanguage.googleapis.com"}, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour)}
	der, e := x509.CreateCertificate(rand.Reader, cert, cert, sk.Public(), sk)
	if e != nil {
		t.Fatal(e)
	}
	roots := x509.NewCertPool()
	root, e := x509.ParseCertificate(der)
	if e != nil {
		t.Fatal(e)
	}
	roots.AddCert(root)
	socks := &socksListener{Listener: listener(t)}
	tr, e := providerTransport(socket(socks.Addr().String()), roots)
	if e != nil {
		t.Fatal(e)
	}
	p, e := configure([]byte(configJSON), key, v, tr)
	if e != nil {
		t.Fatal(e)
	}
	f := &lab{pool: p, store: s, proxy: socks}
	if handler == nil {
		handler = http.HandlerFunc(f.vendor)
	}
	upstream := &http.Server{Handler: handler}
	go upstream.Serve(tls.NewListener(socks, &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: sk}}}))
	t.Cleanup(func() { upstream.Close() })
	return f
}

func (f *lab) vendor(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/oauth/token", "/v1/oauth/token":
		n := f.grants.Add(1)
		jwt := "e30." + base64.RawURLEncoding.EncodeToString([]byte(`{"https://api.openai.com/auth":{"chatgpt_account_id":"fake"}}`)) + ".test"
		fmt.Fprintf(w, `{"access_token":"synthetic-access-%d","refresh_token":"grant-%d","expires_in":3600,"id_token":%q,"account":{"uuid":"fake"},"organization":{"uuid":"org"}}`, n, n, jwt)
	case "/api/oauth/profile", "/api/oauth/claude_cli/roles":
		io.WriteString(w, `{"account":{"uuid":"fake"},"organization":{"uuid":"org"}}`)
	case "/backend-api/wham/usage":
		fmt.Fprintf(w, `{"rate_limit":{"primary_window":{"used_percent":20,"limit_window_seconds":18000,"reset_at":%d},"secondary_window":{"used_percent":40,"limit_window_seconds":604800,"reset_at":%d}}}`, time.Now().Unix()+3600, time.Now().Unix()+86400)
	case "/api/oauth/usage":
		fmt.Fprintf(w, `{"five_hour":{"utilization":10,"resets_at":%q},"seven_day":{"utilization":50,"resets_at":%q}}`, time.Now().Add(time.Hour).Format(time.RFC3339), time.Now().Add(48*time.Hour).Format(time.RFC3339))
	case "/backend-api/codex/responses", "/v1/messages":
		f.hits.Add(1)
		f.credential.Store(r.Header.Get("Authorization"))
		if f.response.Load() == -2 {
			streamFixture(w, r.URL.Path)
			return
		}
		if f.response.Load() == -1 {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: "+`{"type":"response.failed","response":{"error":{"type":"usage_limit_reached","message":"usage limit reached","resets_in_seconds":60}}}`+"\n\n")
			return
		}
		if status := f.response.Load(); status != 0 {
			w.Header().Set("Retry-After", "23")
			w.Header().Set("Location", "https://example.com/")
			w.WriteHeader(int(status))
			io.WriteString(w, `{"error":{"message":"private marker"}}`)
			return
		}
		if r.URL.Path == "/v1/messages" {
			io.WriteString(w, `{"id":"msg","type":"message","role":"assistant","content":[{"type":"text","text":"hello"}]}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: "+`{"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[]}}`+"\n\n")
	default:
		w.WriteHeader(404)
	}
}

var session = strings.Repeat("b", 64)

func start(t *testing.T, a *slot) string {
	t.Helper()
	link, e := a.start(t.Context(), session)
	if e != nil {
		t.Fatal(e)
	}
	u, e := url.Parse(link)
	if e != nil {
		t.Fatal(e)
	}
	if u.Query().Get("code_challenge_method") != "S256" || u.Query().Get("code_challenge") == "" {
		t.Fatal("PKCE absent")
	}
	return u.Query().Get("redirect_uri") + "?code=test&state=" + u.Query().Get("state")
}
func loginSlot(t *testing.T, a *slot) {
	t.Helper()
	if err := a.complete(t.Context(), session, start(t, a)); err != nil {
		t.Fatal("exchange", err)
	}
	if r := a.probe(t.Context()); !r.usable() {
		t.Fatal("probe", a.Provider, r.Connected, r.Healthy)
	}
}

func (f *lab) request(account string, stream bool) *httptest.ResponseRecorder {
	a := f.slots[account]
	path := "/v1/responses"
	if a.Provider == "claude" {
		path = "/v1/messages"
	}
	name := a.Models[0].Model
	body := fmt.Sprintf(`{"model":%q,"stream":%t,"input":"test","max_tokens":32,"messages":[{"role":"user","content":"test"}]}`, name, stream)
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+f.key)
	r.Header.Set("X-Pool-Model", name)
	r.Header.Set("X-Pool-Provider", a.Provider)
	r.Header.Set("X-Pool-Account", account)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	return w
}

func TestPinnedExecutor(t *testing.T) {
	f := setup(t)
	for _, id := range []string{"one", "two", "three"} {
		loginSlot(t, f.slots[id])
	}
	for i, tc := range []struct {
		id     string
		stream bool
		status int32
		want   int
		token  string
	}{
		{"two", false, 429, 429, "2"}, {"one", true, 0, 200, "1"}, {"three", false, 0, 200, "3"}, {"two", false, 307, 502, "2"}, {"one", false, 415, 502, "1"}, {"two", false, 0, 200, "2"},
	} {
		f.response.Store(tc.status)
		w := f.request(tc.id, tc.stream)
		if w.Code != tc.want || f.hits.Load() != int32(i+1) || f.credential.Load() != "Bearer synthetic-access-"+tc.token {
			t.Fatalf("attempt %d got %d, hits %d", i, w.Code, f.hits.Load())
		}
		if tc.stream && !strings.Contains(w.Body.String(), "response.completed") {
			t.Error("stream lost")
		}
		if tc.want == 429 && w.Header().Get("Retry-After") != "23" || strings.Contains(w.Body.String(), "private marker") || w.Header().Get("Location") != "" {
			t.Error("unsafe error")
		}
	}
	f.proxy.rejected.Store(true)
	if w := f.request("one", true); w.Code != 503 || w.Header().Get(unsentHeader) != "1" || f.hits.Load() != 6 {
		t.Error("SOCKS rejection bypassed or called a sent request")
	}
	f.proxy.Close()
	if w := f.request("three", false); w.Code != 503 || w.Header().Get(unsentHeader) != "1" || f.hits.Load() != 6 {
		t.Error("outage bypassed or called a sent request")
	}
}

func TestCallback(t *testing.T) {
	f := setup(t)
	a := f.slots["three"]
	cb := start(t, a)
	for _, bad := range []string{cb + "&code=2", cb + "&state=2", strings.Replace(cb, "code=test", "code=test%23other", 1), strings.Replace(cb, "localhost", "127.0.0.1", 1), cb + "&x=1", cb + "#x"} {
		if a.complete(t.Context(), session, bad) == nil {
			t.Error("accepted bad callback")
		}
	}
	if f.slots["two"].complete(t.Context(), session, cb) == nil || a.complete(t.Context(), f.key, cb) == nil || f.grants.Load() != 0 {
		t.Fatal("wrong binding")
	}
	if a.complete(t.Context(), session, cb) != nil || a.complete(t.Context(), session, cb) == nil || f.grants.Load() != 1 {
		t.Error("replay")
	}
	cb = start(t, a)
	a.pending.Load().until = time.Now().Add(-time.Second)
	if a.complete(t.Context(), session, cb) == nil {
		t.Error("expired")
	}
	f.proxy.Close()
	if a.complete(t.Context(), session, start(t, a)) == nil || f.grants.Load() != 1 {
		t.Error("direct exchange")
	}
}

func TestRefresh(t *testing.T) {
	for _, id := range []string{"one", "three"} {
		t.Run(id, func(t *testing.T) {
			f := setup(t)
			a := f.slots[id]
			loginSlot(t, a)
			expire := func() {
				raw, c, e := a.read(t.Context())
				if e != nil {
					t.Fatal(e)
				}
				c.Expires = time.Now()
				if _, e = a.swap(t.Context(), raw, c, refreshCommit); e != nil {
					t.Fatal(e)
				}
			}
			expire()
			var wg sync.WaitGroup
			for range 8 {
				wg.Go(func() {
					a.probe(t.Context())
				})
			}
			wg.Wait()
			if !a.probe(t.Context()).usable() || f.grants.Load() != 2 {
				t.Fatal("duplicate exchange")
			}
			expire()
			f.store.mu.Lock()
			f.store.failAt = f.store.writes + 2
			f.store.mu.Unlock()
			if a.probe(t.Context()).Connected {
				t.Fatal("ambiguous grant usable")
			}
			restarted := &slot{account: a.account, vault: a.vault, transport: a.transport}
			if restarted.probe(t.Context()).Connected || f.grants.Load() != 3 {
				t.Fatal("retried uncertain exchange")
			}
			if _, err := restarted.start(t.Context(), session); err == nil || restarted.pending.Load() != nil {
				t.Fatal("offered sign-in over an unresolved refresh claim")
			}
			f.store.mu.Lock()
			defer f.store.mu.Unlock()
			if got := strings.Join(f.store.operations, ","); got != "account.sign_in,refresh,refresh,refresh,refresh,refresh,refresh" {
				t.Fatal("incorrect sign-in or rotation classification", got)
			}
			if strings.Contains(f.store.data[id], "grant-") {
				t.Fatal("plaintext")
			}
		})
	}
}

func TestClosed(t *testing.T) {
	f := setup(t)
	f.store.denied = true
	if _, err := f.slots["one"].start(context.Background(), session); err == nil {
		t.Fatal("missing grant")
	}
	for _, in := range []string{strings.Replace(configJSON, `"maxStreams":3`, `"proxy-url":"direct","maxStreams":3`, 1), strings.Replace(configJSON, `"restriction":null`, `"restriction":{}`, 1)} {
		if _, err := configure([]byte(in), f.key, nil, nil); err == nil {
			t.Error("unsafe slot")
		}
	}
}

func TestClaudeQuota(t *testing.T) {
	a := slot{account: account{Provider: "claude", Bucket: "shared"}}
	now := time.Now()
	for _, tc := range []struct {
		v    string
		want int
	}{{"0", 10000}, {"0.4", 9960}, {"1", 9900}, {"1.5", 9850}, {"50", 5000}, {"99.6", 40}, {"100", 0}} {
		body := fmt.Sprintf(`{"five_hour":{"utilization":%s,"resets_at":%q},"seven_day":{"utilization":50,"resets_at":%q}}`, tc.v, now.Add(time.Hour).Format(time.RFC3339), now.Add(48*time.Hour).Format(time.RFC3339))
		windows, _ := a.windows([]byte(body), now.UnixMilli())
		if len(windows) != 2 || windows[0].Remaining != tc.want {
			t.Fatal("bad limit", tc.v, windows)
		}
	}
}

func TestInitialSSERejection(t *testing.T) {
	f := setup(t)
	loginSlot(t, f.slots["one"])
	f.response.Store(-1)
	w := f.request("one", true)
	if w.Code != 429 || w.Header().Get("Retry-After") != "60" || f.hits.Load() != 1 {
		t.Fatalf("initial rejection: %d %q, %d attempts", w.Code, w.Header().Get("Retry-After"), f.hits.Load())
	}
}

func TestEmbeddedState(t *testing.T) {
	f := setup(t)
	a := f.slots["three"]
	cb := start(t, a)
	_, state, _ := strings.Cut(cb, "&state=")
	if a.complete(t.Context(), session, strings.Replace(cb, "code=test", "code=test%23"+state, 1)) != nil || f.grants.Load() != 1 {
		t.Error("matching embedded state")
	}
}

func TestUnsupportedAccountsNeverLeaveProcess(t *testing.T) {
	f := setup(t)
	for id, provider := range map[string]string{"one": "google-ultra", "two": "meta", "three": "xai"} {
		a := f.slots[id]
		a.Provider = provider
		if _, e := a.start(t.Context(), session); e == nil {
			t.Fatal("unsupported login")
		}
		if w := f.request(id, false); w.Code != 403 {
			t.Fatal("unsupported dispatch")
		}
	}
	for _, c := range f.capabilities(t.Context()) {
		if c.Method != "unavailable" || c.Status != "unsupported" {
			t.Fatal("misleading provider state")
		}
	}
	for _, r := range f.inventory(t.Context()) {
		if r.Connected || r.Healthy || len(r.Windows) != 0 {
			t.Fatal("unsupported capacity")
		}
	}
	if f.grants.Load() != 0 || f.hits.Load() != 0 {
		t.Fatal("unsupported provider contact")
	}
}

func (a *slot) admit(ctx context.Context, end context.CancelCauseFunc) (credential, func() bool, error) {
	return a.admitModel(ctx, end, "")
}
