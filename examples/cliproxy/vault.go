package main

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"time"
)

// The gateway knows only encrypted envelopes and a fixed list of slots.
// A claim replaces the old refresh grant BEFORE any provider request. Losing
// the answer or restarting with a claim in the vault requires a new sign-in.
type vault struct {
	client *http.Client
	key    string
	cipher cipher.AEAD
}

func newVault(s socket, key string, master []byte) (*vault, error) {
	block, err := aes.NewCipher(master)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	return &vault{s.client(), key, aead}, nil
}

type credential struct {
	Access, Refresh, Subject, Organization string
	Expires                                time.Time
}

func (v *vault) request(ctx context.Context, account, expected, value string) (string, error) {
	body, _ := json.Marshal(map[string]string{"account": account, "expected": expected, "value": value})
	req, err := http.NewRequestWithContext(ctx, "POST", "http://localhost/vault", bytes.NewReader(body))
	if err != nil {
		return "", unavailable
	}
	req.Header.Set("Authorization", "Bearer "+v.key)
	req.Header.Set("Content-Type", "application/json")
	res, err := v.client.Do(req)
	if err != nil {
		return "", unavailable
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return "", unavailable
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, 65537))
	if err != nil || len(data) == 0 || len(data) > 65536 {
		return "", unavailable
	}
	return string(data), nil
}

func (a *slot) read(ctx context.Context) (string, credential, error) {
	var c credential
	raw, err := a.vault.request(ctx, a.Account, "", "")
	if err != nil {
		return "", c, err
	}
	if raw == "empty" {
		return raw, c, nil
	}
	blob, err := base64.RawURLEncoding.DecodeString(raw)
	n := a.vault.cipher.NonceSize()
	if err != nil || len(blob) <= n {
		return "", c, unavailable
	}
	plain, err := a.vault.cipher.Open(nil, blob[:n], blob[n:], a.binding())
	if err != nil || json.Unmarshal(plain, &c) != nil {
		return "", credential{}, unavailable
	}
	return raw, c, nil
}

func (a *slot) binding() []byte { return []byte("v1:" + a.Provider + ":" + a.Account) }

func (a *slot) swap(ctx context.Context, expected string, c credential) (string, error) {
	plain, err := json.Marshal(c)
	if err != nil {
		return "", unavailable
	}
	nonce := make([]byte, a.vault.cipher.NonceSize())
	rand.Read(nonce)
	value := base64.RawURLEncoding.EncodeToString(a.vault.cipher.Seal(nonce, nonce, plain, a.binding()))
	result, err := a.vault.request(ctx, a.Account, expected, value)
	if err != nil || result != "swapped" {
		return "", unavailable
	}
	a.reading = reading{}
	return value, nil
}

func (a *slot) current(ctx context.Context) (string, credential, error) {
	if a.meter != nil {
		return a.serviceKey(ctx)
	}
	raw, c, err := a.read(ctx)
	if err != nil || c.Access == "" || c.Refresh == "" {
		return "", credential{}, unavailable
	}
	if time.Until(c.Expires) > time.Minute {
		return raw, c, nil
	}
	claim, err := a.swap(ctx, raw, credential{Subject: c.Subject, Organization: c.Organization})
	if err != nil {
		return "", credential{}, unavailable
	}
	fresh, err := a.refresh(ctx, c)
	if err != nil {
		return "", credential{}, unavailable
	}
	version, err := a.commit(ctx, claim, c, fresh)
	return version, fresh, err
}

func (a *slot) commit(ctx context.Context, raw string, old, c credential) (string, error) {
	if c.Access == "" || c.Refresh == "" || time.Until(c.Expires) <= time.Minute || c.Subject == "" ||
		(old.Subject != "" && c.Subject != old.Subject) || (old.Organization != "" && c.Organization != old.Organization) {
		return "", unavailable
	}
	return a.swap(ctx, raw, c)
}

// The vault CAS in current owns the durable claim and commit. Scope the SDK's
// receipt to this one acquisition instead of keeping all grants in its global
// in-memory journal. Never release a failed claim for an automatic retry.
type acquisition struct{ claimed bool }

func (j *acquisition) RefreshClaim(context.Context, string) (bool, error) {
	if j.claimed {
		return false, unavailable
	}
	j.claimed = true
	return true, nil
}
func (*acquisition) RefreshRead(context.Context, string) ([]byte, error)   { return nil, unavailable }
func (*acquisition) RefreshComplete(context.Context, string, []byte) error { return nil }
func (*acquisition) RefreshRelease(context.Context, string) error          { return unavailable }
