package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// The embedded executors rewrite what a member sends. Pin the rewrites a new
// release has changed before, so the next one cannot change them unnoticed.
func wireSlot(t *testing.T, provider, name string, answer http.HandlerFunc) func(path, body string) *httptest.ResponseRecorder {
	t.Helper()
	f, a := quotaSlot(t, provider, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			fmt.Fprint(w, quotaBody(provider, 10))
			return
		}
		answer(w, r)
	})
	a.Models = []model{{Model: name, Aliases: []string{}}}
	a.watchTimes = defaultWatch
	a.probe(t.Context())
	return func(path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", path, strings.NewReader(fmt.Sprintf(`{"model":%q,%s}`, name, body)))
		r.Header.Set("Authorization", "Bearer "+f.key)
		r.Header.Set("X-Pool-Model", name)
		r.Header.Set("X-Pool-Provider", provider)
		r.Header.Set("X-Pool-Account", a.Account)
		w := httptest.NewRecorder()
		f.ServeHTTP(w, r)
		return w
	}
}

func TestClaudeRequestBody(t *testing.T) {
	const hello = `"messages":[{"role":"user","content":"hello"}]`
	for _, tc := range []struct {
		name, model, path, body, field, want string
	}{
		{"a fixed budget becomes adaptive", "claude-opus-5-6", "/v1/messages", `"max_tokens":4096,"thinking":{"type":"enabled","budget_tokens":2048},` + hello, "thinking", `{"type":"adaptive"}`},
		{"a fixed budget becomes an effort", "claude-opus-5-6", "/v1/messages", `"max_tokens":4096,"thinking":{"type":"enabled","budget_tokens":2048},` + hello, "output_config", `{"effort":"medium"}`},
		{"an effort reaches the model", "claude-sonnet-5-6", "/v1/chat/completions", `"reasoning_effort":"high",` + hello, "output_config", `{"effort":"high"}`},
		{"the whole output is available", "claude-sonnet-5-6", "/v1/chat/completions", hello, "max_tokens", `128000`},
		{"a forced tool becomes a choice", "claude-opus-5-6", "/v1/messages", `"max_tokens":16,"tool_choice":{"type":"any"},"tools":[{"name":"look","input_schema":{"type":"object"}}],` + hello, "tool_choice", `{"type":"auto"}`},
		{"an empty text is dropped", "claude-sonnet-4-6", "/v1/messages", `"max_tokens":16,"messages":[{"role":"user","content":[{"type":"text","text":""},{"type":"text","text":"hello"}]}]`, "messages", `[{"role":"user","content":[{"type":"text","text":"hello","cache_control":{"type":"ephemeral"}}]}]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var sent []byte
			send := wireSlot(t, "claude", tc.model, func(w http.ResponseWriter, r *http.Request) {
				sent, _ = io.ReadAll(r.Body)
				w.WriteHeader(400)
			})
			send(tc.path, tc.body)
			var body map[string]any
			var want any
			if json.Unmarshal(sent, &body) != nil || json.Unmarshal([]byte(tc.want), &want) != nil {
				t.Fatal("no request reached the provider")
			}
			if !reflect.DeepEqual(body[tc.field], want) {
				t.Errorf("sent %v, want %s", body[tc.field], tc.want)
			}
		})
	}
}

// Every request gets a fresh random scope. An ID derived from it would break
// the provider's prompt cache on each turn of a conversation.
func TestRepeatedRequestIsIdentical(t *testing.T) {
	for provider, name := range map[string]string{"claude": "claude-opus-5-6", "codex": "gpt-6.3-astra"} {
		for path, body := range map[string]string{
			"/v1/messages":         `"max_tokens":16,"system":"be brief","messages":[{"role":"user","content":"hello"}]`,
			"/v1/chat/completions": `"messages":[{"role":"system","content":"be brief"},{"role":"user","content":"hello"}]`,
			"/v1/responses":        `"instructions":"be brief","input":"hello"`,
		} {
			var sent []string
			send := wireSlot(t, provider, name, func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				sent = append(sent, fmt.Sprint(r.Header, string(raw)))
				w.WriteHeader(400)
			})
			send(path, body)
			send(path, body)
			if len(sent) != 2 || sent[0] != sent[1] {
				t.Errorf("%s %s changed between identical requests: %q", provider, path, sent)
			}
		}
	}
}

// Codex can name an exhausted limit in the error's code instead of its type,
// inside a stream or with another status. Gateway pauses the account on 429.
func TestCodexQuotaRefusalByCode(t *testing.T) {
	const quota = `{"code":"usage_limit_reached","message":"private marker","resets_in_seconds":60}`
	for name, answer := range map[string]http.HandlerFunc{
		"stream": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "data: {\"type\":\"response.failed\",\"response\":{\"error\":%s}}\n\n", quota)
		},
		"status": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(403)
			fmt.Fprintf(w, `{"error":%s}`, quota)
		},
	} {
		for _, stream := range []bool{false, true} {
			w := wireSlot(t, "codex", "gpt-5", answer)("/v1/responses", fmt.Sprintf(`"stream":%v,"input":"hello"`, stream))
			if w.Code != 429 || w.Header().Get("Retry-After") != "60" || w.Body.String() != `{"error":"rate_limited"}` {
				t.Errorf("%s, stream %v: %d %s %s", name, stream, w.Code, w.Header().Get("Retry-After"), w.Body)
			}
		}
	}
}
