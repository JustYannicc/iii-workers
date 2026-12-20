package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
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

func (a *slot) grants() *http.Client {
	return &http.Client{Timeout: 25 * time.Second, CheckRedirect: noRedirect, Transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		if a.Provider == "codex" && exact(r, "POST", "auth.openai.com/oauth/token") ||
			a.Provider == "claude" && (exact(r, "POST", "platform.claude.com/v1/oauth/token") || exact(r, "GET", "api.anthropic.com/api/oauth/profile") || exact(r, "GET", "api.anthropic.com/api/oauth/claude_cli/roles")) {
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
func (a *slot) refresh(ctx context.Context, c credential) (credential, error) {
	if a.Provider == "codex" {
		t, err := sdk.NewCodexGrantClient(nil, "", a.grants()).RefreshTokens(sdk.WithCodexRefreshJournal(ctx, &acquisition{}), c.Refresh)
		if err != nil {
			return credential{}, unavailable
		}
		if t.AccountID == "" {
			t.AccountID = c.Subject
		}
		return fromCodex(*t)
	}
	t, err := sdk.NewClaudeGrantClient(nil, "", a.grants()).RefreshTokens(ctx, c.Refresh)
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

func (a *slot) start(ctx context.Context, session string) (string, error) {
	if !a.gate.enter(ctx, true) {
		return "", unavailable
	}
	defer a.gate.leave()
	if a.meter != nil || !a.supported() || !digest.MatchString(session) {
		return "", unavailable
	}
	version, current, err := a.read(ctx)
	if err != nil || version != "empty" && (current.Access == "" || current.Refresh == "") {
		return "", unavailable
	}
	nonce := make([]byte, 32)
	rand.Read(nonce)
	p := &login{session: session, state: hex.EncodeToString(nonce), version: version, until: time.Now().Add(5 * time.Minute)}
	var link string
	if a.Provider == "codex" {
		pkce, e := codex.GeneratePKCECodes()
		if e != nil {
			return "", unavailable
		}
		client := sdk.NewCodexGrantClient(nil, "", a.grants())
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
			return "", unavailable
		}
		client := sdk.NewClaudeGrantClient(nil, "", a.grants())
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
		return "", unavailable
	}
	a.pending = p
	return link, nil
}

// Whether a sign-in that started has neither completed nor expired, for the
// operator's status. It says nothing else about the login and reaches no
// provider or vault. During a credential change it refuses instead.
func (a *slot) signInPending(ctx context.Context) (bool, error) {
	if a.meter != nil || !a.gate.enter(ctx, false) {
		return false, unavailable
	}
	defer a.gate.leave()
	return a.pending != nil && time.Now().Before(a.pending.until), nil
}

func (a *slot) complete(ctx context.Context, session, callback string) error {
	if !a.gate.enter(ctx, true) {
		return unavailable
	}
	defer a.gate.leave()
	p := a.pending
	redirect := codex.RedirectURI
	if a.Provider == "claude" {
		redirect = claude.RedirectURI
	}
	query, ok := strings.CutPrefix(callback, redirect+"?")
	params, err := url.ParseQuery(query)
	code, embedded, hasState := strings.Cut(params.Get("code"), "#")
	if hasState && (a.Provider != "claude" || embedded != params.Get("state")) {
		return unavailable
	}
	// Reject conflicting state,
	// duplicates and ambiguous encodings before handing anything to the SDK.
	if !ok || err != nil || p == nil || p.session != session || !time.Now().Before(p.until) ||
		len(params) != 2 || len(params["state"]) != 1 || len(params["code"]) != 1 ||
		params.Get("state") != p.state || !authCode.MatchString(code) || strings.Contains(query, "#") {
		return unavailable
	}
	a.pending = nil
	raw, old, err := a.read(ctx)
	if err != nil || raw != p.version || !time.Now().Before(p.until) {
		return unavailable
	}
	fresh, err := p.exchange(ctx, code)
	if err != nil {
		return unavailable
	}
	_, err = a.commit(ctx, raw, old, fresh, signIn)
	return err
}
