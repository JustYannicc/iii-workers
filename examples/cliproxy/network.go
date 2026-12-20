package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"time"

	"golang.org/x/net/proxy"
)

var unavailable = errors.New("unavailable")

// Only this dialer opens sockets. SOCKS gets the hostname before any DNS lookup.
type socket string

func (s socket) Dial(network, address string) (net.Conn, error) {
	return s.DialContext(context.Background(), network, address)
}
func (s socket) DialContext(ctx context.Context, _, _ string) (net.Conn, error) {
	return (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "unix", string(s))
}
func (s socket) client() *http.Client {
	return &http.Client{Transport: &http.Transport{DialContext: s.DialContext, DisableKeepAlives: true}, Timeout: 15 * time.Second, CheckRedirect: noRedirect}
}

// Vault writes that may wait for the gateway to drain an account are bounded by
// their context instead of the ordinary fifteen seconds.
func (s socket) patientClient() *http.Client {
	return &http.Client{Transport: &http.Transport{DialContext: s.DialContext, DisableKeepAlives: true}, CheckRedirect: noRedirect}
}
func noRedirect(*http.Request, []*http.Request) error { return unavailable }

func providerTransport(s socket, roots *x509.CertPool) (http.RoundTripper, error) {
	d, err := proxy.SOCKS5("tcp", "localhost:0", nil, s)
	if err != nil {
		return nil, err
	}
	dialer, ok := d.(proxy.ContextDialer)
	if !ok {
		return nil, unavailable
	}
	return &http.Transport{
		DialContext: func(ctx context.Context, n, addr string) (net.Conn, error) {
			ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
			defer cancel()
			return dialer.DialContext(ctx, n, addr)
		},
		TLSClientConfig:   &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots},
		DisableKeepAlives: true, TLSHandshakeTimeout: 10 * time.Second, ResponseHeaderTimeout: 2 * time.Minute,
	}, nil
}

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func exact(r *http.Request, method, target string) bool {
	return r.Method == method && r.URL.User == nil && r.URL.Scheme == "https" && r.URL.Host+r.URL.EscapedPath() == target && (r.Host == "" || r.Host == r.URL.Host)
}
