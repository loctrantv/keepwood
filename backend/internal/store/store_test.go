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
