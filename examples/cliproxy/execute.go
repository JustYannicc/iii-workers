package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/cache"
	"io"
	"math"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/router-for-me/CLIProxyAPI/v8/internal/config"
	"github.com/router-for-me/CLIProxyAPI/v8/internal/runtime/executor"
	_ "github.com/router-for-me/CLIProxyAPI/v8/internal/translator"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/auth"
	ex "github.com/router-for-me/CLIProxyAPI/v8/sdk/cliproxy/executor"
	"github.com/router-for-me/CLIProxyAPI/v8/sdk/translator"
)

var formats = map[string]translator.Format{"/v1/responses": translator.FormatOpenAIResponse, "/v1/chat/completions": translator.FormatOpenAI, "/v1/messages": translator.FormatClaude}

// A request gets exactly one RoundTrip, even if the executor follows a
// redirect or tries an uncompressed fallback. Only an actual upstream HTTP
// rejection, or a marked refusal before any provider byte, can authorize the
// gateway to admit another attempt.
type attempt struct {
	used       atomic.Bool
	fate       atomic.Int32
	unreached  atomic.Bool
	account    *slot
	credential credential
	model      string
	// The sign-in this request goes out on (claude_evidence.go).
	generation uint64
	// When it left by our own clock, the limits it used, and whether it has ended.
	sent  int64
	spent atomic.Pointer[[]string]
	left  atomic.Bool
	retry atomic.Int64
	// The refusal is about the week of the model's own family alone.
	family atomic.Bool
	// Its answer has begun (codex_evidence.go).
	answered atomic.Bool
}

// An attempt's request is here until the provider's transport gets it, or until
// the answer says that it never left. Either one rules the other out, so
// nothing leaves after such an answer.
const (
	fateHere int32 = iota
	fateSent
	fateWithdrawn
)

// Set on a refusal made while the request had not left and no longer can. The
// Gateway then releases its hold and may choose another account. One that does
// not know it sees a plain 503. In doubt it is never set.
const unsentHeader = "X-Pool-Unsent"

// Beside a 429, with the word "family": only the family of the request's model is
// out for the time in Retry-After, and this proxy keeps it out by itself. The
// Gateway can go on with the others at once. One that does not know it rests
// the whole account for that time.
const restsHeader = "X-Pool-Rests"

func refuseUnsent(w http.ResponseWriter) {
	w.Header().Set(unsentHeader, "1")
	w.WriteHeader(503)
}

func (t *attempt) RoundTrip(req *http.Request) (*http.Response, error) {
	if !t.used.CompareAndSwap(false, true) || req.Header.Get("Content-Encoding") != "" {
		return nil, unavailable
	}
	// Confirm the translated wire model as well as the caller's canonical ID.
	if req.Body == nil {
		return nil, unavailable
	}
	body, err := io.ReadAll(req.Body)
	req.Body.Close()
	if err != nil {
		return nil, unavailable
	}
	original := req
	if t.account.meter != nil {
		// Keep the service key off the request owned by the stock executor and
		// its usage instrumentation. Only the wire copy receives the header.
		req = original.Clone(original.Context())
		if !t.account.meter.Validate(req, t.credential.Access, t.model, body) || !paidDestination(req, t.model, t.credential.Access) {
			return nil, unavailable
		}
	} else {
		if req.Header.Get("Authorization") != "Bearer "+t.credential.Access || req.Header.Get("X-Api-Key") != "" {
			return nil, unavailable
		}
		if t.account.Provider == "codex" {
			if !exact(req, "POST", "chatgpt.com/backend-api/codex/responses") || req.Header.Get("ChatGPT-Account-ID") != t.credential.Subject {
				return nil, unavailable
			}
		} else if !exact(req, "POST", "api.anthropic.com/v1/messages") {
			return nil, unavailable
		}
		var translated struct {
			Model string `json:"model"`
		}
		if json.Unmarshal(body, &translated) != nil || translated.Model != t.model {
			return nil, unavailable
		}
	}
	req.Body = io.NopCloser(bytes.NewReader(body))
	req.Header.Del(fallbackHeader)
	if t.account.quota.evidence().maySpend() || t.account.quota.codex().maySpend() {
		// Said since this one was admitted. Nothing of it has left yet.
		t.unreached.Store(true)
		return nil, unavailable
	}
	t.sent = momentOf(time.Now()).run
	res, err := t.send(req)
	if res != nil {
		res.Request = original
		t.hear(res)
		t.hearCodex(res)
	}
	if err == nil && res.StatusCode == 429 {
		value := res.Header.Get("Retry-After")
		wait, e := strconv.ParseInt(value, 10, 32)
		if e != nil {
			wait = 60
			if date, e := http.ParseTime(value); e == nil {
				wait = int64(time.Until(date)/time.Second) + 1
			}
		}
		now := time.Now()
		if until, alone := t.account.quota.evidence().familyAlone(t.generation, t.model, res.Header, now); alone {
			t.family.Store(true)
			if until != 0 {
				// As the next one is told, who is refused by what is known here.
				wait = (until - now.UnixMilli() + 999) / 1000
			}
		}
		t.retry.Store(max(1, wait))
	}
	return res, err
}

// send is the one way out. Go's transport reports a finished connection before
// it writes a request's first byte, so a call that failed without that report
// sent nothing. Any other transport may not report, and then nobody knows.
func (t *attempt) send(req *http.Request) (*http.Response, error) {
	if req.Context().Err() != nil {
		t.unreached.Store(true)
		return nil, unavailable
	}
	if !t.fate.CompareAndSwap(fateHere, fateSent) {
		return nil, unavailable
	}
	req, connected := reporting(req)
	res, err := t.account.transport.RoundTrip(req)
	if _, reports := t.account.transport.(*http.Transport); reports && err != nil && !connected.Load() {
		t.unreached.Store(true)
		t.fate.Store(fateHere)
	}
	return res, err
}

// admitModel authorizes a request on the slot's current credential. With end, it
// also holds the request until release, so a swap of this sidecar or the
// watch can end it (watch.go); release reports whether that happened.
func (a *slot) admitModel(ctx context.Context, end context.CancelCauseFunc, model string) (credential, func() bool, error) {
	if !a.gate.enter(ctx, false) {
		return credential{}, nil, unavailable
	}
	defer a.gate.leave()
	version, c, err := a.current(ctx, false)
	if err != nil || version != a.reading.version {
		return credential{}, nil, unavailable
	}
	if err := a.checkQuota(model); err != nil {
		return credential{}, nil, err
	}
	if end == nil {
		return c, nil, nil
	}
	a.limitBackoff(c.Expires)
	return c, a.hold(version, end), nil
}

func (a *slot) dispatch(w http.ResponseWriter, r *http.Request, body []byte) {
	model := r.Header.Get("X-Pool-Model")
	var fields map[string]json.RawMessage
	var incoming string
	var stream bool
	if json.Unmarshal(body, &fields) != nil || json.Unmarshal(fields["model"], &incoming) != nil || incoming != model ||
		r.Header.Get("X-Pool-Provider") != a.Provider || !a.offers(model) ||
		fields["stream"] != nil && json.Unmarshal(fields["stream"], &stream) != nil {
		w.WriteHeader(400)
		return
	}
	for _, key := range []string{"previous_response_id", "conversation", "proxy_url", "proxy-url", "user", "metadata", "prompt_cache_key", "safety_identifier", "service_tier"} {
		if fields[key] != nil {
			w.WriteHeader(400)
			return
		}
	}
	// Marshal once to remove duplicate keys before passing data to other parsers.
	body, _ = json.Marshal(fields)
	ctx, cancel := context.WithCancelCause(r.Context())
	defer cancel(nil)
	generation, done, err := a.goAlone()
	var c credential
	var release func() bool
	if err == nil {
		defer done()
		c, release, err = a.admitRequest(ctx, cancel, model, r.Header.Values(fallbackHeader))
	}
	if err != nil {
		if refused, ok := errors.AsType[quotaRefusal](err); ok {
			w.Header().Set(refusalHeader, "quota")
			w.Header().Set("Retry-After", strconv.FormatInt(refused.wait, 10))
			w.WriteHeader(503)
			return
		}
		refuseUnsent(w)
		return
	}
	defer release()
	cfg := &config.Config{}
	cfg.DisableImageGeneration = config.DisableImageGenerationAll
	var provider auth.ProviderExecutor
	var selected *auth.Auth
	if a.meter != nil {
		provider, selected = a.meter.Executor(c.Access, a.Account)
		if provider == nil || selected == nil || selected.ID != a.Account || selected.ProxyURL != "" || selected.Attributes != nil || selected.Metadata != nil {
			refuseUnsent(w)
			return
		}
	} else {
		metadata := map[string]any{"access_token": c.Access, "type": a.Provider}
		if a.Provider == "codex" {
			metadata["account_id"] = c.Subject
			provider = executor.NewCodexExecutor(cfg)
		} else {
			metadata["account_uuid"] = c.Subject
			metadata["organization_uuid"] = c.Organization
			provider = executor.NewClaudeExecutor(cfg)
		}
		// Supply no refresh grant or configuration override to the executor.
		selected = &auth.Auth{ID: a.Account, Provider: a.Provider, Metadata: metadata, Status: auth.StatusActive}
	}
	turn := &attempt{account: a, credential: c, model: model, generation: generation}
	defer turn.over()
	fail := func(err error) { turn.failure(w, errors.Join(err, context.Cause(ctx))) }
	ctx = context.WithValue(ctx, "cliproxy.roundtripper", http.RoundTripper(turn))
	// A conversation hint or shared subscription is never a replay scope.
	nonce := make([]byte, 32)
	rand.Read(nonce)
	scope := hex.EncodeToString(nonce)
	ctx = cache.WithSignatureCacheScope(ctx, scope)
	req := ex.Request{Model: model, Payload: body, Metadata: map[string]any{ex.CallerScopeMetadataKey: scope}}
	opts := ex.Options{Stream: stream, Metadata: map[string]any{ex.CallerScopeMetadataKey: scope}, SourceFormat: formats[r.URL.Path], OriginalRequest: body}
	if !stream {
		res, e := provider.Execute(ctx, selected, req, opts)
		if e != nil || !turn.used.Load() {
			fail(e)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(res.Payload)
		return
	}
	result, e := provider.ExecuteStream(ctx, selected, req, opts)
	if e != nil || result == nil || !turn.used.Load() {
		fail(e)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	sent := false
	finished := false
	chat := r.URL.Path == "/v1/chat/completions"
	for chunk := range result.Chunks {
		if chunk.Err != nil {
			turn.learn(chunk.Err)
			if !sent {
				fail(chunk.Err)
				return
			}
			panic(http.ErrAbortHandler)
		}
		if len(chunk.Payload) == 0 {
			continue
		}
		// The pinned translators return JSON for Chat Completions, a single
		// data line for Codex Responses, and framed SSE for the other pairs.
		payload := chunk.Payload
		switch {
		case chat:
			var ok bool
			payload, ok = chatFrame(payload, &finished)
			if !ok {
				if !sent {
					fail(unavailable)
					return
				}
				panic(http.ErrAbortHandler)
			}
		case a.Provider == "codex" && r.URL.Path == "/v1/responses":
			line := bytes.TrimRight(payload, "\r\n")
			payload = append(bytes.Clone(line), '\n')
			if bytes.HasPrefix(line, []byte("data:")) {
				payload = append(payload, '\n')
			}
		}
		if _, err = w.Write(payload); err != nil {
			return
		}
		sent = true
		if http.NewResponseController(w).Flush() != nil {
			return
		}
	}
	// The provider request is over. A request cut before this point ends
	// as a broken stream, never as a clean one.
	cut := release()
	if !sent {
		fail(e)
	} else if cut {
		panic(http.ErrAbortHandler)
	} else if chat && finished {
		io.WriteString(w, "data: [DONE]\n\n")
	}
}

// Closing a truncated stream must not manufacture a successful terminal
// event. The last usage chunk may follow the choice with a finish reason.
func chatFrame(payload []byte, finished *bool) ([]byte, bool) {
	var chunk struct {
		Choices []struct {
			Finish string `json:"finish_reason"`
		}
	}
	var frame bytes.Buffer
	frame.WriteString("data: ")
	if json.Unmarshal(payload, &chunk) != nil || json.Compact(&frame, payload) != nil {
		return nil, false
	}
	for _, choice := range chunk.Choices {
		if choice.Finish != "" {
			*finished = true
		}
	}
	frame.WriteString("\n\n")
	return frame.Bytes(), true
}

// failure answers for a request that got no answer. One that was cut here, or
// found no connection, says so: another account may have it. One that the
// executor or a check above refused for what it asks is no better off there,
// and keeps the answer of any failure.
func (t *attempt) failure(w http.ResponseWriter, err error) {
	t.learn(err)
	here := t.fate.CompareAndSwap(fateHere, fateWithdrawn)
	if here && (t.unreached.Load() || errors.Is(err, context.Canceled) || errors.Is(err, ended)) {
		refuseUnsent(w)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	var status ex.StatusError
	if t.retry.Load() == 0 && errors.As(err, &status) && status.StatusCode() == 429 {
		var retry interface{ RetryAfter() *time.Duration }
		if errors.As(err, &retry) && retry.RetryAfter() != nil {
			t.retry.Store(max(1, int64(math.Ceil(retry.RetryAfter().Seconds()))))
		}
	}
	if wait := t.retry.Load(); wait > 0 {
		w.Header().Set("Retry-After", strconv.FormatInt(wait, 10))
		if t.family.Load() {
			w.Header().Set(restsHeader, "family")
		}
		w.WriteHeader(429)
		io.WriteString(w, `{"error":"rate_limited"}`)
		return
	}
	w.WriteHeader(502)
	io.WriteString(w, `{"error":"unavailable"}`)
}
