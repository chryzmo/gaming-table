package auth

import (
	"sync"
	"time"
)

// failureLimiter counts failures per key in fixed windows and blocks a key
// once it reaches max failures until its window ends. State is in memory and
// resets on restart, which is acceptable for brute-force throttling.
type failureLimiter struct {
	mu     sync.Mutex
	max    int
	window time.Duration
	now    func() time.Time
	keys   map[string]*failureWindow
}

type failureWindow struct {
	count int
	start time.Time
}

// maxTrackedKeys bounds memory; expired entries are swept beyond it.
const maxTrackedKeys = 10000

func newFailureLimiter(max int, window time.Duration, now func() time.Time) *failureLimiter {
	return &failureLimiter{max: max, window: window, now: now, keys: map[string]*failureWindow{}}
}

// blocked reports whether key is blocked and for how long.
func (l *failureLimiter) blocked(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	w, ok := l.keys[key]
	if !ok {
		return false, 0
	}
	elapsed := l.now().Sub(w.start)
	if elapsed >= l.window {
		delete(l.keys, key)
		return false, 0
	}
	if w.count >= l.max {
		return true, l.window - elapsed
	}
	return false, 0
}

func (l *failureLimiter) fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	w, ok := l.keys[key]
	if !ok || now.Sub(w.start) >= l.window {
		if len(l.keys) >= maxTrackedKeys {
			l.sweep(now)
		}
		l.keys[key] = &failureWindow{count: 1, start: now}
		return
	}
	w.count++
}

func (l *failureLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.keys, key)
}

func (l *failureLimiter) sweep(now time.Time) {
	for k, w := range l.keys {
		if now.Sub(w.start) >= l.window {
			delete(l.keys, k)
		}
	}
}
