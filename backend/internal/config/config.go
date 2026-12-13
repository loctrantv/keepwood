package config

import (
	"os"
	"strings"
)

type Config struct {
	Addr          string // listen address
	DBPath        string // SQLite file
	WorkerURL     string // Python worker
	CKBRPC        string // CKB testnet RPC
	AnchorKeyFile string // hex private key file for the anchor wallet
	FunderRPC     string // fnn RPC endpoints
	HubRPC        string
	StewardRPC    string
	CORSOrigins   []string // allowed origins, "*" for any
	ExplorerTx    string   // explorer URL prefix for tx hashes
	AdminToken    string   // X-Admin-Token value that skips the rate limit (seeding scripts); empty = off
	LossDir       string   // worker loss-history directory (cleaned when a parcel is reset or deleted)
	// escrow: the funder's L1 wallet key, Keepwood's co-signing key, default tranche destination
	EscrowFunderKey string
	EscrowKey       string
	EscrowPayout    string
}

func env(k, def string) string {
	if v := strings.TrimSpace(os.Getenv(k)); v != "" {
		return v
	}
	return def
}

func splitCSV(v string) []string {
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func Load() Config {
	return Config{
		Addr:            env("KW_ADDR", ":8790"),
		DBPath:          env("KW_DB", "data/keepwood.db"),
		WorkerURL:       env("KW_WORKER_URL", "http://127.0.0.1:8791"),
		CKBRPC:          env("KW_CKB_RPC", "https://testnet.ckbapp.dev/"),
		AnchorKeyFile:   env("KW_ANCHOR_KEY_FILE", "data/anchor.key"),
		FunderRPC:       env("KW_FIBER_FUNDER", "http://127.0.0.1:8227"),
		HubRPC:          env("KW_FIBER_HUB", "http://127.0.0.1:8237"),
		StewardRPC:      env("KW_FIBER_STEWARD", "http://127.0.0.1:8247"),
		CORSOrigins:     splitCSV(env("KW_CORS_ORIGINS", "*")),
		ExplorerTx:      env("KW_EXPLORER_TX", "https://testnet.explorer.nervos.org/transaction/"),
		AdminToken:      env("KW_ADMIN_TOKEN", ""),
		LossDir:         env("KW_LOSS_DIR", "data/loss"),
		EscrowFunderKey: env("KW_ESCROW_FUNDER_KEY_FILE", "data/funder.key"),
		EscrowKey:       env("KW_ESCROW_KEY_FILE", "data/escrow.key"),
		EscrowPayout:    env("KW_ESCROW_PAYOUT", ""),
	}
}
