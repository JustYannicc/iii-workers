package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A provider that counts what it reads of a request, behind the transport the
// proxy really builds. An answer never comes.
type byteCounter struct {
	socks     *socksListener
	transport http.RoundTripper
	read      atomic.Int64
	// Called for a connection before its handshake and after it. A false
	// answer closes it there.
	arrived, ready func() bool
	served         sync.WaitGroup
}

var wireIdentity = sync.OnceValues(func() (*tls.Config, *x509.CertPool) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		panic(err)
	}
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{"api.anthropic.com"}, NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, key.Public(), key)
	if err != nil {
		panic(err)
	}
	root, err := x509.ParseCertificate(der)
	if err != nil {
		panic(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(root)
	// It would speak HTTP/2, had the transport asked for it.
	return &tls.Config{NextProtos: []string{"h2", "http/1.1"}, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}}, roots
})

func newByteCounter(t *testing.T) *byteCounter {
	t.Helper()
	config, roots := wireIdentity()
	p := &byteCounter{socks: &socksListener{Listener: listener(t)}}
	transport, err := providerTransport(socket(p.socks.Addr().String()), roots)
	if err != nil {
		t.Fatal(err)
	}
	p.transport = transport
	serve := func(c net.Conn) {
		defer c.Close()
		if p.arrived != nil && !p.arrived() {
			return
		}
		secure := tls.Server(c, config)
		if secure.Handshake() != nil {
			return
		}
		if secure.ConnectionState().NegotiatedProtocol == "h2" {
			t.Error("the transport speaks HTTP/2: does it still report a connection before the first byte?")
		}
		if p.ready != nil && !p.ready() {
			return
		}
		n, _ := io.Copy(io.Discard, secure)
		p.read.Add(n)
	}
	p.served.Go(func() {
		for {
			c, err := p.socks.Accept()
			if err != nil {
				return
			}
			p.served.Go(func() { serve(c) })
		}
	})
	return p
}

// ask makes the one attempt and answers its failure. Every connection has
// ended when it returns, so what was read is final.
func (p *byteCounter) ask(t *testing.T, ctx context.Context) (claimed bool) {
	t.Helper()
	turn := &attempt{model: "m", credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: p.transport}}
	if res, err := turn.RoundTrip(wireRequest(t, ctx)); err == nil {
		res.Body.Close()
		t.Error("the provider never answers")
	}
	w := httptest.NewRecorder()
	turn.failure(w, unavailable)
	claimed = w.Header().Get(unsentHeader) == "1"
	if claimed != (w.Code == 503) || !claimed && w.Code != 502 {
		t.Errorf("got %d, %q", w.Code, w.Header())
	}
	p.socks.Close()
	p.served.Wait()
	return claimed
}

func TestClaimOnTheWire(t *testing.T) {
	refuse := func() bool { return false }
	for name, tc := range map[string]struct {
		prepare func(*byteCounter)
		claimed bool
	}{
		"SOCKS refuses":            {func(p *byteCounter) { p.socks.rejected.Store(true) }, true},
		"no handshake":             {func(p *byteCounter) { p.arrived = refuse }, true},
		"closed after a handshake": {func(p *byteCounter) { p.ready = refuse }, false},
	} {
		t.Run(name, func(t *testing.T) {
			p := newByteCounter(t)
			// The proof rests on Go's own transport.
			if _, ok := p.transport.(*http.Transport); !ok {
				t.Fatalf("the proxy sends through %T", p.transport)
			}
			tc.prepare(p)
			if claimed := p.ask(t, t.Context()); claimed != tc.claimed || p.read.Load() != 0 {
				t.Errorf("claimed %t after %d bytes", claimed, p.read.Load())
			}
		})
	}
}

// A cut can meet the connection at any moment. Whatever wins, the answer never
// claims a request of which the provider has read a byte.
func TestClaimAgainstACutWhileConnecting(t *testing.T) {
	var claims, silent, reads int
	for i := range 600 {
		p := newByteCounter(t)
		ctx, cancel := context.WithCancel(t.Context())
		cut := func() bool {
			for range i / 3 {
				runtime.Gosched()
			}
			cancel()
			return true
		}
		switch i % 3 {
		case 0:
			p.arrived = cut
		case 1:
			p.ready = cut
		case 2:
			// Beside the handshake instead of before or after it.
			p.arrived = func() bool { go cut(); return true }
		}
		claimed := p.ask(t, ctx)
		cancel()
		switch read := p.read.Load() > 0; {
		case claimed && read:
			t.Fatalf("round %d: claimed, but the provider read %d bytes", i, p.read.Load())
		case claimed:
			claims++
		case read:
			reads++
		default:
			silent++
		}
	}
	t.Logf("%d claimed, %d read by the provider, %d neither", claims, reads, silent)
}

// The provider has read one byte and the rest is still being written, so
// nothing later than the connection could tell that the request had left.
func TestNoClaimForAHalfWrittenRequest(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	here, there := net.Pipe()
	defer there.Close()
	transport := &http.Transport{DisableKeepAlives: true, DialTLSContext: func(context.Context, string, string) (net.Conn, error) { return here, nil }}
	turn := &attempt{model: "m", credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: transport}}
	request := wireRequest(t, ctx)
	// More than Go buffers, so the headers can't be done before they are read.
	request.Header.Set("X-Filler", strings.Repeat("x", 64<<10))
	read := make(chan int, 1)
	go func() {
		n, _ := there.Read(make([]byte, 1))
		cancel()
		read <- n
	}()
	if _, err := turn.RoundTrip(request); err == nil {
		t.Error("a cut request was answered")
	}
	w := httptest.NewRecorder()
	turn.failure(w, unavailable)
	if n := <-read; n != 1 || w.Code != 502 || w.Header().Get(unsentHeader) != "" {
		t.Errorf("got %d, %q after %d byte", w.Code, w.Header(), n)
	}
}

// A traced copy goes out. What comes back names the executor's own request.
func TestAnswerNamesTheExecutorsRequest(t *testing.T) {
	turn := &attempt{model: "m", credential: credential{Access: "test"}, account: &slot{account: account{Provider: "claude"}, transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Request: r, Body: http.NoBody}, nil
	})}}
	request := wireRequest(t, t.Context())
	res, err := turn.RoundTrip(request)
	if err != nil || res.Request != request {
		t.Fatal("the answer names another request", err)
	}
	res.Body.Close()
}
