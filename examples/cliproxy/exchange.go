package main

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptrace"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/andybalholm/brotli"
)

// What one renewal's token request can have done to the sign-in, from harmless
// to unknown. Go reports a finished connection (SOCKS answered, TLS done)
// before it writes the first byte of a request, so a request without that
// report never left. Once it was reported, anything but a whole answer leaves
// open whether the provider replaced the refresh token.
type verdict int

const (
	// No byte of the request left. The sign-in is unchanged.
	neverSent verdict = iota
	// A whole answer that decides nothing about this sign-in: a limit, a
	// fault, a page of the protection layer, a refusal of the client itself.
	undecided
	// The provider said that this sign-in is over.
	refusedGrant
	// Nobody can know. The old refresh token must never be used again.
	unknown
)

// Why a renewal did not happen. Fixed words: they reach the operator.
const (
	routeClosed    = "route_closed"
	providerBusy   = "provider_busy"
	providerBlocks = "provider_blocks"
	clientRefused  = "client_refused"
	signInRefused  = "sign_in_refused"
	answerLost     = "answer_lost"
)

// exchange stands between the SDK and the token host for one renewal and
// judges what happened there, instead of the SDK's error texts. The SDK may go
// on in the background after it answered, so nothing leaves once judged.
type exchange struct {
	mu      sync.Mutex
	judged  bool
	running int
	worst   verdict
	reason  string
	after   time.Duration
}

func (e *exchange) note(v verdict, reason string, after time.Duration) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if v >= e.worst {
		e.worst, e.reason = v, reason
	}
	e.after = max(e.after, after)
}

// settle ends the exchange. A call still running may reach the provider yet.
func (e *exchange) settle() verdict {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.judged = true
	if e.running > 0 {
		e.worst, e.reason = unknown, answerLost
	}
	if e.reason == "" {
		// The SDK sent nothing: it holds a token back for a while after a 429.
		e.reason = providerBusy
	}
	return e.worst
}

// reporting returns the request with word of whether a connection was ready
// for it, which comes before its first byte is written.
func reporting(r *http.Request) (*http.Request, *atomic.Bool) {
	connected := new(atomic.Bool)
	trace := &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { connected.Store(true) }}
	return r.WithContext(httptrace.WithClientTrace(r.Context(), trace)), connected
}

const answerLimit = 1 << 20

func (e *exchange) send(next http.RoundTripper, r *http.Request) (*http.Response, error) {
	e.mu.Lock()
	if e.judged {
		e.mu.Unlock()
		return nil, unavailable
	}
	e.running++
	e.mu.Unlock()
	defer func() {
		e.mu.Lock()
		e.running--
		e.mu.Unlock()
	}()
	r, connected := reporting(r)
	res, err := next.RoundTrip(r)
	if err != nil {
		if connected.Load() {
			e.note(unknown, answerLost, 0)
		} else {
			e.note(neverSent, routeClosed, 0)
		}
		return nil, err
	}
	// Only a whole answer counts, so it is read here and handed on.
	body, err := io.ReadAll(io.LimitReader(res.Body, answerLimit+1))
	res.Body.Close()
	if err != nil || len(body) > answerLimit {
		e.note(unknown, answerLost, 0)
		return nil, unavailable
	}
	res.Body = io.NopCloser(bytes.NewReader(body))
	v, reason := judge(res.StatusCode, plainBody(res.Header, body))
	e.note(v, reason, retryAfter(res.Header.Get("Retry-After")))
	return res, nil
}

// These say that the refresh token itself is over (RFC 6749, 5.2, and the
// codes the Codex token host uses). Only they take an account out.
var grantRefusals = map[string]bool{
	"invalid_grant": true, "refresh_token_reused": true, "refresh_token_expired": true,
	"refresh_token_invalidated": true, "token_revoked": true,
}

// These refuse this program, so they would hit every account alike.
var clientRefusals = map[string]bool{
	"invalid_client": true, "unauthorized_client": true, "unsupported_grant_type": true,
	"invalid_scope": true, "invalid_request": true,
}

func judge(status int, body []byte) (verdict, string) {
	switch {
	case status >= 200 && status < 300:
		// It may hold a new sign-in. Only the SDK's success says it does.
		return unknown, answerLost
	case status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status >= 500:
		return undecided, providerBusy
	case status < 400:
		return undecided, providerBlocks
	}
	codes := errorCodes(body)
	for _, code := range codes {
		if grantRefusals[code] {
			return refusedGrant, signInRefused
		}
	}
	for _, code := range codes {
		if clientRefusals[code] {
			return undecided, clientRefused
		}
	}
	return undecided, providerBlocks
}

// errorCodes finds the words of an OAuth error. The standard has one in error,
// the Codex token host an object there, with its code. Each field is read by
// itself: one of an unexpected type must not hide a refusal beside it.
func errorCodes(body []byte) []string {
	var codes []string
	read := func(raw json.RawMessage, names ...string) {
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			return
		}
		for _, name := range names {
			var word string
			if json.Unmarshal(fields[name], &word) == nil {
				codes = append(codes, word)
			}
		}
	}
	body = bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))
	read(body, "error", "code")
	var outer struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(body, &outer) == nil {
		read(outer.Error, "code", "type")
	}
	return codes
}

// The Claude request names the encodings it takes, so Go leaves them in place.
// A body that can't be opened decides nothing.
func plainBody(h http.Header, body []byte) []byte {
	var from io.Reader
	var err error
	switch strings.ToLower(strings.TrimSpace(h.Get("Content-Encoding"))) {
	case "", "identity":
		return body
	case "gzip":
		from, err = gzip.NewReader(bytes.NewReader(body))
	case "deflate":
		from, err = zlib.NewReader(bytes.NewReader(body))
	case "br":
		from = brotli.NewReader(bytes.NewReader(body))
	default:
		return nil
	}
	if err != nil {
		return nil
	}
	plain, err := io.ReadAll(io.LimitReader(from, answerLimit))
	if err != nil {
		return nil
	}
	return plain
}

// longestDeferral bounds what a Retry-After may ask for.
const longestDeferral = time.Hour

func retryAfter(raw string) time.Duration {
	raw = strings.TrimSpace(raw)
	wait := time.Duration(0)
	if seconds, err := strconv.ParseInt(raw, 10, 64); err == nil {
		wait = time.Duration(min(seconds, int64(longestDeferral/time.Second))) * time.Second
	} else if when, err := http.ParseTime(raw); err == nil {
		wait = time.Until(when)
	}
	return min(max(wait, 0), longestDeferral)
}

// lookCap bounds the look at the token host. It holds the slot, so it is no
// longer than a probe's read, and long enough for a slow route.
const lookCap = 12 * time.Second

// reachable opens a connection to the token host and closes it again, without
// a request. It comes before a claim, so a closed route costs neither a write
// nor the sign-in.
func (a *slot) reachable(ctx context.Context) bool {
	t, ok := a.transport.(*http.Transport)
	if !ok || t.DialContext == nil {
		return true
	}
	host := "auth.openai.com"
	if a.Provider == "claude" {
		host = "platform.claude.com"
	}
	ctx, cancel := context.WithTimeout(ctx, lookCap)
	defer cancel()
	c, err := t.DialContext(ctx, "tcp", host+":443")
	if err != nil {
		return false
	}
	defer c.Close()
	config := t.TLSClientConfig.Clone()
	config.ServerName = host
	return tls.Client(c, config).HandshakeContext(ctx) == nil
}

// unrenewed ends a renewal whose token request brought no new sign-in. Only
// the claim's owner gets here, with the claim still in the vault. Where the
// provider can't have replaced the old sign-in, it goes back through the one
// commit that belongs to the claim: a sign-out, a new writer or another change
// since then refuses that commit, and the account stays out.
func (a *slot) unrenewed(ctx context.Context, claim string, c credential, e *exchange) (string, credential, error) {
	v := e.settle()
	// Without a sign-in to go back to, it is out, not merely late.
	a.trouble.Store(&trouble{signInLost, time.Now()})
	switch v {
	case refusedGrant:
		a.renewals.refused(a.Account)
		a.tell("the provider ended this sign-in: sign in again")
		return "", credential{}, unavailable
	case unknown:
		a.renewals.lost(a.Account)
		a.tell("nobody knows whether the provider renewed it: sign it out, then sign in again")
		return "", credential{}, unavailable
	}
	a.renewals.undecided(a.Account, e.after)
	a.postpone(e.reason, c, e.after)
	back, cancel := context.WithTimeout(ctx, finishDeadline)
	defer cancel()
	version, err := a.swap(back, claim, c, refreshCommit)
	if err != nil {
		a.trouble.Store(&trouble{unconfirmedSignIn, time.Now()})
		return "", credential{}, unavailable
	}
	a.refused, a.failed = version, ""
	if time.Until(c.Expires) <= expiryFloor {
		return "", credential{}, unusable{accessEnded}
	}
	a.look(ctx, version, c)
	return version, c, nil
}

// tell names the slot and a fixed text, never anything the provider sent.
func (a *slot) tell(what string) {
	if a.report != nil {
		io.WriteString(a.report, "pool-proxy: slot "+a.Account+": "+what+"\n")
	}
}
