// Package store keeps parcels, analyses, payment periods and their event log in SQLite (WAL).
package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

var (
	ErrNotFound     = errors.New("not found")
	ErrActiveEscrow = errors.New("parcel has an active escrow")
	ErrActivePeriod = errors.New("parcel has an active payout period in progress")
)

type Store struct{ db *sql.DB }

const schema = `
CREATE TABLE IF NOT EXISTS parcels (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, geojson TEXT NOT NULL,
  area_ha REAL NOT NULL, source TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS analyses (
  id TEXT PRIMARY KEY, parcel_id TEXT NOT NULL REFERENCES parcels(id),
  period_start TEXT NOT NULL, period_end TEXT NOT NULL,
  job TEXT NOT NULL, result TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
  bundle TEXT NOT NULL DEFAULT '', bundle_sha256 TEXT NOT NULL DEFAULT '', overlay TEXT NOT NULL DEFAULT '',
  anchor_tx TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS analyses_parcel ON analyses(parcel_id, period_start);
CREATE TABLE IF NOT EXISTS periods (
  id TEXT PRIMARY KEY, parcel_id TEXT NOT NULL REFERENCES parcels(id),
  period_start TEXT NOT NULL, period_end TEXT NOT NULL, amount_shannon INTEGER NOT NULL, asset TEXT NOT NULL DEFAULT 'CKB',
  steward_mode TEXT NOT NULL DEFAULT 'keepwood', steward_pubkey TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL, payment_hash TEXT NOT NULL DEFAULT '', preimage TEXT NOT NULL DEFAULT '',
  invoice TEXT NOT NULL DEFAULT '', analysis_id TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS periods_parcel ON periods(parcel_id, period_start);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, period_id TEXT NOT NULL, ts TEXT NOT NULL,
  kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS events_period ON events(period_id, id);
`

func Open(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // single writer
	if _, err := db.Exec(schema + escrowSchema); err != nil {
		return nil, fmt.Errorf("schema: %w", err)
	}
	if err := migrate(db); err != nil {
		return nil, fmt.Errorf("migrate: %w", err)
	}
	return &Store{db: db}, nil
}

// migrate adds columns introduced after the first schema, so an existing database keeps working.
func migrate(db *sql.DB) error {
	for _, c := range []struct{ table, col, ddl string }{
		{"periods", "asset", `TEXT NOT NULL DEFAULT 'CKB'`},
		{"periods", "steward_mode", `TEXT NOT NULL DEFAULT 'keepwood'`},
		{"periods", "steward_pubkey", `TEXT NOT NULL DEFAULT ''`},
		{"escrows", "deadline_block", `INTEGER NOT NULL DEFAULT 0`},
	} {
		var n int
		q := `SELECT count(*) FROM pragma_table_info('` + c.table + `') WHERE name=?`
		if err := db.QueryRow(q, c.col).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			if _, err := db.Exec(`ALTER TABLE ` + c.table + ` ADD COLUMN ` + c.col + ` ` + c.ddl); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) Close() error { return s.db.Close() }

func NewID(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

// now is UTC with milliseconds, fixed width so strings still sort in time order.
func now() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

// ---- parcels

type Parcel struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Kind      string  `json:"kind"` // preset | user
	GeoJSON   string  `json:"-"`
	AreaHa    float64 `json:"area_ha"`
	Source    string  `json:"source"`
	Note      string  `json:"note"`
	CreatedAt string  `json:"created_at"`
}

func (s *Store) UpsertParcel(ctx context.Context, p *Parcel) error {
	if p.CreatedAt == "" {
		p.CreatedAt = now()
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO parcels(id,name,kind,geojson,area_ha,source,note,created_at)
		VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, geojson=excluded.geojson,
		area_ha=excluded.area_ha, source=excluded.source, note=excluded.note`,
		p.ID, p.Name, p.Kind, p.GeoJSON, p.AreaHa, p.Source, p.Note, p.CreatedAt)
	return err
}

const parcelCols = `id,name,kind,geojson,area_ha,source,note,created_at`

func scanParcel(r interface{ Scan(...any) error }) (*Parcel, error) {
	var p Parcel
	err := r.Scan(&p.ID, &p.Name, &p.Kind, &p.GeoJSON, &p.AreaHa, &p.Source, &p.Note, &p.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &p, err
}

func (s *Store) GetParcel(ctx context.Context, id string) (*Parcel, error) {
	return scanParcel(s.db.QueryRowContext(ctx, `SELECT `+parcelCols+` FROM parcels WHERE id=?`, id))
}

func (s *Store) ListParcels(ctx context.Context) ([]*Parcel, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+parcelCols+` FROM parcels ORDER BY kind='user', created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Parcel{}
	for rows.Next() {
		p, err := scanParcel(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

func (s *Store) CountUserParcels(ctx context.Context) (int, error) {
	var n int
	return n, s.db.QueryRowContext(ctx, `SELECT count(*) FROM parcels WHERE kind='user'`).Scan(&n)
}

// UpdateParcel updates name, note, and optionally geometry/area of an existing parcel.
func (s *Store) UpdateParcel(ctx context.Context, id, name, note, geoJSON string, areaHa float64) (*Parcel, error) {
	p, err := s.GetParcel(ctx, id)
	if err != nil {
		return nil, err
	}
	if name != "" {
		p.Name = name
	}
	p.Note = note
	if geoJSON != "" {
		p.GeoJSON = geoJSON
		p.AreaHa = areaHa
	}
	_, err = s.db.ExecContext(ctx, `UPDATE parcels SET name=?, note=?, geojson=?, area_ha=? WHERE id=?`,
		p.Name, p.Note, p.GeoJSON, p.AreaHa, id)
	if err != nil {
		return nil, err
	}
	return p, nil
}

// DeleteParcel deletes a parcel and its analyses/periods/events, refusing if an active escrow or held payout exists.
func (s *Store) DeleteParcel(ctx context.Context, id string) error {
	if _, err := s.GetParcel(ctx, id); err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM escrows WHERE parcel_id=? AND state IN ('funding','active')`, id).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return ErrActiveEscrow
	}
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM periods WHERE parcel_id=? AND state NOT IN ('settled','refunded','failed')`, id).Scan(&n); err != nil {
		return err
	}
	if n > 0 {
		return ErrActivePeriod
	}
	for _, q := range []string{
		`DELETE FROM events WHERE period_id IN (SELECT id FROM periods WHERE parcel_id=?)`,
		`DELETE FROM events WHERE period_id IN (SELECT id FROM escrows WHERE parcel_id=?)`,
		`DELETE FROM periods WHERE parcel_id=?`,
		`DELETE FROM analyses WHERE parcel_id=?`,
		`DELETE FROM escrows WHERE parcel_id=?`,
		`DELETE FROM parcels WHERE id=?`,
	} {
		if _, err := tx.ExecContext(ctx, q, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// ResetParcelHistory deletes all analyses, periods, and period events for a parcel while keeping the parcel and escrows.
func (s *Store) ResetParcelHistory(ctx context.Context, id string) (analysesDel, periodsDel int64, err error) {
	if _, err := s.GetParcel(ctx, id); err != nil {
		return 0, 0, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = tx.Rollback() }()
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM periods WHERE parcel_id=? AND state NOT IN ('settled','refunded','failed')`, id).Scan(&n); err != nil {
		return 0, 0, err
	}
	if n > 0 {
		return 0, 0, ErrActivePeriod
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM events WHERE period_id IN (SELECT id FROM periods WHERE parcel_id=?)`, id); err != nil {
		return 0, 0, err
	}
	pr, err := tx.ExecContext(ctx, `DELETE FROM periods WHERE parcel_id=?`, id)
	if err != nil {
		return 0, 0, err
	}
	periodsDel, _ = pr.RowsAffected()
	ar, err := tx.ExecContext(ctx, `DELETE FROM analyses WHERE parcel_id=?`, id)
	if err != nil {
		return 0, 0, err
	}
	analysesDel, _ = ar.RowsAffected()
	return analysesDel, periodsDel, tx.Commit()
}

// ParcelSummary carries lightweight counts and latest check info per parcel for list/management views.
type ParcelSummary struct {
	AnalysisCount   int    `json:"analysis_count"`
	PeriodCount     int    `json:"period_count"`
	LastResult      string `json:"last_result,omitempty"`
	LastCheckedAt   string `json:"last_checked_at,omitempty"`
	LastPeriodStart string `json:"last_period_start,omitempty"`
	LastPeriodEnd   string `json:"last_period_end,omitempty"`
}

func (s *Store) ParcelSummaries(ctx context.Context) (map[string]ParcelSummary, error) {
	out := map[string]ParcelSummary{}
	rows, err := s.db.QueryContext(ctx, `SELECT parcel_id, count(*) FROM analyses GROUP BY parcel_id`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			rows.Close()
			return nil, err
		}
		ps := out[id]
		ps.AnalysisCount = n
		out[id] = ps
	}
	rows.Close()

	rows, err = s.db.QueryContext(ctx, `SELECT parcel_id, count(*) FROM periods GROUP BY parcel_id`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			rows.Close()
			return nil, err
		}
		ps := out[id]
		ps.PeriodCount = n
		out[id] = ps
	}
	rows.Close()

	rows, err = s.db.QueryContext(ctx, `SELECT parcel_id, result, updated_at, period_start, period_end
		FROM analyses WHERE job='done' ORDER BY period_start DESC, created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var id, res, at, s0, e0 string
		if err := rows.Scan(&id, &res, &at, &s0, &e0); err != nil {
			return nil, err
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		ps := out[id]
		ps.LastResult, ps.LastCheckedAt, ps.LastPeriodStart, ps.LastPeriodEnd = res, at, s0, e0
		out[id] = ps
	}
	return out, rows.Err()
}

// ---- analyses

type Analysis struct {
	ID           string `json:"id"`
	ParcelID     string `json:"parcel_id"`
	PeriodStart  string `json:"period_start"`
	PeriodEnd    string `json:"period_end"`
	Job          string `json:"job"`    // queued | running | done | failed
	Result       string `json:"result"` // verified_intact | verified_intact_radar | needs_review | cloud_gap
	Reason       string `json:"reason"`
	Bundle       string `json:"-"` // canonical JSON exactly as hashed
	BundleSHA256 string `json:"bundle_sha256"`
	Overlay      string `json:"-"`
	AnchorTx     string `json:"anchor_tx"`
	Error        string `json:"error,omitempty"`
	CreatedAt    string `json:"created_at"`
	UpdatedAt    string `json:"updated_at"`
}

const analysisCols = `id,parcel_id,period_start,period_end,job,result,reason,bundle,bundle_sha256,overlay,anchor_tx,error,created_at,updated_at`

func scanAnalysis(r interface{ Scan(...any) error }) (*Analysis, error) {
	var a Analysis
	err := r.Scan(&a.ID, &a.ParcelID, &a.PeriodStart, &a.PeriodEnd, &a.Job, &a.Result, &a.Reason, &a.Bundle,
		&a.BundleSHA256, &a.Overlay, &a.AnchorTx, &a.Error, &a.CreatedAt, &a.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &a, err
}

func (s *Store) CreateAnalysis(ctx context.Context, a *Analysis) error {
	a.CreatedAt, a.UpdatedAt = now(), now()
	if a.Job == "" {
		a.Job = "queued"
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO analyses(`+analysisCols+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		a.ID, a.ParcelID, a.PeriodStart, a.PeriodEnd, a.Job, a.Result, a.Reason, a.Bundle, a.BundleSHA256,
		a.Overlay, a.AnchorTx, a.Error, a.CreatedAt, a.UpdatedAt)
	return err
}

func (s *Store) SaveAnalysis(ctx context.Context, a *Analysis) error {
	a.UpdatedAt = now()
	_, err := s.db.ExecContext(ctx, `UPDATE analyses SET job=?,result=?,reason=?,bundle=?,bundle_sha256=?,overlay=?,
		anchor_tx=?,error=?,updated_at=? WHERE id=?`, a.Job, a.Result, a.Reason, a.Bundle, a.BundleSHA256, a.Overlay,
		a.AnchorTx, a.Error, a.UpdatedAt, a.ID)
	return err
}

func (s *Store) GetAnalysis(ctx context.Context, id string) (*Analysis, error) {
	return scanAnalysis(s.db.QueryRowContext(ctx, `SELECT `+analysisCols+` FROM analyses WHERE id=?`, id))
}

func (s *Store) ListAnalyses(ctx context.Context, parcelID string) ([]*Analysis, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+analysisCols+` FROM analyses WHERE parcel_id=? ORDER BY period_start, created_at`, parcelID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Analysis{}
	for rows.Next() {
		a, err := scanAnalysis(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// FailStale marks jobs left running by a previous process as failed.
func (s *Store) FailStale(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `UPDATE analyses SET job='failed', error='interrupted by restart', updated_at=?
		WHERE job IN ('queued','running')`, now()); err != nil {
		return err
	}
	// Periods waiting on the steward's own node survive a restart (the service resumes watching them).
	_, err := s.db.ExecContext(ctx, `UPDATE periods SET state='failed', error='interrupted by restart', updated_at=?
		WHERE state NOT IN ('settled','refunded','failed','awaiting_invoice','released','withheld')`, now())
	return err
}

// ---- periods

type Period struct {
	ID          string `json:"id"`
	ParcelID    string `json:"parcel_id"`
	PeriodStart string `json:"period_start"`
	PeriodEnd   string `json:"period_end"`
	Asset       string `json:"asset"`        // CKB or a UDT symbol such as RUSD
	Amount      int64  `json:"amount_base"`  // in the asset's base units (column amount_shannon predates UDT support)
	StewardMode string `json:"steward_mode"` // keepwood (Keepwood runs the steward node) | own_node
	// own_node: the only Fiber node allowed to issue this period's invoice
	StewardPubkey string `json:"steward_pubkey,omitempty"`
	State         string `json:"state"`
	PaymentHash   string `json:"payment_hash"`
	Preimage      string `json:"-"`
	Invoice       string `json:"invoice"`
	AnalysisID    string `json:"analysis_id"`
	Error         string `json:"error,omitempty"`
	CreatedAt     string `json:"created_at"`
	UpdatedAt     string `json:"updated_at"`
}

const periodCols = `id,parcel_id,period_start,period_end,asset,amount_shannon,steward_mode,steward_pubkey,state,payment_hash,preimage,invoice,analysis_id,error,created_at,updated_at`

func scanPeriod(r interface{ Scan(...any) error }) (*Period, error) {
	var p Period
	err := r.Scan(&p.ID, &p.ParcelID, &p.PeriodStart, &p.PeriodEnd, &p.Asset, &p.Amount, &p.StewardMode, &p.StewardPubkey, &p.State, &p.PaymentHash,
		&p.Preimage, &p.Invoice, &p.AnalysisID, &p.Error, &p.CreatedAt, &p.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &p, err
}

func (s *Store) CreatePeriod(ctx context.Context, p *Period) error {
	p.CreatedAt, p.UpdatedAt = now(), now()
	_, err := s.db.ExecContext(ctx, `INSERT INTO periods(`+periodCols+`) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		p.ID, p.ParcelID, p.PeriodStart, p.PeriodEnd, p.Asset, p.Amount, p.StewardMode, p.StewardPubkey, p.State, p.PaymentHash, p.Preimage,
		p.Invoice, p.AnalysisID, p.Error, p.CreatedAt, p.UpdatedAt)
	return err
}

func (s *Store) SavePeriod(ctx context.Context, p *Period) error {
	p.UpdatedAt = now()
	_, err := s.db.ExecContext(ctx, `UPDATE periods SET state=?,payment_hash=?,preimage=?,invoice=?,analysis_id=?,
		error=?,updated_at=? WHERE id=?`, p.State, p.PaymentHash, p.Preimage, p.Invoice, p.AnalysisID, p.Error,
		p.UpdatedAt, p.ID)
	return err
}

// ClaimOwnNodeInvoice atomically moves an own_node period from awaiting_invoice to invoice_created.
// Returns false if another caller already submitted an invoice or the period is no longer awaiting one.
func (s *Store) ClaimOwnNodeInvoice(ctx context.Context, id, invoice string) (bool, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE periods SET state='invoice_created', invoice=?, updated_at=?
		WHERE id=? AND steward_mode='own_node' AND state='awaiting_invoice'`, invoice, now(), id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *Store) GetPeriod(ctx context.Context, id string) (*Period, error) {
	return scanPeriod(s.db.QueryRowContext(ctx, `SELECT `+periodCols+` FROM periods WHERE id=?`, id))
}

func (s *Store) ListPeriods(ctx context.Context, parcelID string) ([]*Period, error) {
	q, args := `SELECT `+periodCols+` FROM periods ORDER BY created_at DESC LIMIT 200`, []any{}
	if parcelID != "" {
		q, args = `SELECT `+periodCols+` FROM periods WHERE parcel_id=? ORDER BY period_start, created_at`, []any{parcelID}
	}
	rows, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Period{}
	for rows.Next() {
		p, err := scanPeriod(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ---- events

type Event struct {
	ID       int64  `json:"id"`
	PeriodID string `json:"period_id"`
	TS       string `json:"ts"`
	Kind     string `json:"kind"`
	Detail   string `json:"detail"`
}

func (s *Store) AddEvent(ctx context.Context, periodID, kind, detail string) {
	_, _ = s.db.ExecContext(ctx, `INSERT INTO events(period_id,ts,kind,detail) VALUES(?,?,?,?)`, periodID, now(), kind, detail)
}

func (s *Store) ListEvents(ctx context.Context, periodID string) ([]*Event, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id,period_id,ts,kind,detail FROM events WHERE period_id=? ORDER BY id`, periodID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Event{}
	for rows.Next() {
		var e Event
		if err := rows.Scan(&e.ID, &e.PeriodID, &e.TS, &e.Kind, &e.Detail); err != nil {
			return nil, err
		}
		out = append(out, &e)
	}
	return out, rows.Err()
}

// ---- paging

// Page is one page of a list, newest first.
type Page[T any] struct {
	Items  []T `json:"items"`
	Total  int `json:"total"`
	Limit  int `json:"limit"`
	Offset int `json:"offset"`
}

func (s *Store) count(ctx context.Context, q string, args ...any) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx, q, args...).Scan(&n)
	return n, err
}

// PagePeriods lists a parcel's periods newest first (by period start); parcelID "" pages all periods by creation time.
func (s *Store) PagePeriods(ctx context.Context, parcelID string, limit, offset int) (*Page[*Period], error) {
	where, order, args := "", "created_at DESC", []any{}
	if parcelID != "" {
		where, order, args = " WHERE parcel_id=?", "period_start DESC, created_at DESC", []any{parcelID}
	}
	total, err := s.count(ctx, `SELECT COUNT(*) FROM periods`+where, args...)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+periodCols+` FROM periods`+where+` ORDER BY `+order+` LIMIT ? OFFSET ?`, append(args, limit, offset)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := &Page[*Period]{Items: []*Period{}, Total: total, Limit: limit, Offset: offset}
	for rows.Next() {
		p, err := scanPeriod(rows)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, p)
	}
	return out, rows.Err()
}

// PageAnalyses lists a parcel's analyses newest first (by period start).
func (s *Store) PageAnalyses(ctx context.Context, parcelID string, limit, offset int) (*Page[*Analysis], error) {
	total, err := s.count(ctx, `SELECT COUNT(*) FROM analyses WHERE parcel_id=?`, parcelID)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+analysisCols+` FROM analyses WHERE parcel_id=? ORDER BY period_start DESC, created_at DESC LIMIT ? OFFSET ?`, parcelID, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := &Page[*Analysis]{Items: []*Analysis{}, Total: total, Limit: limit, Offset: offset}
	for rows.Next() {
		a, err := scanAnalysis(rows)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, a)
	}
	return out, rows.Err()
}
