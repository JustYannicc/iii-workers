// Command pool-proxy embeds CLIProxyAPI's provider executors behind a private
// socket. It does not start a management API, file watcher or refresh daemon.
package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/sirupsen/logrus"
)

type pool struct {
	clock     readingClock
	key       string
	slots     map[string]*slot
	order     []string
	rotations *rotations
	snapshot  atomic.Pointer[[]byte]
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

var providers = []string{"codex", "claude", "google-ultra", "meta", "xai", "gemini-api"}

func configure(data []byte, key string, v *vault, transport http.RoundTripper) (*pool, error) {
	var accounts []account
	if !digest.MatchString(key) {
		return nil, grouped(keysInvalid, "POOL_PROXY_KEY_FILE must hold 64 lowercase hex digits")
	}
	if strict(data, &accounts) != nil {
		return nil, grouped(accountsInvalid, "POOL_ACCOUNTS_FILE must be one JSON array of slots with only known fields")
	}
	if len(accounts) == 0 {
		return nil, grouped(accountsInvalid, "POOL_ACCOUNTS_FILE lists no slots")
	}
	p := &pool{key: key, slots: map[string]*slot{}, rotations: &rotations{}}
	report := newReporter(os.Stderr)
	buckets := map[string]bool{}
	hosts := map[string]*renewals{}
	for i, a := range accounts {
		switch {
		case !slug.MatchString(a.Account):
			return nil, refuseSlot(entryInvalid, i, a, "account must be a lowercase letter followed by up to 47 lowercase letters, digits or hyphens")
		case p.slots[a.Account] != nil:
			return nil, refuseSlot(entryInvalid, i, a, "account appears more than once")
		case !slug.MatchString(a.Bucket):
			return nil, refuseSlot(entryInvalid, i, a, "bucket must be a lowercase letter followed by up to 47 lowercase letters, digits or hyphens")
		case !slices.Contains(providers, a.Provider):
			return nil, refuseSlot(entryInvalid, i, a, "provider must be one of "+strings.Join(providers, ", "))
		case a.Inactive && !a.Service:
			return nil, refuseSlot(entryInvalid, i, a, "only a service slot can be inactive")
		case a.MaxStreams <= 0:
			return nil, refuseSlot(entryInvalid, i, a, "maxStreams must be positive")
		case len(a.Models) == 0:
			return nil, refuseSlot(modelsInvalid, i, a, "lists no models")
		}
		group := a.Provider + ":" + a.Bucket
		if shared, found := buckets[group]; found && (!shared || !a.Shared) {
			return nil, refuseSlot(modelsInvalid, i, a, "shares its provider bucket with another slot, so both need shared: true")
		}
		buckets[group] = a.Shared
		seen := map[string]bool{}
		for _, m := range a.Models {
			if !modelName.MatchString(m.Model) || seen[m.Model] || m.Aliases == nil {
				return nil, refuseSlot(modelsInvalid, i, a, "each model needs a valid, unique name and an aliases list")
			}
			seen[m.Model] = true
			for _, alias := range m.Aliases {
				if !modelName.MatchString(alias) {
					return nil, refuseSlot(modelsInvalid, i, a, "a model alias is not a valid name")
				}
			}
			if string(m.Restriction) != "null" {
				var r restriction
				if strict(m.Restriction, &r) != nil || r.Organization == "" || r.Group == "" || r.Workspace == "" || r.Project == "" || r.Product == "" || r.ExpiresAt <= 0 {
					return nil, refuseSlot(modelsInvalid, i, a, "a model restriction needs organization, workspace, project, product, group and expiresAt, or null")
				}
			}
		}
		meter, err := serviceFor(a)
		if err != nil {
			return nil, refuseSlot(modelsInvalid, i, a, "metering is only for a gemini-api slot with service: true, shared: true, a metered block and only models it supports, without aliases")
		}
		if meter != nil {
			for _, prev := range p.slots {
				if prev.Provider == a.Provider && (prev.Bucket != a.Bucket || !meter.SameProject(prev.meter)) {
					return nil, refuseSlot(modelsInvalid, i, a, "every service slot of a provider must use the same bucket and project")
				}
			}
		}
		if hosts[a.Provider] == nil {
			hosts[a.Provider] = &renewals{}
		}
		p.slots[a.Account] = &slot{renewals: hosts[a.Provider], meter: meter, account: a, transport: transport, vault: v, rotations: p.rotations, watchTimes: defaultWatch, report: report}
		if meter != nil {
			p.slots[a.Account].clock = &p.clock
		}
		p.order = append(p.order, a.Account)
	}
	p.linkQuotas()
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
	case "/snapshot":
		p.sendSnapshot(w, r)
		return
	case "/slots", "/vault-ready":
		w.Header().Set("X-Pool-Empty", "pool-v1")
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
		rows := p.inventory(r.Context())
		w.Header().Set("X-Pool-Usage-Shape", usageHeader(rows))
		w.Header().Set(renewalsHeader, p.troubles())
		w.Header().Set(leftOutName, leftOutHeader(rows))
		nameAccountsOut(w.Header(), rows)
		nameList(w.Header(), usagePagesName, p.usagePages(time.Now()))
		nameList(w.Header(), answersName, p.answers(time.Now()))
		json.NewEncoder(w).Encode(rows)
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
	case "/sign-in/forget":
		if string(body) == "{}" && len(r.Header.Values("X-Pool-Account")) == 1 && a.forget(r.Context()) {
			w.Header().Set("X-Pool-Empty", "pool-v1")
			w.WriteHeader(http.StatusNoContent)
			return
		}
	case "/sign-in/pending":
		if in.Session == "" && in.Callback == "" {
			if pending, e := a.signInPending(); e == nil {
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
		w.WriteHeader(signInStatus(e))
		return
	case "/complete":
		e := a.complete(r.Context(), in.Session, in.Callback)
		if e == nil {
			w.WriteHeader(204)
			return
		}
		w.WriteHeader(signInStatus(e))
		return
	}
	w.WriteHeader(403)
}

// A refused sign-in step answers with an empty body. 409: nothing was
// written. 502: the vault may hold a credential nobody confirmed, so the slot
// needs reconciliation before anyone signs it in again. 403: the slot or the
// request is not one this command signs in.
func signInStatus(err error) int {
	switch {
	case errors.Is(err, blocked):
		return http.StatusConflict
	case errors.Is(err, unconfirmed):
		return http.StatusBadGateway
	}
	return http.StatusForbidden
}

func managedServer() bool {
	return len(os.Args) == 1 && os.Getenv("POOL_PROXY_MANAGED_EXITS") == "1"
}

func run() error {
	addr := os.Getenv("POOL_PROXY_SOCKET")
	if !filepath.IsAbs(addr) {
		return refuse("POOL_PROXY_SOCKET must be an absolute path")
	}
	if len(os.Args) == 2 && os.Args[1] == "check" {
		res, err := socket(addr).client().Get("http://localhost/livez")
		if err != nil {
			return refuse("check: nothing answers on POOL_PROXY_SOCKET yet")
		}
		defer res.Body.Close()
		if res.StatusCode != 200 {
			return refuse("check: POOL_PROXY_SOCKET answered but is not live")
		}
		return nil
	}
	key, _ := os.ReadFile(os.Getenv("POOL_PROXY_KEY_FILE"))
	master, _ := os.ReadFile(os.Getenv("POOL_VAULT_KEY_FILE"))
	vaultPath, egress := os.Getenv("POOL_VAULT_SOCKET"), os.Getenv("POOL_SOCKS_SOCKET")
	switch {
	case len(os.Args) != 1:
		return refuse("takes no arguments except check")
	case !filepath.IsAbs(vaultPath):
		return refuse("POOL_VAULT_SOCKET must be an absolute path")
	case !filepath.IsAbs(egress):
		return refuse("POOL_SOCKS_SOCKET must be an absolute path")
	case !digest.Match(master):
		return grouped(keysInvalid, "POOL_VAULT_KEY_FILE must hold 64 lowercase hex digits")
	case bytes.Equal(master, key):
		return grouped(keysInvalid, "POOL_VAULT_KEY_FILE and POOL_PROXY_KEY_FILE must differ")
	}
	secret, _ := hex.DecodeString(string(master))
	v, err := newVault(socket(vaultPath), string(key), secret)
	if err != nil {
		return grouped(keysInvalid, "POOL_VAULT_KEY_FILE is not a usable key")
	}
	transport, err := providerTransport(socket(egress), nil)
	if err != nil {
		return refuse("the provider transport through POOL_SOCKS_SOCKET could not be set up")
	}
	data, err := os.ReadFile(os.Getenv("POOL_ACCOUNTS_FILE"))
	if err != nil {
		return grouped(accountsUnreadable, "POOL_ACCOUNTS_FILE cannot be read")
	}
	p, err := configure(data, string(key), v, transport)
	if err != nil {
		return err
	}
	snapshotSetting := os.Getenv("POOL_PROXY_SNAPSHOT")
	if err := p.enableSnapshot(snapshotSetting); err != nil {
		return err
	}
	if !managedServer() {
		announceUnsupported(os.Stderr, p, p.order)
	}
	syscall.Umask(0177)
	ln, err := net.Listen("unix", addr)
	if err != nil {
		return grouped(listenFailed, "POOL_PROXY_SOCKET cannot be listened on")
	}
	defer ln.Close()
	srv := &http.Server{Handler: p, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 30 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer cancel()
	done := make(chan error, 1)
	if snapshotSetting != "" {
		go p.observeUsage(ctx)
	}
	go func() { done <- srv.Serve(ln) }()
	// Once stopping, start no claim, let go of claims still waiting on the
	// gateway's drain, and give rotations past their claim time to commit,
	// all within one stop budget.
	settle := func(by context.Context, err error) error {
		if !p.rotations.wait(by) && err == nil {
			err = unavailable
		}
		return err
	}
	select {
	case err := <-done:
		p.rotations.stopClaims()
		by, cancel := context.WithTimeout(context.Background(), stopBudget)
		defer cancel()
		return settle(by, err)
	case <-ctx.Done():
		p.rotations.stopClaims()
		by, cancel := context.WithTimeout(context.Background(), stopBudget)
		defer cancel()
		return settle(by, srv.Shutdown(by))
	}
}
func main() {
	// A closed stderr must not end the process at a cut's report line.
	signal.Ignore(syscall.SIGPIPE)
	logrus.SetOutput(io.Discard)
	log.SetOutput(io.Discard)
	if err := run(); err != nil {
		if managedServer() {
			os.Exit(managedExit(err))
		}
		fmt.Fprintln(os.Stderr, startupMessage(err))
		os.Exit(1)
	}
}
