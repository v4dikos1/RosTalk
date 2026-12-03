package newyear

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/png"
	"testing"
	"time"

	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

func TestCustomCatalogDropPlacementAndDisable(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	service, _, user := fixture(t, Config{
		Zone: "UTC", Now: func() time.Time { return now },
		Draw: func(bound int) (int, error) { return bound - 1, nil },
	})
	sprite := image.NewNRGBA(image.Rect(0, 0, 32, 32))
	sprite.SetNRGBA(10, 10, color.NRGBA{255, 0, 0, 255})
	var source bytes.Buffer
	check(t, png.Encode(&source, sprite))
	custom, err := service.SaveCatalogItem(ctx, CatalogItem{Title: "Custom ornament", Rarity: "epic", Weight: 1}, source.Bytes(), false)
	check(t, err)
	if len(custom.ImageHash) != 64 || custom.ID == "" {
		t.Fatalf("invalid uploaded item: %+v", custom)
	}
	stored, err := service.CatalogImage(ctx, custom.ImageHash)
	check(t, err)
	cfg, err := png.DecodeConfig(bytes.NewReader(stored))
	check(t, err)
	if cfg.Width != 320 || cfg.Height != 320 {
		t.Fatalf("catalogue image size = %dx%d", cfg.Width, cfg.Height)
	}

	_, err = service.Enroll(ctx, user)
	check(t, err)
	claim, err := service.Claim(ctx, user, "2026-12-03")
	check(t, err)
	if claim.ItemID != custom.ID {
		t.Fatalf("claimed %q, want %q", claim.ItemID, custom.ID)
	}
	custom.Weight = 0
	custom.Rarity = "rare"
	saved, err := service.SaveCatalogItem(ctx, custom, nil, false)
	check(t, err)
	if saved.ImageHash != custom.ImageHash || saved.Rarity != "rare" {
		t.Fatalf("metadata update must keep the image: %+v", saved)
	}
	layout := claim.State.Layout
	layout.Placements = []Placement{{ItemID: custom.ID, X: 500, Y: 600, Scale: 100}}
	_, err = service.SaveLayout(ctx, user, layout)
	check(t, err)
	now = now.Add(24 * time.Hour)
	next, err := service.Claim(ctx, user, "2026-12-04")
	check(t, err)
	if next.ItemID == custom.ID {
		t.Fatal("disabled item was drawn again")
	}
}

func TestCatalogChanceTableRejectsConflictsAtomically(t *testing.T) {
	ctx := context.Background()
	service, _, _ := fixture(t, Config{Zone: "UTC"})
	items, err := service.ListCatalog(ctx)
	check(t, err)
	changes := make([]CatalogChance, len(items))
	for i, item := range items {
		changes[i] = CatalogChance{ID: item.ID, Weight: item.Weight, ExpectedWeight: item.Weight}
	}
	changes[0].Weight = 1234
	changes[1].Weight -= 234
	changes[len(changes)-1].ExpectedWeight++
	_, err = service.SaveCatalogChances(ctx, changes)
	wantError(t, err, ErrCatalogConflict)
	persisted, err := service.ListCatalog(ctx)
	check(t, err)
	if persisted[0].Weight != items[0].Weight {
		t.Fatal("the conflict committed part of the table")
	}
	changes[len(changes)-1].ExpectedWeight--
	saved, err := service.SaveCatalogChances(ctx, changes)
	check(t, err)
	if saved[0].Weight != 1234 || saved[1].Weight != 766 || saved[2].Weight != items[2].Weight {
		t.Fatalf("unexpected saved chances: %+v", saved[:3])
	}
	first := saved[0]
	first.Weight = 9999
	updated, err := service.SaveCatalogItem(ctx, first, nil, true)
	check(t, err)
	if updated.Weight != 1234 {
		t.Fatal("metadata save changed a probability")
	}
}

func TestSavedDefaultCatalogChancesUseWeightedDraw(t *testing.T) {
	ctx := context.Background()
	const eligibleDecor = 2 | 4 | 8
	service, st, _ := fixture(t, Config{
		Zone: "UTC",
		Draw: func(bound int) (int, error) {
			if bound != 10892 {
				t.Fatalf("draw bound = %d, want weights plus scene prizes", bound)
			}
			return 6625, nil // The first ticket for bell-gold.
		},
	})
	items, err := service.ListCatalog(ctx)
	check(t, err)
	changes := make([]CatalogChance, len(items))
	for i, item := range items {
		changes[i] = CatalogChance{ID: item.ID, Weight: item.Weight, ExpectedWeight: item.Weight}
	}
	assertWeighted := func() {
		t.Helper()
		check(t, st.InTx(ctx, func(q *db.Queries) error {
			item, err := service.drawCatalog(ctx, q, eligibleDecor)
			check(t, err)
			if item != "bell-gold" {
				t.Fatalf("drew %q, want bell-gold", item)
			}
			return nil
		}))
	}
	_, err = service.SaveCatalogChances(ctx, changes)
	check(t, err)
	assertWeighted()

	changes[0].Weight++
	changes[1].Weight--
	_, err = service.SaveCatalogChances(ctx, changes)
	check(t, err)
	changes[0].ExpectedWeight, changes[0].Weight = changes[0].Weight, changes[0].ExpectedWeight
	changes[1].ExpectedWeight, changes[1].Weight = changes[1].Weight, changes[1].ExpectedWeight
	_, err = service.SaveCatalogChances(ctx, changes)
	check(t, err)
	assertWeighted()
}

func TestConcurrentCatalogChanceTablesRejectStaleWriter(t *testing.T) {
	ctx := context.Background()
	service, _, _ := fixture(t, Config{Zone: "UTC"})
	items, err := service.ListCatalog(ctx)
	check(t, err)
	initial := make([]CatalogChance, len(items))
	for i, item := range items {
		initial[i] = CatalogChance{ID: item.ID, Weight: item.Weight, ExpectedWeight: item.Weight}
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, shift := range []int64{1, 2} {
		changes := append([]CatalogChance(nil), initial...)
		changes[0].Weight += shift
		changes[1].Weight -= shift
		go func() {
			<-start
			_, err := service.SaveCatalogChances(ctx, changes)
			results <- err
		}()
	}
	close(start)
	saved, conflicts := 0, 0
	for range 2 {
		switch err := <-results; {
		case err == nil:
			saved++
		case errors.Is(err, ErrCatalogConflict):
			conflicts++
		default:
			t.Fatalf("unexpected write error: %v", err)
		}
	}
	if saved != 1 || conflicts != 1 {
		t.Fatalf("got %d saved tables and %d conflicts", saved, conflicts)
	}
}
