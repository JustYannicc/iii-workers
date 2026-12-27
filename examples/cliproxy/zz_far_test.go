package main

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"testing"
	"time"
)

// Only for this run: answers as /inventory does, for the writer's real client.
// First with every account out, then with every renewal late as well.
func TestServeTheLongestLists(t *testing.T) {
	socket := os.Getenv("PROOF_SOCKET")
	if socket == "" {
		t.Skip("no socket")
	}
	var rows []route
	renewals := "v1"
	for i := range 100 {
		name := fmt.Sprintf("a%047d", i)
		blocked := usageBlocks{held: []heldLimit{{scope: "claude-fable", until: 1790000000000, estimated: true}}}
		for _, id := range []string{fableModel, opusModel} {
			rows = append(rows, route{model: model{Model: id}, Account: name, Provider: "claude", Billing: "quota", reading: reading{Connected: true, blocked: blocked}})
		}
		renewals += ";" + name + "=waits_for_others,1790000000000"
	}
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	asked := 0
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked++
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Pool-Usage-Shape", usageHeader(rows))
		w.Header().Set(renewalsHeader, "v1")
		if asked == 2 {
			w.Header().Set(renewalsHeader, renewals)
		}
		w.Header().Set(leftOutName, leftOutHeader(rows))
		nameAccountsOut(w.Header(), rows)
		fmt.Fprint(w, "[]")
	})}
	time.AfterFunc(2*time.Minute, func() { server.Close() })
	server.Serve(listener)
	if asked < 2 {
		t.Fatalf("asked %d times", asked)
	}
}
