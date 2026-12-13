package ckb

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/nervosnetwork/ckb-sdk-go/v2/address"
	"github.com/nervosnetwork/ckb-sdk-go/v2/collector"
	"github.com/nervosnetwork/ckb-sdk-go/v2/collector/builder"
	"github.com/nervosnetwork/ckb-sdk-go/v2/crypto/secp256k1"
	"github.com/nervosnetwork/ckb-sdk-go/v2/rpc"
	"github.com/nervosnetwork/ckb-sdk-go/v2/systemscript"
	"github.com/nervosnetwork/ckb-sdk-go/v2/transaction/signer"
	"github.com/nervosnetwork/ckb-sdk-go/v2/types"
)

// Wallet is a single-key secp256k1 testnet wallet (e.g. a Fiber node's L1 funding key).
type Wallet struct {
	RPC     rpc.Client
	KeyHex  string
	Key     *secp256k1.Secp256k1Key
	Lock    *types.Script
	Address string
}

func ReadKey(keyFile string) (string, *secp256k1.Secp256k1Key, error) {
	raw, err := os.ReadFile(keyFile)
	if err != nil {
		return "", nil, err
	}
	keyHex := strings.TrimSpace(string(raw))
	key, err := secp256k1.HexToKey(keyHex)
	return keyHex, key, err
}

func NewWallet(rpcURL, keyFile string) (*Wallet, error) {
	keyHex, key, err := ReadKey(keyFile)
	if err != nil {
		return nil, fmt.Errorf("wallet key: %w", err)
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
	return &Wallet{RPC: c, KeyHex: keyHex, Key: key, Lock: lock, Address: addr}, nil
}

// SendCKB pays shannons of plain CKB (cells without type script) to address `to`.
func (w *Wallet) SendCKB(ctx context.Context, to string, shannons uint64) (types.Hash, error) {
	it, err := collector.NewLiveCellIteratorFromAddress(w.RPC, w.Address)
	if err != nil {
		return types.Hash{}, err
	}
	b := builder.NewCkbTransactionBuilder(Network, it)
	b.FeeRate = 1000
	if err := b.AddOutputByAddress(to, shannons); err != nil {
		return types.Hash{}, err
	}
	if err := b.AddChangeOutputByAddress(w.Address); err != nil {
		return types.Hash{}, err
	}
	tx, err := b.Build()
	if err != nil {
		return types.Hash{}, err
	}
	if _, err := signer.GetTransactionSignerInstance(Network).SignTransactionByPrivateKeys(tx, w.KeyHex); err != nil {
		return types.Hash{}, err
	}
	h, err := w.RPC.SendTransaction(ctx, tx.TxView)
	if err != nil {
		return types.Hash{}, err
	}
	return *h, nil
}
