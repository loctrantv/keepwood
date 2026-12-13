// Package worker calls the Python satellite worker.
package worker

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

type Client struct {
	URL  string
	http *http.Client
}

func New(url string) *Client {
	return &Client{URL: url, http: &http.Client{Timeout: 15 * time.Minute}}
}

type AnalyzeRequest struct {
	AOI           json.RawMessage `json:"aoi"`
	Start         string          `json:"start"`
	End           string          `json:"end"`
	ParcelID      string          `json:"parcel_id"`
	RecordHistory bool            `json:"record_history"`
}

type AnalyzeResult struct {
	BundleCanonical string          `json:"bundle_canonical"`
	BundleSHA256    string          `json:"bundle_sha256"`
	Status          string          `json:"status"`
	Reason          string          `json:"reason"`
	Overlay         json.RawMessage `json:"overlay"`
}

func (c *Client) Analyze(ctx context.Context, r AnalyzeRequest) (*AnalyzeResult, error) {
	body, _ := json.Marshal(r)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL+"/analyze", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("worker: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("worker: HTTP %d: %s", resp.StatusCode, truncate(string(raw), 300))
	}
	var out AnalyzeResult
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("worker: decode: %w", err)
	}
	// Never trust the worker's hash blindly: recompute it from the exact bytes we will publish.
	sum := sha256.Sum256([]byte(out.BundleCanonical))
	if got := hex.EncodeToString(sum[:]); got != out.BundleSHA256 {
		return nil, fmt.Errorf("worker: bundle hash mismatch (%s vs %s)", got, out.BundleSHA256)
	}
	return &out, nil
}

func (c *Client) Health(ctx context.Context) error {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, c.URL+"/health", nil)
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n] + "..."
	}
	return s
}
