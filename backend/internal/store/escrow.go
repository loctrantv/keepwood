package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
)

const escrowSchema = `
CREATE TABLE IF NOT EXISTS escrows (
  id TEXT PRIMARY KEY, parcel_id TEXT NOT NULL REFERENCES parcels(id),
  months INTEGER NOT NULL, tranche INTEGER NOT NULL, total INTEGER NOT NULL, deadline TEXT NOT NULL,
  deadline_block INTEGER NOT NULL DEFAULT 0,
  multisig TEXT NOT NULL, funder_addr TEXT NOT NULL, payout_to TEXT NOT NULL,
  fund_tx TEXT NOT NULL DEFAULT '', cell_tx TEXT NOT NULL DEFAULT '', cell_index INTEGER NOT NULL DEFAULT 0,
  cell_capacity INTEGER NOT NULL DEFAULT 0, refund_tx TEXT NOT NULL DEFAULT '',
  released INTEGER NOT NULL DEFAULT 0, released_periods TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL, error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS escrows_parcel ON escrows(parcel_id);
`

// Escrow is a multi-month budget locked in a 2-of-2 multisig cell on CKB L1.
// Amounts are in shannons. State: funding | active | empty | refunded | failed.
type Escrow struct {
	ID           string `json:"id"`
	ParcelID     string `json:"parcel_id"`
	Months       int    `json:"months"`
	Tranche      int64  `json:"tranche"`
	Total        int64  `json:"total"`
	Deadline     string `json:"deadline"`
	DeadlineBlk  int64  `json:"deadline_block"` // the refund's since: valid from this CKB block
	Multisig     string `json:"multisig_address"`
	FunderAddr   string `json:"funder_address"`
	PayoutTo     string `json:"payout_to"`
	FundTx       string `json:"fund_tx"`
	CellTx       string `json:"cell_tx"`
	CellIndex    int    `json:"cell_index"`
	CellCapacity int64  `json:"cell_capacity"`
	RefundTx     string `json:"-"` // co-signed refund tx JSON, served on its own route
	Released     int    `json:"released"`
	ReleasedFor  string `json:"-"` // comma-separated period ids already paid a tranche
	State        string `json:"state"`
	Error        string `json:"error,omitempty"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
}

func (e *Escrow) HasReleasedFor(periodID string) bool {
	for _, id := range strings.Split(e.ReleasedFor, ",") {
		if id == periodID {
			return true
		}
	}
	return false
}

const escrowCols = `id,parcel_id,months,tranche,total,deadline,deadline_block,multisig,funder_addr,payout_to,fund_tx,cell_tx,cell_index,
cell_capacity,refund_tx,released,released_periods,state,error,created_at,updated_at`

func scanEscrow(r interface{ Scan(...any) error }) (*Escrow, error) {
	var e Escrow
	err := r.Scan(&e.ID, &e.ParcelID, &e.Months, &e.Tranche, &e.Total, &e.Deadline, &e.DeadlineBlk, &e.Multisig, &e.FunderAddr, &e.PayoutTo,
		&e.FundTx, &e.CellTx, &e.CellIndex, &e.CellCapacity, &e.RefundTx, &e.Released, &e.ReleasedFor, &e.State, &e.Error,
		&e.CreatedAt, &e.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &e, err
}

func (s *Store) CreateEscrow(ctx context.Context, e *Escrow) error {
	e.CreatedAt, e.UpdatedAt = now(), now()
	_, err := s.db.ExecContext(ctx, `INSERT INTO escrows(`+escrowCols+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		e.ID, e.ParcelID, e.Months, e.Tranche, e.Total, e.Deadline, e.DeadlineBlk, e.Multisig, e.FunderAddr, e.PayoutTo, e.FundTx, e.CellTx,
		e.CellIndex, e.CellCapacity, e.RefundTx, e.Released, e.ReleasedFor, e.State, e.Error, e.CreatedAt, e.UpdatedAt)
	return err
}

func (s *Store) SaveEscrow(ctx context.Context, e *Escrow) error {
	e.UpdatedAt = now()
	_, err := s.db.ExecContext(ctx, `UPDATE escrows SET fund_tx=?,cell_tx=?,cell_index=?,cell_capacity=?,refund_tx=?,
		released=?,released_periods=?,state=?,error=?,updated_at=? WHERE id=?`, e.FundTx, e.CellTx, e.CellIndex, e.CellCapacity,
		e.RefundTx, e.Released, e.ReleasedFor, e.State, e.Error, e.UpdatedAt, e.ID)
	return err
}

func (s *Store) GetEscrow(ctx context.Context, id string) (*Escrow, error) {
	return scanEscrow(s.db.QueryRowContext(ctx, `SELECT `+escrowCols+` FROM escrows WHERE id=?`, id))
}

// ListEscrows returns escrows for a parcel (or all when parcelID is empty), newest first.
func (s *Store) ListEscrows(ctx context.Context, parcelID string) ([]*Escrow, error) {
	q, args := `SELECT `+escrowCols+` FROM escrows ORDER BY created_at DESC`, []any{}
	if parcelID != "" {
		q, args = `SELECT `+escrowCols+` FROM escrows WHERE parcel_id=? ORDER BY created_at DESC`, []any{parcelID}
	}
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Escrow{}
	for rows.Next() {
		e, err := scanEscrow(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
