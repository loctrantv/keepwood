// Package presets holds the control parcels seeded on startup.
//
// Boundaries come from OpenStreetMap (protected areas) or from a public alert, then are trimmed to the
// forest that Sentinel-2 sees in the dry season (worker/tools/forest_outline.py). They are approximate.
package presets

import "embed"

//go:embed *.geojson
var FS embed.FS

type Preset struct {
	ID, File, Name, Note string
}

var All = []Preset{
	{ID: "can-gio-mangrove", File: "can-gio-mangrove.geojson", Name: "Can Gio mangroves, Vietnam (intact control)",
		Note: "Mangrove forest of the Can Gio Mangrove Biosphere Reserve (UNESCO, Ho Chi Minh City). OSM boundary trimmed to dry-season forest cover. Expected: Verified Intact."},
	{ID: "u-minh-thuong-peat", File: "u-minh-thuong-peat.geojson", Name: "U Minh Thuong peat forest, Vietnam (intact control)",
		Note: "Melaleuca forest on peat in U Minh Thuong National Park (Mekong Delta), ringed by canals and rice fields. OSM boundary trimmed to dry-season forest cover. Expected: Verified Intact."},
	{ID: "leuweung-sancang", File: "leuweung-sancang.geojson", Name: "Leuweung Sancang forest, Indonesia (intact control)",
		Note: "Lowland coastal forest of the Leuweung Sancang nature reserve (Garut, south coast of West Java), surrounded by plantations and farmland. OSM boundary trimmed to dry-season forest cover. Expected: Verified Intact."},
	{ID: "altamira-loss", File: "altamira-loss.geojson", Name: "Altamira clearing, Brazil (loss control)",
		Note: "Forest around INPE DETER alert 26215 (clear-cut, 3.28 km2, seen 2026-08-05): the alert polygon buffered 450 m and smoothed. Expected: Needs Review from mid 2026."},
}
