package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-contrib/sse"
)

func streamFixture(w http.ResponseWriter, path string) {
	w.Header().Set("Content-Type", "text/event-stream")
	events := []string{
		`{"type":"response.created","response":{"id":"resp","created_at":1,"model":"gpt-5","status":"in_progress","output":[]}}`,
		`{"type":"response.output_item.added","output_index":0,"item":{"type":"message","role":"assistant","id":"m","content":[]}}`,
		`{"type":"response.content_part.added","output_index":0,"content_index":0,"item_id":"m","part":{"type":"output_text","text":""}}`,
		`{"type":"response.output_text.delta","output_index":0,"content_index":0,"item_id":"m","delta":"a"}`,
		`{"type":"response.output_text.delta","output_index":0,"content_index":0,"item_id":"m","delta":"b"}`,
		`{"type":"response.output_text.done","output_index":0,"content_index":0,"item_id":"m","text":"ab"}`,
		`{"type":"response.output_item.done","output_index":0,"item":{"type":"message","role":"assistant","id":"m","content":[{"type":"output_text","text":"ab"}]}}`,
		`{"type":"response.completed","response":{"id":"resp","model":"gpt-5","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}`,
	}
	if path == "/v1/messages" {
		events = []string{
			`{"type":"message_start","message":{"type":"message","id":"m","model":"claude-sonnet-4-5","role":"assistant","content":[],"usage":{"input_tokens":3,"output_tokens":0}}}`,
			`{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a"}}`,
			`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"b"}}`,
			`{"type":"content_block_stop","index":0}`,
			`{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}`,
			`{"type":"message_stop"}`,
		}
	}
	for _, data := range events {
		if path == "/v1/messages" || strings.Contains(data, "response.output_text.delta") {
			var e struct{ Type string }
			json.Unmarshal([]byte(data), &e)
			fmt.Fprintf(w, "event: %s\r\n", e.Type)
		}
		fmt.Fprintf(w, "data: %s\r\n\r\n", data)
		http.NewResponseController(w).Flush()
	}
}

func TestStreamFrames(t *testing.T) {
	f := setup(t)
	f.response.Store(-2)
	for _, id := range []string{"one", "three"} {
		a := f.slots[id]
		loginSlot(t, a)
		for _, path := range []string{"/v1/responses", "/v1/messages", "/v1/chat/completions"} {
			t.Run(a.Provider+path, func(t *testing.T) {
				model := a.Models[0].Model
				body := fmt.Sprintf(`{"model":%q,"stream":true,"input":"test","max_tokens":32,"messages":[{"role":"user","content":"test"}]}`, model)
				r := httptest.NewRequest("POST", path, strings.NewReader(body))
				r.Header.Set("Authorization", "Bearer "+f.key)
				r.Header.Set("X-Pool-Account", id)
				r.Header.Set("X-Pool-Provider", a.Provider)
				r.Header.Set("X-Pool-Model", model)
				w := httptest.NewRecorder()
				f.ServeHTTP(w, r)
				if w.Code != 200 || !w.Flushed {
					t.Fatalf("stream status %d", w.Code)
				}
				verifyStream(t, path, w.Body.Bytes())
			})
		}
	}
}

func verifyStream(t *testing.T, path string, body []byte) {
	t.Helper()
	body = bytes.ReplaceAll(body, []byte("\r\n"), []byte("\n"))
	if !bytes.HasSuffix(body, []byte("\n\n")) {
		t.Errorf("missing final delimiter (%d line breaks)", bytes.Count(body, []byte("\n")))
	}
	events, err := sse.Decode(bytes.NewReader(body))
	if err != nil {
		t.Fatal("stream parse")
	}
	terminal := false
	var deltas []string
	for i, event := range events {
		if terminal {
			t.Fatal("data after terminal event")
		}
		data, ok := event.Data.(string)
		if !ok {
			t.Fatal("missing event data")
		}
		if path == "/v1/chat/completions" && data == "[DONE]" {
			terminal = true
			continue
		}
		var e struct {
			Type    string
			Delta   json.RawMessage
			Choices []struct{ Delta struct{ Content string } }
		}
		if json.Unmarshal([]byte(data), &e) != nil {
			t.Fatalf("invalid event %d of %d", i, len(events))
		}
		var text string
		switch path {
		case "/v1/responses":
			terminal = e.Type == "response.completed"
			if e.Type == "response.output_text.delta" {
				json.Unmarshal(e.Delta, &text)
			}
		case "/v1/messages":
			terminal = e.Type == "message_stop"
			if e.Type == "content_block_delta" {
				var part struct{ Text string }
				json.Unmarshal(e.Delta, &part)
				text = part.Text
			}
		case "/v1/chat/completions":
			if len(e.Choices) > 0 {
				text = e.Choices[0].Delta.Content
			}
		}
		if text != "" {
			deltas = append(deltas, text)
		}
	}
	if !terminal || strings.Join(deltas, ",") != "a,b" {
		t.Fatalf("decoded %d events, %d deltas, terminal %t", len(events), len(deltas), terminal)
	}
}

func TestChatTerminal(t *testing.T) {
	finished := false
	if _, ok := chatFrame([]byte("{\n\"choices\":[{\"finish_reason\":null}]}"), &finished); !ok || finished {
		t.Fatal("partial choice ended the stream")
	}
	if _, ok := chatFrame([]byte("{}\n\ndata: [DONE]"), &finished); ok || finished {
		t.Fatal("invalid chunk injected a terminal event")
	}
	if _, ok := chatFrame([]byte(`{"choices":[{"finish_reason":"stop"}]}`), &finished); !ok || !finished {
		t.Fatal("missing finish reason")
	}
	if _, ok := chatFrame([]byte(`{"choices":[],"usage":{"total_tokens":5}}`), &finished); !ok || !finished {
		t.Fatal("lost terminal status after usage")
	}
}
