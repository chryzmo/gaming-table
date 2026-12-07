// Package ratelimit provides small in-memory counters for throttling abuse
// (sign-in failures, invitation guessing, guest creation). State resets on
// restart, which is acceptable for throttling.
package ratelimit

import (
	"sync"
	"time"
)

// maxTrackedKeys bounds memory; expired entries are swept beyond it.
const maxTrackedKeys = 10000

// Counter counts events per key in fixed windows. A key is blocked once it
// has recorded Max events in its current window, until the window ends.
type Counter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	now    func() time.Time
	keys   map[string]*window
}

type window struct {
	count int
	start time.Time
}

// New returns a Counter allowing max events per key per window. now may be
// nil to use time.Now.
func New(max int, period time.Duration, now func() time.Time) *Counter {
	if now == nil {
		now = time.Now
	}
	return &Counter{max: max, window: period, now: now, keys: map[string]*window{}}
}

// Blocked reports whether key has reached the limit, and for how long it
// stays blocked.
func (c *Counter) Blocked(key string) (bool, time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	w, ok := c.keys[key]
	if !ok {
		return false, 0
	}
	elapsed := c.now().Sub(w.start)
	if elapsed >= c.window {
		delete(c.keys, key)
		return false, 0
	}
	if w.count >= c.max {
		return true, c.window - elapsed
	}
	return false, 0
}

// Add records one event for key.
func (c *Counter) Add(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	w, ok := c.keys[key]
	if !ok || now.Sub(w.start) >= c.window {
		if len(c.keys) >= maxTrackedKeys {
			for k, old := range c.keys {
				if now.Sub(old.start) >= c.window {
					delete(c.keys, k)
				}
			}
		}
		c.keys[key] = &window{count: 1, start: now}
		return
	}
	w.count++
}

// Reset forgets key.
func (c *Counter) Reset(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.keys, key)
}

// Len returns the number of tracked keys (for tests and diagnostics).
func (c *Counter) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.keys)
}
