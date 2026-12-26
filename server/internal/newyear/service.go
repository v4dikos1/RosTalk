package newyear

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/store"
	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

const dayFormat = "2006-01-02"
const fullTreeGrowthDays = 31 // Selects the full tree in older clients.

type Config struct {
	Zone     string
	ServerTZ string
	Now      func() time.Time
	Draw     func(bound int) (int, error)
}

type Service struct {
	store *store.Store
	zone  *time.Location
	now   func() time.Time
	draw  func(int) (int, error)

	start      time.Time
	end        time.Time
	galleryEnd time.Time
	expiry     time.Time
}

func New(ctx context.Context, st *store.Store, cfg Config) (*Service, error) {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Draw == nil {
		cfg.Draw = secureDraw
	}
	s := &Service{store: st, now: cfg.Now, draw: cfg.Draw}
	err := st.InTx(ctx, func(q *db.Queries) error {
		if _, err := q.LockNYSeason(ctx, Season); err != nil {
			return err
		}
		persisted, err := q.GetNYSeason(ctx, Season)
		exists := err == nil
		var zone *time.Location
		switch {
		case exists:
			zone, err = time.LoadLocation(persisted)
			if err != nil {
				return fmt.Errorf("load persisted season zone %q: %w", persisted, err)
			}
		case errors.Is(err, sql.ErrNoRows):
			zone, err = resolveZone(cfg.Zone, cfg.ServerTZ)
			if err != nil {
				return err
			}
		default:
			return err
		}
		s.zone = zone
		s.start = time.Date(2026, 12, 1, 0, 0, 0, 0, zone)
		s.end = s.start.AddDate(0, 1, 0)
		// The tree stays viewable until January 15 inclusive.
		s.galleryEnd = s.end.AddDate(0, 0, 15)
		s.expiry = s.end.AddDate(0, 1, 0)
		now := s.now()
		if !now.Before(s.expiry) {
			_, err := q.DeleteNYSeason(ctx, Season)
			return err
		}
		if exists || s.phase(now) == Closed {
			return nil
		}
		_, err = q.InsertNYSeason(ctx, db.InsertNYSeasonParams{Season: Season, Zone: zone.String()})
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("initialize New Year season: %w", err)
	}
	return s, nil
}

func resolveZone(configured, serverTZ string) (*time.Location, error) {
	if configured != "" {
		zone, err := time.LoadLocation(configured)
		if configured == "Local" || err != nil {
			return nil, fmt.Errorf("ROSTALK_NEW_YEAR_TZ %q must name an IANA timezone", configured)
		}
		return zone, nil
	}
	if serverTZ != "" && serverTZ != "Local" {
		if zone, err := time.LoadLocation(serverTZ); err == nil {
			return zone, nil
		}
	}
	return time.UTC, nil
}

func (s *Service) phase(now time.Time) Phase {
	switch {
	case now.Before(s.start):
		return Upcoming
	case now.Before(s.end):
		return Active
	case now.Before(s.galleryEnd):
		return Gallery
	default:
		return Closed
	}
}

func (s *Service) Support() Support {
	now := s.now()
	result := Support{APIVersion: APIVersion, Season: Season, Phase: s.phase(now)}
	var end time.Time
	switch result.Phase {
	case Upcoming:
		end = s.start
	case Active:
		end = s.end
	case Gallery:
		end = s.galleryEnd
	}
	if !end.IsZero() {
		// Round up so a client does not refresh before the server switches phase.
		remaining := end.Sub(now)
		result.PhaseEndsInMs = remaining.Milliseconds()
		if remaining%time.Millisecond != 0 {
			result.PhaseEndsInMs++
		}
	}
	return result
}

func (s *Service) Zone() string { return s.zone.String() }

func (s *Service) Me(ctx context.Context, user int64) (result State, err error) {
	err = s.store.InTx(ctx, func(q *db.Queries) error {
		result, err = s.snapshot(ctx, q, user, s.now())
		return err
	})
	return result, eventError("read state", err)
}

func (s *Service) snapshot(ctx context.Context, q *db.Queries, user int64, now time.Time) (State, error) {
	phase := s.phase(now)
	if phase == Closed {
		return State{}, ErrClosed
	}
	local := now.In(s.zone)
	y, m, d := local.Date()
	decor := int64(defaultDecor)
	result := State{
		Season: Season, Phase: phase, Zone: s.Zone(), Day: local.Format(dayFormat),
		NextDayAt: time.Date(y, m, d+1, 0, 0, 0, 0, s.zone).UTC().Format(time.RFC3339),
		Claims:    []Claim{}, WateredDays: []string{}, Inventory: []Item{}, History: []Change{},
		GrowthDays:          fullTreeGrowthDays,
		Layout:              Layout{Background: "dusk", Placements: []Placement{}, Decor: &decor},
		UnlockedBackgrounds: []string{"dusk", "aurora"},
		UnlockedDecor:       defaultDecor,
		WideCrown:           true,
		Trades:              []Trade{},
	}
	player, err := q.GetNYPlayer(ctx, db.GetNYPlayerParams{Season: Season, UserID: user})
	if errors.Is(err, sql.ErrNoRows) {
		return result, nil
	}
	if err != nil {
		return State{}, err
	}
	result.Enrolled, result.Flakes = true, player.Flakes
	trades, err := q.ListNYTrades(ctx, db.ListNYTradesParams{Season: Season, Actor: user})
	if err != nil {
		return State{}, err
	}
	for _, t := range trades {
		peer := t.Recipient
		if t.Recipient == user {
			peer = t.Sender
		}
		result.Trades = append(result.Trades, Trade{ID: t.ID, Peer: peer, Offered: t.Offered, Wanted: t.Wanted, Incoming: t.Recipient == user})
	}
	days, err := q.ListNYClaims(ctx, db.ListNYClaimsParams{Season: Season, UserID: user})
	if err != nil {
		return State{}, err
	}
	for _, day := range days {
		result.Claims = append(result.Claims, Claim{Day: day.Day, ItemID: day.ClaimedItem.String})
	}
	inventory, err := q.ListNYInventory(ctx, db.ListNYInventoryParams{Season: Season, UserID: user})
	if err != nil {
		return State{}, err
	}
	for _, item := range inventory {
		if bit := decorBit(item.Item); bit != 0 {
			result.UnlockedDecor |= bit
			continue
		}
		result.Inventory = append(result.Inventory, Item{ItemID: item.Item, Qty: item.Qty})
	}
	placements, err := listPlacements(ctx, q, user)
	if err != nil {
		return State{}, err
	}
	result.Layout = Layout{Version: player.LayoutVersion, Background: player.Background, Placements: placements, Decor: &player.Decor}
	history, err := q.ListNYLedger(ctx, db.ListNYLedgerParams{Season: Season, UserID: user})
	if err != nil {
		return State{}, err
	}
	for _, entry := range history {
		result.History = append(result.History, Change{Kind: entry.Kind, Delta: entry.Delta, At: time.UnixMilli(entry.UtcMs).UTC().Format(time.RFC3339Nano)})
	}
	return result, nil
}

// Tree returns the public projection. The caller authorizes the target profile.
func (s *Service) Tree(ctx context.Context, target int64) (result TreeResponse, err error) {
	err = s.store.InTx(ctx, func(q *db.Queries) error {
		phase := s.phase(s.now())
		if phase != Active && phase != Gallery {
			return ErrClosed
		}
		player, err := q.GetNYPlayer(ctx, db.GetNYPlayerParams{Season: Season, UserID: target})
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		placements, err := listPlacements(ctx, q, target)
		if err != nil {
			return err
		}
		result.Tree = &Tree{GrowthDays: fullTreeGrowthDays, Background: player.Background, Placements: placements, Decor: player.Decor}
		return nil
	})
	return result, eventError("read tree", err)
}

func eventError(op string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("New Year %s: %w", op, err)
}

func expectOne(rows int64, err error) error {
	if err != nil {
		return err
	}
	if rows != 1 {
		return fmt.Errorf("expected one changed row, got %d", rows)
	}
	return nil
}
