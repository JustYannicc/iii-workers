package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Run the actual process boundary. No listener can open, even if an
// invalid fixture is unexpectedly accepted.
func TestManagedStartupExit(t *testing.T) {
	if mode := os.Getenv("PROXY_TEST_INVOCATION"); mode != "" {
		os.Args = []string{"pool-proxy"}
		if mode == "check" {
			os.Args = append(os.Args, "check")
		}
		main()
		return
	}
	dir := t.TempDir()
	write := func(name, value string) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	key := write("key", strings.Repeat("a", 64))
	master := write("master", strings.Repeat("b", 64))
	entry := slotJSON(`"account":"private-slot","provider":"codex","bucket":"one"`)
	valid := "[" + entry + "]"
	invalidEntry := strings.Replace(valid, "codex", "invalid", 1)
	invalidModel := strings.Replace(valid, "gpt-5", "bad model", 1)
	unshared := "[" + entry + "," + strings.Replace(entry, "private-slot", "two", 1) + "]"
	for _, tc := range []struct {
		name, mode, accounts, key string
		want                      int
	}{
		{"unreadable key", "managed", valid, filepath.Join(dir, "absent"), 90},
		{"same keys", "managed", valid, master, 90},
		{"unreadable file", "managed", "", key, 91},
		{"bad JSON", "managed", "[", key, 92},
		{"empty list", "managed", "[]", key, 92},
		{"invalid entry", "managed", invalidEntry, key, 93},
		{"bad model", "managed", invalidModel, key, 94},
		{"sharing", "managed", unshared, key, 94},
		{"listen failure", "managed", valid, key, 95},
		{"ordinary command", "direct", invalidEntry, key, 1},
		{"health check", "check", invalidEntry, key, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			accounts := filepath.Join(dir, "missing")
			if tc.accounts != "" {
				accounts = write("accounts", tc.accounts)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestManagedStartupExit$")
			cmd.Env = []string{
				"PROXY_TEST_INVOCATION=" + tc.mode,
				"POOL_PROXY_SOCKET=" + filepath.Join(dir, "missing", "proxy.sock"),
				"POOL_VAULT_SOCKET=" + filepath.Join(dir, "vault.sock"),
				"POOL_SOCKS_SOCKET=" + filepath.Join(dir, "socks.sock"),
				"POOL_PROXY_KEY_FILE=" + tc.key,
				"POOL_VAULT_KEY_FILE=" + master,
				"POOL_ACCOUNTS_FILE=" + accounts,
			}
			if tc.mode != "direct" {
				cmd.Env = append(cmd.Env, "POOL_PROXY_MANAGED_EXITS=1")
			}
			output, err := cmd.CombinedOutput()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != tc.want {
				t.Fatalf("want exit %d, got %v", tc.want, err)
			}
			if tc.mode == "managed" && len(output) != 0 {
				t.Fatal("managed refusal emitted process output")
			}
			if tc.mode == "direct" && !bytes.Contains(output, []byte(`slot "private-slot"`)) {
				t.Fatal("lost direct command diagnostic")
			}
		})
	}
}
