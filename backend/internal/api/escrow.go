package api

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/nervosnetwork/ckb-sdk-go/v2/address"

	"keepwood/backend/internal/ckb"
	"keepwood/backend/internal/store"
)

type escrowOut struct {
	*store.Escrow
	TrancheCKB  float64        `json:"tranche_ckb"`
	TotalCKB    float64        `json:"total_ckb"`
	BalanceCKB  float64        `json:"balance_ckb"`
	Remaining   int            `json:"remaining"`
	HasRefundTx bool           `json:"has_refund_tx"`
	KeepwoodKey string         `json:"keepwood_pubkey,omitempty"`
	ExplorerTx  string         `json:"explorer_tx,omitempty"`
	Events      []*store.Event `json:"events,omitempty"`
}

func (a *API) escrowView(r *http.Request, e *store.Escrow, events bool) escrowOut {
	o := escrowOut{Escrow: e, TrancheCKB: float64(e.Tranche) / 1e8, TotalCKB: float64(e.Total) / 1e8,
		BalanceCKB: float64(e.CellCapacity) / 1e8, Remaining: e.Months - e.Released, HasRefundTx: e.RefundTx != "",
		ExplorerTx: a.cfg.ExplorerTx}
	if a.svc.Escrow != nil {
		o.KeepwoodKey = a.svc.Escrow.KeepwoodPK
	}
	if e.State == "refunded" || e.State == "empty" {
		o.BalanceCKB = 0
	}
	if events {
		o.Events, _ = a.st.ListEvents(r.Context(), e.ID)
	}
	return o
}

func (a *API) listEscrows(w http.ResponseWriter, r *http.Request) {
	list, err := a.st.ListEscrows(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	out := make([]escrowOut, 0, len(list))
	for _, e := range list {
		out = append(out, a.escrowView(r, e, false))
	}
	writeJSON(w, 200, out)
}

func (a *API) getEscrow(w http.ResponseWriter, r *http.Request) {
	e, err := a.st.GetEscrow(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	writeJSON(w, 200, a.escrowView(r, e, true))
}

// refundTx serves the co-signed, time-locked refund so the funder can keep it and broadcast it without Keepwood.
func (a *API) refundTx(w http.ResponseWriter, r *http.Request) {
	e, err := a.st.GetEscrow(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	if e.RefundTx == "" {
		writeErr(w, 404, "no refund tx for this escrow (state "+e.State+")")
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="`+e.ID+`-refund.json"`)
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(e.RefundTx))
}

func (a *API) refundEscrow(w http.ResponseWriter, r *http.Request) {
	e, err := a.st.GetEscrow(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	if a.svc.Escrow != nil {
		if tip, err := a.svc.Escrow.TipBlock(r.Context()); err == nil && int64(tip) < e.DeadlineBlk {
			writeErr(w, 409, fmt.Sprintf("the refund is time-locked until block %d (now %d, ≈ %s)", e.DeadlineBlk, tip, e.Deadline))
			return
		}
	}
	h, err := a.svc.RefundEscrow(r.Context(), e)
	if err != nil {
		writeErr(w, 502, err.Error())
		return
	}
	writeJSON(w, 200, map[string]string{"tx": h})
}

// createEscrow spends the demo funder wallet, so it needs the admin token.
func (a *API) createEscrow(w http.ResponseWriter, r *http.Request) {
	if t := r.Header.Get("X-Admin-Token"); a.cfg.AdminToken == "" || subtle.ConstantTimeCompare([]byte(t), []byte(a.cfg.AdminToken)) != 1 {
		writeErr(w, 403, "creating an escrow needs the admin token (it spends the demo funder wallet)")
		return
	}
	p, err := a.st.GetParcel(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		a.notFoundOr500(w, err)
		return
	}
	var in struct {
		Months     int     `json:"months"`
		TrancheCKB float64 `json:"tranche_ckb"`
		Deadline   string  `json:"deadline"` // RFC3339
		PayoutTo   string  `json:"payout_to"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&in); err != nil {
		writeErr(w, 400, "invalid JSON")
		return
	}
	if in.Months < 1 || in.Months > 24 {
		writeErr(w, 400, "months must be 1..24")
		return
	}
	tranche := int64(math.Round(in.TrancheCKB * 1e8))
	if tranche < ckb.MinCellCKB || in.TrancheCKB > 500 {
		writeErr(w, 400, "tranche_ckb must be 61..500 (a CKB cell needs at least 61 CKB)")
		return
	}
	deadline, err := time.Parse(time.RFC3339, in.Deadline)
	if err != nil || deadline.Before(time.Now().Add(2*time.Minute)) {
		writeErr(w, 400, "deadline must be an RFC3339 time at least 2 minutes ahead")
		return
	}
	if in.PayoutTo != "" {
		if _, err := address.Decode(in.PayoutTo); err != nil {
			writeErr(w, 400, "payout_to is not a CKB address")
			return
		}
	}
	e, err := a.svc.CreateEscrow(r.Context(), p, in.Months, tranche, deadline, in.PayoutTo)
	if err != nil {
		writeErr(w, 503, err.Error())
		return
	}
	writeJSON(w, 202, a.escrowView(r, e, false))
}
