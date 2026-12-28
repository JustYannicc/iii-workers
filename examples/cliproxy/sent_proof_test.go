package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"strings"
	"testing"
)

// Only in the proof run: the source before writes the checksum, this one compares.
func TestSentAsBefore(t *testing.T) {
	file := os.Getenv("CLAUDE_SENT")
	if file == "" {
		t.Skip("only in the job that compares")
	}
	withStrict(t, func(t *testing.T, _ *strictClaude, f *lab, a *slot) {
		sent := everythingSent(a)
		f.row(t, sonnetModel)
		for _, name := range []string{sonnetModel, opusModel, fableModel} {
			if f.send(t, a, name).Code != 200 {
				t.Fatal("not served:", name)
			}
		}
		all := sent()
		sum := sha256.Sum256([]byte(strings.Join(all, "\x00")))
		got := hex.EncodeToString(sum[:])
		t.Logf("%d sent, %s", len(all), got)
		if os.Getenv("CLAUDE_SENT_WRITE") != "" {
			if err := os.WriteFile(file, []byte(got), 0o600); err != nil {
				t.Fatal(err)
			}
			return
		}
		want, err := os.ReadFile(file)
		if err != nil || string(want) != got || len(all) != 4 {
			t.Fatalf("sent something else than before: %v, %d", err, len(all))
		}
	})
}
