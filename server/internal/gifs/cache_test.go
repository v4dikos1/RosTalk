package gifs

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestPageCacheHitAndMiss(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cache := newPageCache(2, time.Minute, func() time.Time { return now })
	page := providerPage{items: []providerItem{{title: "one"}}, next: "next"}
	if _, ok := cache.get("missing"); ok {
		t.Fatal("empty cache returned a page")
	}
	cache.put("key", page)
	if found, ok := cache.get("key"); !ok || len(found.items) != 1 || found.next != "next" {
		t.Fatalf("get = (%+v, %v)", found, ok)
	}
	now = now.Add(61 * time.Second)
	if _, ok := cache.get("key"); ok {
		t.Fatal("expired page was returned")
	}
}

func TestPageCacheEvictsOldest(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cache := newPageCache(2, time.Hour, func() time.Time { return now })
	cache.put("one", providerPage{})
	now = now.Add(time.Second)
	cache.put("two", providerPage{})
	now = now.Add(time.Second)
	cache.put("three", providerPage{})
	if _, ok := cache.get("one"); ok {
		t.Fatal("oldest page survived")
	}
	if _, ok := cache.get("two"); !ok {
		t.Fatal("second page was evicted")
	}
	if _, ok := cache.get("three"); !ok {
		t.Fatal("newest page is missing")
	}
}

func TestPageCacheZeroTTLDisables(t *testing.T) {
	cache := newPageCache(2, 0, time.Now)
	cache.put("key", providerPage{})
	if _, ok := cache.get("key"); ok {
		t.Fatal("zero TTL did not disable the page cache")
	}
}

func TestMediaCacheHitAndTTL(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	cache := newMediaCache(1024, 512, time.Minute, func() time.Time { return now })
	media := Media{Bytes: gifBytes, ContentType: "image/gif"}
	cache.put("key", media)
	found, ok := cache.get("key")
	if !ok || found.ContentType != "image/gif" {
		t.Fatalf("get = (%+v, %v)", found, ok)
	}
	now = now.Add(61 * time.Second)
	if _, ok := cache.get("key"); ok {
		t.Fatal("expired media was returned")
	}
}

func TestMediaCacheZeroTTLDisables(t *testing.T) {
	cache := newMediaCache(1024, 512, 0, time.Now)
	cache.put("key", Media{Bytes: gifBytes})
	if _, ok := cache.get("key"); ok {
		t.Fatal("zero TTL did not disable the media cache")
	}
}

func TestMediaCacheByteLimit(t *testing.T) {
	cache := newMediaCache(10, 10, time.Hour, time.Now)
	cache.put("one", Media{Bytes: []byte("123456")})
	cache.put("two", Media{Bytes: []byte("123456")})
	if _, ok := cache.get("one"); ok {
		t.Fatal("byte limit did not evict the oldest entry")
	}
	if _, ok := cache.get("two"); !ok {
		t.Fatal("newest entry is missing")
	}
	cache.put("too-large", Media{Bytes: []byte("12345678901")})
	if _, ok := cache.get("too-large"); ok {
		t.Fatal("entry above the per-entry limit was cached")
	}
}

func TestFlightGroupCollapsesConcurrentCalls(t *testing.T) {
	group := newFlightGroup()
	var calls atomic.Int32
	const callers = 10
	var wait sync.WaitGroup
	wait.Add(callers)
	results := make([]any, callers)
	errs := make([]error, callers)
	for index := 0; index < callers; index++ {
		go func(index int) {
			defer wait.Done()
			value, err := group.do(context.Background(), "same", func(context.Context) (any, error) {
				calls.Add(1)
				time.Sleep(20 * time.Millisecond)
				return "value", nil
			})
			results[index], errs[index] = value, err
		}(index)
	}
	wait.Wait()
	if got := calls.Load(); got != 1 {
		t.Fatalf("provider calls = %d, want 1", got)
	}
	for index := 0; index < callers; index++ {
		if errs[index] != nil {
			t.Fatalf("caller %d: %v", index, errs[index])
		}
		if results[index] != "value" {
			t.Fatalf("caller %d result = %v", index, results[index])
		}
	}
}

func TestFlightGroupKeepsErrors(t *testing.T) {
	group := newFlightGroup()
	_, err := group.do(context.Background(), "key", func(context.Context) (any, error) {
		return nil, KeyRejected
	})
	if !errors.Is(err, KeyRejected) {
		t.Fatalf("err = %v, want KeyRejected", err)
	}
}
