package gifs

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	// DefaultBaseURL and DefaultAllowedHosts are the release provider
	// endpoints. The wildcard means a klipy.com subdomain, never the apex.
	DefaultBaseURL      = "https://api.klipy.com"
	defaultProviderHost = "api.klipy.com"
	defaultWildcardHost = "*.klipy.com"

	MaxAPIBytes     int64 = 512 * 1024
	MaxPreviewBytes int64 = 1024 * 1024
	MaxGIFBytes     int64 = 8 * 1024 * 1024

	// MaxConcurrentMedia bounds provider media downloads at once. HTTP/2
	// multiplexes every request over one connection, so MaxConnsPerHost does
	// not bound in-flight requests; this semaphore does, across transports.
	MaxConcurrentMedia = 8

	PageSize            = 24
	MaxCursorLength     = 2048
	MinQueryLength      = 2
	MaxQueryLength      = 100
	MaxProviderIDLength = 128
	MaxMediaURLLength   = 2048
	MaxTitleLength      = 200
	MaxRedirects        = 2

	ContentFilter = "high"

	DefaultPageCacheEntries  = 256
	DefaultMediaTableEntries = 4096
	DefaultMediaCacheBytes   = 64 * 1024 * 1024
	DefaultPageTTL           = 10 * time.Minute
	DefaultMediaTTL          = 10 * time.Minute
	DefaultMediaTableTTL     = time.Hour
	DefaultRetryAfter        = 60 * time.Second
	MaxRetryAfter            = 300 * time.Second
	DefaultHeadersTimeout    = 10 * time.Second
	DefaultAPIBodyTimeout    = 20 * time.Second
	DefaultMediaBodyTimeout  = 30 * time.Second
)

var (
	errHostNotAllowed  = errors.New("gifs: provider host not allowed")
	errPrivateAddress  = errors.New("gifs: provider address is not public")
	errTooManyRedirect = errors.New("gifs: too many provider redirects")
)

// Timeouts splits a provider request into its three budgets. Zero fields use
// the release defaults; tests shorten them.
type Timeouts struct {
	Headers   time.Duration
	APIBody   time.Duration
	MediaBody time.Duration
}

func (t Timeouts) withDefaults() Timeouts {
	if t.Headers <= 0 {
		t.Headers = DefaultHeadersTimeout
	}
	if t.APIBody <= 0 {
		t.APIBody = DefaultAPIBodyTimeout
	}
	if t.MediaBody <= 0 {
		t.MediaBody = DefaultMediaBodyTimeout
	}
	return t
}

type pageKind string

const (
	kindSearch   pageKind = "search"
	kindFeatured pageKind = "featured"
)

type client struct {
	base                 *url.URL
	hosts                []string
	http                 *http.Client
	userAgent            string
	allowPrivate         bool
	allowNonStandardPort bool
	timeouts             Timeouts
	now                  func() time.Time
	retryDefault         time.Duration
	retryMax             time.Duration
	mediaSlots           chan struct{}

	mu            sync.Mutex
	cooldownUntil time.Time
}

func newClient(cfg Config) (*client, error) {
	baseURL := strings.TrimSpace(cfg.BaseURL)
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	base, err := url.Parse(baseURL)
	if err != nil {
		return nil, errHostNotAllowed
	}
	hosts := cfg.AllowedHosts
	if len(hosts) == 0 {
		hosts = []string{defaultProviderHost, defaultWildcardHost}
	}
	version := strings.TrimSpace(cfg.Version)
	if version == "" {
		version = "dev"
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	retryDefault := cfg.RetryAfterDefault
	if retryDefault <= 0 {
		retryDefault = DefaultRetryAfter
	}
	retryMax := cfg.RetryAfterMax
	if retryMax <= 0 {
		retryMax = MaxRetryAfter
	}
	c := &client{
		base:                 base,
		hosts:                hosts,
		userAgent:            "RosTalk/" + version,
		allowPrivate:         cfg.AllowPrivate,
		allowNonStandardPort: cfg.AllowNonStandardPort,
		timeouts:             cfg.Timeouts.withDefaults(),
		now:                  now,
		retryDefault:         retryDefault,
		retryMax:             retryMax,
		mediaSlots:           make(chan struct{}, MaxConcurrentMedia),
	}
	if err := c.validateURL(base); err != nil {
		return nil, err
	}
	if base.RawQuery != "" || base.Fragment != "" {
		return nil, errHostNotAllowed
	}
	dialer := &net.Dialer{
		Timeout:   c.timeouts.Headers,
		KeepAlive: 30 * time.Second,
		Control:   c.control,
	}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		TLSHandshakeTimeout:   c.timeouts.Headers,
		ResponseHeaderTimeout: c.timeouts.Headers,
		MaxIdleConns:          8,
		MaxIdleConnsPerHost:   8,
		MaxConnsPerHost:       8,
		IdleConnTimeout:       90 * time.Second,
		DisableCompression:    true,
		TLSClientConfig: &tls.Config{
			MinVersion: tls.VersionTLS12,
			RootCAs:    cfg.RootCAs,
		},
	}
	c.http = &http.Client{
		Transport:     transport,
		CheckRedirect: c.checkRedirect,
		// A nil Jar means cookies are neither stored nor replayed.
	}
	return c, nil
}

func (c *client) hostAllowed(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	for _, allowed := range c.hosts {
		allowed = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(allowed), "."))
		if suffix, ok := strings.CutPrefix(allowed, "*."); ok {
			prefix, found := strings.CutSuffix(host, "."+suffix)
			if found && prefix != "" {
				return true
			}
			continue
		}
		if host == allowed {
			return true
		}
	}
	return false
}

func (c *client) checkRedirect(req *http.Request, via []*http.Request) error {
	// The provider key sits in the query string; Referer would leak it to the
	// redirect target even when the target itself is allowed.
	req.Header.Del("Referer")
	req.Header.Del("Cookie")
	if len(via) > MaxRedirects {
		return errTooManyRedirect
	}
	return c.validateURL(req.URL)
}

func (c *client) control(_, address string, _ syscall.RawConn) error {
	if c.allowPrivate {
		return nil
	}
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return errPrivateAddress
	}
	ip := net.ParseIP(host)
	if ip == nil || blockedIP(ip) {
		return errPrivateAddress
	}
	return nil
}

func blockedIP(ip net.IP) bool {
	if v4 := ip.To4(); v4 != nil {
		ip = v4
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() ||
		ip.IsInterfaceLocalMulticast() {
		return true
	}
	if v4 := ip.To4(); v4 != nil {
		// Carrier-grade NAT 100.64.0.0/10, 0.0.0.0/8 and the broadcast address.
		if v4[0] == 100 && v4[1]&0xc0 == 64 {
			return true
		}
		if v4[0] == 0 {
			return true
		}
		if v4[0] == 255 && v4[1] == 255 && v4[2] == 255 && v4[3] == 255 {
			return true
		}
	}
	return false
}

// urlRejection classifies why a provider URL may not be fetched. The
// classification never keeps the URL, so callers can report a closed reason.
type urlRejection int

const (
	urlAccepted urlRejection = iota
	urlMalformed
	urlHostNotAllowed
)

// rejectURL is the single place that decides whether a provider URL may be
// fetched. validateURL turns the answer into the historical sentinel error and
// mediaURLRejection into the closed counter reason.
func (c *client) rejectURL(target *url.URL) urlRejection {
	if target == nil || target.Scheme != "https" || target.User != nil {
		return urlMalformed
	}
	if target.Port() != "" && target.Port() != "443" && !c.allowNonStandardPort {
		return urlMalformed
	}
	if !c.hostAllowed(target.Hostname()) {
		return urlHostNotAllowed
	}
	if target.Fragment != "" {
		return urlMalformed
	}
	return urlAccepted
}

func (c *client) validateURL(target *url.URL) error {
	if c.rejectURL(target) != urlAccepted {
		return errHostNotAllowed
	}
	return nil
}

// mediaURLRejection reports whether the provider URL may be fetched and, when
// it may not, the closed reason: an unparseable or malformed URL is bad_url, a
// host outside the allowlist is host. The URL itself never leaves the check.
func (c *client) mediaURLRejection(raw string) (string, bool) {
	parsed, err := url.Parse(raw)
	if err != nil {
		return reasonBadURL, false
	}
	switch c.rejectURL(parsed) {
	case urlAccepted:
		return "", true
	case urlHostNotAllowed:
		return reasonHost, false
	default:
		return reasonBadURL, false
	}
}

func (c *client) page(ctx context.Context, key Key, kind pageKind, query, cursor string, locale Locale, customerID string) ([]byte, error) {
	if key.Valid() {
		if err := c.cooldown(); err != nil {
			return nil, err
		}
	}
	base := c.base.JoinPath("v2", string(kind))
	pairs := url.Values{}
	pairs.Set("key", key.Reveal())
	pairs.Set("limit", strconv.Itoa(PageSize))
	pairs.Set("contentfilter", ContentFilter)
	pairs.Set("locale", locale.Tag())
	if query != "" {
		pairs.Set("q", query)
	}
	if cursor != "" {
		pairs.Set("pos", cursor)
	}
	if customerID != "" {
		// KLIPY personalises results by a stable pseudo-anonymous customer id.
		pairs.Set("customer_id", customerID)
	}
	base.RawQuery = pairs.Encode()
	// An oversized page is not "the GIF is too heavy to send": the page cannot
	// be read at all, so the client shows the page/unavailable reason (P40 L5).
	return c.fetch(ctx, base, MaxAPIBytes, c.timeouts.APIBody, "application/json", Unavailable)
}

func (c *client) media(ctx context.Context, target mediaTarget) (Media, error) {
	parsed, err := url.Parse(target.url)
	if err != nil {
		return Media{}, Unavailable
	}
	// Wait for one of the eight download slots. Requests queue instead of
	// failing: no body buffer is allocated before the slot is held, so the
	// memory ceiling holds, and a cancelled request leaves the queue as a
	// timeout. The queue is bounded by the request context, not by a timer.
	select {
	case c.mediaSlots <- struct{}{}:
		defer func() { <-c.mediaSlots }()
	case <-ctx.Done():
		return Media{}, Timeout
	}
	data, err := c.fetch(ctx, parsed, target.kind.maxBytes(), c.timeouts.MediaBody, "image/gif,image/webp;q=0.9,*/*;q=0.1", TooLarge)
	if err != nil {
		return Media{}, err
	}
	contentType, ok := mediaSignature(data, target.kind)
	if !ok {
		return Media{}, BadMedia
	}
	return Media{Bytes: data, ContentType: contentType}, nil
}

func (c *client) fetch(ctx context.Context, target *url.URL, limit int64, bodyTimeout time.Duration, accept string, tooLarge error) ([]byte, error) {
	if err := c.validateURL(target); err != nil {
		return nil, Unavailable
	}
	requestCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	request, err := http.NewRequestWithContext(requestCtx, http.MethodGet, target.String(), nil)
	if err != nil {
		return nil, Unavailable
	}
	request.Header.Set("User-Agent", c.userAgent)
	request.Header.Set("Accept", accept)
	request.Header.Del("Cookie")
	request.Header.Del("Referer")

	headerTimer := time.AfterFunc(c.timeouts.Headers, cancel)
	response, err := c.http.Do(request)
	headerExpired := !headerTimer.Stop()
	if err != nil {
		if headerExpired || isTimeout(err) || errors.Is(err, context.DeadlineExceeded) {
			return nil, Timeout
		}
		if errors.Is(err, errHostNotAllowed) || errors.Is(err, errTooManyRedirect) {
			return nil, Unavailable
		}
		return nil, Network
	}
	defer func() {
		_ = response.Body.Close()
	}()
	if headerExpired {
		return nil, Timeout
	}
	switch response.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		return nil, KeyRejected
	case http.StatusTooManyRequests:
		c.startCooldown(response)
		return nil, reasonError{err: RateLimited, reason: reasonRateLimited}
	}
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return nil, reasonError{err: Unavailable, reason: statusReason(response.StatusCode)}
	}
	if response.ContentLength > limit {
		return nil, tooLarge
	}
	bodyTimer := time.AfterFunc(bodyTimeout, cancel)
	defer bodyTimer.Stop()
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		if requestCtx.Err() != nil || isTimeout(err) {
			return nil, Timeout
		}
		return nil, Network
	}
	if int64(len(data)) > limit {
		return nil, tooLarge
	}
	return data, nil
}

// statusReason classifies a non-2xx provider status without keeping the body
// or the URL.
func statusReason(status int) string {
	if status >= 500 {
		return reasonStatus5xx
	}
	return reasonStatus4xx
}

func (c *client) cooldown() error {
	c.mu.Lock()
	until := c.cooldownUntil
	c.mu.Unlock()
	if !until.IsZero() && c.now().Before(until) {
		return reasonError{err: RateLimited, reason: reasonCooldown}
	}
	return nil
}

func (c *client) startCooldown(response *http.Response) {
	delay := c.retryDefault
	if raw := strings.TrimSpace(response.Header.Get("Retry-After")); raw != "" {
		if seconds, err := strconv.Atoi(raw); err == nil {
			delay = time.Duration(seconds) * time.Second
		} else if when, err := http.ParseTime(raw); err == nil {
			delay = when.Sub(c.now())
		}
	}
	if delay <= 0 {
		delay = c.retryDefault
	}
	if delay > c.retryMax {
		delay = c.retryMax
	}
	c.mu.Lock()
	c.cooldownUntil = c.now().Add(delay)
	c.mu.Unlock()
}

func (c *client) resetCooldown() {
	c.mu.Lock()
	c.cooldownUntil = time.Time{}
	c.mu.Unlock()
}

func isTimeout(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}
