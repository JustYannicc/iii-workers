// Command pool-proxy embeds CLIProxyAPI's provider executors behind a private
// socket. It does not start a management API, file watcher or refresh daemon.
package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"syscall"
	"time"

	"github.com/sirupsen/logrus"
)

type pool struct {
	key   string
	slots map[string]*slot
}

var slug = regexp.MustCompile("^[a-z][a-z0-9-]{0,47}$")
var modelName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

func strict(data []byte, target any) error {
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if d.Decode(target) != nil || d.Decode(new(any)) != io.EOF {
		return unavailable
	}
	return nil
}
func (a *slot) offers(name string) bool {
	for _, m := range a.Models {
		if m.Model == name {
			return true
		}
	}
	return false
}

func configure(data []byte, key string, v *vault, transport http.RoundTripper) (*pool, error) {
	var accounts []account
	if !digest.MatchString(key) || strict(data, &accounts) != nil || len(accounts) == 0 {
		return nil, unavailable
	}
	p := &pool{key: key, slots: map[string]*slot{}}
	buckets := map[string]bool{}
	for _, a := range accounts {
		if a.Inactive && !a.Service || !slug.MatchString(a.Account) || !slug.MatchString(a.Bucket) || p.slots[a.Account] != nil ||
			a.Provider != "codex" && a.Provider != "claude" && a.Provider != "google-ultra" && a.Provider != "meta" && a.Provider != "xai" && a.Provider != "gemini-api" || a.MaxStreams <= 0 || len(a.Models) == 0 {
			return nil, unavailable
		}
		group := a.Provider + ":" + a.Bucket
		if shared, found := buckets[group]; found && (!shared || !a.Shared) {
			return nil, unavailable
		}
		buckets[group] = a.Shared
		seen := map[string]bool{}
		for _, m := range a.Models {
			if !modelName.MatchString(m.Model) || seen[m.Model] || m.Aliases == nil {
				return nil, unavailable
			}
			seen[m.Model] = true
			for _, alias := range m.Aliases {
				if !modelName.MatchString(alias) {
					return nil, unavailable
				}
			}
			if string(m.Restriction) != "null" {
				var r restriction
				if strict(m.Restriction, &r) != nil || r.Organization == "" || r.Group == "" || r.Workspace == "" || r.Project == "" || r.Product == "" || r.ExpiresAt <= 0 {
					return nil, unavailable
				}
			}
		}
		meter, err := serviceFor(a)
		if err != nil {
			return nil, err
		}
		if meter != nil {
			for _, prev := range p.slots {
				if prev.Provider == a.Provider && (prev.Bucket != a.Bucket || !meter.SameProject(prev.meter)) {
					return nil, unavailable
				}
			}
		}
		p.slots[a.Account] = &slot{meter: meter, account: a, transport: transport, vault: v}
	}
	return p, nil
}

func (p *pool) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method == "GET" && r.RequestURI == "/livez" {
		w.WriteHeader(200)
		return
	}
	if r.Method != "POST" || r.RequestURI != r.URL.Path || len(r.Header.Values("Authorization")) != 1 ||
		subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+p.key)) != 1 {
		w.WriteHeader(403)
		return
	}
	switch r.URL.Path {
	case "/slots", "/vault-ready":
		if r.URL.Path == "/vault-ready" {
			ticket := r.Header.Get("X-Pool-Probe")
			if len(r.Header.Values("X-Pool-Probe")) > 1 || ticket != "" && !digest.MatchString(ticket) || !p.checkRecords(r.Context(), ticket) {
				w.WriteHeader(503)
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(p.descriptors())
		return
	case "/accounting":
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(p.accounting())
		return
	}
	if r.URL.Path == "/capabilities" {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(p.capabilities(r.Context()))
		return
	}
	if r.URL.Path == "/inventory" {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(p.inventory(r.Context()))
		return
	}
	a := p.slots[r.Header.Get("X-Pool-Account")]
	if a == nil || a.Inactive || !a.supported() {
		w.WriteHeader(403)
		return
	}
	limit := int64(16384)
	if _, ok := formats[r.URL.Path]; ok {
		limit = 32 << 20
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		w.WriteHeader(400)
		return
	}
	if _, ok := formats[r.URL.Path]; ok {
		a.dispatch(w, r, body)
		return
	}
	var in struct {
		Session  string `json:"session"`
		Callback string `json:"callback"`
	}
	if strict(body, &in) != nil {
		w.WriteHeader(400)
		return
	}
	switch r.URL.Path {
	case "/sign-in/pending":
		if in.Session == "" && in.Callback == "" {
			if pending, err := a.signInPending(r.Context()); err == nil {
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(map[string]bool{"pending": pending})
				return
			}
		}
	case "/enroll":
		if in.Callback == "" && a.enroll(r.Context(), in.Session) == nil {
			w.WriteHeader(204)
			return
		}
	case "/start":
		link, e := a.start(r.Context(), in.Session)
		if e == nil {
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]string{"url": link})
			return
		}
	case "/complete":
		if a.complete(r.Context(), in.Session, in.Callback) == nil {
			w.WriteHeader(204)
			return
		}
	}
	w.WriteHeader(403)
}

func run() error {
	addr := os.Getenv("POOL_PROXY_SOCKET")
	if !filepath.IsAbs(addr) {
		return unavailable
	}
	if len(os.Args) == 2 && os.Args[1] == "check" {
		res, err := socket(addr).client().Get("http://localhost/livez")
		if err != nil {
			return unavailable
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return unavailable
		}
		return nil
	}
	key, _ := os.ReadFile(os.Getenv("POOL_PROXY_KEY_FILE"))
	master, _ := os.ReadFile(os.Getenv("POOL_VAULT_KEY_FILE"))
	vaultPath, egress := os.Getenv("POOL_VAULT_SOCKET"), os.Getenv("POOL_SOCKS_SOCKET")
	if len(os.Args) != 1 || !filepath.IsAbs(vaultPath) || !filepath.IsAbs(egress) || !digest.Match(master) || bytes.Equal(master, key) {
		return unavailable
	}
	secret, _ := hex.DecodeString(string(master))
	v, err := newVault(socket(vaultPath), string(key), secret)
	if err != nil {
		return unavailable
	}
	transport, err := providerTransport(socket(egress), nil)
	if err != nil {
		return unavailable
	}
	data, err := os.ReadFile(os.Getenv("POOL_ACCOUNTS_FILE"))
	if err != nil {
		return unavailable
	}
	p, err := configure(data, string(key), v, transport)
	if err != nil {
		return unavailable
	}
	syscall.Umask(0177)
	ln, err := net.Listen("unix", addr)
	if err != nil {
		return unavailable
	}
	defer ln.Close()
	srv := &http.Server{Handler: p, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 30 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ln) }()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		drain, stop := context.WithTimeout(context.Background(), 90*time.Second)
		defer stop()
		return srv.Shutdown(drain)
	}
}
func main() {
	logrus.SetOutput(io.Discard)
	log.SetOutput(io.Discard)
	if run() != nil {
		os.Exit(1)
	}
}
