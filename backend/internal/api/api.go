// Package api is the public HTTP API used by the React frontend.
package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"keepwood/backend/internal/config"
	"keepwood/backend/internal/fiber"
	"keepwood/backend/internal/geo"
	"keepwood/backend/internal/service"
	"keepwood/backend/internal/store"
)

const (
	maxUserParcels = 300
	maxParcelHa    = 12000 // 120 km2, same limit as the worker
)

type API struct {
	cfg config.Config
	svc *service.Service
	st  *store.Store
	lim *limiter
}

func New(cfg config.Config, svc *service.Service) *API {
	return &API{cfg: cfg, svc: svc, st: svc.Store, lim: newLimiter()}
}

func (a *API) Router() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.RealIP, middleware.Recoverer, middleware.Timeout(60*time.Second), a.cors)
	r.Get("/health", func(w http.ResponseWriter, _ *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	r.Route("/api", func(r chi.Router) {
		r.Get("/status", a.status)
		r.Get("/stats", a.stats)
		r.Get("/jobs", a.listJobs)
		r.Get("/admin/verify", a.verifyAdmin)
		r.Get("/parcels", a.listParcels)
		r.With(a.rate).Post("/parcels", a.createParcel)
		r.Get("/parcels/{id}", a.getParcel)
		r.With(a.rate).Patch("/parcels/{id}", a.updateParcel)
		r.With(a.rate).Delete("/parcels/{id}", a.deleteParcel)
		r.Post("/parcels/{id}/reset", a.resetParcel)
		r.Get("/parcels/{id}/analyses", a.listAnalyses)
		r.With(a.rate).Post("/parcels/{id}/analyses", a.createAnalysis)
		r.Get("/parcels/{id}/periods", a.listPeriods)
		r.With(a.rate).Post("/parcels/{id}/periods", a.createPeriod)
		r.Get("/analyses/{id}", a.getAnalysis)
		r.Get("/analyses/{id}/bundle", a.getBundle)
		r.With(a.rate).Post("/analyses/{id}/anchor", a.anchorAnalysis)
		r.Get("/analyses/{id}/verify", a.verifyAnalysis)
		r.Get("/periods", a.listPeriods)
		r.Get("/periods/{id}", a.getPeriod)
		r.With(a.rate).Post("/periods/{id}/invoice", a.submitInvoice)
		r.Get("/escrows", a.listEscrows)
		r.Get("/escrows/{id}", a.getEscrow)
		r.Get("/escrows/{id}/refund-tx", a.refundTx)
		r.With(a.rate).Post("/escrows/{id}/refund", a.refundEscrow)
		r.Get("/parcels/{id}/escrows", a.listEscrows)
		r.Post("/parcels/{id}/escrows", a.createEscrow)
	})
	return r
}

// ---------- helpers

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func (a *API) notFoundOr500(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, 404, "not found")
		return
	}
	writeErr(w, 500, err.Error())
}

func (a *API) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		for _, o := range a.cfg.CORSOrigins {
			if o == "*" || strings.EqualFold(o, origin) {
				if o == "*" {
					w.Header().Set("Access-Control-Allow-Origin", "*")
				} else {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Set("Vary", "Origin")
				}
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, X-Admin-Token")
				break
			}
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// limiter: at most 6 write requests per IP per 10 minutes (public demo, no accounts).
type limiter struct {
	mu   sync.Mutex
	hits map[string][]time.Time
}

func newLimiter() *limiter { return &limiter{hits: map[string][]time.Time{}} }

func clientIP(addr string) string {
	if host, _, err := net.SplitHostPort(addr); err == nil {
		return host
	}
	return addr
}

func (a *API) isAdmin(r *http.Request) bool {
	t := r.Header.Get("X-Admin-Token")
	return a.cfg.AdminToken != "" && subtle.ConstantTimeCompare([]byte(t), []byte(a.cfg.AdminToken)) == 1
}

func (a *API) verifyAdmin(w http.ResponseWriter, r *http.Request) {
	if a.cfg.AdminToken == "" {
		writeErr(w, 503, "admin token is not configured on this server")
		return
	}
	if !a.isAdmin(r) {
		writeErr(w, 401, "invalid admin token")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *API) rate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.isAdmin(r) {
			next.ServeHTTP(w, r)
			return
		}
		ip := clientIP(r.RemoteAddr)
		now := time.Now()
		a.lim.mu.Lock()
		if len(a.lim.hits) > 256 {
			for k, ts := range a.lim.hits {
				kept := ts[:0]
				for _, t := range ts {
					if now.Sub(t) < 10*time.Minute {
						kept = append(kept, t)
					}
				}
				if len(kept) == 0 {
					delete(a.lim.hits, k)
				} else {
					a.lim.hits[k] = kept
				}
			}
		}
		h := a.lim.hits[ip][:0]
		for _, t := range a.lim.hits[ip] {
			if now.Sub(t) < 10*time.Minute {
				h = append(h, t)
			}
		}
		ok := len(h) < 6
		if ok {
			h = append(h, now)
		}
		a.lim.hits[ip] = h
		a.lim.mu.Unlock()
		if !ok {
			writeErr(w, 429, "too many requests, try again in a few minutes")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func parseDates(start, end string) (string, string, error) {
	s, err1 := time.Parse("2006-01-02", start)
	e, err2 := time.Parse("2006-01-02", end)
	if err1 != nil || err2 != nil {
		return "", "", errors.New("dates must be YYYY-MM-DD")
	}
	if !e.After(s) || e.Sub(s) > 120*24*time.Hour {
		return "", "", errors.New("period must be 1 to 120 days")
	}
	if s.Year() < 2018 || e.After(time.Now().Add(24*time.Hour)) {
		return "", "", errors.New("period must be between 2018 and today")
	}
	return start, end, nil
}

// ---------- status

func (a *API) status(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	type node struct {
		Name     string           `json:"name"`
		Pubkey   string           `json:"pubkey,omitempty"`
		Online   bool             `json:"online"`
		Channels []map[string]any `json:"channels"`
		Error    string           `json:"error,omitempty"`
	}
	nodes := []node{}
	ready := map[string]bool{} // "<node>/<asset>" has a ready channel
	for _, c := range []*fiber.Client{a.svc.Funder, a.svc.Hub, a.svc.Steward} {
		n := node{Name: c.Name, Channels: []map[string]any{}}
		if info, err := c.NodeInfo(ctx); err != nil {
			n.Error = err.Error()
		} else {
			n.Online, n.Pubkey = true, info.Pubkey
			if chs, err := c.ListChannels(ctx); err == nil {
				for _, ch := range chs {
					as, ok := a.svc.Assets.ForScript(ch.UDT)
					if !ok {
						continue // a UDT Keepwood does not use
					}
					local, remote := as.FromBase(fiber.ParseHex(ch.LocalBalance)), as.FromBase(fiber.ParseHex(ch.RemoteBalance))
					m := map[string]any{"channel_id": ch.ChannelID, "peer": ch.Pubkey, "state": ch.State.StateName,
						"asset": as.Symbol, "local": local, "remote": remote}
					if as.UDT == nil { // kept for older clients
						m["local_ckb"], m["remote_ckb"] = local, remote
					}
					n.Channels = append(n.Channels, m)
					if ch.State.StateName == "ChannelReady" {
						ready[c.Name+"/"+as.Symbol] = true
					}
				}
			}
		}
		nodes = append(nodes, n)
	}
	// An asset can pay out when funder, hub and steward all have a ready channel in it (funder -> hub -> steward).
	assets := []map[string]any{}
	for _, sym := range []string{"CKB", "SUSD", "RUSD"} {
		as, ok := a.svc.Assets[sym]
		if !ok {
			continue
		}
		route := ready["funder/"+sym] && ready["hub/"+sym] && ready["steward/"+sym]
		assets = append(assets, map[string]any{"symbol": sym, "decimals": as.Decimals, "max_per_period": as.MaxPer,
			"udt_type_script": as.UDT, "route_ready": route})
	}
	out := map[string]any{"network": "ckb-testnet", "fiber": nodes, "assets": assets, "explorer_tx": a.cfg.ExplorerTx}
	if a.svc.Anchor != nil {
		an := map[string]any{"address": a.svc.Anchor.Address}
		if bal, err := a.svc.Anchor.Balance(ctx); err == nil {
			an["balance_ckb"] = float64(bal) / fiber.Shannon
		}
		out["anchor"] = an
	}
	if e := a.svc.Escrow; e != nil {
		out["escrow"] = map[string]any{"multisig": e.Address, "funder": e.Funder.Address, "payout": a.svc.EscrowPayout,
			"keepwood_pubkey": e.KeepwoodPK, "script": "secp256k1_blake160_multisig_all (2-of-2)"}
	}
	out["worker_ok"] = a.svc.Worker.Health(ctx) == nil
	writeJSON(w, 200, out)
}

// ---------- parcels

type parcelOut struct {
	*store.Parcel
	Geometry        json.RawMessage `json:"geometry"`
	AnalysisCount   int             `json:"analysis_count"`
	PeriodCount     int             `json:"period_count"`
	LastResult      string          `json:"last_result,omitempty"`
	LastCheckedAt   string          `json:"last_checked_at,omitempty"`
	LastPeriodStart string          `json:"last_period_start,omitempty"`
	LastPeriodEnd   string          `json:"last_period_end,omitempty"`
}

func withGeom(p *store.Parcel, sm *store.ParcelSummary) parcelOut {
	o := parcelOut{Parcel: p, Geometry: json.RawMessage(p.GeoJSON)}
	if sm != nil {
		o.AnalysisCount = sm.AnalysisCount
		o.PeriodCount = sm.PeriodCount
		o.LastResult = sm.LastResult
		o.LastCheckedAt = sm.LastCheckedAt
		o.LastPeriodStart = sm.LastPeriodStart
		o.LastPeriodEnd = sm.LastPeriodEnd
	}
	return o
}

func (a *API) listParcels(w http.ResponseWriter, r *http.Request) {
	ps, err := a.st.ListParcels(r.Context())
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	sums, _ := a.st.ParcelSummaries(r.Context())
	out := make([]parcelOut, 0, len(ps))
	for _, p := range ps {
		var sm *store.ParcelSummary
		if s, ok := sums[p.ID]; ok {
			sm = &s
		}
		out = append(out, withGeom(p, sm))
	}
	writeJSON(w, 200, out)
}

func (a *API) getParcel(w http.ResponseWriter, r *http.Request) {
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	sums, _ := a.st.ParcelSummaries(r.Context())
	var sm *store.ParcelSummary
	if s, ok := sums[p.ID]; ok {
		sm = &s
	}
	writeJSON(w, 200, withGeom(p, sm))
}

func (a *API) createParcel(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name     string          `json:"name"`
		Note     string          `json:"note"`
		Source   string          `json:"source"`
		Geometry json.RawMessage `json:"geometry"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10)).Decode(&in); err != nil {
		writeErr(w, 400, "invalid JSON")
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Note = strings.TrimSpace(in.Note)
	if in.Name == "" || len(in.Name) > 120 {
		writeErr(w, 400, "name is required (max 120 chars)")
		return
	}
	if len(in.Note) > 600 {
		writeErr(w, 400, "note is too long (max 600 chars)")
		return
	}
	g, ha, err := geo.Normalize(in.Geometry)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if ha < 1 || ha > maxParcelHa {
		writeErr(w, 400, "parcel area must be between 1 ha and 12000 ha")
		return
	}
	if n, _ := a.st.CountUserParcels(r.Context()); n >= maxUserParcels {
		writeErr(w, 429, "demo parcel limit reached")
		return
	}
	src := strings.TrimSpace(in.Source)
	if src == "" {
		src = "drawn in UI"
	}
	p := &store.Parcel{ID: store.NewID("pc"), Name: in.Name, Kind: "user", GeoJSON: string(g), AreaHa: ha, Source: src, Note: in.Note}
	if err := a.st.UpsertParcel(r.Context(), p); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	invalidateStatsCache()
	writeJSON(w, 201, withGeom(p, nil))
}

func (a *API) updateParcel(w http.ResponseWriter, r *http.Request) {
	if !a.isAdmin(r) {
		writeErr(w, 403, "editing sites requires the admin token")
		return
	}
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	var in struct {
		Name     *string         `json:"name"`
		Note     *string         `json:"note"`
		Geometry json.RawMessage `json:"geometry"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10)).Decode(&in); err != nil {
		writeErr(w, 400, "invalid JSON")
		return
	}
	name := p.Name
	if in.Name != nil {
		name = strings.TrimSpace(*in.Name)
		if name == "" || len(name) > 120 {
			writeErr(w, 400, "name is required (max 120 chars)")
			return
		}
	}
	note := p.Note
	if in.Note != nil {
		note = strings.TrimSpace(*in.Note)
		if len(note) > 600 {
			writeErr(w, 400, "note is too long (max 600 chars)")
			return
		}
	}
	var geoStr string
	var ha float64
	if len(in.Geometry) > 0 && string(in.Geometry) != "null" {
		g, area, err := geo.Normalize(in.Geometry)
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		if area < 1 || area > maxParcelHa {
			writeErr(w, 400, "parcel area must be between 1 ha and 12000 ha")
			return
		}
		geoStr, ha = string(g), area
	}
	updated, err := a.st.UpdateParcel(r.Context(), p.ID, name, note, geoStr, ha)
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	invalidateStatsCache()
	sums, _ := a.st.ParcelSummaries(r.Context())
	var sm *store.ParcelSummary
	if s, ok := sums[updated.ID]; ok {
		sm = &s
	}
	writeJSON(w, 200, withGeom(updated, sm))
}

func (a *API) cleanLossHistory(parcelID string) {
	if a.cfg.LossDir == "" || parcelID == "" || strings.ContainsAny(parcelID, `/\`) || strings.Contains(parcelID, "..") {
		return
	}
	matches, err := filepath.Glob(filepath.Join(a.cfg.LossDir, parcelID+"-*"))
	if err != nil {
		return
	}
	for _, m := range matches {
		_ = os.RemoveAll(m)
	}
}

func (a *API) deleteParcel(w http.ResponseWriter, r *http.Request) {
	if !a.isAdmin(r) {
		writeErr(w, 403, "deleting sites requires the admin token")
		return
	}
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	if err := a.st.DeleteParcel(r.Context(), p.ID); err != nil {
		if errors.Is(err, store.ErrActiveEscrow) || errors.Is(err, store.ErrActivePeriod) {
			writeErr(w, 409, err.Error())
			return
		}
		a.notFoundOr500(w, err)
		return
	}
	a.cleanLossHistory(p.ID)
	invalidateStatsCache()
	writeJSON(w, 200, map[string]string{"deleted": p.ID})
}

func (a *API) resetParcel(w http.ResponseWriter, r *http.Request) {
	if !a.isAdmin(r) {
		writeErr(w, 403, "resetting parcel history requires the admin token")
		return
	}
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	anDel, pdDel, err := a.st.ResetParcelHistory(r.Context(), p.ID)
	if err != nil {
		if errors.Is(err, store.ErrActivePeriod) {
			writeErr(w, 409, err.Error())
			return
		}
		a.notFoundOr500(w, err)
		return
	}
	a.cleanLossHistory(p.ID)
	invalidateStatsCache()
	writeJSON(w, 200, map[string]any{"parcel_id": p.ID, "analyses_deleted": anDel, "periods_deleted": pdDel})
}

// ---------- analyses

// summary carries the few bundle numbers lists need, so clients do not fetch whole bundles.
type summary struct {
	LossHa           *float64 `json:"loss_ha"`
	CleanShare       *float64 `json:"clean_share"`
	BaselineForestHa *float64 `json:"baseline_forest_ha"`
	VHChangeDB       *float64 `json:"vh_change_db,omitempty"`
	StockTCO2e       *float64 `json:"stock_tco2e,omitempty"`
	EmittedTCO2e     *float64 `json:"emitted_tco2e,omitempty"`
	PriorLossHa      *float64 `json:"prior_loss_ha,omitempty"` // keepwood-v7: loss confirmed in earlier periods
}

func summarize(bundle string) *summary {
	var b struct {
		Sources struct {
			Sentinel2 struct {
				LossHa           *float64 `json:"loss_ha"`
				CleanShare       *float64 `json:"clean_share"`
				BaselineForestHa *float64 `json:"baseline_forest_ha"`
			} `json:"sentinel2"`
			Sentinel1 *struct {
				LossHa     *float64 `json:"loss_ha"`
				VHChangeDB *float64 `json:"vh_change_db"`
			} `json:"sentinel1"`
		} `json:"sources"`
		PriorLoss *struct {
			Ha *float64 `json:"ha"`
		} `json:"prior_loss"`
		Carbon *struct {
			StockTCO2e   *float64 `json:"stock_tco2e"`
			EmittedTCO2e *float64 `json:"emitted_tco2e"`
		} `json:"carbon_estimate"`
	}
	if bundle == "" || json.Unmarshal([]byte(bundle), &b) != nil {
		return nil
	}
	s2 := b.Sources.Sentinel2
	out := &summary{LossHa: s2.LossHa, CleanShare: s2.CleanShare, BaselineForestHa: s2.BaselineForestHa}
	if b.Sources.Sentinel1 != nil {
		// Radar decided this period (Sentinel-2 too cloudy), so its loss is the headline figure, as in the worker.
		out.VHChangeDB = b.Sources.Sentinel1.VHChangeDB
		if b.Sources.Sentinel1.LossHa != nil {
			out.LossHa = b.Sources.Sentinel1.LossHa
		}
	}
	if b.PriorLoss != nil && b.PriorLoss.Ha != nil && *b.PriorLoss.Ha > 0 {
		out.PriorLossHa = b.PriorLoss.Ha
	}
	if b.Carbon != nil {
		out.StockTCO2e, out.EmittedTCO2e = b.Carbon.StockTCO2e, b.Carbon.EmittedTCO2e
	}
	return out
}

type analysisOut struct {
	*store.Analysis
	Summary    *summary           `json:"summary,omitempty"`
	Overlay    json.RawMessage    `json:"overlay,omitempty"`
	Bundle     json.RawMessage    `json:"bundle,omitempty"`
	ExplorerTx string             `json:"explorer_tx,omitempty"`
	Progress   *service.JobStatus `json:"progress,omitempty"`
}

func (a *API) analysisView(an *store.Analysis, full bool) analysisOut {
	o := analysisOut{Analysis: an, Summary: summarize(an.Bundle)}
	if an.AnchorTx != "" {
		o.ExplorerTx = a.cfg.ExplorerTx + an.AnchorTx
	}
	if full {
		if an.Overlay != "" {
			o.Overlay = json.RawMessage(an.Overlay)
		}
		if an.Bundle != "" {
			o.Bundle = json.RawMessage(an.Bundle)
		}
	}
	if full || an.Job == "queued" || an.Job == "running" {
		if pr := a.svc.Progress.Get(an.ID); pr != nil {
			o.Progress = pr
		}
	}
	return o
}

func (a *API) listJobs(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, 200, a.svc.Progress.List())
}

// pageParams reads ?limit=&offset=. Without limit the old unpaged list is returned (oldest first).
func pageParams(r *http.Request) (limit, offset int, paged bool, err error) {
	q := r.URL.Query()
	if q.Get("limit") == "" {
		return 0, 0, false, nil
	}
	limit, err = strconv.Atoi(q.Get("limit"))
	if err != nil || limit < 1 || limit > 100 {
		return 0, 0, false, errors.New("limit must be 1-100")
	}
	if v := q.Get("offset"); v != "" {
		if offset, err = strconv.Atoi(v); err != nil || offset < 0 {
			return 0, 0, false, errors.New("offset must be >= 0")
		}
	}
	return limit, offset, true, nil
}

func (a *API) listAnalyses(w http.ResponseWriter, r *http.Request) {
	limit, offset, paged, err := pageParams(r)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if paged {
		pg, err := a.st.PageAnalyses(r.Context(), chi.URLParam(r, "id"), limit, offset)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		out := store.Page[analysisOut]{Items: make([]analysisOut, 0, len(pg.Items)), Total: pg.Total, Limit: limit, Offset: offset}
		for _, an := range pg.Items {
			out.Items = append(out.Items, a.analysisView(an, false))
		}
		writeJSON(w, 200, out)
		return
	}
	as, err := a.st.ListAnalyses(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	out := make([]analysisOut, 0, len(as))
	for _, an := range as {
		out = append(out, a.analysisView(an, false))
	}
	writeJSON(w, 200, out)
}

func (a *API) createAnalysis(w http.ResponseWriter, r *http.Request) {
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	var in struct {
		Start  string `json:"start"`
		End    string `json:"end"`
		Anchor bool   `json:"anchor"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeErr(w, 400, "invalid JSON")
		return
	}
	start, end, err := parseDates(in.Start, in.End)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	an, err := a.svc.QueueAnalysis(r.Context(), p, start, end, in.Anchor)
	if err != nil {
		writeErr(w, 503, err.Error())
		return
	}
	writeJSON(w, 202, a.analysisView(an, false))
}

func (a *API) getAnalysis(w http.ResponseWriter, r *http.Request) {
	an, err := a.st.GetAnalysis(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	writeJSON(w, 200, a.analysisView(an, true))
}

// getBundle returns the exact bytes that were hashed, so sha256(response body) == bundle_sha256.
func (a *API) getBundle(w http.ResponseWriter, r *http.Request) {
	an, err := a.st.GetAnalysis(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	if an.Bundle == "" {
		writeErr(w, 409, "analysis not finished")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", `attachment; filename="keepwood-bundle-`+an.ID+`.json"`)
	_, _ = w.Write([]byte(an.Bundle))
}

func (a *API) anchorAnalysis(w http.ResponseWriter, r *http.Request) {
	an, err := a.st.GetAnalysis(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	if an.AnchorTx != "" {
		writeJSON(w, 200, a.analysisView(an, false))
		return
	}
	if err := a.svc.QueueAnchor(an); err != nil {
		writeErr(w, 409, err.Error())
		return
	}
	writeJSON(w, 202, a.analysisView(an, false))
}

// verifyAnalysis is a convenience check done by the server; the frontend also verifies on its own via CCC.
func (a *API) verifyAnalysis(w http.ResponseWriter, r *http.Request) {
	an, err := a.st.GetAnalysis(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	if an.AnchorTx == "" || a.svc.Anchor == nil {
		writeErr(w, 409, "not anchored")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	ok, st, err := a.svc.Anchor.Verify(ctx, an.AnchorTx, an.BundleSHA256)
	if err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"match": ok, "tx_status": st, "tx": an.AnchorTx, "bundle_sha256": an.BundleSHA256})
}

// ---------- periods

type periodOut struct {
	*store.Period
	Amount    float64            `json:"amount"`               // display units of Asset
	AmountCKB float64            `json:"amount_ckb,omitempty"` // CKB periods only, kept for older clients
	Preimage  string             `json:"preimage,omitempty"`
	Events    []*store.Event     `json:"events,omitempty"`
	Analysis  *analysisOut       `json:"analysis,omitempty"`
	Progress  *service.JobStatus `json:"progress,omitempty"`
}

func (a *API) periodView(ctx context.Context, p *store.Period, full bool) periodOut {
	o := periodOut{Period: p, Preimage: service.RevealPreimage(p)}
	if as, ok := a.svc.Assets[p.Asset]; ok {
		o.Amount = as.FromBase(uint64(p.Amount))
		if as.UDT == nil {
			o.AmountCKB = o.Amount
		}
	}
	if full {
		o.Events, _ = a.st.ListEvents(ctx, p.ID)
	}
	if full || (p.State != "settled" && p.State != "refunded" && p.State != "failed") {
		if pr := a.svc.Progress.Get(p.ID); pr != nil {
			o.Progress = pr
		}
	}
	if p.AnalysisID != "" {
		if an, err := a.st.GetAnalysis(ctx, p.AnalysisID); err == nil {
			v := a.analysisView(an, full)
			o.Analysis = &v
		}
	}
	return o
}

func (a *API) listPeriods(w http.ResponseWriter, r *http.Request) {
	limit, offset, paged, err := pageParams(r)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if paged {
		pg, err := a.st.PagePeriods(r.Context(), chi.URLParam(r, "id"), limit, offset)
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		out := store.Page[periodOut]{Items: make([]periodOut, 0, len(pg.Items)), Total: pg.Total, Limit: limit, Offset: offset}
		for _, p := range pg.Items {
			out.Items = append(out.Items, a.periodView(r.Context(), p, false))
		}
		writeJSON(w, 200, out)
		return
	}
	ps, err := a.st.ListPeriods(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	out := make([]periodOut, 0, len(ps))
	for _, p := range ps {
		out = append(out, a.periodView(r.Context(), p, false))
	}
	writeJSON(w, 200, out)
}

func (a *API) getPeriod(w http.ResponseWriter, r *http.Request) {
	p, err := a.st.GetPeriod(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	writeJSON(w, 200, a.periodView(r.Context(), p, true))
}

// submitInvoice: a steward running its own Fiber node posts the hold invoice it issued for the period.
func (a *API) submitInvoice(w http.ResponseWriter, r *http.Request) {
	per, err := a.st.GetPeriod(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	var in struct {
		Invoice string `json:"invoice"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&in); err != nil || in.Invoice == "" {
		writeErr(w, 400, "body must be {\"invoice\": \"fibt...\"}")
		return
	}
	if err := a.svc.SubmitInvoice(r.Context(), per, strings.TrimSpace(in.Invoice)); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 202, a.periodView(r.Context(), per, false))
}

func (a *API) createPeriod(w http.ResponseWriter, r *http.Request) {
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	var in struct {
		Start     string  `json:"start"`
		End       string  `json:"end"`
		Asset     string  `json:"asset"`          // CKB (default), SUSD or RUSD
		Steward   string  `json:"steward"`        // keepwood (default) | own_node
		StewardPK string  `json:"steward_pubkey"` // own_node: the steward's Fiber node pubkey
		Amount    float64 `json:"amount"`         // in display units of asset
		AmountCKB float64 `json:"amount_ckb"`     // older clients
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeErr(w, 400, "invalid JSON")
		return
	}
	start, end, err := parseDates(in.Start, in.End)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if in.Asset == "" {
		in.Asset = "CKB"
	}
	as, ok := a.svc.Assets[strings.ToUpper(in.Asset)]
	if !ok {
		writeErr(w, 400, "asset must be CKB, SUSD or RUSD")
		return
	}
	if in.Amount == 0 && as.UDT == nil {
		in.Amount = in.AmountCKB
	}
	if in.Amount <= 0 || in.Amount > as.MaxPer || as.ToBase(in.Amount) == 0 {
		writeErr(w, 400, fmt.Sprintf("amount must be > 0 and <= %g %s (testnet demo)", as.MaxPer, as.Symbol))
		return
	}
	mode := service.ModeKeepwood
	if in.Steward == service.ModeOwnNode {
		mode = service.ModeOwnNode
		pk := strings.TrimPrefix(strings.ToLower(in.StewardPK), "0x")
		if len(pk) != 66 || (pk[:2] != "02" && pk[:2] != "03") || strings.Trim(pk, "0123456789abcdef") != "" {
			writeErr(w, 400, "steward_pubkey must be the steward node's compressed public key (66 hex chars)")
			return
		}
		in.StewardPK = pk
	} else if in.Steward != "" && in.Steward != service.ModeKeepwood {
		writeErr(w, 400, "steward must be keepwood or own_node")
		return
	}
	per, err := a.svc.QueuePeriod(r.Context(), p, start, end, as, as.ToBase(in.Amount), mode, in.StewardPK)
	if err != nil {
		writeErr(w, 503, err.Error())
		return
	}
	writeJSON(w, 202, a.periodView(r.Context(), per, false))
}
