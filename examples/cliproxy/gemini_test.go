package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/cache"
)

const geminiSlot = `{"account":"slot-a","provider":"gemini-api","service":true,"shared":true,"bucket":"project-a","maxStreams":2,
	"models":[{"model":"gemini-3.6-flash","aliases":[],"restriction":null}],
	"metered":{"currency":"USD","paidTier":true,
	"account":{"requestsPerMinute":2,"inputTokensPerMinute":2097152,"requestsPerDay":40,"monthlyMicros":10000000},
	"project":{"requestsPerMinute":4,"inputTokensPerMinute":4194304,"requestsPerDay":80,"monthlyMicros":20000000}}}`

const geminiChat = `{"model":"gemini-3.6-flash","messages":[{"role":"user","content":"hello"}]}`

func TestGeminiSlots(t *testing.T) {
	second := strings.Replace(geminiSlot, "slot-a", "slot-b", 1)
	configureSlots := func(slots string) (*pool, error) {
		return configure([]byte("["+slots+"]"), strings.Repeat("a", 64), nil, nil)
	}
	for _, invalid := range []string{
		strings.Replace(geminiSlot, `"service":true`, `"service":false`, 1),
		strings.Replace(geminiSlot, `"shared":true`, `"shared":false`, 1),
		strings.Replace(geminiSlot, `"paidTier":true`, `"paidTier":false`, 1),
		strings.Replace(geminiSlot, `"paidTier":true`, `"paidTier":true,"key":"untrusted"`, 1),
		strings.Replace(geminiSlot, `"paidTier":true`, `"paidTier":false,"paidTier":true`, 1),
		strings.Replace(geminiSlot, "USD", "EUR", 1),
		strings.Replace(geminiSlot, "gemini-api", "google-ultra", 1),
		strings.Replace(geminiSlot, "gemini-api", "antigravity", 1),
		strings.Replace(geminiSlot, geminiModel, "gemini-latest", 1),
		strings.Replace(geminiSlot, "[]", `["alias"]`, 1),
		strings.Replace(geminiSlot, "2097152", "0", 1),
		strings.Replace(geminiSlot, "20000000", "9007199254740992", 1),
		geminiSlot + "," + strings.Replace(second, "4194304", "4194305", 1),
		geminiSlot + "," + strings.Replace(second, "project-a", "project-b", 1),
	} {
		if _, err := configureSlots(invalid); err == nil {
			t.Fatal("invalid service configuration accepted")
		}
	}
	configured, err := configureSlots(geminiSlot + "," + strings.Replace(second, "2097152", "1048576", 1))
	if err != nil {
		t.Fatal(err)
	}
	first := configured.slots["slot-a"].meter.(*geminiAPI)
	peer := configured.slots["slot-b"].meter.(*geminiAPI)
	renamed, err := configureSlots(strings.Replace(second, "project-a", "project-b", 1))
	if err != nil {
		t.Fatal(err)
	}
	replacement := renamed.slots["slot-b"]
	for _, test := range []struct {
		instant string
		hours   int
		days    int
	}{
		{"2028-02-29T23:59:59Z", 24, 29},
		{"2026-03-08T10:00:00Z", 23, 31},
		{"2026-11-01T09:00:00Z", 25, 30},
	} {
		now, err := time.Parse(time.RFC3339, test.instant)
		if err != nil {
			t.Fatal(err)
		}
		windows, others := first.Windows("project-a", now), peer.Windows("project-a", now)
		after := replacement.meter.Windows(replacement.Bucket, now)
		if len(windows) != 8 || len(others) != 8 || len(after) != 8 {
			t.Fatal("missing limits")
		}
		for offset, name := range []string{"project:rpm", "project:tpm", "project:rpd", "project:usd"} {
			if windows[4+offset].Bucket != name || windows[4+offset] != after[4+offset] {
				t.Fatal("changed project accounting identity", name)
			}
		}
		seen := map[string]bool{}
		for index, current := range windows {
			if seen[current.Bucket] || current.Shared != (index >= 4) || current.Shared != (current == others[index]) ||
				current.Shared != (current.Bucket == others[index].Bucket) || current.Remaining != current.Limit ||
				current.ObservedAt != now.UnixMilli() || current.ResetAt <= current.ObservedAt || current.ResetAt-current.PeriodMs > current.ObservedAt {
				t.Fatal("invalid window", current)
			}
			seen[current.Bucket] = true
			period := time.Duration(current.PeriodMs) * time.Millisecond
			switch index % 4 {
			case 0, 1:
				if period != time.Minute || current.Cadence != "fixed" || current.TimeZone != "UTC" || current.Kind != "rate" {
					t.Fatal("minute", current)
				}
			case 2:
				if period != time.Duration(test.hours)*time.Hour || current.Cadence != "calendar_day" || current.TimeZone != "America/Los_Angeles" || current.Unit != "requests" {
					t.Fatal("day", current)
				}
			case 3:
				if period != time.Duration(test.days)*24*time.Hour || current.Cadence != "calendar_month" || current.TimeZone != "UTC" || current.Unit != "micros" || current.Kind != "spend" {
					t.Fatal("month", current)
				}
			}
		}
	}
}

func TestGeminiBoundary(t *testing.T) {
	api := &geminiAPI{account: "slot-a"}
	key := strings.Repeat("k", 32)
	if !api.ValidKey(key) {
		t.Fatal("synthetic key rejected")
	}
	for _, invalid := range []string{"", "empty", strings.Repeat("k", 19), strings.Repeat("k", 513), key + "\r\n", "Bearer " + key, "secret://" + key} {
		if api.ValidKey(invalid) {
			t.Fatal("invalid service key accepted")
		}
		if _, err := api.Probe(t.Context(), invalid, nil, "project-a", true, time.Time{}); err == nil {
			t.Fatal("invalid grant produced usable limits")
		}
		if provider, selected := api.Executor(invalid, "slot-a"); provider != nil || selected != nil {
			t.Fatal("invalid grant produced an executor")
		}
	}
	_, selected := api.Executor(key, "slot-a")
	if selected == nil || selected.Attributes != nil || selected.Metadata != nil || selected.ProxyURL != "" {
		t.Fatal("credential or override in stock auth")
	}
	endpoint := geminiEndpoint + "generateContent"
	const payload = `{"contents":[{"parts":[{"text":"hello"}]}],"model":"gemini-3.6-flash"}`
	for _, target := range []string{endpoint + "?key=other", endpoint + "?", geminiEndpoint + "streamGenerateContent", geminiEndpoint + "countTokens", strings.Replace(endpoint, geminiModel, "alias", 1), strings.Replace(endpoint, "https:", "http:", 1), strings.Replace(endpoint, ".com", ".com.invalid", 1)} {
		request, err := http.NewRequest("POST", target, nil)
		if err != nil || api.Validate(request, key, geminiModel, []byte(payload)) || len(request.Header) != 0 {
			t.Fatal("unexpected destination")
		}
	}
	request, _ := http.NewRequest("POST", endpoint, nil)
	if api.Validate(request, key, geminiModel, []byte(strings.Replace(payload, "hello", strings.Repeat("a", geminiMaxInputBytes), 1))) {
		t.Fatal("oversized input")
	}
	for _, extra := range []string{
		`"model":"other"`, `"Model":"other"`, `"mo\u0064el":"other"`,
		`"generationConfig":{"candidateCount":2}`, `"generationConfig":{"candidateCount":2,"candidateCount":1}`,
		`"generationConfig":{"candidateCount":2},"generationConfig":{"candidateCount":1}`,
		`"generationConfig":{"CandidateCount":1}`, `"generationConfig":{"responseModalities":["IMAGE"]}`,
		`"tools":[],"tools":[]`, `"tools":[{"googleSearch":{}}]`, `"tools":[{"codeExecution":{}}]`,
		`"serviceTier":"priority"`, `"cachedContent":"other"`,
	} {
		if api.Validate(request, key, geminiModel, []byte("{"+extra+","+payload[1:])) || len(request.Header) != 0 {
			t.Fatal("unbudgeted operation", extra)
		}
	}
	if api.Validate(request, key, "alias", []byte(payload)) || api.Validate(request, key, geminiModel, []byte(strings.Replace(payload, geminiModel, "other", 1))) {
		t.Fatal("model substitution")
	}
}

func TestGeminiAdmissionClock(t *testing.T) {
	p, err := configure([]byte("["+geminiSlot+"]"), strings.Repeat("a", 64), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	a := p.slots["slot-a"]
	before := time.Now()
	at := a.clock.time()
	if at.Before(before) || at.After(time.Now()) || p.clock.now != nil {
		t.Fatal("configured slot must default to wall time")
	}
}

func TestGeminiAdmissionRollover(t *testing.T) {
	f := setup(t)
	f.store.mu.Lock()
	f.store.service = strings.Repeat("k", 32)
	f.store.mu.Unlock()
	base := f.slots["one"]
	p, err := configure([]byte("["+geminiSlot+"]"), f.key, base.vault, base.transport)
	if err != nil {
		t.Fatal(err)
	}
	a := p.slots["slot-a"]
	if err := a.enroll(t.Context(), session); err != nil {
		t.Fatal(err)
	}
	var now time.Time
	p.clock.now = func() time.Time { return now }
	admit := func(t *testing.T, want bool) {
		t.Helper()
		if _, _, err := a.admit(t.Context(), nil); (err == nil) != want {
			t.Fatalf("admission at %v, want success %t, got %v", now, want, err)
		}
	}
	for _, boundary := range []struct {
		name  string
		reset time.Time
	}{
		{"minute", time.Date(2028, 2, 29, 12, 0, 0, 0, time.UTC)},
		{"Pacific day", time.Date(2026, 3, 8, 8, 0, 0, 0, time.UTC)},
		{"UTC month", time.Date(2028, 3, 1, 0, 0, 0, 0, time.UTC)},
	} {
		t.Run(boundary.name, func(t *testing.T) {
			now = boundary.reset.Add(-time.Millisecond)
			cached := a.probe(t.Context())
			cached.Windows = slices.Clone(cached.Windows)
			admit(t, true)
			for _, offset := range []time.Duration{0, time.Millisecond} {
				now = boundary.reset.Add(offset)
				admit(t, true)
				got := a.admissionReading(now)
				want := cached
				want.Windows = a.meter.Windows(a.Bucket, now)
				if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(a.reading, cached) {
					t.Fatal("rollover changed the observation or used the wrong limits")
				}
			}
			now = boundary.reset.Add(time.Minute - time.Millisecond)
			admit(t, true)
			now = now.Add(time.Millisecond)
			admit(t, false)
		})
	}
}

func TestGeminiRolloverRequiresIntactReading(t *testing.T) {
	p, err := configure([]byte("["+geminiSlot+"]"), strings.Repeat("a", 64), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	a := p.slots["slot-a"]
	reset := time.Date(2028, 3, 1, 0, 0, 0, 0, time.UTC)
	before := reset.Add(-time.Millisecond)
	for name, damage := range map[string]func(*reading){
		"unhealthy":    func(r *reading) { r.Healthy = false },
		"disconnected": func(r *reading) { r.Connected = false },
		"missing":      func(r *reading) { r.Windows = r.Windows[1:] },
		"depleted":     func(r *reading) { r.Windows[1].Remaining = 0 },
		"changed":      func(r *reading) { r.Windows[4].Limit++ },
	} {
		a.reading = reading{Connected: true, Healthy: true, ObservedAt: before.UnixMilli(), Windows: a.meter.Windows(a.Bucket, before)}
		damage(&a.reading)
		if a.admissionReading(reset).usableAt(reset.UnixMilli()) {
			t.Fatal("accepted", name)
		}
	}
}

func TestGeminiDispatch(t *testing.T) {
	var hits, status atomic.Int32
	var truncate atomic.Bool
	var expected atomic.Value
	scopes := make(map[string]bool)
	fixture := setupWithHandler(t, http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		hits.Add(1)
		body, err := io.ReadAll(request.Body)
		if err != nil || request.Method != "POST" || request.Host != "generativelanguage.googleapis.com" || request.TLS == nil || request.TLS.ServerName != request.Host ||
			request.Header.Get("Authorization") != "" || len(request.Header.Values("X-Goog-Api-Key")) != 1 || request.Header.Get("X-Goog-Api-Key") != expected.Load() ||
			strings.Contains(string(body), expected.Load().(string)) || !strings.Contains(string(body), geminiModel) || strings.Contains(string(body), "safetySettings") {
			t.Error("incorrect TLS request or credential")
		}
		if code := status.Load(); code != 0 {
			writer.Header().Set("Location", geminiEndpoint+"generateContent")
			writer.Header().Set("Retry-After", "17")
			writer.WriteHeader(int(code))
			io.WriteString(writer, "private rejection")
			return
		}
		const result = `{"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"answer"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":2,"thoughtsTokenCount":5,"totalTokenCount":10},"modelVersion":"gemini-3.6-flash"}`
		switch request.RequestURI {
		case "/v1beta/models/gemini-3.6-flash:generateContent":
			writer.Header().Set("Content-Type", "application/json")
			io.WriteString(writer, result)
		case "/v1beta/models/gemini-3.6-flash:streamGenerateContent?alt=sse":
			writer.Header().Set("Content-Type", "text/event-stream")
			const first = `{"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"a"}]}}],"modelVersion":"gemini-3.6-flash"}`
			io.WriteString(writer, "data: "+first+"\n\n")
			http.NewResponseController(writer).Flush()
			if !truncate.Load() {
				io.WriteString(writer, "data: "+strings.Replace(result, "answer", "b", 1)+"\n\n")
			}
		default:
			t.Error("unexpected API method")
		}
	}))
	base := fixture.slots["one"]
	transport := transportFunc(func(request *http.Request) (*http.Response, error) {
		scope, bound := cache.SignatureCacheScope(request.Context())
		if !bound || scope == "" || scopes[scope] {
			t.Error("replay scope shared across requests")
		}
		scopes[scope] = true
		return base.transport.RoundTrip(request)
	})
	reset := time.Date(2028, 2, 29, 12, 0, 0, 0, time.UTC)
	now := reset.Add(-time.Millisecond)
	load := func(inactive bool) *pool {
		t.Helper()
		slot := geminiSlot
		if inactive {
			slot = `{"inactive":true,` + slot[1:]
		}
		configured, err := configure([]byte("["+slot+"]"), fixture.key, base.vault, transport)
		if err != nil {
			t.Fatal(err)
		}
		configured.clock.now = func() time.Time { return now }
		return configured
	}
	configured := load(false)
	grant := func(value string) {
		fixture.store.mu.Lock()
		defer fixture.store.mu.Unlock()
		fixture.store.service = value
		expected.Store(value)
	}
	call := func(path, body string, want int, attempts int32) string {
		t.Helper()
		before := hits.Load()
		request := httptest.NewRequest("POST", path, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+fixture.key)
		request.Header.Set("X-Pool-Account", "slot-a")
		request.Header.Set("X-Pool-Provider", "gemini-api")
		request.Header.Set("X-Pool-Model", geminiModel)
		response := httptest.NewRecorder()
		if truncate.Load() {
			expectGeminiAbort(t, configured, response, request)
		} else {
			configured.ServeHTTP(response, request)
		}
		result := response.Body.String()
		if claimed := response.Header().Get(unsentHeader) != ""; claimed && (want != 503 || attempts != 0) {
			t.Fatalf("%s: status %d after %d attempts claims to be unsent", path, response.Code, attempts)
		}
		if got := hits.Load() - before; response.Code != want || got != attempts || strings.Contains(result, "private rejection") || strings.Contains(result, strings.Repeat("k", 20)) {
			t.Fatalf("%s: status %d, attempts %d", path, response.Code, got)
		}
		return result
	}
	enrollment := `{"session":"` + session + `"}`
	const chat = "/v1/chat/completions"
	call("/enroll", enrollment, 403, 0)
	var routes []route
	if json.Unmarshal([]byte(call("/inventory", "{}", 200, 0)), &routes) != nil || len(routes) != 1 || routes[0].Connected || routes[0].Healthy || len(routes[0].Windows) != 8 {
		t.Fatal("disconnected slot lost limits or became usable")
	}
	grant(strings.Repeat("k", 32))
	call("/enroll", `{}`, 403, 0)
	call("/enroll", `{"key":"untrusted"}`, 400, 0)
	call(chat, geminiChat, 503, 0)
	call("/enroll", enrollment, 204, 0)
	activation := geminiActivation(t, configured.slots["slot-a"])
	configured = load(false)
	call("/enroll", enrollment, 403, 0)
	if json.Unmarshal([]byte(call("/inventory", "{}", 200, 0)), &routes) != nil || len(routes) != 1 || !routes[0].Healthy || routes[0].Billing != "metered" || routes[0].QuotaScope != "project-a" || len(routes[0].Windows) != 8 {
		t.Fatal("invalid inventory after restart")
	}
	call(chat, strings.Replace(geminiChat, geminiModel, "alias", 1), 400, 0)
	// Broken for every account, however often it comes: never offered to another.
	for range 20 {
		call(chat, `{"n":2,`+geminiChat[1:], 502, 0)
	}
	call(chat, `{"tools":[{"type":"function","function":{"name":"lookup","parameters":{"type":"object"}}}],`+geminiChat[1:], 200, 1)
	for path, body := range map[string]string{chat: geminiChat, "/v1/responses": `{"model":"gemini-3.6-flash","input":"hello"}`, "/v1/messages": `{"max_tokens":32,` + geminiChat[1:]} {
		for _, prefix := range []string{"", `"stream":true,`} {
			result := call(path, "{"+prefix+body[1:], 200, 1)
			output := `"output_tokens":7`
			if path == chat {
				output = `"completion_tokens":7`
			}
			if prefix != "" {
				verifyStream(t, path, []byte(result))
			} else if !strings.Contains(result, "answer") {
				t.Fatal("missing translated answer", path)
			}
			if !strings.Contains(result, output) {
				t.Fatal("missing translated result or incorrect billed output", path, prefix)
			}
		}
	}
	truncate.Store(true)
	partial := call(chat, `{"stream":true,`+geminiChat[1:], 200, 1)
	if !strings.Contains(partial, `"content":"a"`) || strings.Contains(partial, "[DONE]") {
		t.Fatal("truncated Chat must retain the first delta without a terminal event")
	}
	truncate.Store(false)
	now = reset
	for _, code := range []int32{429, 307, 503} {
		status.Store(code)
		want := 502
		if code == 429 {
			want = 429
		}
		call(chat, geminiChat, want, 1)
	}
	status.Store(0)
	now = reset.Add(time.Millisecond)
	call(chat, geminiChat, 200, 1)
	grant(strings.Repeat("k", 31) + "r")
	call(chat, geminiChat, 503, 0)
	call("/enroll", enrollment, 403, 0)
	call(chat, geminiChat, 503, 0)
	configured = load(true)
	call("/vault-ready", "", 503, 0)
	clearGeminiActivation(t, fixture.store, configured.slots["slot-a"], activation)
	call("/vault-ready", "", 200, 0)
	call("/enroll", enrollment, 403, 0)
	configured = load(false)
	call("/vault-ready", "", 200, 0)
	call(chat, geminiChat, 503, 0)
	call("/enroll", enrollment, 204, 0)
	configured = load(false)
	call("/inventory", "{}", 200, 0)
	call(chat, geminiChat, 200, 1)
	// This lab counts through a transport of its own, which reports no
	// connection. So the refusal is no proof here that nothing left.
	fixture.proxy.rejected.Store(true)
	call(chat, geminiChat, 502, 0)
	grant("")
	call(chat, geminiChat, 503, 0)
}

func expectGeminiAbort(t *testing.T, handler http.Handler, response http.ResponseWriter, request *http.Request) {
	t.Helper()
	defer func() {
		if recover() != http.ErrAbortHandler {
			t.Fatal("expected an aborted stream")
		}
	}()
	handler.ServeHTTP(response, request)
}
