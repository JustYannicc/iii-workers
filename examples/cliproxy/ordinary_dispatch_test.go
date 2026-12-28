package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

const ordinaryModel = "claude-sonnet-4-6"

// A synthetic Claude subscription. Usage GETs answer the current body; one
// GET can be parked and then answer a different body. The provider refuses
// inference only while a window binding Sonnet is exhausted, as the real
// one does.
type ordinaryProvider struct {
	mu          sync.Mutex
	reset       string
	body        string
	park        bool
	parkedBody  string
	exhausted   bool
	started     chan struct{}
	finish      chan struct{}
	gets, posts atomic.Int32
	refusals    atomic.Int32
}

func usageBody(reset string, sevenDay string, sonnet string) string {
	extra := ""
	if sonnet != "" {
		extra = fmt.Sprintf(`,"seven_day_sonnet":{"utilization":%s,"resets_at":%q}`, sonnet, reset)
	}
	return fmt.Sprintf(`{"five_hour":{"utilization":10,"resets_at":%[1]q},"seven_day":{"utilization":%[2]s,"resets_at":%[1]q}%[3]s,"extra_usage":{"is_enabled":false}}`, reset, sevenDay, extra)
}

// What the later observation reports. The healthy twin must be served.
var ordinaryVariants = map[string]struct {
	sevenDay, sonnet string
	exhausted        bool
}{
	"healthy":      {"10", "", false},
	"lower":        {"99.5", "", false},
	"zero":         {"100", "", true},
	"new-zero":     {"10", "100", true},
	"new-positive": {"10", "10", false},
}

func (p *ordinaryProvider) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Method == "POST" {
		p.posts.Add(1)
		p.mu.Lock()
		refused := p.exhausted
		p.mu.Unlock()
		if refused {
			p.refusals.Add(1)
			w.Header().Set("Retry-After", "60")
			w.WriteHeader(429)
			return
		}
		fmt.Fprint(w, `{"id":"msg","type":"message","role":"assistant","content":[{"type":"text","text":"hello"}]}`)
		return
	}
	p.gets.Add(1)
	p.mu.Lock()
	body := p.body
	park := p.park
	p.park = false
	p.mu.Unlock()
	if park {
		close(p.started)
		<-p.finish
		p.mu.Lock()
		body = p.parkedBody
		p.mu.Unlock()
	}
	fmt.Fprint(w, body)
}

// The provider's state changes when the later observation is answered.
func (p *ordinaryProvider) later(variant string, parked bool) {
	v := ordinaryVariants[variant]
	p.mu.Lock()
	defer p.mu.Unlock()
	next := usageBody(p.reset, v.sevenDay, v.sonnet)
	if parked {
		p.park, p.parkedBody = true, next
		p.started, p.finish = make(chan struct{}), make(chan struct{})
	} else {
		p.body = next
	}
	p.exhausted = v.exhausted
}

func ordinaryPool(t *testing.T, shared bool, accounts ...string) (*lab, *ordinaryProvider) {
	t.Helper()
	p := &ordinaryProvider{reset: time.Now().Add(3 * time.Hour).UTC().Format(time.RFC3339)}
	p.body = usageBody(p.reset, "10", "")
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
			return w.Result(), nil
		}
	}
	v.client.Transport = inMemory(s)
	v.patient.Transport = v.client.Transport
	c := credential{Access: "test", Refresh: "test", Subject: "test", Organization: "org", Expires: time.Now().Add(time.Hour), Issued: time.Now()}
	seed := &slot{vault: v, account: account{Provider: "claude", Account: accounts[0], Bucket: "one"}}
	if _, err := seed.swap(t.Context(), "empty", c, signIn); err != nil {
		t.Fatal(err)
	}
	var slots []account
	for _, name := range accounts {
		bucket := name
		if shared {
			bucket = "one"
		}
		slots = append(slots, account{Account: name, Provider: "claude", Bucket: bucket, Shared: shared, MaxStreams: 2, Models: []model{{Model: ordinaryModel, Aliases: []string{}, Restriction: json.RawMessage("null")}}})
	}
	data, err := json.Marshal(slots)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := configure(data, key, v, inMemory(p))
	if err != nil {
		t.Fatal("configuration refused")
	}
	t.Cleanup(func() { close(pool.slots[accounts[0]].report.(reporter)) })
	for _, name := range accounts[1:] {
		if _, err := pool.slots[name].swap(t.Context(), "empty", c, signIn); err != nil {
			t.Fatal(err)
		}
	}
	return &lab{pool: pool, store: s}, p
}

// Exercise dispatch through the translator. A usage GET is not an inference.
func ordinaryPost(t *testing.T, f *lab, account string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), "POST", "/v1/messages", strings.NewReader(`{"model":"claude-sonnet-4-6","stream":false,"max_tokens":16,"messages":[{"role":"user","content":"hello"}]}`))
	r.Header.Set("Authorization", "Bearer "+f.key)
	r.Header.Set("X-Pool-Model", ordinaryModel)
	r.Header.Set("X-Pool-Provider", "claude")
	r.Header.Set("X-Pool-Account", account)
	w := httptest.NewRecorder()
	f.ServeHTTP(w, r)
	return w
}

// Each source leaves the slot's ordinary cache positive while the process
// has already completed a later observation of the variant. "active" is the
// control: the later reading replaces the cache. A balance that fell but is
// still positive, or a new positive limit, does not refuse.
func TestOrdinaryAdmissionAfterLaterObservation(t *testing.T) {
	// The executor's usage manager starts a lasting goroutine on its first
	// served request. Start it outside the bubbles.
	warm, p := ordinaryPool(t, false, "one")
	warm.slots["one"].probe(t.Context())
	if ordinaryPost(t, warm, "one").Code != 200 || p.posts.Load() != 1 {
		t.Fatal("warm-up request was not served")
	}
	for _, source := range []string{"active", "rotation", "passive", "passive-shared"} {
		for _, variant := range []string{"healthy", "lower", "zero", "new-zero", "new-positive"} {
			t.Run(source+"/"+variant, func(t *testing.T) {
				synctest.Test(t, func(t *testing.T) {
					ordinaryCase(t, source, variant)
				})
			})
		}
	}
}

func ordinaryCase(t *testing.T, source, variant string) {
	ctx := t.Context()
	accounts := []string{"one"}
	if source == "passive-shared" {
		accounts = append(accounts, "two")
	}
	f, p := ordinaryPool(t, source == "passive-shared", accounts...)
	a := f.slots["one"]
	probe := func(s *slot) <-chan reading {
		out := make(chan reading, 1)
		go func() { out <- s.probe(ctx) }()
		return out
	}
	var cached reading
	switch source {
	case "active":
		a.probe(ctx)
		time.Sleep(45 * time.Second)
		p.later(variant, false)
		cached = a.probe(ctx)
	case "rotation":
		// Half of the one-hour grant and the longest stagger have elapsed, so a
		// probe claims a refresh.
		time.Sleep(34 * time.Minute)
		drain := make(chan struct{})
		f.store.hold, f.store.drain = drain, drainRefusal
		claim := probe(a)
		synctest.Wait()
		if a.gate.during() == nil || p.gets.Load() != 1 {
			t.Fatal("expected a pending claim after one usage GET")
		}
		time.Sleep(45 * time.Second)
		p.later(variant, true)
		started, finish := p.started, p.finish
		side := probe(a)
		<-started
		close(drain)
		cached = <-claim
		if !cached.notRotated {
			t.Fatal("drain was not refused")
		}
		time.Sleep(time.Millisecond)
		close(finish)
		if later := <-side; !later.Healthy || later.ObservedAt <= cached.ObservedAt {
			t.Fatal("detached read did not complete after the cache fill")
		}
	case "passive":
		if err := f.enableSnapshot("1"); err != nil {
			t.Fatal(err)
		}
		a.probe(ctx)
		time.Sleep(75 * time.Second)
		p.later(variant, true)
		started, finish := p.started, p.finish
		a.scheduleObservation(ctx)
		<-started
		cached = a.probe(ctx)
		time.Sleep(time.Millisecond)
		close(finish)
		synctest.Wait()
		if a.gate.observer.latest.ObservedAt != cached.ObservedAt || p.gets.Load() != 3 {
			t.Fatal("the later-started active reading did not win snapshot publication")
		}
	case "passive-shared":
		b := f.slots["two"]
		if err := f.enableSnapshot("1"); err != nil {
			t.Fatal(err)
		}
		b.probe(ctx)
		time.Sleep(75 * time.Second)
		cached = a.probe(ctx)
		time.Sleep(time.Millisecond)
		p.later(variant, false)
		b.scheduleObservation(ctx)
		synctest.Wait()
		if p.gets.Load() != 3 || b.gate.observer.latest.ObservedAt <= cached.ObservedAt {
			t.Fatal("the peer's passive read did not complete after the cache fill")
		}
	}
	if !cached.Healthy || len(cached.Windows) == 0 {
		t.Fatal("missing cached reading")
	}
	if source != "active" && !a.reading.usable() {
		t.Fatal("ordinary cache should still be positive")
	}
	reply := ordinaryPost(t, f, "one")
	if !ordinaryVariants[variant].exhausted {
		if p.posts.Load() != 1 || reply.Code != 200 || reply.Header().Get(refusalHeader) != "" {
			t.Errorf("eligible request got %d after %d inferences", reply.Code, p.posts.Load())
		}
	} else {
		wait, err := strconv.Atoi(reply.Header().Get("Retry-After"))
		if p.posts.Load() != 0 || reply.Code != 503 || reply.Header().Get(refusalHeader) != "quota" || err != nil || wait < 1 || wait > 45 {
			t.Errorf("exhausted subscription got %d after %d inferences", reply.Code, p.posts.Load())
		}
		// The next independent active readings restore the slot.
		p.later("healthy", false)
		time.Sleep(45 * time.Second)
		for _, name := range accounts {
			f.slots[name].probe(ctx)
		}
		if ordinaryPost(t, f, "one").Code != 200 || p.posts.Load() != 1 || p.refusals.Load() != 0 {
			t.Error("a later active reading did not restore the slot")
		}
	}
	time.Sleep(defaultWatch.every)
	synctest.Wait()
}

// A scheduled zero belongs to one subscription. Its neighbour, never read
// again, keeps serving on its own reading.
func TestUnsharedSubscriptionsStaySeparate(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, p := ordinaryPool(t, false, "one", "two")
		a, b := f.slots["one"], f.slots["two"]
		a.probe(t.Context())
		b.probe(t.Context())
		time.Sleep(time.Second)
		p.later("zero", false)
		order := a.beginObservation().active
		a.quota.veto(order, a.observe(t.Context(), a.reading.version, credential{Access: "test"}, false, order))
		checkAdmission(t, a, false)
		checkAdmission(t, b, true)
	})
}

// Scheduled zeros, active readings and requests meet on one unshared slot.
// Once they stop, the last independent active reading decides.
func TestUnsharedConcurrentVeto(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		f, _ := ordinaryPool(t, false, "one")
		a := f.slots["one"]
		positive := a.probe(t.Context())
		zero := positive
		zero.Windows = slices.Clone(positive.Windows)
		zero.Windows[0].Remaining = 0
		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() { a.quota.veto(a.beginObservation().active, zero) })
			wg.Go(func() { a.quota.publish(a.beginObservation().active, positive) })
			wg.Go(func() { a.admit(t.Context(), nil) })
		}
		wg.Wait()
		checkAdmission(t, a, false)
		time.Sleep(time.Minute)
		if !a.probe(t.Context()).usable() {
			t.Fatal("missing recovery")
		}
		checkAdmission(t, a, true)
		if n := len((*a.quota.group.view.Load())[0].active); n != 1 {
			t.Fatalf("%d superseded samples kept", n)
		}
	})
}
