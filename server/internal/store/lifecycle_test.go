package store

import (
	"errors"
	"testing"
	"time"
)

// TestCloseWaitsForTrackedWork pins the lifetime rule of late work: a dropped
// connection records its last-seen time in its own goroutine, and a shutdown
// must not close the database underneath it (stage P35).
func TestCloseWaitsForTrackedWork(t *testing.T) {
	st := openTestStore(t)
	started := make(chan struct{})
	release := make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		_ = st.Track(func() error {
			close(started)
			<-release
			return nil
		})
	}()
	<-started

	closed := make(chan struct{})
	go func() {
		_ = st.Close()
		close(closed)
	}()
	select {
	case <-closed:
		t.Fatal("Close returned while tracked work was still running")
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	<-finished
	<-closed

	if err := st.Track(func() error { return nil }); !errors.Is(err, ErrClosed) {
		t.Fatalf("Track after Close = %v, want ErrClosed", err)
	}
	// A second Close is a no-op rather than an error.
	if err := st.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
}
