package fiber

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSendPaymentWithRecordsWrapperAndFallback(t *testing.T) {
	// 1. Node accepts {"data": {...}} custom_records wrapper
	var gotParams map[string]any
	srv1 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Params []map[string]any `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		gotParams = req.Params[0]
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"payment_hash":"0x01","status":"Created"}}`))
	}))
	defer srv1.Close()

	c1 := New("funder", srv1.URL)
	st, attached, err := c1.SendPaymentWithRecords(context.Background(), "fibt1inv", map[string]string{CustomRecordKey: EncodeRecord("KWD1|pd_1")})
	if err != nil || st != "Created" || !attached {
		t.Fatalf("expected attached Created, got st=%q attached=%v err=%v", st, attached, err)
	}
	if _, ok := gotParams["custom_records"]; !ok {
		t.Fatalf("expected custom_records in params: %#v", gotParams)
	}

	// 2. Node rejects wrapped and flat custom_records with -32602 -> falls back cleanly to plain invoice
	calls := 0
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var req struct {
			Params []map[string]any `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if _, hasCR := req.Params[0]["custom_records"]; hasCR {
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"invalid params"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":{"payment_hash":"0x01","status":"Created"}}`))
	}))
	defer srv2.Close()

	c2 := New("funder", srv2.URL)
	st, attached, err = c2.SendPaymentWithRecords(context.Background(), "fibt1inv", map[string]string{CustomRecordKey: EncodeRecord("KWD1|pd_1")})
	if err != nil || st != "Created" || attached || calls != 3 {
		t.Fatalf("expected fallback after 2 schema rejections (3 calls), got st=%q attached=%v calls=%d err=%v", st, attached, calls, err)
	}
}
