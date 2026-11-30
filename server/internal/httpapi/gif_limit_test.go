package httpapi

import (
	"fmt"
	"testing"
	"time"
)

// TestGifLimiterDefaults pins the four production buckets and their refill.
// The HTTP tests freeze the refill so their bursts are deterministic; this test
// is the one that checks the intervals.
func TestGifLimiterDefaults(t *testing.T) {
	cases := []struct {
		name     string
		burst    int
		interval time.Duration
	}{
		{"page", gifPageBurst, gifPageInterval},
		{"media", gifMediaBurst, gifMediaInterval},
		{"actor", gifActorBurst, gifActorInterval},
		{"provider", gifProviderBurst, gifProviderInterval},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			now := time.Unix(1_700_000_000, 0)
			limiter := newGifLimiter(testCase.burst, testCase.interval, func() time.Time { return now })
			for index := range testCase.burst {
				if ok, _ := limiter.allow("actor"); !ok {
					t.Fatalf("request %d of the burst was denied", index)
				}
			}
			ok, wait := limiter.allow("actor")
			if ok {
				t.Fatal("the burst limit did not stop the next request")
			}
			if wait <= 0 || wait > testCase.interval {
				t.Fatalf("wait = %v, want up to %v", wait, testCase.interval)
			}
			// Another actor has its own bucket.
			if ok, _ := limiter.allow("other"); !ok {
				t.Fatal("another actor was limited by the first bucket")
			}
			// One interval later exactly one token is back.
			now = now.Add(testCase.interval)
			if ok, _ := limiter.allow("actor"); !ok {
				t.Fatal("the bucket did not refill after one interval")
			}
			if ok, _ := limiter.allow("actor"); ok {
				t.Fatal("the refilled bucket handed out two tokens")
			}
		})
	}
}

func TestGifLimiterDropsFullBuckets(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	limiter := newGifLimiter(1, time.Second, func() time.Time { return now })
	for index := 0; index < gifBucketLimit+10; index++ {
		limiter.allow(fmt.Sprintf("actor-%d", index))
	}
	// A full bucket is older than burst*interval, so the next call drops the
	// idle entries instead of growing the map without bound.
	now = now.Add(2 * time.Second)
	limiter.allow("fresh")
	limiter.mu.Lock()
	size := len(limiter.buckets)
	_, fresh := limiter.buckets["fresh"]
	limiter.mu.Unlock()
	if size > 2 {
		t.Fatalf("the bucket map kept %d entries after the cleanup", size)
	}
	if !fresh {
		t.Fatal("the cleanup dropped the active bucket")
	}
}
