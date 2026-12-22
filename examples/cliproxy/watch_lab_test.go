package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// A provider whose streams send their first event and then stay open until
// the test releases them or the sidecar goes away.
type openStreams struct {
	lab *lab
	// Send only the response headers, so nothing reaches the gateway
	// before the cut.
	early   bool
	opened  chan string
	endings chan ending
	release chan struct{}
}

type ending struct {
	credential string
	gone       bool
}

const created = `{"type":"response.created","response":{"id":"resp","created_at":1,"model":"gpt-5","status":"in_progress","output":[]}}`

var opening = []string{
	`{"type":"response.output_item.added","output_index":0,"item":{"type":"message","role":"assistant","id":"m","content":[]}}`,
	`{"type":"response.content_part.added","output_index":0,"content_index":0,"item_id":"m","part":{"type":"output_text","text":""}}`,
	`{"type":"response.output_text.delta","output_index":0,"content_index":0,"item_id":"m","delta":"a"}`,
}

const completed = `{"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}`

func (u *openStreams) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/backend-api/codex/responses" {
		u.lab.vendor(w, r)
		return
	}
	credential := r.Header.Get("Authorization")
	// The server notices the client going away only once the body is read.
	io.Copy(io.Discard, r.Body)
	w.Header().Set("Content-Type", "text/event-stream")
	var events []string
	if !u.early {
		events = append([]string{created}, opening...)
	}
	for _, e := range events {
		fmt.Fprintf(w, "data: %s\n\n", e)
	}
	http.NewResponseController(w).Flush()
	u.opened <- credential
	select {
	case <-r.Context().Done():
		u.endings <- ending{credential, true}
	case <-u.release:
		fmt.Fprintf(w, "data: %s\n\n", completed)
		u.endings <- ending{credential, false}
	}
}

// Lines the sidecar reported, safe to read while it writes.
type lines struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lines) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lines) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

type watchLab struct {
	*lab
	up     *openStreams
	server *httptest.Server
	said   *lines
}

var quick = watchTimes{every: 30 * time.Millisecond, misses: 3, refusals: time.Hour}

func watchSetup(t *testing.T, times watchTimes) *watchLab {
	t.Helper()
	up := &openStreams{opened: make(chan string, 64), endings: make(chan ending, 64), release: make(chan struct{})}
	f := setupWithHandler(t, up)
	up.lab = f
	said := &lines{}
	for _, id := range []string{"one", "two"} {
		loginSlot(t, f.slots[id])
		f.slots[id].watchTimes = times
		f.slots[id].report = said
	}
	server := httptest.NewServer(f.pool)
	t.Cleanup(server.Close)
	return &watchLab{lab: f, up: up, server: server, said: said}
}

type answer struct {
	body string
	err  error
}

// open starts a stream on the slot and returns once the provider has sent
// its first event, with the credential the provider saw.
func (f *watchLab) open(t *testing.T, account string) (string, chan answer) {
	t.Helper()
	body := `{"model":"gpt-5","stream":true,"input":"test"}`
	r, _ := http.NewRequestWithContext(t.Context(), "POST", f.server.URL+"/v1/responses", strings.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+f.key)
	r.Header.Set("X-Pool-Account", account)
	r.Header.Set("X-Pool-Provider", "codex")
	r.Header.Set("X-Pool-Model", "gpt-5")
	done := make(chan answer, 1)
	first := make(chan struct{})
	go func() {
		res, err := http.DefaultClient.Do(r)
		if err != nil {
			done <- answer{err: err}
			return
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			done <- answer{err: fmt.Errorf("status %d", res.StatusCode)}
			return
		}
		var data bytes.Buffer
		buf := make([]byte, 4096)
		for {
			n, err := res.Body.Read(buf)
			if n > 0 && data.Len() == 0 {
				close(first)
			}
			data.Write(buf[:n])
			if err == io.EOF {
				done <- answer{data.String(), nil}
				return
			}
			if err != nil {
				done <- answer{data.String(), err}
				return
			}
		}
	}()
	select {
	case credential := <-f.up.opened:
		if !f.up.early {
			// The gateway has output before the test goes on.
			select {
			case <-first:
			case a := <-done:
				t.Fatal("the stream ended before output", a.err)
			case <-time.After(10 * time.Second):
				t.Fatal("no output reached the gateway")
			}
		}
		return credential, done
	case a := <-done:
		t.Fatal("the stream did not open", a.err)
	case <-time.After(10 * time.Second):
		t.Fatal("the stream did not open")
	}
	return "", nil
}

func (f *watchLab) ending(t *testing.T) ending {
	t.Helper()
	select {
	case e := <-f.up.endings:
		return e
	case <-time.After(10 * time.Second):
		t.Fatal("the provider request is still open")
	}
	return ending{}
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func clean(t *testing.T, done chan answer) {
	t.Helper()
	select {
	case a := <-done:
		if a.err != nil || !strings.Contains(a.body, "response.completed") {
			t.Fatal("a stream that should finish was cut", a.err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the stream did not finish")
	}
}

// broken checks a stream cut after output: it breaks off, with no final event.
// A cut ends the request before it reports, so both peers can see the end
// first. Wait for the line, then require exactly that one.
func (f *watchLab) reported(t *testing.T, reason string) {
	t.Helper()
	waitFor(t, "the report of the cut", func() bool { return f.said.String() != "" })
	if got := f.said.String(); got != "pool-proxy: ended live requests on slot one: "+reason+"\n" {
		t.Fatalf("reported %q", got)
	}
}

func broken(t *testing.T, done chan answer) {
	t.Helper()
	select {
	case a := <-done:
		if a.err == nil || !strings.Contains(a.body, "output_text.delta") || strings.Contains(a.body, "response.completed") {
			t.Fatal("a cut stream ended cleanly or lost its output", a.err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the client still waits on a cut stream")
	}
}

// successor seals another credential for the slot, as a successor's sidecar
// would, without telling this one.
func successor(t *testing.T, a *slot) string {
	t.Helper()
	_, c, err := a.read(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	c.Access = "successor"
	plain, _ := json.Marshal(c)
	nonce := make([]byte, a.vault.cipher.NonceSize())
	rand.Read(nonce)
	return base64.RawURLEncoding.EncodeToString(a.vault.cipher.Seal(nonce, nonce, plain, a.binding()))
}
