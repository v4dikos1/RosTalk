package newyear

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

type Trade struct {
	ID       string `json:"id"`
	Peer     int64  `json:"peer"`
	Offered  string `json:"offered"`
	Wanted   string `json:"wanted"`
	Incoming bool   `json:"incoming"`
}

type TradeRequest struct {
	ID      string `json:"id"`
	Action  string `json:"action"`
	Peer    int64  `json:"peer"`
	Offered string `json:"offered"`
	Wanted  string `json:"wanted"`
}

// Trade never reserves items. A player may decorate the tree while an offer
// is outstanding. Acceptance rechecks both inventories under the write lock.
func (s *Service) Trade(ctx context.Context, user int64, req TradeRequest) (State, error) {
	if !spinID.MatchString(req.ID) || req.Peer <= 0 || req.Peer == user {
		return State{}, ErrInvalidRequest
	}
	result, err := s.mutate(ctx, user, func(q *db.Queries, now time.Time) error {
		row, err := q.GetNYTrade(ctx, db.GetNYTradeParams{Season: Season, ID: req.ID})
		if errors.Is(err, sql.ErrNoRows) && req.Action == "offer" {
			return offer(ctx, q, user, req, now)
		}
		if errors.Is(err, sql.ErrNoRows) {
			return ErrInvalidRequest
		}
		if err != nil {
			return err
		}
		incoming := row.Recipient == user && row.Sender == req.Peer
		outgoing := row.Sender == user && row.Recipient == req.Peer
		if !incoming && !outgoing {
			return ErrInvalidRequest
		}
		switch req.Action {
		case "offer":
			if outgoing && row.Offered == req.Offered && row.Wanted == req.Wanted {
				return nil
			}
			return ErrInvalidRequest
		case "accept":
			if !incoming || row.Status == "closed" {
				return ErrInvalidRequest
			}
			if row.Status == "accepted" {
				return nil
			}
			if err := transfer(ctx, q, row.Sender, user, row.Offered); err != nil {
				return err
			}
			if err := transfer(ctx, q, user, row.Sender, row.Wanted); err != nil {
				return err
			}
			row.Status = "accepted"
		case "close":
			if row.Status != "pending" {
				return nil
			}
			row.Status = "closed"
		default:
			return ErrInvalidRequest
		}
		return expectOne(q.ResolveNYTrade(ctx, db.ResolveNYTradeParams{ID: req.ID, Season: Season, Status: row.Status}))
	})
	return result, eventError("trade", err)
}

func offer(ctx context.Context, q *db.Queries, user int64, r TradeRequest, now time.Time) error {
	if r.Offered == r.Wanted || decorBit(r.Offered) != 0 || decorBit(r.Wanted) != 0 {
		return ErrInvalidRequest
	}
	items, _, err := configuredCatalog(ctx, q)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(items, func(i CatalogItem) bool { return i.ID == r.Wanted }) {
		return ErrInvalidRequest
	}
	if _, err = q.GetNYPlayer(ctx, db.GetNYPlayerParams{Season: Season, UserID: r.Peer}); errors.Is(err, sql.ErrNoRows) {
		return ErrNotEnrolled
	} else if err != nil {
		return err
	}
	if err = freeCopy(ctx, q, user, r.Offered); err != nil {
		return err
	}
	// Bound open offers per sender, and allow only one per pair.
	trades, err := q.ListNYTrades(ctx, db.ListNYTradesParams{Season: Season, Actor: user})
	if err != nil {
		return err
	}
	count := 0
	for _, t := range trades {
		if t.Sender == user {
			count++
		}
	}
	if count >= 12 {
		return ErrTradeConflict
	}
	n, err := q.OfferNYTrade(ctx, db.OfferNYTradeParams{ID: r.ID, Season: Season, Sender: user, Recipient: r.Peer, Offered: r.Offered, Wanted: r.Wanted, CreatedMs: now.UnixMilli()})
	if err == nil && n == 0 {
		return ErrTradeConflict
	}
	return err
}

func freeCopy(ctx context.Context, q *db.Queries, user int64, item string) error {
	free, err := q.NYFreeCopies(ctx, db.NYFreeCopiesParams{Season: Season, UserID: user, Item: item})
	if errors.Is(err, sql.ErrNoRows) || err == nil && free < 1 {
		return ErrNotOwned
	}
	return err
}

func transfer(ctx context.Context, q *db.Queries, from, to int64, item string) error {
	if err := freeCopy(ctx, q, from, item); err != nil {
		return err
	}
	n, err := q.DeleteNYLastCopy(ctx, db.DeleteNYLastCopyParams{Season: Season, UserID: from, Item: item})
	if err != nil {
		return err
	}
	if n == 0 {
		if err := expectOne(q.DecrementNYCopies(ctx, db.DecrementNYCopiesParams{Season: Season, UserID: from, Item: item})); err != nil {
			return err
		}
	}
	return expectOne(q.IncrementNYInventory(ctx, db.IncrementNYInventoryParams{Season: Season, UserID: to, Item: item}))
}
