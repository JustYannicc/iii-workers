package main

import (
	"encoding/json"
	"net/http"
	"time"
)

const snapshotLimit = 8 << 20

type timedCapability struct {
	capability
	ObservedAt int64 `json:"observedAt"`
}

type snapshot struct {
	Inventory    []route           `json:"inventory"`
	Capabilities []timedCapability `json:"capabilities"`
}

// Take one copy of each slot. Neither projection reads the live slot again
// except for its immutable configuration. Only static facts and metered
// ceilings can be evaluated anew without evidence from a probe.
func (p *pool) publishSnapshot() {
	observed := make(map[string]reading, len(p.slots))
	times := make(map[string]int64, len(p.slots))
	at := time.Now()
	for name, a := range p.slots {
		a.gate.mu.Lock()
		e := a.gate.observer.latest
		a.gate.mu.Unlock()
		e = a.captured(e, at)
		observed[name], times[name] = e.reading, e.at
	}
	rows := p.routes(observed, at)
	reply := snapshot{Inventory: rows}
	// Report the status at observation. The consumer checks age at capture.
	for _, c := range p.describe(rows, 0) {
		when := times[c.Account]
		if c.Status == "inactive" || c.Status == "unsupported" {
			when = at.UnixMilli()
		}
		reply.Capabilities = append(reply.Capabilities, timedCapability{c, when})
	}
	data, err := json.Marshal(reply)
	if err != nil || len(data) > snapshotLimit {
		p.snapshot.Store(nil)
		return
	}
	p.snapshot.Store(&data)
}

func (p *pool) sendSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength != 0 || len(r.TransferEncoding) != 0 {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	data := p.snapshot.Load()
	if data == nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	if r.Context().Err() != nil {
		return
	}
	controller := http.NewResponseController(w)
	controller.SetWriteDeadline(time.Now().Add(time.Second))
	w.Header().Set("Content-Type", "application/json")
	w.Write(*data)
}
