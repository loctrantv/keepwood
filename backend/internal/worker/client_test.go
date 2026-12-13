package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testResult(t *testing.T, status string) AnalyzeResult {
	t.Helper()
	canon := `{"status":"` + status + `"}`
	sum := sha256.Sum256([]byte(canon))
	return AnalyzeResult{
		BundleCanonical: canon,
		BundleSHA256:    hex.EncodeToString(sum[:]),
		Status:          status,
		Reason:          "ok",
		Overlay:         json.RawMessage(`{"bounds":[0,0,1,1]}`),
	}
}

func TestAnalyzeStreamSuccess(t *testing.T) {
	want := testResult(t, "verified_intact")
	wantJSON, _ := json.Marshal(want)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/analyze/stream" {
			t.Fatalf("unexpected path: %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/x-ndjson")
		fmt.Fprintln(w, `{"type":"progress","stage":"grid","pct":5,"message":"Preparing 10m grid"}`)
		fmt.Fprintln(w, `{"type":"progress","stage":"s2_period","pct":28,"message":"Reading S2A_123"}`)
		fmt.Fprintf(w, `{"type":"result","data":%s}`+"\n", wantJSON)
	}))
	defer srv.Close()

	var seen []Progress
	got, err := New(srv.URL).AnalyzeStream(context.Background(), AnalyzeRequest{
		AOI:      json.RawMessage(`{"type":"Polygon","coordinates":[]}`),
		Start:    "2026-01-01",
		End:      "2026-01-31",
		ParcelID: "p1",
	}, func(p Progress) {
		seen = append(seen, p)
	})
	if err != nil {
		t.Fatalf("AnalyzeStream error: %v", err)
	}
	if got.BundleSHA256 != want.BundleSHA256 || got.Status != want.Status {
		t.Fatalf("unexpected result: %+v", got)
	}
	if len(seen) != 2 || seen[0].Stage != "grid" || seen[1].Pct != 28 {
		t.Fatalf("unexpected progress events: %+v", seen)
	}
}

func TestAnalyzeStreamFallbackOn404(t *testing.T) {
	want := testResult(t, "verified_intact")
	var hits []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits = append(hits, r.URL.Path)
		if r.URL.Path == "/analyze/stream" {
			http.NotFound(w, r)
			return
		}
		if r.URL.Path == "/analyze" {
			_ = json.NewEncoder(w).Encode(want)
			return
		}
		http.Error(w, "bad path", http.StatusBadRequest)
	}))
	defer srv.Close()

	got, err := New(srv.URL).AnalyzeStream(context.Background(), AnalyzeRequest{
		AOI: json.RawMessage(`{}`), Start: "2026-01-01", End: "2026-01-31", ParcelID: "p1",
	}, nil)
	if err != nil {
		t.Fatalf("fallback failed: %v", err)
	}
	if got.BundleSHA256 != want.BundleSHA256 {
		t.Fatalf("hash mismatch after fallback: %s", got.BundleSHA256)
	}
	if len(hits) != 2 || hits[0] != "/analyze/stream" || hits[1] != "/analyze" {
		t.Fatalf("expected fallback sequence, got %v", hits)
	}
}

func TestAnalyzeStreamWorkerError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		fmt.Fprintln(w, `{"type":"progress","stage":"grid","pct":3,"message":"init"}`)
		fmt.Fprintln(w, `{"type":"error","error":"STAC timeout"}`)
	}))
	defer srv.Close()

	_, err := New(srv.URL).AnalyzeStream(context.Background(), AnalyzeRequest{AOI: json.RawMessage(`{}`)}, nil)
	if err == nil || !strings.Contains(err.Error(), "STAC timeout") {
		t.Fatalf("expected STAC timeout error, got %v", err)
	}
}

func TestAnalyzeStreamHashMismatch(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-ndjson")
		fmt.Fprintln(w, `{"type":"result","data":{"bundle_canonical":"{}","bundle_sha256":"deadbeef","status":"verified_intact"}}`)
	}))
	defer srv.Close()

	_, err := New(srv.URL).AnalyzeStream(context.Background(), AnalyzeRequest{AOI: json.RawMessage(`{}`)}, nil)
	if err == nil || !strings.Contains(err.Error(), "hash mismatch") {
		t.Fatalf("expected hash mismatch error, got %v", err)
	}
}
