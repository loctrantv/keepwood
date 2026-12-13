// Package worker calls the Python satellite worker.
package worker

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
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

type Progress struct {
	Stage   string `json:"stage"`
	Pct     int    `json:"pct"`
	Message string `json:"message"`
}

func verifyHash(out *AnalyzeResult) (*AnalyzeResult, error) {
	// Never trust the worker's hash blindly: recompute it from the exact bytes we will publish.
	sum := sha256.Sum256([]byte(out.BundleCanonical))
	if got := hex.EncodeToString(sum[:]); got != out.BundleSHA256 {
		return nil, fmt.Errorf("worker: bundle hash mismatch (%s vs %s)", got, out.BundleSHA256)
	}
	return out, nil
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
	return verifyHash(&out)
}

// AnalyzeStream calls /analyze/stream (NDJSON) and forwards live progress updates as each satellite scene is processed.
// Falls back cleanly to /analyze if the worker does not expose /analyze/stream.
func (c *Client) AnalyzeStream(ctx context.Context, r AnalyzeRequest, onProgress func(Progress)) (*AnalyzeResult, error) {
	body, _ := json.Marshal(r)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL+"/analyze/stream", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("worker: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return c.Analyze(ctx, r)
	}
	if resp.StatusCode != http.StatusOK {
		raw, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("worker: HTTP %d: %s", resp.StatusCode, truncate(string(raw), 300))
	}
	br := bufio.NewReaderSize(resp.Body, 64<<10)
	var result *AnalyzeResult
	for {
		line, err := br.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) > 0 {
			var ev struct {
				Type    string         `json:"type"`
				Stage   string         `json:"stage"`
				Pct     int            `json:"pct"`
				Message string         `json:"message"`
				Data    *AnalyzeResult `json:"data"`
				Error   string         `json:"error"`
			}
			if jerr := json.Unmarshal(line, &ev); jerr == nil {
				switch ev.Type {
				case "progress":
					if onProgress != nil {
						onProgress(Progress{Stage: ev.Stage, Pct: ev.Pct, Message: ev.Message})
					}
				case "result":
					result = ev.Data
				case "error":
					return nil, fmt.Errorf("worker: %s", ev.Error)
				}
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("worker stream: %w", err)
		}
	}
	if result == nil {
		return nil, errors.New("worker stream ended without a result")
	}
	return verifyHash(result)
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
