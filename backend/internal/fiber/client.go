// Package fiber is a thin JSON-RPC client for fnn v0.10.1.
// There is no official Go SDK for Fiber yet, so only the calls Keepwood needs are here.
package fiber

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

// Shannon is one CKB in base units.
const Shannon = 100_000_000

// CustomRecordKey is ASCII "KWD1" (u32 = 1264002097) used to tag Keepwood metadata in Fiber send_payment custom_records.
const CustomRecordKey = "0x4b574431"

// EncodeRecord encodes a UTF-8 metadata payload as 0x-prefixed hex bytes for Fiber custom_records.
func EncodeRecord(s string) string { return "0x" + hex.EncodeToString([]byte(s)) }

type Client struct {
	Name string
	URL  string
	http *http.Client
	id   atomic.Int64
}

func New(name, url string) *Client {
	return &Client{Name: name, URL: url, http: &http.Client{Timeout: 60 * time.Second}}
}

type RPCError struct {
	Client  string
	Method  string
	Code    int
	Message string
	Data    string
}

func (e *RPCError) Error() string {
	return fmt.Sprintf("%s %s: %s %s", e.Client, e.Method, e.Message, e.Data)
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
		return &RPCError{Client: c.Name, Method: method, Code: r.Error.Code, Message: r.Error.Message, Data: string(r.Error.Data)}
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

func isInvalidParams(err error) bool {
	var re *RPCError
	return errors.As(err, &re) && re.Code == -32602
}

// SendPaymentWithRecords sends a payment with Fiber onion custom_records metadata.
// Tries the standard {"data": {...}} wrapper first, then flat map; if the node rejects the
// custom_records schema with JSON-RPC -32602 (before routing), falls back cleanly to SendPayment.
func (c *Client) SendPaymentWithRecords(ctx context.Context, invoice string, records map[string]string) (string, bool, error) {
	if len(records) == 0 {
		st, err := c.SendPayment(ctx, invoice)
		return st, false, err
	}
	var r struct {
		PaymentHash string `json:"payment_hash"`
		Status      string `json:"status"`
	}
	if err := c.Call(ctx, "send_payment", map[string]any{"invoice": invoice, "custom_records": map[string]any{"data": records}}, &r); err == nil {
		return r.Status, true, nil
	} else if !isInvalidParams(err) {
		return "", false, err
	}
	if err := c.Call(ctx, "send_payment", map[string]any{"invoice": invoice, "custom_records": records}, &r); err == nil {
		return r.Status, true, nil
	} else if !isInvalidParams(err) {
		return "", false, err
	}
	st, err := c.SendPayment(ctx, invoice)
	return st, false, err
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

// ParsedInvoice is what Keepwood checks in an invoice issued by a steward's own node.
type ParsedInvoice struct {
	Currency    string
	Amount      uint64
	PaymentHash string
	UDTScript   string // molecule-encoded Script hex, empty for CKB
	Payee       string // payee public key (hex, compressed)
	HashAlgo    string
}

func (c *Client) ParseInvoice(ctx context.Context, invoice string) (*ParsedInvoice, error) {
	var r struct {
		Invoice struct {
			Currency string `json:"currency"`
			Amount   string `json:"amount"`
			Data     struct {
				PaymentHash string           `json:"payment_hash"`
				Attrs       []map[string]any `json:"attrs"`
			} `json:"data"`
		} `json:"invoice"`
	}
	if err := c.Call(ctx, "parse_invoice", map[string]any{"invoice": invoice}, &r); err != nil {
		return nil, err
	}
	p := &ParsedInvoice{Currency: r.Invoice.Currency, Amount: ParseHex(r.Invoice.Amount), PaymentHash: r.Invoice.Data.PaymentHash}
	for _, a := range r.Invoice.Data.Attrs {
		if v, ok := a["udt_script"].(string); ok {
			p.UDTScript = v
		}
		if v, ok := a["payee_public_key"].(string); ok {
			p.Payee = v
		}
		if v, ok := a["hash_algorithm"].(string); ok {
			p.HashAlgo = v
		}
	}
	return p, nil
}

// Matches reports whether an invoice's udt_script attribute (molecule-encoded Script) is exactly this
// asset's script. A CKB invoice has no udt_script.
func (a Asset) Matches(udtScriptHex string) bool {
	if a.UDT == nil {
		return udtScriptHex == ""
	}
	want, err := a.UDT.Molecule()
	return err == nil && strings.EqualFold(strings.TrimPrefix(udtScriptHex, "0x"), hex.EncodeToString(want))
}
