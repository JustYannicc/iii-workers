package main

import (
	"context"
	"sync"
	"testing"
)

func TestConcurrentInventory(t *testing.T) {
	f := setup(t)
	ctx := t.Context()
	for _, id := range []string{"one", "two"} {
		loginSlot(t, f.slots[id])
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			rows := f.inventory(ctx)
			if !rows[0].Healthy || !rows[2].Healthy {
				t.Error("ordinary reader displaced an eligible account")
			}
		})
	}
	wg.Wait()
	a := f.slots["one"]
	if !a.gate.enter(ctx, false) {
		t.Fatal("slot busy")
	}
	defer a.gate.leave()
	a.gate.rotating()
	rows := f.inventory(ctx)
	if rows[0].Healthy || rows[0].Connected || !rows[2].Healthy {
		t.Fatal("rotating slot or neighbor misclassified")
	}
	caps := f.capabilities(ctx)
	if caps[0].Method != "unavailable" || caps[0].Status != "unavailable" || caps[2].Status != "connected" || caps[1].Status != "disconnected" {
		t.Fatal("credential action offered for busy slot")
	}
	if _, err := a.start(ctx, session); err == nil || a.complete(ctx, session, "") == nil {
		t.Fatal("login during refresh")
	}
	if _, _, err := a.admit(ctx, nil); err == nil || f.hits.Load() != 0 || f.grants.Load() != 2 {
		t.Fatal("provider work during rotation")
	}
}

func TestUnreadableNotEmpty(t *testing.T) {
	f := setup(t)
	f.store.mu.Lock()
	f.store.denied = true
	f.store.mu.Unlock()
	for _, c := range f.capabilities(t.Context()) {
		if c.Status != "unavailable" || c.Method != "unavailable" {
			t.Fatal("unreadable slot offered as empty")
		}
	}
}

// Observing Done proves the caller has obtained the existing owner's
// wait channel. No sleeps or scheduler assumptions in these transitions.
type waitingReader struct {
	context.Context
	once    sync.Once
	waiting chan struct{}
}

func (r *waitingReader) Done() <-chan struct{} {
	r.once.Do(func() { close(r.waiting) })
	return r.Context.Done()
}

func TestQueuedReader(t *testing.T) {
	for _, action := range []string{"cancel", "rotate", "release"} {
		t.Run(action, func(t *testing.T) {
			var gate activity
			if !gate.enter(t.Context(), false) {
				t.Fatal("first reader denied")
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			reader := &waitingReader{Context: ctx, waiting: make(chan struct{})}
			result := make(chan bool, 1)
			go func() { result <- gate.enter(reader, false) }()
			<-reader.waiting
			switch action {
			case "cancel":
				cancel()
			case "rotate":
				gate.rotating()
			case "release":
				gate.leave()
			}
			if allowed := <-result; allowed != (action == "release") {
				t.Fatal("wrong disposition")
			}
			gate.leave()
			if !gate.enter(t.Context(), true) {
				t.Fatal("subsequent change denied")
			}
			gate.leave()
		})
	}
}
