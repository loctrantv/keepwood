package geo

import (
	"encoding/json"
	"testing"
)

func TestNormalizePolygonAndFeature(t *testing.T) {
	poly := `{"type":"Polygon","coordinates":[[[106.8,10.5],[106.9,10.5],[106.9,10.6],[106.8,10.6],[106.8,10.5]]]}`
	g, ha, err := Normalize(json.RawMessage(poly))
	if err != nil {
		t.Fatalf("polygon failed: %v", err)
	}
	if ha < 10000 || ha > 13000 {
		t.Fatalf("unexpected area: %.2f ha", ha)
	}
	fc := `{"type":"FeatureCollection","features":[{"type":"Feature","geometry":` + poly + `}]}`
	g2, ha2, err := Normalize(json.RawMessage(fc))
	if err != nil {
		t.Fatalf("feature collection failed: %v", err)
	}
	if ha != ha2 || string(g) != string(g2) {
		t.Fatalf("normalized output mismatch: %v vs %v", ha, ha2)
	}
}

func TestNormalizeRejectsInvalid(t *testing.T) {
	cases := []string{
		`not json`,
		`{"type":"Point","coordinates":[0,0]}`,
		`{"type":"Polygon","coordinates":[[[0,0],[1,0],[0,0]]]}`,
		`{"type":"Polygon","coordinates":[[[200,0],[201,0],[201,1],[200,0]]]}`,
	}
	for _, c := range cases {
		if _, _, err := Normalize(json.RawMessage(c)); err == nil {
			t.Fatalf("expected error for %s", c)
		}
	}
}
