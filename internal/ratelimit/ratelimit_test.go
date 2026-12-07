package ratelimit

import (
	"strconv"
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func TestCounterBlocksAndRecovers(t *testing.T) {
	c := &clock{t: time.Unix(0, 0)}
	r := New(3, time.Minute, c.now)
	for range 3 {
		if blocked, _ := r.Blocked("k"); blocked {
			t.Fatal("blocked too early")
		}
		r.Add("k")
	}
	blocked, wait := r.Blocked("k")
	if !blocked || wait != time.Minute {
		t.Fatalf("blocked=%v wait=%v", blocked, wait)
	}
	if blocked, _ := r.Blocked("other"); blocked {
		t.Fatal("keys are independent")
	}
	c.t = c.t.Add(time.Minute)
	if blocked, _ := r.Blocked("k"); blocked {
		t.Fatal("still blocked after window")
	}
	r.Add("k")
	r.Reset("k")
	if r.Len() != 0 {
		t.Fatal("reset did not forget the key")
	}
}

func TestCounterBoundsMemory(t *testing.T) {
	c := &clock{t: time.Unix(0, 0)}
	r := New(3, time.Minute, c.now)
	for i := range maxTrackedKeys {
		r.Add(strconv.Itoa(i))
	}
	c.t = c.t.Add(time.Minute)
	r.Add("new")
	if r.Len() != 1 {
		t.Fatalf("expired keys not swept: %d", r.Len())
	}
}
