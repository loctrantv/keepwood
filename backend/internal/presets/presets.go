// Package presets holds the two control parcels seeded on startup.
package presets

import "embed"

//go:embed *.geojson
var FS embed.FS

type Preset struct {
	ID, File, Name, Note string
}

var All = []Preset{
	{ID: "tapajos-intact", File: "tapajos-intact.geojson", Name: "Tapajos National Forest (intact control)",
		Note: "Interior block of Floresta Nacional do Tapajos, Para. Expected: Verified Intact."},
	{ID: "altamira-loss", File: "altamira-loss.geojson", Name: "Altamira clearing (loss control)",
		Note: "INPE DETER alert 26204 (clear-cut, 3.28 km2, seen 2026-08-05). Expected: Needs Review for Aug-Sep 2026."},
}
