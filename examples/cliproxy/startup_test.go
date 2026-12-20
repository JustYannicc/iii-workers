package main

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

const slotTemplate = `{"account":%q,"provider":"codex","maxStreams":3,"bucket":"one","models":[{"model":"gpt-5","aliases":[],"restriction":null}]}`

func slotJSON(fields string) string {
	return `{` + fields + `,"maxStreams":3,"models":[{"model":"gpt-5","aliases":[],"restriction":null}]}`
}

func TestStartupErrorsNameTheProblem(t *testing.T) {
	key := strings.Repeat("a", 64)
	marker := "sk-" + strings.Repeat("Z", 24)
	for _, tc := range []struct {
		name, data, want string
	}{
		{"not JSON", `[{"account":"` + marker, "POOL_ACCOUNTS_FILE must be one JSON array"},
		{"unknown field", `[{"account":"one","token":"` + marker + `"}]`, "POOL_ACCOUNTS_FILE must be one JSON array"},
		{"empty", `[]`, "POOL_ACCOUNTS_FILE lists no slots"},
		{"pasted secret as account", `[` + slotJSON(`"account":"`+marker+`","provider":"codex","bucket":"one"`) + `]`, `slot 1: account must be`},
		{"duplicate", `[` + slotJSON(`"account":"one","provider":"codex","bucket":"one"`) + `,` + slotJSON(`"account":"one","provider":"codex","bucket":"two"`) + `]`, `slot "one": account appears more than once`},
		{"unknown provider", `[` + slotJSON(`"account":"one","provider":"`+marker+`","bucket":"one"`) + `]`, `slot "one": provider must be one of codex, claude, google-ultra, meta, xai, gemini-api`},
		{"inactive subscription", `[` + slotJSON(`"account":"one","provider":"codex","bucket":"one","inactive":true`) + `]`, `slot "one": only a service slot can be inactive`},
		{"bad bucket", `[` + slotJSON(`"account":"one","provider":"codex","bucket":"One"`) + `]`, `slot "one": bucket must be`},
		{"unshared bucket", `[` + slotJSON(`"account":"one","provider":"codex","bucket":"b"`) + `,` + slotJSON(`"account":"two","provider":"codex","bucket":"b"`) + `]`, `slot "two": shares its provider bucket`},
		{"no models", `[{"account":"one","provider":"codex","maxStreams":3,"bucket":"one","models":[]}]`, `slot "one": lists no models`},
		{"bad restriction", `[{"account":"one","provider":"codex","maxStreams":3,"bucket":"one","models":[{"model":"gpt-5","aliases":[],"restriction":{"organization":"o"}}]}]`, `slot "one": a model restriction needs`},
		{"service without metering", `[` + slotJSON(`"account":"one","provider":"gemini-api","bucket":"one","service":true,"shared":true`) + `]`, `slot "one": metering is only for a gemini-api slot`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := configure([]byte(tc.data), key, nil, nil)
			message := startupMessage(err)
			if err == nil || !errors.Is(err, unavailable) || !strings.Contains(message, tc.want) || !strings.HasPrefix(message, "iii-pool: ") {
				t.Fatalf("got %q", message)
			}
			if strings.Contains(message, marker) || strings.Contains(message, key) {
				t.Fatal("startup message echoed file contents or a key")
			}
		})
	}
	if _, err := configure([]byte(`[`+strings.Replace(slotTemplate, "%q", `"one"`, 1)+`]`), "short", nil, nil); !strings.Contains(startupMessage(err), "POOL_PROXY_KEY_FILE must hold 64 lowercase hex digits") {
		t.Fatal("key file not named")
	}
	if got := startupMessage(errors.New("listener closed: " + marker)); got != "iii-pool: stopped" {
		t.Fatal("an unexpected error was printed", got)
	}
}

func TestUnsupportedSlotsAreAnnounced(t *testing.T) {
	data := `[` +
		slotJSON(`"account":"kept","provider":"codex","bucket":"kept"`) + `,` +
		slotJSON(`"account":"ultra","provider":"google-ultra","bucket":"ultra"`) + `,` +
		slotJSON(`"account":"muse","provider":"meta","bucket":"muse"`) + `,` +
		slotJSON(`"account":"grok","provider":"xai","bucket":"grok"`) + `]`
	p, err := configure([]byte(data), strings.Repeat("a", 64), nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	announceUnsupported(&out, p, p.order)
	want := `iii-pool: slot "ultra" (google-ultra) is configured but its provider is not supported; it will not be used
iii-pool: slot "muse" (meta) is configured but its provider is not supported; it will not be used
iii-pool: slot "grok" (xai) is configured but its provider is not supported; it will not be used
`
	if out.String() != want {
		t.Fatalf("got %q", out.String())
	}
}
