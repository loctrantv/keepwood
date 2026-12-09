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
	{ID: "xuan-thuy-mangrove", File: "xuan-thuy-mangrove.geojson", Name: "Xuan Thuy mangroves, Vietnam (intact control)",
		Note: "Mangrove belt of Xuan Thuy National Park (Ramsar site, Red River delta). OSM boundary trimmed to dry-season forest cover, so tidal flats and ponds are left out. Expected: Verified Intact."},
	{ID: "altamira-loss", File: "altamira-loss.geojson", Name: "Altamira clearing, Brazil (loss control)",
		Note: "Forest around INPE DETER alert 26204 (clear-cut, 3.28 km2, seen 2026-08-05), outlined on 2025 forest cover. Expected: Needs Review from mid 2026."},
}
