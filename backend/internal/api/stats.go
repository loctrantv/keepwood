package api

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"keepwood/backend/internal/store"
)

// GET /api/stats: one aggregate for the impact dashboard, cached for a few seconds.

type assetAmount struct {
	Asset  string  `json:"asset"`
	Amount float64 `json:"amount"`
}

type monthRow struct {
	Month         string `json:"month"` // YYYY-MM of the period start
	Paid          int    `json:"paid"`
	RefundedLoss  int    `json:"refunded_loss"`
	RefundedCloud int    `json:"refunded_cloud"`
	Failed        int    `json:"failed"`
	InProgress    int    `json:"in_progress"`
}

type matrixCell struct {
	Month    string   `json:"month"`
	PeriodID string   `json:"period_id"`
	State    string   `json:"state"`
	Result   string   `json:"result,omitempty"`
	Source   string   `json:"source,omitempty"` // optical | radar | none
	LossHa   *float64 `json:"loss_ha,omitempty"`
	Amount   float64  `json:"amount"`
	Asset    string   `json:"asset"`
}

type matrixRow struct {
	ParcelID string        `json:"parcel_id"`
	Name     string        `json:"name"`
	Kind     string        `json:"kind"`
	AreaHa   float64       `json:"area_ha"`
	ForestHa *float64      `json:"forest_ha,omitempty"` // largest baseline forest seen
	StockT   *float64      `json:"stock_tco2e,omitempty"`
	Cells    []*matrixCell `json:"cells"` // one per month in Stats.Months, nil where no period
}

type latency struct {
	N      int     `json:"n"`
	Median float64 `json:"median_s"`
	P90    float64 `json:"p90_s"`
	Min    float64 `json:"min_s"`
	Max    float64 `json:"max_s"`
}

type anchorRow struct {
	AnalysisID  string `json:"analysis_id"`
	ParcelID    string `json:"parcel_id"`
	ParcelName  string `json:"parcel_name"`
	PeriodStart string `json:"period_start"`
	PeriodEnd   string `json:"period_end"`
	Result      string `json:"result"`
	Bundle      string `json:"bundle_sha256"`
	AnchorTx    string `json:"anchor_tx"`
	ExplorerTx  string `json:"explorer_tx"`
	At          string `json:"at"`
}

type stats struct {
	GeneratedAt string `json:"generated_at"`
	Parcels     struct {
		Total    int     `json:"total"`
		Preset   int     `json:"preset"`
		User     int     `json:"user"`
		AreaHa   float64 `json:"area_ha"`
		ForestHa float64 `json:"forest_ha"` // per parcel the largest baseline forest seen, summed
	} `json:"parcels"`
	Periods struct {
		Total         int `json:"total"`
		Paid          int `json:"paid"`
		RefundedLoss  int `json:"refunded_loss"`
		RefundedCloud int `json:"refunded_cloud"`
		Failed        int `json:"failed"`
		InProgress    int `json:"in_progress"`
		OwnNode       int `json:"own_node"`
	} `json:"periods"`
	PaidOut  []assetAmount `json:"paid_out"`
	Refunded []assetAmount `json:"refunded"`
	Sources  struct {
		Optical int `json:"optical"`
		Radar   int `json:"radar"`
		None    int `json:"none"`
	} `json:"sources"`
	Analyses struct {
		Done     int `json:"done"`
		Anchored int `json:"anchored"`
	} `json:"analyses"`
	Carbon struct {
		StockTCO2e   float64 `json:"stock_tco2e"`   // per parcel the largest estimate seen, summed
		EmittedTCO2e float64 `json:"emitted_tco2e"` // flagged periods only
	} `json:"carbon"`
	Latency struct {
		// anchored → settled, paid periods only: how long the Fiber release takes once evidence is on CKB
		Release latency `json:"release"`
		// anchored → refunded: how long a refund takes once evidence is on CKB
		Refund latency `json:"refund"`
		// funds_held → settled/refunded: payment locked until it lands, including the satellite check
		Lock latency `json:"lock"`
	} `json:"latency"`
	Escrow struct {
		Count       int     `json:"count"`
		Active      int     `json:"active"`
		LockedCKB   float64 `json:"locked_ckb"`
		ReleasedCKB float64 `json:"released_ckb"`
		Tranches    int     `json:"tranches"`
		Months      int     `json:"months"`
	} `json:"escrow"`
	Months  []string    `json:"months"`
	Monthly []*monthRow `json:"monthly"`
	Matrix  []matrixRow `json:"matrix"`
	Anchors []anchorRow `json:"anchors"`
}

var statsCache struct {
	sync.Mutex
	at  time.Time
	val *stats
}

func invalidateStatsCache() {
	statsCache.Lock()
	statsCache.val = nil
	statsCache.Unlock()
}

func (a *API) stats(w http.ResponseWriter, r *http.Request) {
	statsCache.Lock()
	defer statsCache.Unlock()
	if statsCache.val == nil || time.Since(statsCache.at) > 10*time.Second {
		s, err := a.buildStats(r.Context())
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		statsCache.val, statsCache.at = s, time.Now()
	}
	writeJSON(w, 200, statsCache.val)
}

// evidenceSource: which sensor carried the decision.
func evidenceSource(an *store.Analysis) string {
	switch {
	case an.Result == "cloud_gap":
		return "none"
	case an.Result == "verified_intact_radar", strings.HasPrefix(an.Reason, "Sentinel-1"):
		return "radar"
	}
	return "optical"
}

func pct(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	i := int(p*float64(len(sorted)-1) + 0.5)
	return sorted[i]
}

func summarizeLatency(v []float64) latency {
	if len(v) == 0 {
		return latency{}
	}
	sort.Float64s(v)
	return latency{N: len(v), Median: pct(v, 0.5), P90: pct(v, 0.9), Min: v[0], Max: v[len(v)-1]}
}

func (a *API) buildStats(ctx context.Context) (*stats, error) {
	s := &stats{GeneratedAt: time.Now().UTC().Format(time.RFC3339)}
	parcels, err := a.st.ListParcels(ctx)
	if err != nil {
		return nil, err
	}
	periods, err := a.st.AllPeriods(ctx)
	if err != nil {
		return nil, err
	}
	analyses, err := a.st.AllAnalyses(ctx)
	if err != nil {
		return nil, err
	}
	times, err := a.st.EventTimes(ctx, "funds_held", "anchored", "settled", "refunded")
	if err != nil {
		return nil, err
	}
	escrows, err := a.st.ListEscrows(ctx, "")
	if err != nil {
		return nil, err
	}

	byID := map[string]*store.Analysis{}
	// per parcel: the largest baseline forest and carbon stock seen (the clearest observation)
	forest, stock := map[string]float64{}, map[string]float64{}
	for _, an := range analyses {
		byID[an.ID] = an
		if sm := summarize(an.Bundle); sm != nil {
			if sm.BaselineForestHa != nil && *sm.BaselineForestHa > forest[an.ParcelID] {
				forest[an.ParcelID] = *sm.BaselineForestHa
			}
			if sm.StockTCO2e != nil && *sm.StockTCO2e > stock[an.ParcelID] {
				stock[an.ParcelID] = *sm.StockTCO2e
			}
		}
		s.Analyses.Done++
		if an.AnchorTx != "" {
			s.Analyses.Anchored++
		}
	}

	// months covered by periods, in order
	monthSet := map[string]bool{}
	for _, p := range periods {
		monthSet[p.PeriodStart[:7]] = true
	}
	for m := range monthSet {
		s.Months = append(s.Months, m)
	}
	sort.Strings(s.Months)
	monthIdx := map[string]int{}
	for i, m := range s.Months {
		monthIdx[m] = i
		s.Monthly = append(s.Monthly, &monthRow{Month: m})
	}

	rows := map[string]*matrixRow{}
	for _, pc := range parcels {
		s.Parcels.Total++
		if pc.Kind == "preset" {
			s.Parcels.Preset++
		} else {
			s.Parcels.User++
		}
		s.Parcels.AreaHa += pc.AreaHa
		row := &matrixRow{ParcelID: pc.ID, Name: pc.Name, Kind: pc.Kind, AreaHa: pc.AreaHa, Cells: make([]*matrixCell, len(s.Months))}
		if f, ok := forest[pc.ID]; ok {
			row.ForestHa = &f
			s.Parcels.ForestHa += f
		}
		if c, ok := stock[pc.ID]; ok {
			row.StockT = &c
			s.Carbon.StockTCO2e += c
		}
		rows[pc.ID] = row
	}

	paid, refunded := map[string]float64{}, map[string]float64{}
	var release, refund, lock []float64
	for _, p := range periods {
		s.Periods.Total++
		if p.StewardMode == "own_node" {
			s.Periods.OwnNode++
		}
		amt := float64(p.Amount)
		if as, ok := a.svc.Assets[p.Asset]; ok {
			amt = as.FromBase(uint64(p.Amount))
		}
		an := byID[p.AnalysisID]
		mr := s.Monthly[monthIdx[p.PeriodStart[:7]]]
		switch p.State {
		case "settled":
			s.Periods.Paid++
			mr.Paid++
			paid[p.Asset] += amt
		case "refunded":
			refunded[p.Asset] += amt
			if an != nil && an.Result == "cloud_gap" {
				s.Periods.RefundedCloud++
				mr.RefundedCloud++
			} else {
				s.Periods.RefundedLoss++
				mr.RefundedLoss++
			}
		case "failed":
			s.Periods.Failed++
			mr.Failed++
		default:
			s.Periods.InProgress++
			mr.InProgress++
		}
		cell := &matrixCell{Month: p.PeriodStart[:7], PeriodID: p.ID, State: p.State, Amount: amt, Asset: p.Asset}
		if an != nil {
			cell.Result, cell.Source = an.Result, evidenceSource(an)
			if sm := summarize(an.Bundle); sm != nil {
				cell.LossHa = sm.LossHa
				if an.Result == "needs_review" && sm.EmittedTCO2e != nil {
					s.Carbon.EmittedTCO2e += *sm.EmittedTCO2e
				}
			}
			switch cell.Source {
			case "optical":
				s.Sources.Optical++
			case "radar":
				s.Sources.Radar++
			default:
				s.Sources.None++
			}
		}
		if row := rows[p.ParcelID]; row != nil {
			row.Cells[monthIdx[cell.Month]] = cell // later periods in the same month win
		}
		if t := times[p.ID]; t != nil {
			end := t["settled"]
			if end != "" {
				if d := secondsBetween(t["anchored"], end); d >= 0 {
					release = append(release, d)
				}
			} else if end = t["refunded"]; end != "" {
				if d := secondsBetween(t["anchored"], end); d >= 0 {
					refund = append(refund, d)
				}
			}
			if d := secondsBetween(t["funds_held"], end); d >= 0 {
				lock = append(lock, d)
			}
		}
	}
	s.Latency.Release, s.Latency.Refund, s.Latency.Lock = summarizeLatency(release), summarizeLatency(refund), summarizeLatency(lock)
	s.PaidOut, s.Refunded = amounts(paid), amounts(refunded)

	for _, pc := range parcels { // keep the sidebar order: presets first
		r := rows[pc.ID]
		has := false
		for _, c := range r.Cells {
			has = has || c != nil
		}
		if has {
			s.Matrix = append(s.Matrix, *r)
		}
	}

	names := map[string]string{}
	for _, pc := range parcels {
		names[pc.ID] = pc.Name
	}
	for _, an := range analyses {
		if an.AnchorTx == "" {
			continue
		}
		s.Anchors = append(s.Anchors, anchorRow{AnalysisID: an.ID, ParcelID: an.ParcelID, ParcelName: names[an.ParcelID], PeriodStart: an.PeriodStart,
			PeriodEnd: an.PeriodEnd, Result: an.Result, Bundle: an.BundleSHA256, AnchorTx: an.AnchorTx, ExplorerTx: a.cfg.ExplorerTx + an.AnchorTx, At: an.UpdatedAt})
	}
	sort.SliceStable(s.Anchors, func(i, j int) bool { return s.Anchors[i].At > s.Anchors[j].At })
	if len(s.Anchors) > 8 {
		s.Anchors = s.Anchors[:8]
	}

	for _, e := range escrows {
		s.Escrow.Count++
		s.Escrow.Months += e.Months
		s.Escrow.Tranches += e.Released
		s.Escrow.ReleasedCKB += float64(int64(e.Released)*e.Tranche) / 1e8
		if e.State == "active" {
			s.Escrow.Active++
			s.Escrow.LockedCKB += float64(e.CellCapacity) / 1e8
		}
	}
	return s, nil
}

func secondsBetween(a, b string) float64 {
	if a == "" || b == "" {
		return -1
	}
	ta, err1 := time.Parse(time.RFC3339, a)
	tb, err2 := time.Parse(time.RFC3339, b)
	if err1 != nil || err2 != nil || tb.Before(ta) {
		return -1
	}
	return tb.Sub(ta).Seconds()
}

func amounts(m map[string]float64) []assetAmount {
	out := []assetAmount{}
	for k, v := range m {
		out = append(out, assetAmount{k, v})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Asset < out[j].Asset })
	return out
}
