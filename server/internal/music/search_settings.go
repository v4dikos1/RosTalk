package music

import "sync"

// SearchCredentialsFile is the legacy credentials file from ADR 0063. Search no
// longer reads or writes it, but the name stays so backups keep restoring old
// installations safely.
const SearchCredentialsFile = "soundcloud-search.json"

// SearchSourceWeb means search runs through the public SoundCloud web
// catalogue and needs no administrator keys.
const SearchSourceWeb = "web"

// SearchSettings publishes the searcher that serves track search. Credentials
// are retired, so the source is always the public web catalogue.
type SearchSettings struct {
	mu       sync.RWMutex
	searcher *Searcher
	source   string
}

// OpenSearchSettings returns a searcher for the public web catalogue. There are
// no credentials to load and no settings file to read.
func OpenSearchSettings() *SearchSettings {
	return &SearchSettings{searcher: NewSearcher(), source: SearchSourceWeb}
}

func (s *SearchSettings) Current() (*Searcher, string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.searcher, s.source
}
