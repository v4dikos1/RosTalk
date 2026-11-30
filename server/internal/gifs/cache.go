package gifs

import (
	"context"
	"sync"
	"time"
)

type pageEntry struct {
	page     providerPage
	inserted time.Time
	sequence uint64
}

// pageCache keeps parsed pages, never raw provider bodies. A zero TTL
// disables the layer.
type pageCache struct {
	mu       sync.Mutex
	entries  map[string]pageEntry
	capacity int
	ttl      time.Duration
	now      func() time.Time
	sequence uint64
}

func newPageCache(capacity int, ttl time.Duration, now func() time.Time) *pageCache {
	if capacity <= 0 {
		capacity = DefaultPageCacheEntries
	}
	if now == nil {
		now = time.Now
	}
	return &pageCache{
		entries:  make(map[string]pageEntry, capacity),
		capacity: capacity,
		ttl:      ttl,
		now:      now,
	}
}

func (c *pageCache) get(key string) (providerPage, bool) {
	if c.ttl <= 0 {
		return providerPage{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		return providerPage{}, false
	}
	if c.now().Sub(entry.inserted) > c.ttl {
		delete(c.entries, key)
		return providerPage{}, false
	}
	return entry.page, true
}

func (c *pageCache) put(key string, page providerPage) {
	if c.ttl <= 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.entries[key]; !exists && len(c.entries) >= c.capacity {
		var oldestKey string
		var oldest uint64
		for existing, entry := range c.entries {
			if oldestKey == "" || entry.sequence < oldest {
				oldestKey, oldest = existing, entry.sequence
			}
		}
		delete(c.entries, oldestKey)
	}
	c.sequence++
	c.entries[key] = pageEntry{page: page, inserted: c.now(), sequence: c.sequence}
}

func (c *pageCache) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = make(map[string]pageEntry, c.capacity)
}

type mediaEntryCache struct {
	media    Media
	inserted time.Time
	sequence uint64
}

// mediaCache is a byte-bounded, in-memory cache. Nothing is written to disk
// and a zero TTL disables the layer.
type mediaCache struct {
	mu       sync.Mutex
	entries  map[string]mediaEntryCache
	bytes    int64
	capacity int64
	maxEntry int64
	ttl      time.Duration
	now      func() time.Time
	sequence uint64
}

func newMediaCache(capacity, maxEntry int64, ttl time.Duration, now func() time.Time) *mediaCache {
	if now == nil {
		now = time.Now
	}
	return &mediaCache{
		entries:  make(map[string]mediaEntryCache),
		capacity: capacity,
		maxEntry: maxEntry,
		ttl:      ttl,
		now:      now,
	}
}

func (c *mediaCache) get(key string) (Media, bool) {
	if c.ttl <= 0 {
		return Media{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		return Media{}, false
	}
	if c.now().Sub(entry.inserted) > c.ttl {
		c.removeLocked(key)
		return Media{}, false
	}
	return entry.media, true
}

func (c *mediaCache) put(key string, media Media) {
	if c.ttl <= 0 || c.capacity <= 0 {
		return
	}
	size := int64(len(media.Bytes))
	if size == 0 || (c.maxEntry > 0 && size > c.maxEntry) {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if previous, ok := c.entries[key]; ok {
		c.bytes -= int64(len(previous.media.Bytes))
		delete(c.entries, key)
	}
	c.sequence++
	c.entries[key] = mediaEntryCache{media: media, inserted: c.now(), sequence: c.sequence}
	c.bytes += size
	for c.bytes > c.capacity && len(c.entries) > 0 {
		var oldestKey string
		var oldest uint64
		for existing, entry := range c.entries {
			if oldestKey == "" || entry.sequence < oldest {
				oldestKey, oldest = existing, entry.sequence
			}
		}
		c.removeLocked(oldestKey)
	}
}

func (c *mediaCache) removeLocked(key string) {
	entry, ok := c.entries[key]
	if !ok {
		return
	}
	c.bytes -= int64(len(entry.media.Bytes))
	delete(c.entries, key)
}

func (c *mediaCache) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = make(map[string]mediaEntryCache)
	c.bytes = 0
}

type flightCall struct {
	done chan struct{}
	val  any
	err  error
}

// flightGroup collapses concurrent misses for the same key into one provider
// request. It is a small local stand-in for singleflight so the package keeps
// its standard-library-only dependency set.
type flightGroup struct {
	mu    sync.Mutex
	calls map[string]*flightCall
}

func newFlightGroup() *flightGroup {
	return &flightGroup{calls: make(map[string]*flightCall)}
}

func (g *flightGroup) do(ctx context.Context, key string, fn func(context.Context) (any, error)) (any, error) {
	g.mu.Lock()
	if call, ok := g.calls[key]; ok {
		g.mu.Unlock()
		select {
		case <-call.done:
			return call.val, call.err
		case <-ctx.Done():
			return nil, Timeout
		}
	}
	call := &flightCall{done: make(chan struct{})}
	g.calls[key] = call
	g.mu.Unlock()

	value, err := fn(ctx)

	g.mu.Lock()
	call.val = value
	call.err = err
	delete(g.calls, key)
	close(call.done)
	g.mu.Unlock()
	return value, err
}
