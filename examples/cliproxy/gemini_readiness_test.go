package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func geminiActivation(t *testing.T, account *slot) string {
	t.Helper()
	raw, record, err := account.read(t.Context())
	if err != nil || record.Subject == "" {
		t.Fatal("missing service activation")
	}
	return raw
}

func clearGeminiActivation(t *testing.T, vault *store, account *slot, expected string) {
	t.Helper()
	vault.mu.Lock()
	defer vault.mu.Unlock()
	if !account.Inactive || expected == "" || expected == "empty" || vault.data[account.Account] != expected {
		t.Fatal("retirement requires the original activation and an inactive slot")
	}
	vault.data[account.Account] = "empty"
}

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
		configured.clock.now = func() time.Time { return time.Date(2028, 2, 29, 12, 0, 0, 0, time.UTC) }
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
	checkCapability := func(method, status string) {
		t.Helper()
		var capabilities []capability
		if json.Unmarshal(call("/capabilities", "", "", 200), &capabilities) != nil || len(capabilities) != 2 ||
			capabilities[0].Status != "connected" || capabilities[1].Account != "slot-b" ||
			capabilities[1].Method != method || capabilities[1].Status != status {
			t.Fatalf("expected healthy sibling and slot-b %s/%s", method, status)
		}
	}
	checkCapability("service", "disconnected")
	call("/enroll", "slot-b", enrollment, 204)
	activation := geminiActivation(t, configured.slots["slot-b"])
	before := configured.accounting()
	call("/vault-ready", "", "", 200)
	checkCapability("service", "connected")
	if unexpected {
		configured.slots["slot-b"].MaxStreams++
		call("/vault-ready", "", "", 503)
		call("/enroll", "slot-b", enrollment, 403)
		configured = boot(false)
		setGrant(retiring, strings.Repeat("c", 32))
		call("/vault-ready", "", "", 503)
		call("/enroll", "slot-b", enrollment, 403)
		checkCapability("unavailable", "unavailable")
		var stale []route
		if json.Unmarshal(call("/inventory", "", "", 200), &stale) != nil || len(stale) != 2 ||
			!stale[0].Healthy || stale[1].Healthy || len(stale[1].Windows) != 8 {
			t.Fatal("stale activation lost ceilings or affected healthy capacity")
		}
		call("/v1/chat/completions", "slot-b", geminiChat, 503)
		setGrant(retiring, "")
		call("/vault-ready", "", "", 503)
	}
	initialReads := reads()
	configured = boot(true)
	call("/vault-ready", "", "", 503)
	clearGeminiActivation(t, retiring.store, configured.slots["slot-b"], activation)
	configured = boot(true)
	call("/vault-ready", "", "", 200)
	checkCapability("unavailable", "inactive")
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
	configured = boot(false)
	setGrant(retiring, "")
	checkCapability("unavailable", "unavailable")
	setGrant(retiring, strings.Repeat("d", 32))
	call("/vault-ready", "", "", 200)
	checkAccounting(false)
	checkCapability("service", "disconnected")
	if configured.slots["slot-b"].probe(t.Context()).Connected {
		t.Fatal("reactivation restored stale approval")
	}
	call("/v1/chat/completions", "slot-b", geminiChat, 503)
	retiring.store.mu.Lock()
	retiring.store.failAt = retiring.store.writes + 1
	retiring.store.mu.Unlock()
	call("/enroll", "slot-b", enrollment, 403)
	checkCapability("service", "disconnected")
	call("/v1/chat/completions", "slot-b", geminiChat, 503)
	call("/enroll", "slot-b", enrollment, 204)
	configured = boot(false)
	call("/vault-ready", "", "", 200)
	checkAccounting(false)
	checkCapability("service", "connected")
	if !configured.slots["slot-b"].probe(t.Context()).usableAt(configured.clock.time().UnixMilli()) {
		t.Fatal("fresh enrollment failed")
	}
}
