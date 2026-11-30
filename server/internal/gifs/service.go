package gifs

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Error is the closed set of provider outcomes the package exposes. It never
// carries a URL, a query, a provider body or any part of the key.
type Error int

const (
	// NotConfigured means no key is stored, so no request was made.
	NotConfigured Error = iota + 1
	// KeyRejected means the provider answered 401 or 403.
	KeyRejected
	// RateLimited means the provider answered 429, or its cooldown is active.
	RateLimited
	// Network means the connection failed.
	Network
	// Timeout means a phase exceeded its budget.
	Timeout
	// Unavailable is any other provider failure, including a malformed or
	// oversized body.
	Unavailable
	// BadMedia means the bytes did not match their declared signature.
	BadMedia
)

// Error implements the error interface.
func (e Error) Error() string {
	return e.Code()
}

// Code is the stable snake_case name used by the HTTP layer.
func (e Error) Code() string {
	switch e {
	case NotConfigured:
		return "not_configured"
	case KeyRejected:
		return "key_rejected"
	case RateLimited:
		return "rate_limited"
	case Network:
		return "network"
	case Timeout:
		return "timeout"
	case Unavailable:
		return "unavailable"
	case BadMedia:
		return "bad_media"
	default:
		return "unavailable"
	}
}

var (
	// ErrInvalidRequest means a query or cursor fails the documented bounds.
	ErrInvalidRequest = errors.New("gifs: invalid request")
	// ErrUnknownMedia means the id was never minted, expired, or was evicted.
	ErrUnknownMedia = errors.New("gifs: unknown media id")
)

// Health is the last observed state of the configured key.
type Health string

const (
	HealthUnknown     Health = "unknown"
	HealthOK          Health = "ok"
	HealthKeyRejected Health = "key_rejected"
	HealthUnavailable Health = "unavailable"
)

// Locale is the catalogue language. Only the two interface languages exist.
type Locale string

const (
	LocaleRu Locale = "ru"
	LocaleEn Locale = "en"
)

// ParseLocale maps a request value to a supported locale; unknown values fall
// back to English.
func ParseLocale(raw string) Locale {
	if strings.EqualFold(strings.TrimSpace(raw), string(LocaleRu)) {
		return LocaleRu
	}
	return LocaleEn
}

// Tag is the provider's language tag.
func (l Locale) Tag() string {
	if l == LocaleRu {
		return "ru_RU"
	}
	return "en_US"
}

// Item is one catalogue result. The client only sees opaque media ids.
type Item struct {
	ID        string `json:"id"`
	PreviewID string `json:"previewId"`
	Width     int    `json:"width"`
	Height    int    `json:"height"`
	Title     string `json:"title"`
}

// Page is one page of results and the opaque next cursor.
type Page struct {
	Items []Item  `json:"items"`
	Next  *string `json:"next"`
}

// Media is provider bytes with the type derived from their signature.
type Media struct {
	Bytes       []byte
	ContentType string
}

// Config controls the service. PageTTL and MediaTTL of zero disable the
// corresponding cache layer; the release wiring sets both to DefaultPageTTL
// and DefaultMediaTTL.
type Config struct {
	// DataDir holds the key file. EnvKey is the value of
	// ROSTALK_GIF_API_KEY read once at startup; it wins over the file.
	DataDir string
	EnvKey  string

	// Version is the server version used in the User-Agent.
	Version string

	// CustomerSecret keys the per-user pseudo-anonymous provider id.
	CustomerSecret []byte

	// BaseURL, AllowedHosts and RootCAs exist for tests. Empty values use the
	// release provider and the system trust store.
	BaseURL      string
	AllowedHosts []string
	RootCAs      *x509.CertPool

	// Logger receives warnings and provider failures. It must never be given
	// the key.
	Logger *slog.Logger

	PageTTL           time.Duration
	MediaTTL          time.Duration
	PageCacheEntries  int
	MediaCacheBytes   int64
	MediaTableEntries int
	MediaTableTTL     time.Duration
	RetryAfterDefault time.Duration
	RetryAfterMax     time.Duration

	// Timeouts shorten the request budgets in tests.
	Timeouts Timeouts

	// AllowPrivate and AllowNonStandardPort are test-only switches: the mock
	// provider listens on loopback and a random port. Never set them in
	// production wiring.
	AllowPrivate         bool
	AllowNonStandardPort bool

	// Now is the clock seam for tests.
	Now func() time.Time
}

// Service is the catalogue runtime shared by the HTTP handlers.
type Service struct {
	cfg            Config
	logger         *slog.Logger
	client         *client
	store          *KeyStore
	customerSecret []byte

	mu     sync.RWMutex
	key    Key
	source Source
	health Health
	// providerGate, when set, is consulted before every cache-missing provider
	// request. It lets the HTTP layer charge its server-wide budget only for
	// requests that actually go upstream.
	providerGate func() bool
	// keyMu serialises rotations and deletions: two concurrent SetKey calls
	// must not swap the in-memory key out of step with the file on disk.
	keyMu sync.Mutex

	pages *pageCache
	media *mediaCache
	table *mediaTable
	group *flightGroup
}

// New builds the service and loads the stored key. A malformed or unreadable
// key file leaves the service unconfigured; only configuration errors abort.
func New(cfg Config) (*Service, error) {
	if strings.TrimSpace(cfg.DataDir) == "" {
		return nil, errors.New("gifs: data directory is required")
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.PageCacheEntries <= 0 {
		cfg.PageCacheEntries = DefaultPageCacheEntries
	}
	if cfg.MediaCacheBytes <= 0 {
		cfg.MediaCacheBytes = DefaultMediaCacheBytes
	}
	if cfg.MediaTableEntries <= 0 {
		cfg.MediaTableEntries = DefaultMediaTableEntries
	}
	if cfg.MediaTableTTL <= 0 {
		cfg.MediaTableTTL = DefaultMediaTableTTL
	}
	provider, err := newClient(cfg)
	if err != nil {
		return nil, err
	}
	secret := append([]byte(nil), cfg.CustomerSecret...)
	if len(secret) == 0 {
		secret = make([]byte, 32)
		if _, err := rand.Read(secret); err != nil {
			return nil, errors.New("gifs: generate customer secret")
		}
		cfg.Logger.Warn("gif customer ids use an ephemeral secret; set CustomerSecret")
	}
	service := &Service{
		cfg:            cfg,
		logger:         cfg.Logger,
		client:         provider,
		store:          NewKeyStore(cfg.DataDir, cfg.EnvKey, cfg.Logger),
		customerSecret: secret,
		source:         SourceNone,
		health:         HealthUnknown,
		pages:          newPageCache(cfg.PageCacheEntries, cfg.PageTTL, cfg.Now),
		media:          newMediaCache(cfg.MediaCacheBytes, MaxGIFBytes, cfg.MediaTTL, cfg.Now),
		table:          newMediaTable(cfg.MediaTableEntries, cfg.MediaTableTTL, cfg.Now),
		group:          newFlightGroup(),
	}
	key, source, loadErr := service.store.Load()
	if loadErr != nil {
		// The path is not a secret; the value is never in the error.
		cfg.Logger.Warn("gif api key could not be read", "path", service.store.Path())
		return service, nil
	}
	service.key = key
	service.source = source
	return service, nil
}

// Configured reports whether a usable key is stored.
func (s *Service) Configured() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.key.Valid()
}

// Source reports where the effective key comes from.
func (s *Service) Source() Source {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.source
}

// Health reports the last observed provider state.
func (s *Service) Health() Health {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.health
}

// SetProviderGate installs a callback consulted at every cache-missing provider
// request, right before the network call. Returning false makes that request
// report RateLimited without contacting the provider. It is optional; a nil
// gate allows every request. The HTTP layer uses it to spend its server-wide
// KLIPY budget on upstream fetches only, so a cache hit never consumes it.
func (s *Service) SetProviderGate(gate func() bool) {
	s.mu.Lock()
	s.providerGate = gate
	s.mu.Unlock()
}

func (s *Service) allowProvider() bool {
	s.mu.RLock()
	gate := s.providerGate
	s.mu.RUnlock()
	if gate == nil {
		return true
	}
	return gate()
}

// MediaTTL is the lifetime of the in-memory media cache. Zero disables the
// layer; the HTTP layer advertises the same value as max-age, so turning the
// cache off is a single edit in the wiring.
func (s *Service) MediaTTL() time.Duration {
	return s.cfg.MediaTTL
}

// Check validates the configured key with exactly one trending request.
func (s *Service) Check(ctx context.Context) error {
	key, ok := s.currentKey()
	if !ok {
		return NotConfigured
	}
	return s.checkKey(ctx, key)
}

// CheckKey validates a candidate key without storing it. It is what
// PUT /gifs/key uses before replacing the file.
func (s *Service) CheckKey(ctx context.Context, key Key) error {
	if !key.Valid() {
		return ErrInvalidKey
	}
	return s.checkKey(ctx, key)
}

func (s *Service) checkKey(ctx context.Context, key Key) error {
	body, err := s.client.page(ctx, key, kindFeatured, "", "", LocaleEn, "")
	if err != nil {
		s.fail("check", err)
		return err
	}
	if _, err := parsePage(body); err != nil {
		s.fail("check", err)
		return err
	}
	s.note(nil)
	return nil
}

// SetKey validates the candidate with one trending request, then writes it and
// resets every cache and media id. A rejected key is not stored.
func (s *Service) SetKey(ctx context.Context, key Key) error {
	s.keyMu.Lock()
	defer s.keyMu.Unlock()
	if s.store.EnvManaged() {
		return ErrManagedByEnv
	}
	if err := s.CheckKey(ctx, key); err != nil {
		return err
	}
	if err := s.store.Set(key); err != nil {
		s.note(Unavailable)
		return err
	}
	s.mu.Lock()
	s.key = key
	s.source = SourceFile
	s.health = HealthOK
	s.mu.Unlock()
	s.resetCaches()
	return nil
}

// ClearKey removes the stored key and every catalogue artefact.
func (s *Service) ClearKey() error {
	s.keyMu.Lock()
	defer s.keyMu.Unlock()
	if s.store.EnvManaged() {
		return ErrManagedByEnv
	}
	if err := s.store.Clear(); err != nil {
		return err
	}
	s.mu.Lock()
	s.key = Key{}
	s.source = SourceNone
	s.health = HealthUnknown
	s.mu.Unlock()
	s.resetCaches()
	return nil
}

// Search returns a provider page for query. customerID is the value from
// CustomerID and is part of the cache identity.
func (s *Service) Search(ctx context.Context, query, cursor string, locale Locale, customerID string) (Page, error) {
	query = strings.TrimSpace(query)
	if utf8.RuneCountInString(query) < MinQueryLength || utf8.RuneCountInString(query) > MaxQueryLength {
		return Page{}, ErrInvalidRequest
	}
	if utf8.RuneCountInString(cursor) > MaxCursorLength {
		return Page{}, ErrInvalidRequest
	}
	return s.page(ctx, kindSearch, query, cursor, locale, customerID)
}

// Trending returns the provider's featured page.
func (s *Service) Trending(ctx context.Context, cursor string, locale Locale, customerID string) (Page, error) {
	if utf8.RuneCountInString(cursor) > MaxCursorLength {
		return Page{}, ErrInvalidRequest
	}
	return s.page(ctx, kindFeatured, "", cursor, locale, customerID)
}

func (s *Service) page(ctx context.Context, kind pageKind, query, cursor string, locale Locale, customerID string) (Page, error) {
	key, ok := s.currentKey()
	if !ok {
		return Page{}, NotConfigured
	}
	cacheKey := pageCacheKey(kind, key, query, cursor, locale)
	if cached, ok := s.pages.get(cacheKey); ok {
		page, err := s.toPage(cached)
		if err != nil {
			return Page{}, err
		}
		return page, nil
	}
	value, err := s.group.do(ctx, cacheKey, func(ctx context.Context) (any, error) {
		if cached, ok := s.pages.get(cacheKey); ok {
			return cached, nil
		}
		// The cooldown check is repeated here so a cooling-down provider does
		// not spend the caller's server-wide budget without a request.
		if err := s.client.cooldown(); err != nil {
			return nil, err
		}
		if !s.allowProvider() {
			return nil, RateLimited
		}
		body, err := s.client.page(ctx, key, kind, query, cursor, locale, customerID)
		if err != nil {
			return nil, err
		}
		page, err := parsePage(body)
		if err != nil {
			return nil, err
		}
		s.pages.put(cacheKey, page)
		return page, nil
	})
	if err != nil {
		s.fail("page", err)
		return Page{}, err
	}
	provider, ok := value.(providerPage)
	if !ok {
		s.fail("page", Unavailable)
		return Page{}, Unavailable
	}
	page, err := s.toPage(provider)
	if err != nil {
		s.fail("page", err)
		return Page{}, err
	}
	s.note(nil)
	return page, nil
}

func (s *Service) toPage(provider providerPage) (Page, error) {
	items := make([]Item, 0, len(provider.items))
	for _, entry := range provider.items {
		gif, ok := entry.formats["gif"]
		if !ok {
			gif, ok = entry.formats["mediumgif"]
		}
		if !ok {
			continue
		}
		preview := gif
		// When the item has no small preview format, the full GIF URL doubles
		// as the preview. Mint it as mediaGIF so the fetch uses the 8 MiB GIF
		// limit and shares the full-GIF cache entry instead of failing at the
		// 1 MiB preview limit.
		previewKind := mediaGIF
		for _, name := range []string{"tinygif", "nanogif", "tinywebp", "webp"} {
			if candidate, ok := entry.formats[name]; ok {
				preview = candidate
				previewKind = mediaPreview
				break
			}
		}
		if !s.client.mediaURLAllowed(gif.url) || !s.client.mediaURLAllowed(preview.url) {
			continue
		}
		previewID, err := s.table.insert(mediaTarget{url: preview.url, kind: previewKind})
		if err != nil {
			return Page{}, err
		}
		id, err := s.table.insert(mediaTarget{url: gif.url, kind: mediaGIF})
		if err != nil {
			return Page{}, err
		}
		width, height := preview.width, preview.height
		if width <= 0 || height <= 0 {
			width, height = gif.width, gif.height
		}
		items = append(items, Item{
			ID:        id,
			PreviewID: previewID,
			Width:     width,
			Height:    height,
			Title:     entry.title,
		})
	}
	page := Page{Items: items}
	if provider.next != "" {
		next := provider.next
		page.Next = &next
	}
	return page, nil
}

// Media resolves an opaque id and returns the bytes. Unknown, expired and
// evicted ids are ErrUnknownMedia; the caller can only fetch URLs the table
// minted.
func (s *Service) Media(ctx context.Context, id string) (Media, error) {
	if !s.Configured() {
		return Media{}, NotConfigured
	}
	target, ok := s.table.resolve(id)
	if !ok {
		return Media{}, ErrUnknownMedia
	}
	cacheKey := target.kind.String() + "|" + target.url
	if cached, ok := s.media.get(cacheKey); ok {
		return cached, nil
	}
	value, err := s.group.do(ctx, "media|"+id, func(ctx context.Context) (any, error) {
		if cached, ok := s.media.get(cacheKey); ok {
			return cached, nil
		}
		// A provider 429 also pauses media: reject before taking a download
		// slot or touching the CDN, exactly like the page path. Cached media
		// has already returned above and stays available during the cooldown.
		if err := s.client.cooldown(); err != nil {
			return nil, err
		}
		media, err := s.client.media(ctx, target)
		if err != nil {
			return nil, err
		}
		s.media.put(cacheKey, media)
		return media, nil
	})
	if err != nil {
		s.logFailure("media", err)
		return Media{}, err
	}
	media, ok := value.(Media)
	if !ok {
		return Media{}, Unavailable
	}
	return media, nil
}

// CustomerID derives the stable pseudo-anonymous id KLIPY expects for a user.
// It is HMAC-SHA256(secret, userID) truncated to 32 hex characters, so it is
// stable per user, differs between users and does not reveal the user id.
func (s *Service) CustomerID(userID string) string {
	mac := hmac.New(sha256.New, s.customerSecret)
	_, _ = mac.Write([]byte(userID))
	return hex.EncodeToString(mac.Sum(nil))[:32]
}

func (s *Service) currentKey() (Key, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.key, s.key.Valid()
}

func (s *Service) note(err error) {
	health := HealthUnavailable
	switch {
	case err == nil:
		health = HealthOK
	case errors.Is(err, KeyRejected):
		health = HealthKeyRejected
	}
	s.mu.Lock()
	s.health = health
	s.mu.Unlock()
}

func (s *Service) fail(phase string, err error) {
	s.note(err)
	s.logFailure(phase, err)
}

// logFailure records the phase and the error kind only: no query, URL or key.
func (s *Service) logFailure(phase string, err error) {
	code := "error"
	var gifError Error
	switch {
	case errors.As(err, &gifError):
		code = gifError.Code()
	case errors.Is(err, ErrUnknownMedia):
		code = "unknown_media"
	case errors.Is(err, ErrInvalidRequest):
		code = "invalid_request"
	}
	s.logger.Warn("gif request failed", "phase", phase, "code", code)
}

func (s *Service) resetCaches() {
	s.pages.clear()
	s.media.clear()
	s.table.clear()
	s.client.resetCooldown()
}

// pageCacheKey identifies a page by kind, locale, query, cursor and a digest of
// the key, so a replaced key never reads values fetched with the previous one.
// The cache is shared by every user: the customer id personalises the provider
// request but is not part of the identity, so two members asking the same query
// make one provider request (ADR 0044).
func pageCacheKey(kind pageKind, key Key, query, cursor string, locale Locale) string {
	digest := sha256.New()
	writeField := func(value string) {
		var length [8]byte
		binary.BigEndian.PutUint64(length[:], uint64(len(value)))
		_, _ = digest.Write(length[:])
		_, _ = digest.Write([]byte(value))
	}
	writeField(string(kind))
	writeField(string(locale))
	writeField(query)
	writeField(cursor)
	keyDigest := sha256.Sum256([]byte(key.Reveal()))
	_, _ = digest.Write(keyDigest[:])
	return hex.EncodeToString(digest.Sum(nil))
}
