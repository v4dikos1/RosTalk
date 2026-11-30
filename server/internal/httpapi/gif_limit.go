package httpapi

import (
	"sync"
	"time"
)

// The GIF catalogue is rate limited in four places (stage P37): per user for
// pages and media, per administrator for the key and the switch, and once for
// the whole server before it talks to KLIPY. The buckets follow newYearAllow:
// a fractional token count and a lazy refill, so an idle server holds no
// timers.
const (
	gifPageBurst    = 10
	gifPageInterval = 2 * time.Second

	gifMediaBurst    = 120
	gifMediaInterval = 50 * time.Millisecond

	gifActorBurst    = 5
	gifActorInterval = 10 * time.Second

	gifProviderBurst    = 30
	gifProviderInterval = time.Second

	// gifBucketLimit bounds the maps; a full bucket is deleted beyond it.
	gifBucketLimit = 1024
)

type gifBucket struct {
	tokens float64
	last   time.Time
}

// gifLimiter is one token bucket per key. It is safe for concurrent use.
type gifLimiter struct {
	mu       sync.Mutex
	buckets  map[string]*gifBucket
	burst    float64
	interval time.Duration
	now      func() time.Time
}

func newGifLimiter(burst int, interval time.Duration, now func() time.Time) *gifLimiter {
	if now == nil {
		now = time.Now
	}
	return &gifLimiter{
		buckets:  make(map[string]*gifBucket),
		burst:    float64(burst),
		interval: interval,
		now:      now,
	}
}

// allow spends one token for key. When the bucket is empty it reports the
// wait until the next token, so the handler can set Retry-After.
func (l *gifLimiter) allow(key string) (bool, time.Duration) {
	now := l.now()
	l.mu.Lock()
	defer l.mu.Unlock()
	bucket, ok := l.buckets[key]
	if !ok {
		bucket = &gifBucket{tokens: l.burst, last: now}
		l.buckets[key] = bucket
	}
	if elapsed := now.Sub(bucket.last); elapsed > 0 {
		bucket.tokens = min(l.burst, bucket.tokens+elapsed.Seconds()/l.interval.Seconds())
	}
	bucket.last = now
	if len(l.buckets) > gifBucketLimit {
		full := time.Duration(l.burst) * l.interval
		for id, entry := range l.buckets {
			// Past the refill time an entry equals a fresh one.
			if id != key && now.Sub(entry.last) > full {
				delete(l.buckets, id)
			}
		}
	}
	if bucket.tokens < 1 {
		wait := time.Duration((1 - bucket.tokens) * float64(l.interval))
		if wait <= 0 {
			wait = l.interval
		}
		return false, wait
	}
	bucket.tokens--
	return true, 0
}

// retryAfterSeconds turns a refill wait into the integer header value. It is
// never below one second, so a client does not retry in a tight loop.
func retryAfterSeconds(wait time.Duration) int {
	seconds := int((wait + time.Second - 1) / time.Second)
	if seconds < 1 {
		return 1
	}
	return seconds
}
