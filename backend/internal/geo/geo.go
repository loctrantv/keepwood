// Package geo validates parcel GeoJSON and estimates its area. The worker does the exact checks;
// this only rejects obviously bad input before a job is queued.
package geo

import (
	"encoding/json"
	"errors"
	"math"
)

type geometry struct {
	Type        string          `json:"type"`
	Coordinates json.RawMessage `json:"coordinates"`
	Geometry    *geometry       `json:"geometry"`
	Features    []geometry      `json:"features"`
}

// Normalize accepts a Feature, FeatureCollection (first feature) or bare Polygon/MultiPolygon and
// returns the bare geometry JSON and its approximate area in hectares.
func Normalize(raw json.RawMessage) (json.RawMessage, float64, error) {
	var g geometry
	if err := json.Unmarshal(raw, &g); err != nil {
		return nil, 0, errors.New("invalid GeoJSON")
	}
	switch g.Type {
	case "FeatureCollection":
		if len(g.Features) == 0 || g.Features[0].Geometry == nil {
			return nil, 0, errors.New("empty FeatureCollection")
		}
		g = *g.Features[0].Geometry
	case "Feature":
		if g.Geometry == nil {
			return nil, 0, errors.New("feature without geometry")
		}
		g = *g.Geometry
	}
	var polys [][][][2]float64
	switch g.Type {
	case "Polygon":
		var p [][][2]float64
		if err := json.Unmarshal(g.Coordinates, &p); err != nil {
			return nil, 0, errors.New("bad Polygon coordinates")
		}
		polys = [][][][2]float64{p}
	case "MultiPolygon":
		if err := json.Unmarshal(g.Coordinates, &polys); err != nil {
			return nil, 0, errors.New("bad MultiPolygon coordinates")
		}
	default:
		return nil, 0, errors.New("geometry must be Polygon or MultiPolygon")
	}
	area := 0.0
	for _, p := range polys {
		for i, ring := range p {
			if len(ring) < 4 {
				return nil, 0, errors.New("ring needs at least 4 points")
			}
			for _, pt := range ring {
				if pt[0] < -180 || pt[0] > 180 || pt[1] < -90 || pt[1] > 90 {
					return nil, 0, errors.New("coordinates must be lon/lat (EPSG:4326)")
				}
			}
			a := ringAreaHa(ring)
			if i == 0 {
				area += a
			} else {
				area -= a
			}
		}
	}
	out, _ := json.Marshal(map[string]any{"type": g.Type, "coordinates": g.Coordinates})
	return out, math.Round(area*100) / 100, nil
}

func ringAreaHa(r [][2]float64) float64 {
	lat := 0.0
	for _, p := range r {
		lat += p[1]
	}
	lat /= float64(len(r))
	s := 0.0
	for i := 0; i < len(r)-1; i++ {
		s += r[i][0]*r[i+1][1] - r[i+1][0]*r[i][1]
	}
	deg2 := math.Abs(s) / 2
	km2 := deg2 * 111.32 * 111.32 * math.Cos(lat*math.Pi/180)
	return km2 * 100
}
