package newyear

import (
	"context"
	"slices"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

func (s *Service) SaveLayout(ctx context.Context, user int64, layout Layout) (State, error) {
	if layout.Version < 0 || (layout.Background != "dusk" && layout.Background != "aurora") || layout.Placements == nil {
		return State{}, ErrInvalidRequest
	}
	if layout.Decor != nil && (*layout.Decor < 0 || *layout.Decor > allDecor) {
		return State{}, ErrInvalidLayout
	}
	if s.maxPlacements > 0 && int64(len(layout.Placements)) > s.maxPlacements {
		return State{}, ErrInvalidLayout
	}
	top := false
	items, err := s.ListCatalog(ctx)
	if err != nil {
		return State{}, err
	}
	for _, p := range layout.Placements {
		if !slices.ContainsFunc(items, func(item CatalogItem) bool { return item.ID == p.ItemID }) {
			return State{}, ErrInvalidRequest
		}
		if !fitsCrown(p) {
			return State{}, ErrInvalidLayout
		}
		if p.Y == 0 {
			if top {
				return State{}, ErrInvalidLayout
			}
			top = true
		}
	}
	result, err := s.mutate(ctx, user, func(q *db.Queries, _ time.Time) error {
		return saveLayout(ctx, q, user, layout)
	})
	return result, eventError("save layout", err)
}

// Crown silhouette from tree-base.webp in 50-unit steps, mirrored in placement.ts.
var crownEdges = [...][2]int64{
	{447, 571}, {423, 617}, {340, 641}, {315, 672}, {345, 732},
	{251, 674}, {193, 795}, {240, 720}, {190, 850}, {125, 778},
	{162, 867}, {90, 811}, {82, 902}, {167, 844}, {56, 937},
	{83, 865}, {55, 891}, {15, 975}, {80, 894},
}

func fitsCrown(p Placement) bool {
	if p.Scale < 60 || p.Scale > 140 || p.Rotation < -45 || p.Rotation > 45 {
		return false
	}
	if p.Y == 0 {
		return p.ItemID == starTopper && p.X == 500
	}
	if p.Y < 50 || p.Y > 950 {
		return false
	}
	index, remainder := (p.Y-50)/50, (p.Y-50)%50
	from := crownEdges[index]
	to := crownEdges[min(int64(len(crownEdges)-1), index+1)]
	left := (from[0]*(50-remainder) + to[0]*remainder) / 50
	right := (from[1]*(50-remainder) + to[1]*remainder) / 50
	return p.X >= left && p.X <= right
}

func saveLayout(ctx context.Context, q *db.Queries, user int64, layout Layout) error {
	player, err := q.GetNYPlayer(ctx, db.GetNYPlayerParams{Season: Season, UserID: user})
	if err != nil {
		return err
	}
	current, err := listPlacements(ctx, q, user)
	if err != nil {
		return err
	}
	decor := player.Decor
	if layout.Decor != nil {
		decor = *layout.Decor
	}
	if player.Background == layout.Background && decor == player.Decor && slices.Equal(current, layout.Placements) {
		return nil
	}
	if player.LayoutVersion != layout.Version {
		return ErrLayoutConflict
	}
	inventory, err := q.ListNYInventory(ctx, db.ListNYInventoryParams{Season: Season, UserID: user})
	if err != nil {
		return err
	}
	remaining := make(map[string]int64, len(inventory))
	unlocked := int64(defaultDecor)
	for _, item := range inventory {
		remaining[item.Item] = item.Qty
		unlocked |= decorBit(item.Item)
	}
	if decor&^unlocked != 0 {
		return ErrNotOwned
	}
	for _, p := range layout.Placements {
		if remaining[p.ItemID] <= 0 {
			return ErrNotOwned
		}
		remaining[p.ItemID]--
	}
	rows, err := q.UpdateNYLayout(ctx, db.UpdateNYLayoutParams{Season: Season, UserID: user, Background: layout.Background, Decor: decor, LayoutVersion: layout.Version})
	if err != nil {
		return err
	}
	if rows == 0 {
		return ErrLayoutConflict
	}
	if err := q.ClearNYLayout(ctx, db.ClearNYLayoutParams{Season: Season, UserID: user}); err != nil {
		return err
	}
	for slot, p := range layout.Placements {
		if err := expectOne(q.AddNYPlacement(ctx, db.AddNYPlacementParams{
			Season: Season, UserID: user, Slot: int64(slot), Item: p.ItemID,
			X: p.X, Y: p.Y, Scale: p.Scale, Rotation: p.Rotation,
		})); err != nil {
			return err
		}
	}
	return nil
}

func listPlacements(ctx context.Context, q *db.Queries, user int64) ([]Placement, error) {
	rows, err := q.ListNYLayout(ctx, db.ListNYLayoutParams{Season: Season, UserID: user})
	if err != nil {
		return nil, err
	}
	placements := make([]Placement, 0, len(rows))
	for _, row := range rows {
		placements = append(placements, Placement{ItemID: row.Item, X: row.X, Y: row.Y, Scale: row.Scale, Rotation: row.Rotation})
	}
	return placements, nil
}
