// Package service runs analysis jobs and the payment-period pipeline:
//
//	hold invoice (steward) -> funder pays (funds held as TLC) -> satellite analysis -> anchor bundle hash on CKB
//	-> verified: settle with preimage (steward paid) | otherwise: cancel (funder refunded at once)
//
// Keepwood never holds the money, only the preimage that unlocks it.
package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"keepwood/backend/internal/ckb"
	"keepwood/backend/internal/fiber"
	"keepwood/backend/internal/store"
	"keepwood/backend/internal/worker"
)

type Service struct {
	Store   *store.Store
	Worker  *worker.Client
	Anchor  *ckb.Anchorer // nil if no anchor key configured
	Funder  *fiber.Client
	Hub     *fiber.Client
	Steward *fiber.Client
	Assets  fiber.Assets // what periods can pay in (CKB, RUSD)
	jobs    chan func(context.Context)
}

func New(st *store.Store, w *worker.Client, a *ckb.Anchorer, funder, hub, steward *fiber.Client) *Service {
	return &Service{Store: st, Worker: w, Anchor: a, Funder: funder, Hub: hub, Steward: steward,
		Assets: fiber.DefaultAssets(), jobs: make(chan func(context.Context), 64)}
}

// Run processes jobs one at a time: the worker is CPU/network heavy and anchors must be sequential.
func (s *Service) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case job := <-s.jobs:
			job(ctx)
		}
	}
}

var ErrQueueFull = errors.New("job queue is full, try again later")

func (s *Service) enqueue(job func(context.Context)) error {
	select {
	case s.jobs <- job:
		return nil
	default:
		return ErrQueueFull
	}
}

func Verified(result string) bool {
	return result == "verified_intact" || result == "verified_intact_radar"
}

// ---------- analyses

func (s *Service) QueueAnalysis(ctx context.Context, p *store.Parcel, start, end string, anchor bool) (*store.Analysis, error) {
	a := &store.Analysis{ID: store.NewID("an"), ParcelID: p.ID, PeriodStart: start, PeriodEnd: end}
	if err := s.Store.CreateAnalysis(ctx, a); err != nil {
		return nil, err
	}
	err := s.enqueue(func(ctx context.Context) {
		if err := s.runAnalysis(ctx, p, a); err == nil && anchor {
			_ = s.anchorAnalysis(ctx, a)
		}
	})
	if err != nil {
		a.Job, a.Error = "failed", err.Error()
		_ = s.Store.SaveAnalysis(ctx, a)
		return nil, err
	}
	return a, nil
}

func (s *Service) runAnalysis(ctx context.Context, p *store.Parcel, a *store.Analysis) error {
	a.Job = "running"
	_ = s.Store.SaveAnalysis(ctx, a)
	actx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	r, err := s.Worker.Analyze(actx, worker.AnalyzeRequest{AOI: json.RawMessage(p.GeoJSON), Start: a.PeriodStart, End: a.PeriodEnd, ParcelID: p.ID})
	if err != nil {
		a.Job, a.Error = "failed", err.Error()
		_ = s.Store.SaveAnalysis(ctx, a)
		slog.Error("analysis failed", "id", a.ID, "err", err)
		return err
	}
	a.Job, a.Result, a.Reason = "done", r.Status, r.Reason
	a.Bundle, a.BundleSHA256, a.Overlay = r.BundleCanonical, r.BundleSHA256, string(r.Overlay)
	slog.Info("analysis done", "id", a.ID, "parcel", p.ID, "result", a.Result, "sha256", a.BundleSHA256)
	return s.Store.SaveAnalysis(ctx, a)
}

func (s *Service) anchorAnalysis(ctx context.Context, a *store.Analysis) error {
	if s.Anchor == nil {
		return errors.New("anchoring disabled: no anchor key")
	}
	if a.AnchorTx != "" {
		return nil
	}
	actx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	tx, err := s.Anchor.Anchor(actx, a.BundleSHA256)
	if tx != "" {
		a.AnchorTx = tx
		_ = s.Store.SaveAnalysis(ctx, a)
	}
	if err != nil {
		slog.Error("anchor failed", "analysis", a.ID, "tx", tx, "err", err)
		return err
	}
	slog.Info("anchored", "analysis", a.ID, "tx", tx)
	return nil
}

// QueueAnchor anchors an already finished analysis (e.g. one a user ran from the map).
func (s *Service) QueueAnchor(a *store.Analysis) error {
	if a.Job != "done" {
		return errors.New("analysis is not finished")
	}
	return s.enqueue(func(ctx context.Context) { _ = s.anchorAnalysis(ctx, a) })
}

// ---------- payment periods

// QueuePeriod opens a payout period of amount base units of asset (see fiber.Assets).
func (s *Service) QueuePeriod(ctx context.Context, p *store.Parcel, start, end string, asset fiber.Asset, amount uint64) (*store.Period, error) {
	pre := make([]byte, 32)
	if _, err := rand.Read(pre); err != nil {
		return nil, err
	}
	h := sha256.Sum256(pre)
	per := &store.Period{
		ID: store.NewID("pd"), ParcelID: p.ID, PeriodStart: start, PeriodEnd: end, Asset: asset.Symbol, Amount: int64(amount),
		State: "created", Preimage: "0x" + hex.EncodeToString(pre), PaymentHash: "0x" + hex.EncodeToString(h[:]),
	}
	if err := s.Store.CreatePeriod(ctx, per); err != nil {
		return nil, err
	}
	s.Store.AddEvent(ctx, per.ID, "created", fmt.Sprintf("payment_hash %s (Keepwood keeps the preimage)", per.PaymentHash))
	if err := s.enqueue(func(ctx context.Context) { s.runPeriod(ctx, p, per) }); err != nil {
		s.fail(ctx, per, err)
		return nil, err
	}
	return per, nil
}

func (s *Service) fail(ctx context.Context, per *store.Period, err error) {
	per.State, per.Error = "failed", err.Error()
	_ = s.Store.SavePeriod(ctx, per)
	s.Store.AddEvent(ctx, per.ID, "failed", err.Error())
	slog.Error("period failed", "id", per.ID, "err", err)
}

func (s *Service) set(ctx context.Context, per *store.Period, state, kind, detail string) {
	per.State = state
	_ = s.Store.SavePeriod(ctx, per)
	s.Store.AddEvent(ctx, per.ID, kind, detail)
}

func (s *Service) runPeriod(ctx context.Context, p *store.Parcel, per *store.Period) {
	asset, ok := s.Assets[per.Asset]
	if !ok {
		s.fail(ctx, per, fmt.Errorf("unknown asset %q", per.Asset))
		return
	}
	amt := asset.Format(uint64(per.Amount))

	// 1. Steward creates a hold invoice locked to Keepwood's payment hash.
	inv, err := s.Steward.NewHoldInvoice(ctx, asset, uint64(per.Amount), per.PaymentHash,
		fmt.Sprintf("Keepwood %s %s..%s", p.ID, per.PeriodStart, per.PeriodEnd), 3600)
	if err != nil {
		s.fail(ctx, per, err)
		return
	}
	per.Invoice = inv
	s.set(ctx, per, "invoice_created", "hold_invoice", "steward issued hold invoice for "+amt)

	// 2. Funder pays through the hub; the steward node receives the TLC but cannot claim it yet.
	if _, err := s.Funder.SendPayment(ctx, inv); err != nil {
		s.fail(ctx, per, err)
		return
	}
	if err := s.waitInvoice(ctx, per.PaymentHash, "Received", 90*time.Second); err != nil {
		st, fe, _ := s.Funder.PaymentStatus(ctx, per.PaymentHash)
		_ = s.Steward.CancelInvoice(ctx, per.PaymentHash)
		s.fail(ctx, per, fmt.Errorf("payment not held: %v (funder payment %s %s)", err, st, fe))
		return
	}
	s.set(ctx, per, "funds_held", "funds_held", amt+" locked in route funder -> hub -> steward")

	// 3. Satellite analysis -> Evidence Bundle.
	a := &store.Analysis{ID: store.NewID("an"), ParcelID: p.ID, PeriodStart: per.PeriodStart, PeriodEnd: per.PeriodEnd}
	if err := s.Store.CreateAnalysis(ctx, a); err != nil {
		s.refund(ctx, per, "store error: "+err.Error())
		return
	}
	per.AnalysisID = a.ID
	s.set(ctx, per, "analyzing", "analysis_started", "querying Sentinel-2 / Sentinel-1 / Landsat")
	if err := s.runAnalysis(ctx, p, a); err != nil {
		s.refund(ctx, per, "analysis failed: "+err.Error())
		return
	}
	s.set(ctx, per, "analyzed", "analysis_done", fmt.Sprintf("%s: %s (bundle sha256 %s)", a.Result, a.Reason, a.BundleSHA256))

	// 4. Anchor the bundle hash on CKB before money moves, so the decision is publicly checkable.
	if err := s.anchorAnalysis(ctx, a); err != nil {
		s.refund(ctx, per, "anchor failed: "+err.Error())
		return
	}
	s.set(ctx, per, "anchored", "anchored", "CKB tx "+a.AnchorTx)

	// 5. Release or refund.
	if Verified(a.Result) {
		if err := s.Steward.SettleInvoice(ctx, per.PaymentHash, per.Preimage); err != nil {
			s.refund(ctx, per, "settle failed: "+err.Error())
			return
		}
		_ = s.waitInvoice(ctx, per.PaymentHash, "Paid", 60*time.Second)
		s.set(ctx, per, "settled", "settled", "preimage released, steward received "+amt)
		return
	}
	s.refund(ctx, per, a.Result+": "+a.Reason)
}

func (s *Service) refund(ctx context.Context, per *store.Period, why string) {
	if err := s.Steward.CancelInvoice(ctx, per.PaymentHash); err != nil {
		s.fail(ctx, per, fmt.Errorf("cancel invoice failed (TLC will expire and refund on its own): %w; reason: %s", err, why))
		return
	}
	s.set(ctx, per, "refunded", "refunded", "invoice cancelled, funder refunded: "+why)
}

func (s *Service) waitInvoice(ctx context.Context, hash, want string, max time.Duration) error {
	deadline := time.Now().Add(max)
	last := ""
	for time.Now().Before(deadline) {
		st, err := s.Steward.InvoiceStatus(ctx, hash)
		if err == nil {
			last = st
			if st == want {
				return nil
			}
			if st == "Cancelled" || st == "Expired" {
				return fmt.Errorf("invoice %s", st)
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
	return fmt.Errorf("invoice still %q after %s", last, max)
}

// RevealPreimage returns the preimage only once it has been used to settle (then it is public anyway).
func RevealPreimage(per *store.Period) string {
	if per.State == "settled" {
		return per.Preimage
	}
	return ""
}
