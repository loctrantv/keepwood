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
	"strings"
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
	Escrow  *ckb.Escrow  // nil if no escrow keys configured
	// EscrowPayout is where released tranches go by default: the funder's Fiber node L1 address
	EscrowPayout string
	Progress     *Tracker
	jobs         chan func(context.Context)
}

func New(st *store.Store, w *worker.Client, a *ckb.Anchorer, funder, hub, steward *fiber.Client) *Service {
	return &Service{Store: st, Worker: w, Anchor: a, Funder: funder, Hub: hub, Steward: steward,
		Assets: fiber.DefaultAssets(), Progress: NewTracker(), jobs: make(chan func(context.Context), 64)}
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
	s.Progress.Start(JobStatus{
		ID: a.ID, Kind: "analysis", AnalysisID: a.ID, ParcelID: p.ID, ParcelName: p.Name,
		PeriodStart: start, PeriodEnd: end, State: "queued", Stage: "queued", Pct: 0,
		Message: "Waiting in analysis queue...",
	})
	ac := *a
	err := s.enqueue(func(ctx context.Context) {
		// Standalone analyses ("Analyze only") read prior loss history for display, but do not mutate it.
		if err := s.runAnalysis(ctx, p, &ac, false, ""); err == nil && anchor {
			s.Progress.Update(ac.ID, "running", "anchor", 98, "Anchoring Evidence Bundle SHA-256 on CKB testnet...")
			if aerr := s.anchorAnalysis(ctx, &ac); aerr != nil {
				s.Progress.Update(ac.ID, "failed", "anchor", 98, "Anchor failed: "+aerr.Error())
				return
			}
			s.Progress.Update(ac.ID, "done", "done", 100, "Anchored on CKB testnet ("+ac.AnchorTx+")")
		} else if err == nil {
			s.Progress.Update(ac.ID, "done", "done", 100, ResultLabel(ac.Result)+": "+ac.Reason)
		}
	})
	if err != nil {
		s.Progress.Update(a.ID, "failed", "queued", 0, err.Error())
		a.Job, a.Error = "failed", err.Error()
		_ = s.Store.SaveAnalysis(ctx, a)
		return nil, err
	}
	return a, nil
}

func (s *Service) runAnalysis(ctx context.Context, p *store.Parcel, a *store.Analysis, recordHistory bool, periodID string) error {
	a.Job = "running"
	_ = s.Store.SaveAnalysis(ctx, a)
	s.Progress.Update(a.ID, "running", "grid", 2, "Starting satellite check...")
	if periodID != "" {
		s.Progress.Update(periodID, "running", "grid", 15, "Starting satellite check...")
	}
	actx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	r, err := s.Worker.AnalyzeStream(actx, worker.AnalyzeRequest{
		AOI: json.RawMessage(p.GeoJSON), Start: a.PeriodStart, End: a.PeriodEnd, ParcelID: p.ID, RecordHistory: recordHistory,
	}, func(pr worker.Progress) {
		s.Progress.Update(a.ID, "running", pr.Stage, pr.Pct, pr.Message)
		if periodID != "" {
			// Map worker 0..100% into period 15..82% (leaving room for hold invoice before and CKB anchor + settle after).
			ppct := 15 + int(float64(pr.Pct)*0.67)
			s.Progress.Update(periodID, "running", pr.Stage, ppct, pr.Message)
		}
	})
	if err != nil {
		a.Job, a.Error = "failed", err.Error()
		_ = s.Store.SaveAnalysis(ctx, a)
		s.Progress.Update(a.ID, "failed", "error", -1, err.Error())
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
	}
	if err != nil {
		a.Error = "anchor failed: " + err.Error()
		_ = s.Store.SaveAnalysis(ctx, a)
		slog.Error("anchor failed", "analysis", a.ID, "tx", tx, "err", err)
		return err
	}
	a.Error = ""
	_ = s.Store.SaveAnalysis(ctx, a)
	slog.Info("anchored", "analysis", a.ID, "tx", tx)
	return nil
}

// QueueAnchor anchors an already finished analysis (e.g. one a user ran from the map).
func (s *Service) QueueAnchor(a *store.Analysis) error {
	if a.Job != "done" {
		return errors.New("analysis is not finished")
	}
	if s.Anchor == nil {
		return errors.New("anchoring disabled: no anchor key")
	}
	if a.Error != "" {
		a.Error = ""
		_ = s.Store.SaveAnalysis(context.Background(), a)
	}
	ac := *a
	return s.enqueue(func(ctx context.Context) { _ = s.anchorAnalysis(ctx, &ac) })
}

// ---------- payment periods

// Steward modes. In ModeOwnNode the steward (cooperative, NGO) runs its own Fiber node: it issues the hold
// invoice for Keepwood's payment hash and settles it itself with the preimage Keepwood reveals after
// verification. Keepwood never holds the steward's keys and cannot cancel its invoice; if verification
// fails Keepwood simply withholds the preimage and the funder's payment returns when the invoice is
// cancelled or its HTLC expires.
const (
	ModeKeepwood = "keepwood"
	ModeOwnNode  = "own_node"
)

// QueuePeriod opens a payout period of amount base units of asset (see fiber.Assets).
// For ModeOwnNode the period waits for the steward's invoice (SubmitInvoice) before anything is queued.
func (s *Service) QueuePeriod(ctx context.Context, p *store.Parcel, start, end string, asset fiber.Asset, amount uint64,
	mode, stewardPubkey string) (*store.Period, error) {
	pre := make([]byte, 32)
	if _, err := rand.Read(pre); err != nil {
		return nil, err
	}
	h := sha256.Sum256(pre)
	per := &store.Period{
		ID: store.NewID("pd"), ParcelID: p.ID, PeriodStart: start, PeriodEnd: end, Asset: asset.Symbol, Amount: int64(amount),
		StewardMode: mode, StewardPubkey: stewardPubkey, State: "created", Preimage: "0x" + hex.EncodeToString(pre), PaymentHash: "0x" + hex.EncodeToString(h[:]),
	}
	if err := s.Store.CreatePeriod(ctx, per); err != nil {
		return nil, err
	}
	s.Store.AddEvent(ctx, per.ID, "created", fmt.Sprintf("Payment hash %s (Keepwood keeps the preimage)", per.PaymentHash))
	if mode == ModeOwnNode {
		s.set(ctx, per, "awaiting_invoice", "awaiting_invoice", fmt.Sprintf(
			"waiting for steward node %s to issue a hold invoice for %s with this payment_hash",
			short(stewardPubkey), asset.Format(amount)))
		return per, nil
	}
	s.Progress.Start(JobStatus{
		ID: per.ID, Kind: "period", PeriodID: per.ID, ParcelID: p.ID, ParcelName: p.Name,
		PeriodStart: start, PeriodEnd: end, State: "queued", Stage: "queued", Pct: 0,
		Message: "Waiting in payout queue...",
	})
	perCopy := *per
	if err := s.enqueue(func(ctx context.Context) { s.runPeriod(ctx, p, &perCopy) }); err != nil {
		s.Progress.Update(per.ID, "failed", "queued", 0, err.Error())
		s.fail(ctx, per, err)
		return nil, err
	}
	return per, nil
}

func (s *Service) fail(ctx context.Context, per *store.Period, err error) {
	per.State, per.Error = "failed", err.Error()
	_ = s.Store.SavePeriod(ctx, per)
	s.Store.AddEvent(ctx, per.ID, "failed", err.Error())
	s.Progress.Update(per.ID, "failed", "failed", -1, err.Error())
	slog.Error("period failed", "id", per.ID, "err", err)
}

func (s *Service) set(ctx context.Context, per *store.Period, state, kind, detail string) {
	per.State = state
	_ = s.Store.SavePeriod(ctx, per)
	s.Store.AddEvent(ctx, per.ID, kind, detail)
	if state == "settled" {
		s.releaseFor(per)
	}
}

func (s *Service) runPeriod(ctx context.Context, p *store.Parcel, per *store.Period) {
	asset, ok := s.Assets[per.Asset]
	if !ok {
		s.fail(ctx, per, fmt.Errorf("unknown asset %q", per.Asset))
		return
	}
	amt := asset.Format(uint64(per.Amount))

	own := per.StewardMode == ModeOwnNode
	s.Progress.Update(per.ID, "running", "hold_invoice", 5, "Issuing Fiber hold invoice for "+amt+"...")
	// 1. Steward creates a hold invoice locked to Keepwood's payment hash (own node: already submitted).
	if !own {
		inv, err := s.Steward.NewHoldInvoice(ctx, asset, uint64(per.Amount), per.PaymentHash,
			fmt.Sprintf("Keepwood %s %s..%s", p.ID, per.PeriodStart, per.PeriodEnd), 3600)
		if err != nil {
			s.fail(ctx, per, err)
			return
		}
		per.Invoice = inv
		s.set(ctx, per, "invoice_created", "hold_invoice", "steward issued hold invoice for "+amt)
	}

	// 2. Funder pays through the hub; the steward node receives the TLC (tagged with Keepwood custom_records) but cannot claim it yet.
	s.Progress.Update(per.ID, "running", "funds_held", 10, "Locking "+amt+" through Fiber route funder → hub → steward...")
	rec := fmt.Sprintf("KWD1|%s|%s|%s..%s", per.ID, p.ID, per.PeriodStart, per.PeriodEnd)
	_, tagged, err := s.Funder.SendPaymentWithRecords(ctx, per.Invoice, map[string]string{fiber.CustomRecordKey: fiber.EncodeRecord(rec)})
	if err != nil {
		s.fail(ctx, per, err)
		return
	}
	if own {
		// Keepwood cannot see the steward's invoice; the funder's payment staying in flight means it is held.
		if err := s.waitHeld(ctx, per.PaymentHash, 15*time.Second, 90*time.Second); err != nil {
			s.fail(ctx, per, fmt.Errorf("payment not held by the steward node: %w", err))
			return
		}
	} else if err := s.waitInvoice(ctx, per.PaymentHash, "Received", 90*time.Second); err != nil {
		st, fe, _ := s.Funder.PaymentStatus(ctx, per.PaymentHash)
		_ = s.Steward.CancelInvoice(ctx, per.PaymentHash)
		s.fail(ctx, per, fmt.Errorf("payment not held: %v (funder payment %s %s)", err, st, fe))
		return
	}
	heldDetail := amt + " locked in route funder -> hub -> steward"
	if tagged {
		heldDetail += " (custom_records " + fiber.CustomRecordKey + ": " + rec + ")"
	}
	s.set(ctx, per, "funds_held", "funds_held", heldDetail)

	// 3. Satellite analysis -> Evidence Bundle.
	a := &store.Analysis{ID: store.NewID("an"), ParcelID: p.ID, PeriodStart: per.PeriodStart, PeriodEnd: per.PeriodEnd}
	if err := s.Store.CreateAnalysis(ctx, a); err != nil {
		s.refund(ctx, per, "store error: "+err.Error())
		return
	}
	per.AnalysisID = a.ID
	s.Progress.SetAnalysisID(per.ID, a.ID)
	s.Progress.Start(JobStatus{
		ID: a.ID, Kind: "analysis", AnalysisID: a.ID, PeriodID: per.ID, ParcelID: p.ID, ParcelName: p.Name,
		PeriodStart: per.PeriodStart, PeriodEnd: per.PeriodEnd, State: "running", Stage: "grid", Pct: 2,
		Message: "Starting satellite check for payout period...",
	})
	s.set(ctx, per, "analyzing", "analysis_started", "querying Sentinel-2 / Sentinel-1 / Landsat")
	if err := s.runAnalysis(ctx, p, a, true, per.ID); err != nil {
		s.refund(ctx, per, "analysis failed: "+err.Error())
		return
	}
	s.Progress.Update(a.ID, "done", "done", 100, ResultLabel(a.Result)+": "+a.Reason)
	s.set(ctx, per, "analyzed", "analysis_done", fmt.Sprintf("%s: %s (bundle sha256 %s)", ResultLabel(a.Result), a.Reason, a.BundleSHA256))

	// 4. Anchor the bundle hash on CKB before money moves, so the decision is publicly checkable.
	s.Progress.Update(per.ID, "running", "anchor", 86, "Anchoring SHA-256 proof on CKB testnet...")
	if err := s.anchorAnalysis(ctx, a); err != nil {
		s.refund(ctx, per, "anchor failed: "+err.Error())
		return
	}
	s.set(ctx, per, "anchored", "anchored", "CKB tx "+a.AnchorTx)

	// 5. Release or refund.
	if own {
		if Verified(a.Result) {
			s.set(ctx, per, "released", "preimage_released",
				"preimage published to the steward-run node; it settles the invoice itself and receives "+amt)
			s.Progress.Update(per.ID, "done", "done", 100, "Release secret published for steward-run node")
		} else {
			s.set(ctx, per, "withheld", "preimage_withheld", ResultLabel(a.Result)+": "+a.Reason+
				". Preimage withheld: the steward cannot claim the payout; the funder is refunded when the invoice is cancelled or expires")
			s.Progress.Update(per.ID, "done", "done", 100, "Release secret withheld; awaiting refund")
		}
		s.watchOwnNode(per)
		return
	}
	if Verified(a.Result) {
		s.Progress.Update(per.ID, "running", "settle", 95, "Revealing release secret & settling "+amt+" to steward...")
		if err := s.Steward.SettleInvoice(ctx, per.PaymentHash, per.Preimage); err != nil {
			s.refund(ctx, per, "settle failed: "+err.Error())
			return
		}
		_ = s.waitInvoice(ctx, per.PaymentHash, "Paid", 60*time.Second)
		s.set(ctx, per, "settled", "settled", "preimage released, steward received "+amt)
		s.Progress.Update(per.ID, "done", "done", 100, "Paid "+amt+" to steward")
		return
	}
	s.Progress.Update(per.ID, "running", "refund", 95, "Cancelling hold invoice & refunding funder...")
	s.refund(ctx, per, ResultLabel(a.Result)+": "+a.Reason)
}

// ResultLabel is the result as the app shows it (see docs/GLOSSARY.md).
func ResultLabel(r string) string {
	switch r {
	case "verified_intact":
		return "Forest intact"
	case "verified_intact_radar":
		return "Forest intact (radar)"
	case "needs_review":
		return "Forest loss flagged"
	case "cloud_gap":
		return "No clear imagery"
	}
	return r
}

func (s *Service) refund(ctx context.Context, per *store.Period, why string) {
	if per.StewardMode == ModeOwnNode { // Keepwood cannot cancel the steward's invoice: withhold the preimage
		s.set(ctx, per, "withheld", "preimage_withheld", why+
			". Preimage withheld: the funder is refunded when the invoice is cancelled or expires")
		s.Progress.Update(per.ID, "done", "done", 100, "Release secret withheld: "+why)
		s.watchOwnNode(per)
		return
	}
	if err := s.Steward.CancelInvoice(ctx, per.PaymentHash); err != nil {
		s.fail(ctx, per, fmt.Errorf("cancel invoice failed (TLC will expire and refund on its own): %w; reason: %s", err, why))
		return
	}
	s.set(ctx, per, "refunded", "refunded", "invoice cancelled, funder refunded: "+why)
	s.Progress.Update(per.ID, "done", "done", 100, "Refunded to funder ("+why+")")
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
	if per.State == "settled" || (per.StewardMode == ModeOwnNode && per.State == "released") {
		return per.Preimage
	}
	return ""
}

// SubmitInvoice accepts the hold invoice a steward's own node issued for an own_node period, after checking
// it is signed by the registered steward node and asks for exactly this period's hash, amount and asset.
func (s *Service) SubmitInvoice(ctx context.Context, per *store.Period, invoice string) error {
	if per.StewardMode != ModeOwnNode || per.State != "awaiting_invoice" {
		return errors.New("this period is not waiting for a steward invoice")
	}
	asset, ok := s.Assets[per.Asset]
	if !ok {
		return fmt.Errorf("unknown asset %q", per.Asset)
	}
	inv, err := s.Funder.ParseInvoice(ctx, invoice)
	if err != nil {
		return fmt.Errorf("invoice does not parse: %w", err)
	}
	switch {
	case inv.Currency != "Fibt":
		return errors.New("invoice must be a testnet (Fibt) invoice")
	case !strings.EqualFold(inv.PaymentHash, per.PaymentHash):
		return errors.New("invoice payment_hash is not this period's payment_hash")
	case inv.Amount != uint64(per.Amount):
		return fmt.Errorf("invoice amount must be %s", asset.Format(uint64(per.Amount)))
	case !asset.Matches(inv.UDTScript):
		return fmt.Errorf("invoice must be in %s", asset.Symbol)
	case !strings.EqualFold(strings.TrimPrefix(inv.Payee, "0x"), strings.TrimPrefix(per.StewardPubkey, "0x")):
		return errors.New("invoice is not signed by the steward node registered for this period")
	case inv.HashAlgo != "" && inv.HashAlgo != "sha256":
		return errors.New("invoice must use sha256")
	}
	p, err := s.Store.GetParcel(ctx, per.ParcelID)
	if err != nil {
		return err
	}
	claimed, err := s.Store.ClaimOwnNodeInvoice(ctx, per.ID, invoice)
	if err != nil {
		return err
	}
	if !claimed {
		return errors.New("this period is not waiting for a steward invoice")
	}
	per.Invoice = invoice
	per.State = "invoice_created"
	s.Progress.Start(JobStatus{
		ID: per.ID, Kind: "period", PeriodID: per.ID, ParcelID: p.ID, ParcelName: p.Name,
		PeriodStart: per.PeriodStart, PeriodEnd: per.PeriodEnd, State: "queued", Stage: "hold_invoice", Pct: 5,
		Message: "Steward invoice verified; queued to lock funds...",
	})
	perCopy := *per
	if err := s.enqueue(func(ctx context.Context) { s.runPeriod(ctx, p, &perCopy) }); err != nil {
		s.Progress.Update(per.ID, "failed", "hold_invoice", 0, err.Error())
		per.State, per.Invoice = "awaiting_invoice", ""
		_ = s.Store.SavePeriod(ctx, per)
		return err
	}
	s.Store.AddEvent(ctx, per.ID, "hold_invoice", fmt.Sprintf("steward node %s issued hold invoice for %s",
		short(per.StewardPubkey), asset.Format(uint64(per.Amount))))
	return nil
}

// waitHeld waits until the funder's payment has stayed in flight for `hold` (the steward node holds the HTLC).
func (s *Service) waitHeld(ctx context.Context, hash string, hold, max time.Duration) error {
	deadline, since := time.Now().Add(max), time.Time{}
	for time.Now().Before(deadline) {
		st, fe, err := s.Funder.PaymentStatus(ctx, hash)
		if err == nil {
			switch st {
			case "Failed":
				return fmt.Errorf("payment failed: %s", fe)
			case "Success":
				return errors.New("payment settled before verification")
			case "Inflight":
				if since.IsZero() {
					since = time.Now()
				}
				if time.Since(since) >= hold {
					return nil
				}
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
	return errors.New("timed out")
}

// watchOwnNode follows the funder's payment until the steward node settles (released) or the payment
// fails back to the funder (withheld). Runs outside the job queue; ResumeOwnNode restarts it after a restart.
func (s *Service) watchOwnNode(per *store.Period) {
	go func() {
		ctx := context.Background()
		for end := time.Now().Add(48 * time.Hour); time.Now().Before(end); time.Sleep(5 * time.Second) {
			st, _, err := s.Funder.PaymentStatus(ctx, per.PaymentHash)
			if err != nil {
				continue
			}
			if st == "Success" {
				s.set(ctx, per, "settled", "settled", "steward node settled the invoice with the released preimage")
				return
			}
			if st == "Failed" {
				msg := "payment returned to the funder"
				if per.State == "released" {
					msg = "steward node did not settle; " + msg
				}
				s.set(ctx, per, "refunded", "refunded", msg)
				return
			}
		}
	}()
}

// ResumeOwnNode restarts watchers for own_node periods that were waiting when the API stopped.
func (s *Service) ResumeOwnNode(ctx context.Context) {
	ps, err := s.Store.AllPeriods(ctx)
	if err != nil {
		return
	}
	for _, per := range ps {
		if per.StewardMode == ModeOwnNode && (per.State == "released" || per.State == "withheld") {
			s.watchOwnNode(per)
		}
	}
}

func short(pk string) string {
	if len(pk) > 14 {
		return pk[:8] + "…" + pk[len(pk)-6:]
	}
	return pk
}
