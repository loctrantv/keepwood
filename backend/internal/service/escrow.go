package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"keepwood/backend/internal/ckb"
	"keepwood/backend/internal/store"
)

var escrowMu sync.Mutex // one escrow tx at a time: each spends the cell the previous one created

func ckbFmt(shannons int64) string { return fmt.Sprintf("%.2f CKB", float64(shannons)/1e8) }

func cellOf(e *store.Escrow) ckb.Cell {
	return ckb.Cell{TxHash: e.CellTx, Index: uint32(e.CellIndex), Capacity: uint64(e.CellCapacity)}
}

// CreateEscrow records an escrow for `months` tranches of `tranche` shannons and funds it in the background.
func (s *Service) CreateEscrow(ctx context.Context, p *store.Parcel, months int, tranche int64, deadline time.Time, payoutTo string) (*store.Escrow, error) {
	if s.Escrow == nil {
		return nil, errors.New("escrow is not configured on this server")
	}
	if payoutTo == "" {
		payoutTo = s.EscrowPayout
	}
	blk, err := s.Escrow.BlockAt(ctx, deadline)
	if err != nil {
		return nil, fmt.Errorf("estimate deadline block: %w", err)
	}
	e := &store.Escrow{
		ID: store.NewID("es"), ParcelID: p.ID, Months: months, Tranche: tranche,
		Total:    int64(months)*(tranche+ckb.EscrowFee) + ckb.EscrowFee, // tranches + one fee per release + the refund fee
		Deadline: deadline.UTC().Format(time.RFC3339), DeadlineBlk: int64(blk), Multisig: s.Escrow.Address, FunderAddr: s.Escrow.Funder.Address,
		PayoutTo: payoutTo, State: "funding",
	}
	if err := s.Store.CreateEscrow(ctx, e); err != nil {
		return nil, err
	}
	s.Store.AddEvent(ctx, e.ID, "escrow_created", fmt.Sprintf("%d x %s for %s, refundable to the funder from block %d (≈ %s)",
		months, ckbFmt(tranche), p.Name, blk, e.Deadline))
	go s.fundEscrow(e)
	return e, nil
}

func (s *Service) fundEscrow(e *store.Escrow) {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	defer cancel()
	escrowMu.Lock()
	defer escrowMu.Unlock()
	var c ckb.Cell
	var err error
	for try := 0; try < 6; try++ { // the funder's last top-up may still be uncommitted
		if c, err = s.Escrow.Fund(ctx, uint64(e.Total)); err == nil || !strings.Contains(err.Error(), "capacity") {
			break
		}
		time.Sleep(20 * time.Second)
	}
	if err != nil {
		s.escrowFail(ctx, e, "fund: "+err.Error())
		return
	}
	e.FundTx = c.TxHash
	s.Store.AddEvent(ctx, e.ID, "escrow_funded", fmt.Sprintf("%s locked in 2-of-2 multisig %s (tx %s)",
		ckbFmt(int64(c.Capacity)), short(e.Multisig), c.TxHash))
	if err := s.newCell(ctx, e, c); err != nil {
		s.escrowFail(ctx, e, "refund tx: "+err.Error())
		return
	}
	e.State = "active"
	_ = s.Store.SaveEscrow(ctx, e)
}

// newCell records the escrow cell and co-signs its time-locked refund.
func (s *Service) newCell(ctx context.Context, e *store.Escrow, c ckb.Cell) error {
	e.CellTx, e.CellIndex, e.CellCapacity = c.TxHash, int(c.Index), int64(c.Capacity)
	tx, err := s.Escrow.RefundTx(c, uint64(e.DeadlineBlk))
	if err != nil {
		return err
	}
	raw, err := json.Marshal(tx)
	if err != nil {
		return err
	}
	e.RefundTx = string(raw)
	if err := s.Store.SaveEscrow(ctx, e); err != nil {
		return err
	}
	s.Store.AddEvent(ctx, e.ID, "refund_presigned", fmt.Sprintf("refund of %s to the funder co-signed, valid on chain from block %d (≈ %s)",
		ckbFmt(e.CellCapacity-ckb.EscrowFee), e.DeadlineBlk, e.Deadline))
	return nil
}

func (s *Service) escrowFail(ctx context.Context, e *store.Escrow, msg string) {
	e.State, e.Error = "failed", msg
	_ = s.Store.SaveEscrow(ctx, e)
	s.Store.AddEvent(ctx, e.ID, "escrow_failed", msg)
	slog.Error("escrow failed", "id", e.ID, "err", msg)
}

// releaseFor pays one tranche from the parcel's active escrow after a period settles.
func (s *Service) releaseFor(per *store.Period) {
	if s.Escrow == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
		defer cancel()
		escrowMu.Lock()
		defer escrowMu.Unlock()
		list, err := s.Store.ListEscrows(ctx, per.ParcelID)
		if err != nil {
			return
		}
		for _, e := range list {
			if e.State != "active" || e.HasReleasedFor(per.ID) || e.Released >= e.Months {
				continue
			}
			if tip, err := s.Escrow.TipBlock(ctx); err == nil && int64(tip) >= e.DeadlineBlk {
				continue // past the deadline the funder's refund applies, not releases
			}
			h, next, err := s.Escrow.Release(ctx, cellOf(e), e.PayoutTo, uint64(e.Tranche))
			if err != nil {
				s.Store.AddEvent(ctx, e.ID, "release_failed", per.ID+": "+err.Error())
				slog.Error("escrow release", "id", e.ID, "period", per.ID, "err", err)
				return
			}
			e.Released++
			e.ReleasedFor = strings.Trim(e.ReleasedFor+","+per.ID, ",")
			s.Store.AddEvent(ctx, e.ID, "tranche_released", fmt.Sprintf("%s to the funder's Fiber node after payout period %s %s settled (tx %s)",
				ckbFmt(e.Tranche), per.PeriodStart, per.ID, h))
			s.Store.AddEvent(ctx, per.ID, "escrow_tranche", fmt.Sprintf("escrow %s released %s to top up the payout channel (tx %s)",
				e.ID, ckbFmt(e.Tranche), h))
			if next.Capacity == 0 {
				e.State, e.CellTx, e.CellCapacity, e.RefundTx = "empty", h, 0, ""
				_ = s.Store.SaveEscrow(ctx, e)
				return
			}
			if err := s.newCell(ctx, e, next); err != nil {
				s.escrowFail(ctx, e, "refund tx: "+err.Error())
			}
			return
		}
	}()
}

// RefundEscrow broadcasts the stored refund tx; the chain accepts it only after the deadline.
func (s *Service) RefundEscrow(ctx context.Context, e *store.Escrow) (string, error) {
	if s.Escrow == nil {
		return "", errors.New("escrow is not configured on this server")
	}
	escrowMu.Lock()
	defer escrowMu.Unlock()
	cur, err := s.Store.GetEscrow(ctx, e.ID)
	if err != nil {
		return "", err
	}
	if cur.State != "active" || cur.RefundTx == "" {
		return "", fmt.Errorf("escrow is %s, nothing to refund", cur.State)
	}
	h, err := s.Escrow.Broadcast(ctx, []byte(cur.RefundTx))
	if err != nil {
		return "", err
	}
	cur.State = "refunded"
	_ = s.Store.SaveEscrow(ctx, cur)
	s.Store.AddEvent(ctx, cur.ID, "refunded", fmt.Sprintf("%s returned to the funder (tx %s)", ckbFmt(cur.CellCapacity-ckb.EscrowFee), h))
	return h, nil
}
