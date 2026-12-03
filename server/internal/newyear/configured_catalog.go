package newyear

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"image"
	_ "image/jpeg"
	"image/png"
	"strings"
	"unicode/utf8"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"

	"github.com/v4dikos1/RosTalk/server/internal/store/db"
)

const CatalogLimit = 200
const CatalogUploadLimit = 2 << 20
const CatalogChanceTotal = 10_000
const catalogChancesKey = "new_year_catalog_chances"

type CatalogChance struct {
	ID             string `json:"id"`
	Weight         int64  `json:"weight"`
	ExpectedWeight int64  `json:"expectedWeight"`
}

type CatalogItem struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Rarity    string `json:"rarity"`
	Weight    int64  `json:"weight"`
	ImageHash string `json:"imageHash,omitempty"`
}

func configuredCatalog(ctx context.Context, q *db.Queries) ([]CatalogItem, bool, error) {
	rows, err := q.ListNYCatalog(ctx)
	if err != nil {
		return nil, false, err
	}
	saved := make(map[string]CatalogItem, len(rows))
	for _, row := range rows {
		saved[row.ItemID] = CatalogItem{row.ItemID, row.Title, row.Rarity, row.Weight, row.ImageHash}
	}
	items := make([]CatalogItem, 0, len(rows)+16)
	weighted := false
	for _, tier := range Catalog() {
		for i, id := range tier.Items {
			weight := int64(tier.Weight * 100 / len(tier.Items))
			if tier.Name == "legendary" {
				weight = [...]int64{25, 137, 138}[i]
			}
			item, overridden := saved[id]
			if !overridden {
				item = CatalogItem{ID: id, Rarity: tier.Name, Weight: weight}
			} else if item.Weight != weight {
				weighted = true
			}
			items = append(items, item)
			delete(saved, id)
		}
	}
	for _, row := range rows {
		if item, custom := saved[row.ItemID]; custom {
			items = append(items, item)
			weighted = weighted || item.Weight > 0
		}
	}
	return items, weighted, nil
}

func (s *Service) ListCatalog(ctx context.Context) ([]CatalogItem, error) {
	items, _, err := configuredCatalog(ctx, s.store.Queries())
	return items, err
}

func (s *Service) CatalogImage(ctx context.Context, hash string) ([]byte, error) {
	return s.store.Queries().GetNYCatalogImage(ctx, hash)
}

func (s *Service) SaveCatalogItem(ctx context.Context, item CatalogItem, content []byte, preserveWeight bool) (CatalogItem, error) {
	item.Title = strings.TrimSpace(item.Title)
	if utf8.RuneCountInString(item.Title) > 100 || item.Weight < 0 || item.Weight > 1_000_000 ||
		(item.Rarity != "common" && item.Rarity != "rare" && item.Rarity != "epic" && item.Rarity != "legendary") {
		return CatalogItem{}, ErrInvalidRequest
	}
	item.ImageHash = ""
	var sprite []byte
	var err error
	if len(content) != 0 {
		sprite, err = catalogSprite(content)
		if err != nil {
			return CatalogItem{}, err
		}
		sum := sha256.Sum256(sprite)
		item.ImageHash = hex.EncodeToString(sum[:])
	}
	create := item.ID == ""
	if create {
		if item.Title == "" || len(sprite) == 0 {
			return CatalogItem{}, ErrInvalidRequest
		}
		var id [12]byte
		if _, err := rand.Read(id[:]); err != nil {
			return CatalogItem{}, err
		}
		item.ID = "custom-" + hex.EncodeToString(id[:])
	}
	err = s.store.InTx(ctx, func(q *db.Queries) error {
		if _, err := q.LockNYSeason(ctx, Season); err != nil {
			return err
		}
		items, _, err := configuredCatalog(ctx, q)
		if err != nil {
			return err
		}
		if create && len(items) >= CatalogLimit {
			return ErrInvalidRequest
		}
		found := create
		total := int64(0)
		for _, current := range items {
			if current.ID != item.ID {
				total += current.Weight
				continue
			}
			found = true
			if preserveWeight {
				item.Weight = current.Weight
			}
			if !knownItem(item.ID) && item.Title == "" {
				return ErrInvalidRequest
			}
			if item.ImageHash == "" {
				item.ImageHash = current.ImageHash
			}
		}
		if !found || total+item.Weight == 0 {
			return ErrInvalidRequest
		}
		return q.PutNYCatalogItem(ctx, db.PutNYCatalogItemParams{
			ItemID: item.ID, Title: item.Title, Rarity: item.Rarity,
			Weight: item.Weight, Image: sprite, ImageHash: item.ImageHash,
		})
	})
	return item, err
}

// SaveCatalogChances commits the complete percentage table under one transaction.
func (s *Service) SaveCatalogChances(ctx context.Context, changes []CatalogChance) ([]CatalogItem, error) {
	if len(changes) == 0 || len(changes) > CatalogLimit {
		return nil, ErrInvalidRequest
	}
	byID := make(map[string]CatalogChance, len(changes))
	var total int64
	for _, change := range changes {
		if _, exists := byID[change.ID]; exists || change.Weight < 0 || change.Weight > CatalogChanceTotal {
			return nil, ErrInvalidRequest
		}
		byID[change.ID] = change
		total += change.Weight
	}
	if total != CatalogChanceTotal {
		return nil, ErrInvalidRequest
	}
	var result []CatalogItem
	err := s.store.InTx(ctx, func(q *db.Queries) error {
		// Take the SQLite write lock before reading weights. This flag also
		// keeps an explicitly saved default table on the weighted draw.
		if err := q.UpsertSetting(ctx, db.UpsertSettingParams{
			Key: catalogChancesKey, Value: "1", UpdatedAt: s.now().Unix(),
		}); err != nil {
			return err
		}
		items, _, err := configuredCatalog(ctx, q)
		if err != nil {
			return err
		}
		if len(items) != len(changes) {
			return ErrCatalogConflict
		}
		for i, item := range items {
			change, ok := byID[item.ID]
			if !ok || change.ExpectedWeight != item.Weight {
				return ErrCatalogConflict
			}
			if change.Weight != item.Weight {
				if err := q.PutNYCatalogItem(ctx, db.PutNYCatalogItemParams{
					ItemID: item.ID, Title: item.Title, Rarity: item.Rarity, Weight: change.Weight,
				}); err != nil {
					return err
				}
				items[i].Weight = change.Weight
			}
		}
		result = items
		return nil
	})
	return result, err
}

func catalogSprite(data []byte) ([]byte, error) {
	if len(data) > CatalogUploadLimit {
		return nil, ErrInvalidRequest
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width < 16 || cfg.Height < 16 || cfg.Width > 2048 || cfg.Height > 2048 {
		return nil, ErrInvalidRequest
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, ErrInvalidRequest
	}
	bounds := src.Bounds()
	crop := image.Rectangle{}
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			_, _, _, alpha := src.At(x, y).RGBA()
			if alpha > 1024 {
				crop = crop.Union(image.Rect(x, y, x+1, y+1))
			}
		}
	}
	if crop.Empty() {
		return nil, ErrInvalidRequest
	}
	const size, inner = 320, 292
	scale := float64(inner) / float64(max(crop.Dx(), crop.Dy()))
	w, h := max(1, int(float64(crop.Dx())*scale)), max(1, int(float64(crop.Dy())*scale))
	x, y := (size-w)/2, 14
	sprite := image.NewNRGBA(image.Rect(0, 0, size, size))
	draw.CatmullRom.Scale(sprite, image.Rect(x, y, x+w, y+h), src, crop, draw.Over, nil)
	var out bytes.Buffer
	if err := png.Encode(&out, sprite); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func (s *Service) drawCatalog(ctx context.Context, q *db.Queries, decor int64) (string, error) {
	items, configured, err := configuredCatalog(ctx, q)
	if err != nil {
		return "", err
	}
	if !configured {
		_, err := q.GetSetting(ctx, catalogChancesKey)
		if errors.Is(err, sql.ErrNoRows) {
			return s.drawItem(decor)
		}
		if err != nil {
			return "", err
		}
	}
	for _, reward := range []CatalogItem{
		{ID: "scene-gifts", Weight: 500}, {ID: "scene-snowman", Weight: 300}, {ID: "scene-deer", Weight: 92},
	} {
		if decor&decorBit(reward.ID) != 0 {
			items = append(items, reward)
		}
	}
	total := 0
	for _, item := range items {
		total += int(item.Weight)
	}
	ticket, err := s.boundedDraw(total)
	if err != nil {
		return "", err
	}
	for _, item := range items {
		if ticket < int(item.Weight) {
			return item.ID, nil
		}
		ticket -= int(item.Weight)
	}
	return "", ErrInvalidRequest
}
