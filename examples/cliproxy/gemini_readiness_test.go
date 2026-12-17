package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestGeminiRetirement(t *testing.T) {
	t.Run("planned", func(t *testing.T) { exerciseGeminiRotation(t, false) })
	t.Run("unexpected", func(t *testing.T) { exerciseGeminiRotation(t, true) })
}

func exerciseGeminiRotation(t *testing.T, unexpected bool) {
	active, retiring := setup(t), setup(t)
	setGrant := func(fixture *lab, key string) {
		fixture.store.mu.Lock()
		defer fixture.store.mu.Unlock()
		fixture.store.service = key
	}
	reads := func() int {
		retiring.store.mu.Lock()
		defer retiring.store.mu.Unlock()
		return retiring.store.keyReads
	}
	boot := func(inactive bool) *pool {
		t.Helper()
		second := strings.Replace(geminiSlot, "slot-a", "slot-b", 1)
		if inactive {
			second = `{"inactive":true,` + second[1:]
		}
		base := active.slots["one"]
		configured, err := configure([]byte("["+geminiSlot+","+second+"]"), active.key, base.vault, base.transport)
		if err != nil {
			t.Fatal(err)
		}
		configured.slots["slot-b"].vault = retiring.slots["one"].vault
		return configured
	}
	configured := boot(false)
	call := func(path, slot, body string, want int) []byte {
		t.Helper()
		request := httptest.NewRequest("POST", path, strings.NewReader(body))
		request.Header.Set("Authorization", "Bearer "+active.key)
		request.Header.Set("X-Pool-Account", slot)
		request.Header.Set("X-Pool-Model", geminiModel)
		request.Header.Set("X-Pool-Provider", "gemini-api")
		response := httptest.NewRecorder()
		configured.ServeHTTP(response, request)
		if response.Code != want {
			t.Fatalf("%s: status %d, want %d", path, response.Code, want)
		}
		return response.Body.Bytes()
	}
	enrollment := `{"session":"` + session + `"}`
	setGrant(active, strings.Repeat("a", 32))
	call("/vault-ready", "", "", 503)
	setGrant(retiring, "empty")
	call("/vault-ready", "", "", 503)
	call("/enroll", "slot-b", enrollment, 403)
	setGrant(retiring, strings.Repeat("b", 32))
	call("/vault-ready", "", "", 200)
	call("/enroll", "slot-a", enrollment, 204)
	call("/enroll", "slot-b", enrollment, 204)
	before := configured.accounting()
	call("/vault-ready", "", "", 200)
	if unexpected {
		configured.slots["slot-b"].MaxStreams++
		call("/vault-ready", "", "", 503)
		configured = boot(false)
		setGrant(retiring, strings.Repeat("c", 32))
		call("/vault-ready", "", "", 503)
		call("/v1/chat/completions", "slot-b", geminiChat, 503)
		setGrant(retiring, "")
		call("/vault-ready", "", "", 503)
	}
	initialReads := reads()
	configured = boot(true)
	call("/vault-ready", "", "", 503)
	retiring.store.mu.Lock()
	if retiring.store.data["slot-b"] == "" || retiring.store.data["slot-b"] == "empty" {
		retiring.store.mu.Unlock()
		t.Fatal("readiness modified activation")
	}
	retiring.store.data["slot-b"] = "empty"
	retiring.store.mu.Unlock()
	configured = boot(true)
	call("/vault-ready", "", "", 200)
	var rows []route
	if json.Unmarshal(call("/inventory", "", "", 200), &rows) != nil || len(rows) != 2 ||
		!rows[0].Healthy || !rows[0].Connected || rows[0].Inactive || !rows[1].Inactive || rows[1].Connected || rows[1].Healthy {
		t.Fatal("inactive slot affected active capacity")
	}
	checkAccounting := func(inactive bool) {
		t.Helper()
		var snapshot []route
		if json.Unmarshal(call("/accounting", "", "", 200), &snapshot) != nil || len(snapshot) != 2 || len(before) != 2 || snapshot[1].Inactive != inactive {
			t.Fatal("missing accounting metadata")
		}
		for index, row := range snapshot {
			if row.Connected || row.Healthy || len(row.Windows) != 8 || len(before[index].Windows) != 8 {
				t.Fatal("accounting must expose only static limits")
			}
			for offset, current := range row.Windows {
				prior := before[index].Windows[offset]
				if current.Bucket != prior.Bucket || current.Limit != prior.Limit || current.Shared != prior.Shared ||
					current.Cadence != prior.Cadence || current.TimeZone != prior.TimeZone || current.Unit != prior.Unit || current.Kind != prior.Kind {
					t.Fatal("rotation changed budget identity")
				}
			}
		}
	}
	checkAccounting(true)
	for _, path := range []string{"/enroll", "/start", "/complete"} {
		call(path, "slot-b", enrollment, 403)
	}
	call("/v1/chat/completions", "slot-b", geminiChat, 403)
	if reads() != initialReads {
		t.Fatal("read a retired key")
	}
	setGrant(retiring, strings.Repeat("d", 32))
	configured = boot(false)
	call("/vault-ready", "", "", 200)
	checkAccounting(false)
	if configured.slots["slot-b"].probe(t.Context()).Connected {
		t.Fatal("reactivation restored stale approval")
	}
	call("/v1/chat/completions", "slot-b", geminiChat, 503)
	call("/enroll", "slot-b", enrollment, 204)
	configured = boot(false)
	call("/vault-ready", "", "", 200)
	checkAccounting(false)
	if !configured.slots["slot-b"].probe(t.Context()).usable() {
		t.Fatal("fresh enrollment failed")
	}
}
