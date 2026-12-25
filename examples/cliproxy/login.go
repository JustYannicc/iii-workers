package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/auth/claude"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/auth/codex"
	sdk "github.com/router-for-me/CLIProxyAPI/v8/sdk/auth"
)

type login struct {
	session, state, version string
	until                   time.Time
	exchange                func(context.Context, string) (credential, error)
}

// grants reaches only the sign-in hosts. A renewal passes the exchange that
// judges its token request; a sign-in has none.
func (a *slot) grants(e *exchange) *http.Client {
	return &http.Client{Timeout: 25 * time.Second, CheckRedirect: noRedirect, Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		if a.Provider == "codex" && exact(r, "POST", "auth.openai.com/oauth/token") ||
			a.Provider == "claude" && exact(r, "POST", "platform.claude.com/v1/oauth/token") {
			if e != nil {
				return e.send(a.transport, r)
			}
			return a.transport.RoundTrip(r)
		}
		if a.Provider == "claude" && (exact(r, "GET", "api.anthropic.com/api/oauth/profile") || exact(r, "GET", "api.anthropic.com/api/oauth/claude_cli/roles")) {
			return a.transport.RoundTrip(r)
		}
		return nil, unavailable
	})}
}
func fromCodex(t codex.CodexTokenData) (credential, error) {
	until, err := time.Parse(time.RFC3339, t.Expire)
	return credential{Access: t.AccessToken, Refresh: t.RefreshToken, Subject: t.AccountID, Expires: until}, err
}
func fromClaude(t claude.ClaudeTokenData) (credential, error) {
	until, err := time.Parse(time.RFC3339, t.Expire)
	if t.OrganizationUUID == "" {
		return credential{}, unavailable
	}
	return credential{Access: t.AccessToken, Refresh: t.RefreshToken, Subject: t.AccountUUID, Organization: t.OrganizationUUID, Expires: until}, err
}
func (a *slot) refresh(ctx context.Context, c credential, e *exchange) (credential, error) {
	if a.Provider == "codex" {
		t, err := sdk.NewCodexGrantClient(nil, "", a.grants(e)).RefreshTokens(sdk.WithCodexRefreshJournal(ctx, &acquisition{}), c.Refresh)
		if err != nil {
			return credential{}, unavailable
		}
		if t.AccountID == "" {
			t.AccountID = c.Subject
		}
		return fromCodex(*t)
	}
	t, err := sdk.NewClaudeGrantClient(nil, "", a.grants(e)).RefreshTokens(ctx, c.Refresh)
	if err != nil {
		return credential{}, unavailable
	}
	if t.AccountUUID == "" {
		t.AccountUUID = c.Subject
	}
	if t.OrganizationUUID == "" {
		t.OrganizationUUID = c.Organization
	}
	return fromClaude(*t)
}

var digest = regexp.MustCompile("^[0-9a-f]{64}$")
var authCode = regexp.MustCompile("^[A-Za-z0-9._~-]{1,1000}$")

// A sign-in step refused with nothing written: another binding's sign-in,
// a running credential change or an unresolved record holds the slot, or the
// binding, state or callback did not match. The pending sign-in, if any, is
// left as it was unless the step had already spent it.
var blocked = errors.New("blocked")

// The provider issued a credential and the vault write that should have
// stored it failed or went unanswered, so the record may or may not hold it.
var unconfirmed = errors.New("unconfirmed")

func sameBinding(p *login, session string) bool {
	return subtle.ConstantTimeCompare([]byte(p.session), []byte(session)) == 1
}

// start offers one sign-in per slot. Another binding's unexpired sign-in
// holds the slot; the same binding replaces its own, so a lost reply never
// locks out the administrator who started it.
func (a *slot) start(ctx context.Context, session string) (string, error) {
	if a.meter != nil || !a.supported() || !digest.MatchString(session) {
		return "", unavailable
	}
	if !a.gate.enter(ctx, true) {
		return "", blocked
	}
	defer a.gate.leave()
	if held := a.pending.Load(); held != nil && time.Now().Before(held.until) && !sameBinding(held, session) {
		return "", blocked
	}
	version, current, err := a.read(ctx)
	if err != nil || !vacant(version) && (current.Access == "" || current.Refresh == "") {
		return "", blocked
	}
	nonce := make([]byte, 32)
	rand.Read(nonce)
	p := &login{session: session, state: hex.EncodeToString(nonce), version: version, until: time.Now().Add(5 * time.Minute)}
	var link string
	if a.Provider == "codex" {
		pkce, e := codex.GeneratePKCECodes()
		if e != nil {
			return "", blocked
		}
		client := sdk.NewCodexGrantClient(nil, "", a.grants(nil))
		link, err = client.GenerateAuthURL(p.state, pkce)
		p.exchange = func(ctx context.Context, code string) (credential, error) {
			bundle, e := client.ExchangeCodeForTokens(ctx, code, pkce)
			if e != nil {
				return credential{}, unavailable
			}
			return fromCodex(bundle.TokenData)
		}
	} else {
		pkce, e := claude.GeneratePKCECodes()
		if e != nil {
			return "", blocked
		}
		client := sdk.NewClaudeGrantClient(nil, "", a.grants(nil))
		link, _, err = client.GenerateAuthURL(p.state, pkce)
		p.exchange = func(ctx context.Context, code string) (credential, error) {
			bundle, e := client.ExchangeCodeForTokens(ctx, code, p.state, pkce)
			if e != nil {
				return credential{}, unavailable
			}
			return fromClaude(bundle.TokenData)
		}
	}
	if err != nil {
		return "", blocked
	}
	a.pending.Store(p)
	return link, nil
}

// signInPending reports whether a sign-in started and has neither completed
// nor expired, or a sign-in step or credential change is running on the slot
// now. It never waits for the slot, says nothing else about the login, and
// reaches no provider or vault.
func (a *slot) signInPending() (bool, error) {
	if a.meter != nil || !a.supported() {
		return false, unavailable
	}
	return a.gate.busyOr(func() bool {
		p := a.pending.Load()
		return p != nil && time.Now().Before(p.until)
	}), nil
}

// complete finishes the sign-in its binding started. A refusal on the
// binding, state or callback, or while the slot is held, leaves the pending
// sign-in as it was; once those match, the sign-in is spent whatever follows.
func (a *slot) complete(ctx context.Context, session, callback string) error {
	if a.meter != nil || !a.supported() {
		return unavailable
	}
	if !a.gate.enter(ctx, true) {
		return blocked
	}
	defer a.gate.leave()
	p := a.pending.Load()
	redirect := codex.RedirectURI
	if a.Provider == "claude" {
		redirect = claude.RedirectURI
	}
	query, ok := strings.CutPrefix(callback, redirect+"?")
	params, err := url.ParseQuery(query)
	code, embedded, hasState := strings.Cut(params.Get("code"), "#")
	if hasState && (a.Provider != "claude" || embedded != params.Get("state")) {
		return blocked
	}
	// Reject conflicting state,
	// duplicates and ambiguous encodings before handing anything to the SDK.
	if !ok || err != nil || p == nil || !sameBinding(p, session) || !time.Now().Before(p.until) ||
		len(params) != 2 || len(params["state"]) != 1 || len(params["code"]) != 1 ||
		params.Get("state") != p.state || !authCode.MatchString(code) || strings.Contains(query, "#") {
		return blocked
	}
	a.pending.Store(nil)
	raw, old, err := a.read(ctx)
	if err != nil || raw != p.version || !time.Now().Before(p.until) {
		return blocked
	}
	fresh, err := p.exchange(ctx, code)
	if err != nil {
		return blocked
	}
	// A credential that fails commit's checks is never sent to the vault.
	if _, err = a.commit(ctx, raw, old, fresh, signIn); err != nil && !errors.Is(err, unconfirmed) {
		return blocked
	}
	return err
}
