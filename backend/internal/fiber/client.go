// Package fiber is a thin JSON-RPC client for fnn v0.10.1.
// There is no official Go SDK for Fiber yet, so only the calls Keepwood needs are here.
package fiber

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Shannon is one CKB in base units.
const Shannon = 100_000_000

type Client struct {
	Name string
	URL  string
	http *http.Client
	id   atomic.Int64
}

func New(name, url string) *Client {
	return &Client{Name: name, URL: url, http: &http.Client{Timeout: 60 * time.Second}}
}

type rpcErr struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

func (c *Client) Call(ctx context.Context, method string, params any, out any) error {
	var p []any
	if params != nil {
		p = []any{params}
	} else {
		p = []any{}
	}
	body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.id.Add(1), "method": method, "params": p})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%s %s: %w", c.Name, method, err)
	}
	defer resp.Body.Close()
	var r struct {
		Result json.RawMessage `json:"result"`
		Error  *rpcErr         `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&r); err != nil {
		return fmt.Errorf("%s %s: decode: %w", c.Name, method, err)
	}
	if r.Error != nil {
		return fmt.Errorf("%s %s: %s %s", c.Name, method, r.Error.Message, string(r.Error.Data))
	}
	if out != nil {
		return json.Unmarshal(r.Result, out)
	}
	return nil
}

// Hex u64 helpers (Fiber encodes numbers as 0x-hex strings).
func Hex(v uint64) string { return "0x" + strconv.FormatUint(v, 16) }

func ParseHex(s string) uint64 {
	v, _ := strconv.ParseUint(strings.TrimPrefix(s, "0x"), 16, 64)
	return v
}

type NodeInfo struct {
	NodeName  string   `json:"node_name"`
	Pubkey    string   `json:"pubkey"`
	Addresses []string `json:"addresses"`
	Channels  string   `json:"channel_count"`
	Peers     string   `json:"peers_count"`
	Version   string   `json:"version"`
}

func (c *Client) NodeInfo(ctx context.Context) (*NodeInfo, error) {
	var n NodeInfo
	return &n, c.Call(ctx, "node_info", nil, &n)
}

type Channel struct {
	ChannelID     string  `json:"channel_id"`
	Pubkey        string  `json:"pubkey"`
	LocalBalance  string  `json:"local_balance"`
	RemoteBalance string  `json:"remote_balance"`
	UDT           *Script `json:"funding_udt_type_script"` // nil for a CKB channel
	State         struct {
		StateName string `json:"state_name"`
	} `json:"state"`
}

func (c *Client) ListChannels(ctx context.Context) ([]Channel, error) {
	var r struct {
		Channels []Channel `json:"channels"`
	}
	return r.Channels, c.Call(ctx, "list_channels", map[string]any{}, &r)
}

// NewHoldInvoice creates an invoice locked to paymentHash. The preimage is NOT given to the node,
// so the payment stays held until SettleInvoice is called with it. amount is in the asset's base units;
// a UDT asset (e.g. RUSD) adds udt_type_script, and the payment then routes over channels funded in that UDT.
func (c *Client) NewHoldInvoice(ctx context.Context, asset Asset, amount uint64, paymentHash, desc string, expirySec uint64) (string, error) {
	var r struct {
		InvoiceAddress string `json:"invoice_address"`
	}
	params := map[string]any{
		"amount":             Hex(amount),
		"currency":           "Fibt",
		"description":        desc,
		"payment_hash":       paymentHash,
		"hash_algorithm":     "sha256",
		"expiry":             Hex(expirySec),
		"final_expiry_delta": Hex(16 * 3600 * 1000), // minimum allowed: 16 h
	}
	if asset.UDT != nil {
		params["udt_type_script"] = asset.UDT
	}
	err := c.Call(ctx, "new_invoice", params, &r)
	return r.InvoiceAddress, err
}

func (c *Client) SendPayment(ctx context.Context, invoice string) (string, error) {
	var r struct {
		PaymentHash string `json:"payment_hash"`
		Status      string `json:"status"`
	}
	err := c.Call(ctx, "send_payment", map[string]any{"invoice": invoice}, &r)
	return r.Status, err
}

func (c *Client) InvoiceStatus(ctx context.Context, paymentHash string) (string, error) {
	var r struct {
		Status string `json:"status"`
	}
	err := c.Call(ctx, "get_invoice", map[string]any{"payment_hash": paymentHash}, &r)
	return r.Status, err
}

func (c *Client) PaymentStatus(ctx context.Context, paymentHash string) (status, failure string, err error) {
	var r struct {
		Status      string `json:"status"`
		FailedError string `json:"failed_error"`
	}
	err = c.Call(ctx, "get_payment", map[string]any{"payment_hash": paymentHash}, &r)
	return r.Status, r.FailedError, err
}

func (c *Client) SettleInvoice(ctx context.Context, paymentHash, preimage string) error {
	return c.Call(ctx, "settle_invoice", map[string]any{"payment_hash": paymentHash, "payment_preimage": preimage}, nil)
}

func (c *Client) CancelInvoice(ctx context.Context, paymentHash string) error {
	return c.Call(ctx, "cancel_invoice", map[string]any{"payment_hash": paymentHash}, nil)
}
