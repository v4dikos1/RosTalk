package gifs

import (
	"encoding/json"
	"strings"
)

// providerPage is a parsed Tenor-compatible page. It is immutable once built
// and safe to share between cache readers. skips holds one closed reason per
// skipped result or rejected format, so the service can count them without
// keeping the URL.
type providerPage struct {
	items []providerItem
	next  string
	skips []string
}

type providerItem struct {
	title   string
	formats map[string]providerFormat
}

type providerFormat struct {
	url    string
	width  int
	height int
}

// formatOrder is also the preference order when the service picks a preview.
var formatOrder = []string{"gif", "mediumgif", "tinygif", "nanogif", "tinywebp", "webp"}

// parsePage reads the provider response. Unknown fields are ignored, a broken
// document is Unavailable, and an item without a full GIF format is skipped.
// Each skip leaves one closed reason in page.skips.
func parsePage(data []byte) (providerPage, error) {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil {
		return providerPage{}, Unavailable
	}
	rawResults, ok := root["results"]
	if !ok {
		return providerPage{}, Unavailable
	}
	var results []json.RawMessage
	if err := json.Unmarshal(rawResults, &results); err != nil {
		return providerPage{}, Unavailable
	}
	items := make([]providerItem, 0, len(results))
	skips := make([]string, 0)
	for _, raw := range results {
		item, reasons, ok := parseItem(raw)
		skips = append(skips, reasons...)
		if ok {
			items = append(items, item)
		}
	}
	page := providerPage{items: items, skips: skips}
	if rawNext, ok := root["next"]; ok {
		var next string
		if json.Unmarshal(rawNext, &next) == nil {
			next = strings.TrimSpace(next)
			if next != "" && len(next) <= MaxCursorLength {
				page.next = next
			}
		}
	}
	return page, nil
}

// parseItem reads one result. The reasons slice carries one closed reason per
// rejected format even when the item itself is usable.
func parseItem(raw json.RawMessage) (providerItem, []string, bool) {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil {
		return providerItem{}, []string{reasonNoGIF}, false
	}
	if id, ok := stringField(object["id"]); !ok || len(id) > MaxProviderIDLength {
		return providerItem{}, []string{reasonIDInvalid}, false
	}
	var formatsObject map[string]json.RawMessage
	if err := json.Unmarshal(object["media_formats"], &formatsObject); err != nil {
		return providerItem{}, []string{reasonNoGIF}, false
	}
	formats := make(map[string]providerFormat, len(formatOrder))
	var reasons []string
	for _, name := range formatOrder {
		rawFormat, present := formatsObject[name]
		if !present {
			continue
		}
		format, reason, ok := parseFormat(rawFormat)
		if !ok {
			reasons = append(reasons, reason)
			continue
		}
		formats[name] = format
	}
	if _, ok := formats["gif"]; !ok {
		if _, ok := formats["mediumgif"]; !ok {
			return providerItem{}, append(reasons, reasonNoGIF), false
		}
	}
	title, ok := stringField(object["content_description"])
	if !ok {
		title, _ = stringField(object["title"])
	}
	// The parsed id is not used by the interface, but it is part of the
	// provider contract: an item without one is not a usable result.
	return providerItem{title: sanitizeTitle(title), formats: formats}, reasons, true
}

func parseFormat(raw json.RawMessage) (providerFormat, string, bool) {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil {
		return providerFormat{}, reasonBadURL, false
	}
	url, ok := stringField(object["url"])
	if !ok {
		return providerFormat{}, reasonBadURL, false
	}
	if len(url) > MaxMediaURLLength {
		return providerFormat{}, reasonURLLong, false
	}
	format := providerFormat{url: url}
	if rawDims, ok := object["dims"]; ok {
		var dims []int64
		if json.Unmarshal(rawDims, &dims) == nil {
			format.width = dimension(dims, 0)
			format.height = dimension(dims, 1)
		}
	}
	return format, "", true
}

func dimension(dims []int64, index int) int {
	if index >= len(dims) || dims[index] <= 0 {
		return 0
	}
	if dims[index] > 1<<20 {
		return 1 << 20
	}
	return int(dims[index])
}

func stringField(raw json.RawMessage) (string, bool) {
	if len(raw) == 0 {
		return "", false
	}
	var value string
	if json.Unmarshal(raw, &value) != nil {
		return "", false
	}
	value = strings.TrimSpace(value)
	return value, value != ""
}

func sanitizeTitle(value string) string {
	value = strings.Map(func(character rune) rune {
		if character < 0x20 || character == 0x7f {
			return -1
		}
		return character
	}, value)
	runes := []rune(value)
	if len(runes) > MaxTitleLength {
		runes = runes[:MaxTitleLength]
	}
	return string(runes)
}
