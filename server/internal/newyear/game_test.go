package newyear

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/store"
	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func wantError(t *testing.T, err, want error) {
	t.Helper()
	if !errors.Is(err, want) {
		t.Fatalf("got %v, want %v", err, want)
	}
}

func fixture(t *testing.T, cfg Config) (*Service, *store.Store, int64) {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "rostalk.db"))
	check(t, err)
	t.Cleanup(func() { check(t, st.Close()) })
	user, err := st.UpsertUser(ctx, make([]byte, 32), "fixture", time.Time{})
	check(t, err)
	if cfg.Draw == nil {
		cfg.Draw = func(int) (int, error) { return 0, nil }
	}
	s, err := New(ctx, st, cfg)
	check(t, err)
	return s, st, user.ID
}

func raceTwo(t *testing.T, mutate func(int) error, lost error) {
	t.Helper()
	start := make(chan struct{})
	results := make(chan error, 2)
	for i := range 2 {
		go func() {
			<-start
			results <- mutate(i)
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	check(t, first)
	wantError(t, second, lost)
}

func TestDailyMutationsAndZone(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 11, 30, 15, 59, 59, 0, time.UTC)
	s, st, user := fixture(t, Config{Zone: "Asia/Singapore", Now: func() time.Time { return now }})
	preview, err := s.Me(ctx, user)
	check(t, err)
	if preview.Enrolled || preview.Phase != Upcoming || preview.NextDayAt != "2026-11-30T16:00:00Z" {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	if support := s.Support(); support.Phase != Upcoming || support.PhaseEndsInMs != 1000 {
		t.Fatalf("upcoming phase must end at the season start: %+v", support)
	}
	_, err = s.Enroll(ctx, user)
	wantError(t, err, ErrClosed)
	now = now.Add(time.Second)
	if support := s.Support(); support.Phase != Active || support.PhaseEndsInMs != (31*24*time.Hour).Milliseconds() {
		t.Fatalf("active phase must end at the new year in the season zone: %+v", support)
	}
	_, err = s.Claim(ctx, user, "2026-12-01")
	wantError(t, err, ErrNotEnrolled)
	_, err = s.Enroll(ctx, user)
	check(t, err)
	_, err = s.Claim(ctx, user, "2026-11-30")
	wantError(t, err, ErrDayChanged)

	raceTwo(t, func(int) error {
		_, err := s.Claim(ctx, user, "2026-12-01")
		return err
	}, ErrAlreadyClaimed)

	for d := 2; d <= 31; d++ {
		now = now.AddDate(0, 0, 1)
		day := fmt.Sprintf("2026-12-%02d", d)
		_, err := s.Claim(ctx, user, day)
		check(t, err)
	}
	restarted, err := New(ctx, st, Config{Zone: "UTC", Now: func() time.Time { return now }})
	check(t, err)
	now = now.AddDate(0, 0, 1)
	state, err := restarted.Me(ctx, user)
	check(t, err)
	if state.Zone != "Asia/Singapore" || state.Phase != Gallery || state.Day != "2027-01-01" ||
		state.Water != 0 || state.GrowthDays != 31 || state.Inventory[0].Qty != 31 || len(state.Claims) != 31 {
		t.Fatalf("unexpected gallery state: %+v", state)
	}
	_, err = restarted.Claim(ctx, user, "2026-12-31")
	wantError(t, err, ErrClosed)
	// The gallery is readable through January 15.
	now = now.AddDate(0, 0, 14)
	state, err = restarted.Me(ctx, user)
	check(t, err)
	if state.Phase != Gallery {
		t.Fatalf("gallery closed early: %+v", state)
	}
	if support := restarted.Support(); support.Phase != Gallery || support.PhaseEndsInMs != (24*time.Hour).Milliseconds() {
		t.Fatalf("gallery must close after January 15 in the season zone: %+v", support)
	}
	now = now.AddDate(0, 0, 1)
	_, err = restarted.Me(ctx, user)
	wantError(t, err, ErrClosed)
	if support := restarted.Support(); support.Phase != Closed || support.PhaseEndsInMs != 0 {
		t.Fatalf("closed season advertised another boundary: %+v", support)
	}

	now = now.AddDate(0, 0, 24)
	for range 2 {
		closed, err := New(ctx, st, Config{Zone: "UTC", Now: func() time.Time { return now }})
		check(t, err)
		if closed.Support().Phase != Closed {
			t.Fatal("expired season reopened")
		}
		_, err = st.Queries().GetNYSeason(ctx, Season)
		wantError(t, err, sql.ErrNoRows)
	}
}

func TestRestartUsesPersistedZoneWithInvalidConfiguration(t *testing.T) {
	ctx := context.Background()
	now := func() time.Time { return time.Date(2026, 11, 30, 16, 0, 0, 0, time.UTC) }
	_, st, user := fixture(t, Config{Zone: "Asia/Singapore", Now: now})

	restarted, err := New(ctx, st, Config{Zone: "Invalid/TestZone", Now: now})
	check(t, err)
	state, err := restarted.Me(ctx, user)
	check(t, err)
	if state.Zone != "Asia/Singapore" || state.Phase != Active || state.Day != "2026-12-01" ||
		state.NextDayAt != "2026-12-01T16:00:00Z" {
		t.Fatalf("unexpected state after restart: %+v", state)
	}
}

func TestSpinSpendReplayRefundAndRollback(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	drawFailure := errors.New("fixture draw failure")
	badDraw := false
	s, st, user := fixture(t, Config{
		Now: func() time.Time { return now },
		Draw: func(int) (int, error) {
			if badDraw {
				return 0, drawFailure
			}
			return 0, nil
		},
	})
	id := func(n int) string { return fmt.Sprintf("f2d19398-48d3-4c89-a3a6-%012d", n) }
	credit := func() {
		t.Helper()
		check(t, expectOne(st.Queries().CreditNYFlakes(ctx, db.CreditNYFlakesParams{Season: Season, UserID: user, Amount: 6})))
	}
	_, err := s.Enroll(ctx, user)
	check(t, err)
	credit()

	raceTwo(t, func(i int) error {
		_, err := s.Spin(ctx, user, id(i), false)
		return err
	}, ErrInsufficientFlakes)
	state, err := s.Me(ctx, user)
	check(t, err)
	if state.Flakes != 0 || len(state.History) != 1 || state.Inventory[0].Qty != 1 {
		t.Fatalf("last flakes spent incorrectly: %+v", state)
	}

	credit()
	badDraw = true
	_, err = s.Spin(ctx, user, id(2), false)
	wantError(t, err, drawFailure)
	state, err = s.Me(ctx, user)
	check(t, err)
	if state.Flakes != 6 || len(state.History) != 1 {
		t.Fatalf("RNG failure committed a partial spend: %+v", state)
	}
	badDraw = false
	replies := make(chan SpinResponse, 2)
	raceTwo(t, func(int) error {
		reply, err := s.Spin(ctx, user, id(2), false)
		replies <- reply
		return err
	}, nil)
	for range 2 {
		reply := <-replies
		if reply.Receipt.ItemID != "ball-red" || !reply.Receipt.Duplicate || reply.Receipt.Refund != 0 ||
			reply.State.Flakes != 0 || reply.State.Inventory[0].Qty != 2 || len(reply.State.History) != 2 {
			t.Fatalf("incorrect duplicate receipt: %+v", reply)
		}
	}
	now = now.AddDate(0, 1, 0)
	replay, err := s.Spin(ctx, user, id(2), false)
	check(t, err)
	if replay.Receipt.RequestID != id(2) || replay.State.Phase != Gallery || replay.State.Flakes != 0 ||
		replay.State.Inventory[0].Qty != 2 {
		t.Fatalf("gallery receipt changed: %+v", replay)
	}
	_, err = s.Spin(ctx, user, id(3), false)
	wantError(t, err, ErrClosed)
}

func TestNewYearDecorRewards(t *testing.T) {
	ctx := context.Background()
	roll := 60
	s, st, user := fixture(t, Config{
		Now: func() time.Time { return time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC) },
		Draw: func(bound int) (int, error) {
			if bound == 100 {
				return roll, nil
			}
			return bound - 1, nil
		},
	})
	start, err := s.Enroll(ctx, user)
	check(t, err)
	if start.UnlockedDecor != defaultDecor || start.Layout.Decor == nil || *start.Layout.Decor != defaultDecor {
		t.Fatalf("unexpected starter decor: %+v", start)
	}
	all := int64(allDecor)
	layout := Layout{Background: "dusk", Placements: []Placement{}, Decor: &all}
	_, err = s.SaveLayout(ctx, user, layout)
	wantError(t, err, ErrNotOwned)
	check(t, expectOne(st.Queries().CreditNYFlakes(ctx, db.CreditNYFlakesParams{Season: Season, UserID: user, Amount: 24})))
	for i, entry := range []struct {
		roll int
		item string
		mask int64
	}{
		{60, "scene-gifts", 3}, {85, "scene-snowman", 7}, {97, "scene-deer", 15},
	} {
		roll = entry.roll
		id := fmt.Sprintf("f2d19398-48d3-4c89-a3a6-%012d", i)
		result, err := s.Spin(ctx, user, id, true)
		check(t, err)
		if result.Receipt.ItemID != entry.item || result.Receipt.Duplicate || result.State.UnlockedDecor != entry.mask ||
			len(result.State.Inventory) != 0 || *result.State.Layout.Decor != defaultDecor {
			t.Fatalf("decor reward %s: %+v", entry.item, result)
		}
	}
	saved, err := s.SaveLayout(ctx, user, layout)
	check(t, err)
	if saved.Layout.Decor == nil || *saved.Layout.Decor != all {
		t.Fatalf("earned decorations were not saved: %+v", saved.Layout)
	}
	const duplicateID = "f2d19398-48d3-4c89-a3a6-000000000003"
	for _, includeDecor := range []bool{true, false} {
		reply, err := s.Spin(ctx, user, duplicateID, includeDecor)
		check(t, err)
		if reply.Receipt.ItemID != "clock-midnight" || reply.Receipt.Duplicate ||
			reply.Receipt.Refund != 0 || reply.State.Flakes != 0 || len(reply.State.Inventory) != 1 {
			t.Fatalf("owned decor appeared in the reward pool: %+v", reply)
		}
	}
}

func TestLayoutAndTreeProjection(t *testing.T) {
	ctx := context.Background()
	s, _, user := fixture(t, Config{Now: func() time.Time { return time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC) }})
	empty, err := s.Tree(ctx, user)
	check(t, err)
	if empty.Tree != nil {
		t.Fatal("unplayed tree is not null")
	}
	enrolled, err := s.Enroll(ctx, user)
	check(t, err)
	if enrolled.GrowthDays != 31 || !slices.Equal(enrolled.UnlockedBackgrounds, []string{"dusk", "aurora"}) {
		t.Fatalf("new player cannot decorate the full scene: %+v", enrolled)
	}
	decor := int64(0)
	firstLayout, err := s.SaveLayout(ctx, user, Layout{Background: "aurora", Placements: []Placement{}, Decor: &decor})
	check(t, err)
	_, err = s.Claim(ctx, user, "2026-12-01")
	check(t, err)

	point := Placement{ItemID: "ball-red", X: 523, Y: 140, Scale: 100}
	for _, p := range []Placement{
		{X: 903, Y: 650, Scale: 100}, {X: 81, Y: 650, Scale: 100},
		{X: 500, Y: 49, Scale: 100}, {X: 500, Y: 951, Scale: 100},
		{X: 500, Y: 0, Scale: 100},
		{X: 500, Y: 140, Scale: 59}, {X: 500, Y: 140, Scale: 141},
		{X: 500, Y: 140, Scale: 100, Rotation: 46}, {X: 500, Y: 140, Scale: 100, Rotation: -46},
	} {
		p.ItemID = point.ItemID
		_, err := s.SaveLayout(ctx, user, Layout{Background: "dusk", Placements: []Placement{p}})
		wantError(t, err, ErrInvalidLayout)
	}
	_, err = s.SaveLayout(ctx, user, Layout{Version: firstLayout.Layout.Version, Background: "aurora", Placements: []Placement{point, point}})
	wantError(t, err, ErrNotOwned)
	layout := Layout{Version: firstLayout.Layout.Version, Background: "aurora", Placements: []Placement{point}}
	for range 2 {
		state, err := s.SaveLayout(ctx, user, layout)
		check(t, err)
		if state.Layout.Version != 2 || state.Layout.Decor == nil || *state.Layout.Decor != 0 {
			t.Fatalf("legacy layout save replaced saved decor or revision: %+v", state.Layout)
		}
	}
	_, err = s.SaveLayout(ctx, user, Layout{Background: "dusk", Placements: []Placement{}})
	wantError(t, err, ErrLayoutConflict)
	projected, err := s.Tree(ctx, user)
	check(t, err)
	data, err := json.Marshal(projected)
	check(t, err)
	if string(data) != `{"tree":{"growthDays":31,"background":"aurora","placements":[{"itemId":"ball-red","x":523,"y":140,"scale":100,"rotation":0}],"decor":0}}` {
		t.Fatalf("unexpected peer projection: %s", data)
	}
}

func TestCatalogWeightBoundaries(t *testing.T) {
	for _, tc := range []struct {
		roll int
		item string
	}{
		{0, "ball-red"}, {59, "ball-red"}, {60, "ball-glass-house"}, {84, "ball-glass-house"},
		{85, "ball-aurora"}, {96, "ball-aurora"}, {97, "star-topper"}, {99, "star-topper"},
	} {
		s := &Service{draw: func(bound int) (int, error) {
			if bound == 100 {
				return tc.roll, nil
			}
			return 0, nil
		}}
		item, err := s.drawItem(0)
		check(t, err)
		if item != tc.item {
			t.Fatalf("roll %d = %s, want %s", tc.roll, item, tc.item)
		}
	}
	_, err := resolveZone("invalid/zone", "")
	if err == nil || !strings.Contains(err.Error(), "ROSTALK_NEW_YEAR_TZ") {
		t.Fatalf("invalid zone diagnostic = %v", err)
	}
}

func TestPlacementsCap(t *testing.T) {
	ctx := context.Background()
	now := func() time.Time { return time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC) }
	placements := make([]Placement, 0, 99+1)
	for i := range 99 + 1 {
		placements = append(placements, Placement{ItemID: "ball-red", X: 500, Y: int64(100 + 5*i), Scale: 100})
	}

	unlimited, st, peer := fixture(t, Config{Now: now})
	state, err := unlimited.Enroll(ctx, peer)
	check(t, err)
	if state.MaxPlacements != 0 {
		t.Fatalf("lifted cap = %d", state.MaxPlacements)
	}
	for range 99 + 1 {
		check(t, expectOne(st.Queries().IncrementNYInventory(ctx, db.IncrementNYInventoryParams{Season: Season, UserID: peer, Item: "ball-red"})))
	}
	saved, err := unlimited.SaveLayout(ctx, peer, Layout{Background: "dusk", Placements: placements})
	check(t, err)
	if len(saved.Layout.Placements) != len(placements) {
		t.Fatalf("lifted cap kept %d of %d placements", len(saved.Layout.Placements), len(placements))
	}
}

func TestTradeAtomicConsentAndRetry(t *testing.T) {
	ctx := context.Background()
	s, st, a := fixture(t, Config{Now: func() time.Time { return time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC) }})
	key := make([]byte, 32)
	key[0] = 1
	peer, err := st.UpsertUser(ctx, key, "peer", time.Time{})
	check(t, err)
	b := peer.ID
	for _, user := range []int64{a, b} {
		_, err = s.Enroll(ctx, user)
		check(t, err)
	}
	add := func(id int64, item string) {
		check(t, expectOne(st.Queries().IncrementNYInventory(ctx, db.IncrementNYInventoryParams{Season: Season, UserID: id, Item: item})))
	}
	add(a, "ball-red")
	add(b, "ball-blue")
	req := TradeRequest{ID: "3695295e-cd40-4bab-a541-a40462451100", Action: "offer", Peer: b, Offered: "ball-red", Wanted: "ball-blue"}
	_, err = s.Trade(ctx, a, req)
	check(t, err)
	_, err = s.Trade(ctx, a, req)
	check(t, err)
	state, err := s.Me(ctx, b)
	check(t, err)
	if len(state.Trades) != 1 || !state.Trades[0].Incoming {
		t.Fatal(state.Trades)
	}
	req.Action = "accept"
	_, err = s.Trade(ctx, a, req)
	wantError(t, err, ErrInvalidRequest)
	req.Peer = a
	_, err = s.SaveLayout(ctx, b, Layout{Background: "dusk", Placements: []Placement{{ItemID: "ball-blue", X: 500, Y: 500, Scale: 100}}})
	check(t, err)
	_, err = s.Trade(ctx, b, req)
	wantError(t, err, ErrNotOwned)
	state, err = s.Me(ctx, a)
	check(t, err)
	if !slices.Equal(state.Inventory, []Item{{ItemID: "ball-red", Qty: 1}}) {
		t.Fatal("partial exchange", state.Inventory)
	}
	add(b, "ball-blue")
	for range 2 {
		_, err = s.Trade(ctx, b, req)
		check(t, err)
	}
	state, err = s.Me(ctx, a)
	check(t, err)
	if len(state.Trades) != 0 || !slices.Equal(state.Inventory, []Item{{ItemID: "ball-blue", Qty: 1}}) {
		t.Fatal(state)
	}
	state, err = s.Me(ctx, b)
	check(t, err)
	if len(state.Layout.Placements) != 1 || len(state.Inventory) != 2 {
		t.Fatal(state)
	}
}
