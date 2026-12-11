// Keepwood API: parcels, satellite analyses, CKB anchoring and Fiber hold-invoice payouts.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"keepwood/backend/internal/api"
	"keepwood/backend/internal/ckb"
	"keepwood/backend/internal/config"
	"keepwood/backend/internal/fiber"
	"keepwood/backend/internal/geo"
	"keepwood/backend/internal/presets"
	"keepwood/backend/internal/service"
	"keepwood/backend/internal/store"
	"keepwood/backend/internal/worker"
)

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stdout, nil)))
	cfg := config.Load()

	st, err := store.Open(cfg.DBPath)
	if err != nil {
		slog.Error("open db", "err", err)
		os.Exit(1)
	}
	defer st.Close()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	_ = st.FailStale(ctx)
	seedPresets(ctx, st)

	var anchorer *ckb.Anchorer
	if a, err := ckb.NewAnchorer(cfg.CKBRPC, cfg.AnchorKeyFile); err != nil {
		slog.Warn("CKB anchoring disabled", "err", err)
	} else {
		anchorer = a
		slog.Info("anchor wallet", "address", a.Address)
	}

	svc := service.New(st, worker.New(cfg.WorkerURL), anchorer,
		fiber.New("funder", cfg.FunderRPC), fiber.New("hub", cfg.HubRPC), fiber.New("steward", cfg.StewardRPC))
	if e, err := ckb.NewEscrow(cfg.CKBRPC, cfg.EscrowFunderKey, cfg.EscrowKey); err != nil {
		slog.Warn("CKB escrow disabled", "err", err)
	} else {
		svc.Escrow, svc.EscrowPayout = e, cfg.EscrowPayout
		if svc.EscrowPayout == "" {
			svc.EscrowPayout = e.Funder.Address
		}
		slog.Info("escrow multisig", "address", e.Address, "funder", e.Funder.Address, "payout", svc.EscrowPayout)
	}
	go svc.Run(ctx)
	svc.ResumeOwnNode(ctx)

	srv := &http.Server{Addr: cfg.Addr, Handler: api.New(cfg, svc).Router(), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		slog.Info("listening", "addr", cfg.Addr)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("http", "err", err)
			stop()
		}
	}()
	<-ctx.Done()
	sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(sctx)
}

func seedPresets(ctx context.Context, st *store.Store) {
	for _, p := range presets.All {
		raw, err := presets.FS.ReadFile(p.File)
		if err != nil {
			slog.Error("preset", "id", p.ID, "err", err)
			continue
		}
		g, ha, err := geo.Normalize(raw)
		if err != nil {
			slog.Error("preset", "id", p.ID, "err", err)
			continue
		}
		if err := st.UpsertParcel(ctx, &store.Parcel{ID: p.ID, Name: p.Name, Kind: "preset", GeoJSON: string(g),
			AreaHa: ha, Source: "preset control parcel", Note: p.Note}); err != nil {
			slog.Error("preset", "id", p.ID, "err", err)
		}
	}
}
