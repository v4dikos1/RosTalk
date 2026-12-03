package newyear

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"testing"
	"time"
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
	custom, err := service.SaveCatalogItem(ctx, CatalogItem{Title: "Custom ornament", Rarity: "epic", Weight: 1}, source.Bytes())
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
	saved, err := service.SaveCatalogItem(ctx, custom, nil)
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
