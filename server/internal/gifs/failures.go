package gifs

import (
	"errors"
	"sync/atomic"
)

// The failure reasons are a closed set shared by the counters and the log. The
// page set explains why a provider result or one of its formats was dropped;
// the media set explains why a download failed. A reason is a fixed snake_case
// word: it never carries a URL, a query, a provider body or any part of the
// key, so the administrator view and the log stay safe by construction.
const (
	reasonNoGIF     = "no_gif"
	reasonBadURL    = "bad_url"
	reasonHost      = "host"
	reasonURLLong   = "url_long"
	reasonIDInvalid = "id_invalid"

	reasonIDUnknown    = "id_unknown"
	reasonTooLarge     = "too_large"
	reasonBadSignature = "bad_signature"
	reasonStatus4xx    = "status_4xx"
	reasonStatus5xx    = "status_5xx"
	reasonTimeout      = "timeout"
	reasonNetwork      = "network"
	reasonRateLimited  = "rate_limited"
	reasonCooldown     = "cooldown"
)

// failureCounters is the closed set of diagnostic counters, one atomic value
// per reason. The settings route reads them while provider requests run, so
// nothing here takes a lock.
type failureCounters struct {
	noGIF     atomic.Int64
	badURL    atomic.Int64
	host      atomic.Int64
	urlLong   atomic.Int64
	idInvalid atomic.Int64

	idUnknown    atomic.Int64
	tooLarge     atomic.Int64
	badSignature atomic.Int64
	status4xx    atomic.Int64
	status5xx    atomic.Int64
	timeout      atomic.Int64
	network      atomic.Int64
	rateLimited  atomic.Int64
	cooldown     atomic.Int64
}

// countPage records one page-phase skip. Reasons outside the page set are
// ignored: the closed lists are the contract, not a hint.
func (c *failureCounters) countPage(reason string) {
	switch reason {
	case reasonNoGIF:
		c.noGIF.Add(1)
	case reasonBadURL:
		c.badURL.Add(1)
	case reasonHost:
		c.host.Add(1)
	case reasonURLLong:
		c.urlLong.Add(1)
	case reasonIDInvalid:
		c.idInvalid.Add(1)
	}
}

// countMedia records one media-phase failure. Reasons outside the media set are
// ignored for the same reason.
func (c *failureCounters) countMedia(reason string) {
	switch reason {
	case reasonIDUnknown:
		c.idUnknown.Add(1)
	case reasonTooLarge:
		c.tooLarge.Add(1)
	case reasonBadSignature:
		c.badSignature.Add(1)
	case reasonStatus4xx:
		c.status4xx.Add(1)
	case reasonStatus5xx:
		c.status5xx.Add(1)
	case reasonTimeout:
		c.timeout.Add(1)
	case reasonNetwork:
		c.network.Add(1)
	case reasonRateLimited:
		c.rateLimited.Add(1)
	case reasonCooldown:
		c.cooldown.Add(1)
	}
}

// snapshot copies every counter, including the zeros, so the administrator
// view has one stable shape and no reason is silently missing.
func (c *failureCounters) snapshot() map[string]int64 {
	return map[string]int64{
		reasonNoGIF:     c.noGIF.Load(),
		reasonBadURL:    c.badURL.Load(),
		reasonHost:      c.host.Load(),
		reasonURLLong:   c.urlLong.Load(),
		reasonIDInvalid: c.idInvalid.Load(),

		reasonIDUnknown:    c.idUnknown.Load(),
		reasonTooLarge:     c.tooLarge.Load(),
		reasonBadSignature: c.badSignature.Load(),
		reasonStatus4xx:    c.status4xx.Load(),
		reasonStatus5xx:    c.status5xx.Load(),
		reasonTimeout:      c.timeout.Load(),
		reasonNetwork:      c.network.Load(),
		reasonRateLimited:  c.rateLimited.Load(),
		reasonCooldown:     c.cooldown.Load(),
	}
}

// reasonError tags a closed Error with a diagnostic reason. Error and Unwrap
// expose only the closed code, so the extra detail cannot reach a response, a
// log field or a formatted error.
type reasonError struct {
	err    Error
	reason string
}

func (e reasonError) Error() string { return e.err.Code() }

func (e reasonError) Unwrap() error { return e.err }

// failureReason maps an error to its closed reason. An unattributed error
// becomes the fixed word "error": nothing from the underlying error is used.
func failureReason(err error) string {
	var tagged reasonError
	if errors.As(err, &tagged) {
		return tagged.reason
	}
	var gifError Error
	if errors.As(err, &gifError) {
		return gifError.failureReason()
	}
	switch {
	case errors.Is(err, ErrUnknownMedia):
		return reasonIDUnknown
	case errors.Is(err, ErrInvalidRequest):
		return "invalid_request"
	}
	return "error"
}
