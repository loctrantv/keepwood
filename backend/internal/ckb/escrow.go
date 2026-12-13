package ckb

// Escrow: a multi-month budget locked on CKB L1 in a 2-of-2 multisig cell (funder + Keepwood).
//
//   - Lock: the funder sends the budget to the multisig address.
//   - Release: each verified month, both keys sign a tx that sends one tranche to the
//     funder's Fiber node (to top up the payout channel) and returns the rest to the multisig.
//   - Refund: whenever a new escrow cell is created, both keys pre-sign a tx that returns the
//     whole cell to the funder. Its input carries an absolute block-number `since` (the block
//     expected at the deadline), so the chain accepts it only after that block. The legacy
//     multisig script requires input since flags to match its own (absolute block number,
//     value 0 when the args carry no since), so a timestamp since fails with error -23. The funder keeps that tx and can broadcast it alone,
//     so Keepwood cannot freeze the money and the funder cannot pull it back before the deadline.
//
// Uses the standard secp256k1_blake160_multisig_all (legacy) script: no custom on-chain code.

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"github.com/nervosnetwork/ckb-sdk-go/v2/address"
	"github.com/nervosnetwork/ckb-sdk-go/v2/crypto/blake2b"
	"github.com/nervosnetwork/ckb-sdk-go/v2/crypto/secp256k1"
	"github.com/nervosnetwork/ckb-sdk-go/v2/rpc"
	"github.com/nervosnetwork/ckb-sdk-go/v2/systemscript"
	"github.com/nervosnetwork/ckb-sdk-go/v2/transaction/signer"
	"github.com/nervosnetwork/ckb-sdk-go/v2/types"
)

const (
	EscrowFee  = 100000         // 0.001 CKB per escrow tx (≈600 bytes at 1000 shannons/KB, with margin)
	MinCellCKB = 61 * 100000000 // a secp256k1 or 20-byte multisig lock cell occupies 61 CKB
)

// legacy multisig dep group on testnet
var multisigDep = &types.CellDep{
	OutPoint: &types.OutPoint{TxHash: types.HexToHash("0xf8de3bb47d055cdf460d93a2a6e1b05f7432f9777c8c474abf4eec1d4aee5d37"), Index: 1},
	DepType:  types.DepTypeDepGroup,
}

// Escrow holds the two signing keys. In this demo both live on the Keepwood server; in production
// the funder signs from their own wallet and only Keepwood's key is here.
type Escrow struct {
	RPC        rpc.Client
	Funder     *Wallet
	keepwood   *secp256k1.Secp256k1Key
	Config     *systemscript.MultisigConfig
	Lock       *types.Script
	Address    string
	KeepwoodPK string
}

func NewEscrow(rpcURL, funderKeyFile, keepwoodKeyFile string) (*Escrow, error) {
	f, err := NewWallet(rpcURL, funderKeyFile)
	if err != nil {
		return nil, fmt.Errorf("funder %w", err)
	}
	_, k, err := ReadKey(keepwoodKeyFile)
	if err != nil {
		return nil, fmt.Errorf("escrow key: %w", err)
	}
	cfg := systemscript.NewMultisigConfig(0, 2)
	cfg.AddKeyHash(blake2b.Blake160(f.Key.PubKey()))
	cfg.AddKeyHash(blake2b.Blake160(k.PubKey()))
	lock, err := systemscript.Secp256k1Blake160Multisig(cfg, systemscript.MultisigLegacy)
	if err != nil {
		return nil, err
	}
	addr, err := (&address.Address{Script: lock, Network: Network}).Encode()
	if err != nil {
		return nil, err
	}
	return &Escrow{RPC: f.RPC, Funder: f, keepwood: k, Config: cfg, Lock: lock, Address: addr,
		KeepwoodPK: "0x" + hex.EncodeToString(k.PubKey())}, nil
}

// Cell is one live escrow cell.
type Cell struct {
	TxHash   string `json:"tx_hash"`
	Index    uint32 `json:"index"`
	Capacity uint64 `json:"capacity"`
}

// Fund sends `shannons` from the funder wallet to the multisig and waits for the commit.
// The SDK builder puts the requested output first, so the escrow cell is output 0.
func (e *Escrow) Fund(ctx context.Context, shannons uint64) (Cell, error) {
	h, err := e.Funder.SendCKB(ctx, e.Address, shannons)
	if err != nil {
		return Cell{}, err
	}
	if err := WaitCommitted(ctx, e.RPC, h); err != nil {
		return Cell{}, err
	}
	tx, err := e.RPC.GetTransaction(ctx, h, nil, nil)
	if err != nil || tx == nil || tx.Transaction == nil {
		return Cell{}, fmt.Errorf("read fund tx: %v", err)
	}
	for i, o := range tx.Transaction.Outputs {
		if o.Lock.Hash() == e.Lock.Hash() {
			return Cell{TxHash: h.String(), Index: uint32(i), Capacity: o.Capacity}, nil
		}
	}
	return Cell{}, fmt.Errorf("fund tx %s has no escrow output", h.String())
}

// RefundTx builds and co-signs the time-locked refund of `c` to the funder, valid from block `deadlineBlock`.
func (e *Escrow) RefundTx(c Cell, deadlineBlock uint64) (*types.Transaction, error) {
	tx := e.spend(c, deadlineBlock) // since flags 0: absolute block number
	tx.Outputs = []*types.CellOutput{{Capacity: c.Capacity - EscrowFee, Lock: e.Funder.Lock}}
	tx.OutputsData = [][]byte{{}}
	return tx, e.sign(tx)
}

// Release co-signs and sends `tranche` shannons to `to`, the rest back to the multisig.
// Returns the release tx hash and the new escrow cell (Capacity 0 if the escrow is now empty).
func (e *Escrow) Release(ctx context.Context, c Cell, to string, tranche uint64) (string, Cell, error) {
	dest, err := address.Decode(to)
	if err != nil {
		return "", Cell{}, fmt.Errorf("release address: %w", err)
	}
	if tranche < MinCellCKB {
		return "", Cell{}, fmt.Errorf("tranche must be at least 61 CKB")
	}
	tx := e.spend(c, 0)
	rest := int64(c.Capacity) - int64(tranche) - EscrowFee
	switch {
	case rest < 0:
		return "", Cell{}, fmt.Errorf("escrow holds %d shannons, tranche needs %d", c.Capacity, tranche+EscrowFee)
	case rest < MinCellCKB: // too small to stay a cell: pay it all out
		tx.Outputs = []*types.CellOutput{{Capacity: c.Capacity - EscrowFee, Lock: dest.Script}}
		tx.OutputsData = [][]byte{{}}
	default:
		tx.Outputs = []*types.CellOutput{
			{Capacity: tranche, Lock: dest.Script},
			{Capacity: uint64(rest), Lock: e.Lock},
		}
		tx.OutputsData = [][]byte{{}, {}}
	}
	if err := e.sign(tx); err != nil {
		return "", Cell{}, err
	}
	h, err := e.RPC.SendTransaction(ctx, tx)
	if err != nil {
		return "", Cell{}, err
	}
	next := Cell{}
	if len(tx.Outputs) == 2 {
		next = Cell{TxHash: h.String(), Index: 1, Capacity: uint64(rest)}
	}
	return h.String(), next, WaitCommitted(ctx, e.RPC, *h)
}

// BlockAt estimates the block number the chain reaches at time t, from the last 2000 blocks' pace.
func (e *Escrow) BlockAt(ctx context.Context, t time.Time) (uint64, error) {
	tip, err := e.RPC.GetTipHeader(ctx)
	if err != nil {
		return 0, err
	}
	var span uint64 = 2000
	if tip.Number < span {
		span = tip.Number
	}
	var msPerBlock float64 = 10_000
	if span > 0 {
		old, err := e.RPC.GetHeaderByNumber(ctx, tip.Number-span, nil)
		if err != nil {
			return 0, err
		}
		if tip.Timestamp > old.Timestamp {
			msPerBlock = float64(tip.Timestamp-old.Timestamp) / float64(span)
		}
	}
	ahead := float64(t.UnixMilli()-int64(tip.Timestamp)) / msPerBlock
	if ahead < 1 {
		ahead = 1
	}
	return tip.Number + uint64(ahead), nil
}

// TipBlock returns the current block number.
func (e *Escrow) TipBlock(ctx context.Context) (uint64, error) {
	h, err := e.RPC.GetTipHeader(ctx)
	if err != nil {
		return 0, err
	}
	return h.Number, nil
}

// Broadcast sends a stored pre-signed tx (the refund).
func (e *Escrow) Broadcast(ctx context.Context, txJSON []byte) (string, error) {
	var tx types.Transaction
	if err := json.Unmarshal(txJSON, &tx); err != nil {
		return "", err
	}
	h, err := e.RPC.SendTransaction(ctx, &tx)
	if err != nil {
		return "", err
	}
	return h.String(), nil
}

// Live reports whether the cell is still unspent.
func (e *Escrow) Live(ctx context.Context, c Cell) (bool, error) {
	pool := true
	r, err := e.RPC.GetLiveCell(ctx, &types.OutPoint{TxHash: types.HexToHash(c.TxHash), Index: c.Index}, false, &pool)
	if err != nil {
		return false, err
	}
	return r.Status == "live", nil
}

func (e *Escrow) spend(c Cell, since uint64) *types.Transaction {
	return &types.Transaction{
		Version:    0,
		CellDeps:   []*types.CellDep{multisigDep},
		HeaderDeps: []types.Hash{},
		Inputs: []*types.CellInput{{
			Since:          since,
			PreviousOutput: &types.OutPoint{TxHash: types.HexToHash(c.TxHash), Index: c.Index},
		}},
	}
}

// sign fills witness 0 with the multisig header and both signatures (funder first, then Keepwood).
func (e *Escrow) sign(tx *types.Transaction) error {
	placeholder := (&types.WitnessArgs{Lock: e.Config.WitnessPlaceholderInLock()}).Serialize()
	tx.Witnesses = [][]byte{placeholder}
	lock := e.Config.Encode()
	for _, k := range []*secp256k1.Secp256k1Key{e.Funder.Key, e.keepwood} {
		sig, err := signer.SignTransaction(tx, []int{0}, placeholder, k)
		if err != nil {
			return err
		}
		lock = append(lock, sig...)
	}
	tx.Witnesses[0] = (&types.WitnessArgs{Lock: lock}).Serialize()
	tx.Hash = tx.ComputeHash()
	return nil
}

func WaitCommitted(ctx context.Context, c rpc.Client, h types.Hash) error {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	t := time.NewTicker(3 * time.Second)
	defer t.Stop()
	for {
		r, err := c.GetTransaction(ctx, h, nil, nil)
		if err == nil && r != nil && r.TxStatus != nil {
			switch r.TxStatus.Status {
			case types.TransactionStatusCommitted:
				return nil
			case types.TransactionStatusRejected:
				reason := ""
				if r.TxStatus.Reason != nil {
					reason = *r.TxStatus.Reason
				}
				return fmt.Errorf("tx %s rejected: %s", h.String(), reason)
			}
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("tx %s not committed yet: %w", h.String(), ctx.Err())
		case <-t.C:
		}
	}
}
