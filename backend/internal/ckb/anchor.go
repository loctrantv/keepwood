// Package ckb anchors Evidence Bundle hashes on CKB testnet with the official ckb-sdk-go/v2.
//
// Anchor format: one output cell locked to the anchor wallet with data
//
//	"KWD1" (4 bytes) || sha256(canonical bundle JSON) (32 bytes)
//
// Anyone can read the tx from any CKB node and compare the 32 bytes with the bundle they downloaded.
// Old anchor cells may be spent again as inputs later (capacity is recycled); the tx itself stays on chain.
package ckb

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/nervosnetwork/ckb-sdk-go/v2/address"
	"github.com/nervosnetwork/ckb-sdk-go/v2/collector"
	"github.com/nervosnetwork/ckb-sdk-go/v2/collector/builder"
	"github.com/nervosnetwork/ckb-sdk-go/v2/crypto/secp256k1"
	"github.com/nervosnetwork/ckb-sdk-go/v2/indexer"
	"github.com/nervosnetwork/ckb-sdk-go/v2/rpc"
	"github.com/nervosnetwork/ckb-sdk-go/v2/systemscript"
	"github.com/nervosnetwork/ckb-sdk-go/v2/transaction/signer"
	"github.com/nervosnetwork/ckb-sdk-go/v2/types"
)

var Magic = []byte("KWD1")

const Network = types.NetworkTest

type Anchorer struct {
	rpc     rpc.Client
	keyHex  string
	Address string
	lock    *types.Script
	mu      sync.Mutex // one anchor tx at a time: the next one needs the previous change cell
}

func NewAnchorer(rpcURL, keyFile string) (*Anchorer, error) {
	raw, err := os.ReadFile(keyFile)
	if err != nil {
		return nil, fmt.Errorf("anchor key: %w", err)
	}
	keyHex := strings.TrimSpace(string(raw))
	key, err := secp256k1.HexToKey(keyHex)
	if err != nil {
		return nil, fmt.Errorf("anchor key: %w", err)
	}
	lock := systemscript.Secp256K1Blake160SignhashAll(key)
	addr, err := (&address.Address{Script: lock, Network: Network}).Encode()
	if err != nil {
		return nil, err
	}
	c, err := rpc.Dial(rpcURL)
	if err != nil {
		return nil, err
	}
	return &Anchorer{rpc: c, keyHex: keyHex, Address: addr, lock: lock}, nil
}

// Balance returns the anchor wallet's live capacity in shannons.
func (a *Anchorer) Balance(ctx context.Context) (uint64, error) {
	r, err := a.rpc.GetCellsCapacity(ctx, &indexer.SearchKey{Script: a.lock, ScriptType: types.ScriptTypeLock, ScriptSearchMode: types.ScriptSearchModeExact})
	if err != nil {
		return 0, err
	}
	return r.Capacity, nil
}

func Payload(sha256Hex string) ([]byte, error) {
	h, err := hex.DecodeString(strings.TrimPrefix(sha256Hex, "0x"))
	if err != nil || len(h) != 32 {
		return nil, errors.New("bundle hash must be 32 bytes hex")
	}
	return append(append([]byte{}, Magic...), h...), nil
}

// Anchor sends the tx and waits until it is committed (or ctx expires). Returns the tx hash.
func (a *Anchorer) Anchor(ctx context.Context, sha256Hex string) (string, error) {
	data, err := Payload(sha256Hex)
	if err != nil {
		return "", err
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	iter := collector.NewLiveCellIterator(a.rpc, &indexer.SearchKey{
		Script: a.lock, ScriptType: types.ScriptTypeLock, ScriptSearchMode: types.ScriptSearchModeExact, WithData: true,
	})
	b := builder.NewCkbTransactionBuilder(Network, iter)
	out := &types.CellOutput{Lock: a.lock}
	out.Capacity = out.OccupiedCapacity(data)
	b.AddOutput(out, data)
	addr, _ := (&address.Address{Script: a.lock, Network: Network}).Encode()
	if err := b.AddChangeOutputByAddress(addr); err != nil {
		return "", err
	}
	tx, err := b.Build()
	if err != nil {
		return "", fmt.Errorf("build anchor tx: %w", err)
	}
	if _, err := signer.GetTransactionSignerInstance(Network).SignTransactionByPrivateKeys(tx, a.keyHex); err != nil {
		return "", fmt.Errorf("sign anchor tx: %w", err)
	}
	h, err := a.rpc.SendTransaction(ctx, tx.TxView)
	if err != nil {
		return "", fmt.Errorf("send anchor tx: %w", err)
	}
	txHash := h.String()
	return txHash, a.waitCommitted(ctx, *h)
}

func (a *Anchorer) waitCommitted(ctx context.Context, h types.Hash) error {
	t := time.NewTicker(3 * time.Second)
	defer t.Stop()
	for {
		r, err := a.rpc.GetTransaction(ctx, h, nil, nil)
		if err == nil && r != nil && r.TxStatus != nil && r.TxStatus.Status == types.TransactionStatusCommitted {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("anchor tx %s not committed yet: %w", h.String(), ctx.Err())
		case <-t.C:
		}
	}
}

// Verify reads a tx from chain and reports whether one of its outputs carries the anchor for sha256Hex.
func (a *Anchorer) Verify(ctx context.Context, txHash, sha256Hex string) (bool, string, error) {
	want, err := Payload(sha256Hex)
	if err != nil {
		return false, "", err
	}
	r, err := a.rpc.GetTransaction(ctx, types.HexToHash(txHash), nil, nil)
	if err != nil {
		return false, "", err
	}
	if r == nil || r.Transaction == nil {
		return false, "", errors.New("tx not found")
	}
	for _, d := range r.Transaction.OutputsData {
		if bytes.Equal(d, want) {
			return true, string(r.TxStatus.Status), nil
		}
	}
	return false, string(r.TxStatus.Status), nil
}
