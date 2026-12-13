package store

import (
	"context"
	"path/filepath"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	st, err := Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestFailStaleAndClaimOwnNodeInvoice(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	if err := st.UpsertParcel(ctx, &Parcel{ID: "p1", Name: "Test", Kind: "preset", GeoJSON: "{}", AreaHa: 100}); err != nil {
		t.Fatal(err)
	}

	// Period stuck in analyzing should transition to failed on restart; awaiting_invoice & released must survive.
	for _, p := range []*Period{
		{ID: "pd_stale", ParcelID: "p1", PeriodStart: "2026-01-01", PeriodEnd: "2026-01-31", Asset: "CKB", Amount: 100, StewardMode: "keepwood", State: "analyzing"},
		{ID: "pd_wait", ParcelID: "p1", PeriodStart: "2026-02-01", PeriodEnd: "2026-02-28", Asset: "SUSD", Amount: 100, StewardMode: "own_node", State: "awaiting_invoice"},
		{ID: "pd_rel", ParcelID: "p1", PeriodStart: "2026-03-01", PeriodEnd: "2026-03-31", Asset: "SUSD", Amount: 100, StewardMode: "own_node", State: "released"},
	} {
		if err := st.CreatePeriod(ctx, p); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.FailStale(ctx); err != nil {
		t.Fatal(err)
	}
	stale, err := st.GetPeriod(ctx, "pd_stale")
	if err != nil {
		t.Fatal(err)
	}
	if stale.State != "failed" || stale.Error == "" {
		t.Fatalf("expected stale period to fail, got state=%q error=%q", stale.State, stale.Error)
	}
	wait, _ := st.GetPeriod(ctx, "pd_wait")
	if wait.State != "awaiting_invoice" {
		t.Fatalf("awaiting_invoice should survive FailStale, got %q", wait.State)
	}
	rel, _ := st.GetPeriod(ctx, "pd_rel")
	if rel.State != "released" {
		t.Fatalf("released should survive FailStale, got %q", rel.State)
	}

	// ClaimOwnNodeInvoice must succeed once and reject concurrent/duplicate claims.
	ok, err := st.ClaimOwnNodeInvoice(ctx, "pd_wait", "fibt1invoice")
	if err != nil || !ok {
		t.Fatalf("first claim failed: ok=%v err=%v", ok, err)
	}
	ok2, err := st.ClaimOwnNodeInvoice(ctx, "pd_wait", "fibt1second")
	if err != nil || ok2 {
		t.Fatalf("second claim should be rejected: ok=%v err=%v", ok2, err)
	}
}

func TestAllAnalysesOmitsOverlay(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	if err := st.UpsertParcel(ctx, &Parcel{ID: "p1", Name: "Test", Kind: "preset", GeoJSON: "{}", AreaHa: 100}); err != nil {
		t.Fatal(err)
	}
	an := &Analysis{ID: "an1", ParcelID: "p1", PeriodStart: "2026-01-01", PeriodEnd: "2026-01-31", Job: "done", Result: "verified_intact", Overlay: `{"ndvi_png":"huge"}`}
	if err := st.CreateAnalysis(ctx, an); err != nil {
		t.Fatal(err)
	}
	list, err := st.AllAnalyses(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("AllAnalyses: len=%d err=%v", len(list), err)
	}
	if list[0].Overlay != "" {
		t.Fatalf("expected empty overlay in stats query, got %q", list[0].Overlay)
	}
}

func TestParcelCRUDResetAndSummaries(t *testing.T) {
	ctx := context.Background()
	st := openTestStore(t)
	if err := st.UpsertParcel(ctx, &Parcel{ID: "pc_1", Name: "Test Block", Kind: "user", GeoJSON: `{"type":"Polygon","coordinates":[]}`, AreaHa: 120, Note: "initial"}); err != nil {
		t.Fatal(err)
	}

	// Update name and note (keep geometry)
	u, err := st.UpdateParcel(ctx, "pc_1", "Renamed Block", "updated note", "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if u.Name != "Renamed Block" || u.Note != "updated note" || u.AreaHa != 120 {
		t.Fatalf("unexpected updated parcel: %+v", u)
	}

	// Add analysis + settled period and check summaries
	if err := st.CreateAnalysis(ctx, &Analysis{ID: "an_1", ParcelID: "pc_1", PeriodStart: "2026-10-01", PeriodEnd: "2026-10-31", Job: "done", Result: "verified_intact"}); err != nil {
		t.Fatal(err)
	}
	if err := st.CreatePeriod(ctx, &Period{ID: "pd_1", ParcelID: "pc_1", PeriodStart: "2026-10-01", PeriodEnd: "2026-10-31", Asset: "SUSD", Amount: 100, StewardMode: "keepwood", State: "settled"}); err != nil {
		t.Fatal(err)
	}
	sums, err := st.ParcelSummaries(ctx)
	if err != nil {
		t.Fatal(err)
	}
	sm := sums["pc_1"]
	if sm.AnalysisCount != 1 || sm.PeriodCount != 1 || sm.LastResult != "verified_intact" || sm.LastPeriodStart != "2026-10-01" {
		t.Fatalf("unexpected summary: %+v", sm)
	}

	// Active escrow blocks delete
	if err := st.CreateEscrow(ctx, &Escrow{ID: "es_1", ParcelID: "pc_1", Months: 3, Tranche: 61e8, Total: 184e8, Deadline: "2027-01-01T00:00:00Z", Multisig: "ckt1", FunderAddr: "ckt1", PayoutTo: "ckt1", State: "active"}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteParcel(ctx, "pc_1"); err != ErrActiveEscrow {
		t.Fatalf("expected ErrActiveEscrow, got %v", err)
	}

	// Reset history works even with escrow (escrows are kept)
	anDel, pdDel, err := st.ResetParcelHistory(ctx, "pc_1")
	if err != nil || anDel != 1 || pdDel != 1 {
		t.Fatalf("reset failed: an=%d pd=%d err=%v", anDel, pdDel, err)
	}

	// Once escrow is refunded, delete succeeds
	es, _ := st.GetEscrow(ctx, "es_1")
	es.State = "refunded"
	_ = st.SaveEscrow(ctx, es)
	if err := st.DeleteParcel(ctx, "pc_1"); err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if _, err := st.GetParcel(ctx, "pc_1"); err != ErrNotFound {
		t.Fatalf("expected ErrNotFound after delete, got %v", err)
	}
}
