// ckbtool: small CKB testnet helper for the demo wallets.
//
//	ckbtool addr -key fiber/coop/ckb/key
//	ckbtool send -key fiber/steward/ckb/key -to ckt1... -ckb 300
//	ckbtool keygen -key data/funder.key          (writes a new key file, refuses to overwrite)
//	ckbtool broadcast -tx es_xxx-refund.json     (send a pre-signed tx, e.g. an escrow refund)
//	ckbtool escrow-close -key data/funder.key -cokey data/escrow.key -cell 0xTX:1
//	                                             (both parties agree: return an escrow cell to the funder now)
package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/nervosnetwork/ckb-sdk-go/v2/crypto/secp256k1"
	"github.com/nervosnetwork/ckb-sdk-go/v2/rpc"
	"github.com/nervosnetwork/ckb-sdk-go/v2/types"

	"keepwood/backend/internal/ckb"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: ckbtool addr|send|keygen|broadcast [flags]")
		os.Exit(2)
	}
	fs := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
	rpcURL := fs.String("rpc", "https://testnet.ckbapp.dev/", "CKB testnet RPC")
	key := fs.String("key", "", "hex private key file")
	to := fs.String("to", "", "recipient address (send)")
	amt := fs.Float64("ckb", 0, "amount in CKB (send)")
	txFile := fs.String("tx", "", "signed tx JSON (broadcast)")
	coKey := fs.String("cokey", "", "Keepwood escrow key file (escrow-close)")
	cell := fs.String("cell", "", "escrow cell tx_hash:index (escrow-close)")
	_ = fs.Parse(os.Args[2:])

	switch os.Args[1] {
	case "keygen":
		if _, err := os.Stat(*key); err == nil {
			fail(fmt.Errorf("%s exists, not overwriting", *key))
		}
		k, err := secp256k1.RandomNew()
		if err != nil {
			fail(err)
		}
		if err := os.WriteFile(*key, []byte("0x"+hex.EncodeToString(k.Bytes())+"\n"), 0o600); err != nil {
			fail(err)
		}
		fmt.Println("wrote", *key)
		return
	case "escrow-close":
		e, err := ckb.NewEscrow(*rpcURL, *key, *coKey)
		if err != nil {
			fail(err)
		}
		var h string
		var idx uint32
		if _, err := fmt.Sscanf(strings.Replace(*cell, ":", " ", 1), "%s %d", &h, &idx); err != nil {
			fail(fmt.Errorf("-cell must be tx_hash:index"))
		}
		pool := true
		live, err := e.RPC.GetLiveCell(context.Background(), &types.OutPoint{TxHash: types.HexToHash(h), Index: idx}, false, &pool)
		if err != nil || live.Status != "live" || live.Cell == nil {
			fail(fmt.Errorf("cell %s is not live", *cell))
		}
		tx, err := e.RefundTx(ckb.Cell{TxHash: h, Index: idx, Capacity: live.Cell.Output.Capacity}, 0)
		if err != nil {
			fail(err)
		}
		sent, err := e.RPC.SendTransaction(context.Background(), tx)
		if err != nil {
			fail(err)
		}
		fmt.Println(sent.Hex())
		return
	case "broadcast":
		raw, err := os.ReadFile(*txFile)
		if err != nil {
			fail(err)
		}
		var tx types.Transaction
		if err := json.Unmarshal(raw, &tx); err != nil {
			fail(err)
		}
		c, err := rpc.Dial(*rpcURL)
		if err != nil {
			fail(err)
		}
		h, err := c.SendTransaction(context.Background(), &tx)
		if err != nil {
			fail(err)
		}
		fmt.Println(h.Hex())
		return
	}

	w, err := ckb.NewWallet(*rpcURL, *key)
	if err != nil {
		fail(err)
	}
	switch os.Args[1] {
	case "addr":
		fmt.Println(w.Address)
	case "send":
		if *to == "" || *amt <= 0 {
			fail(fmt.Errorf("send needs -to and -ckb"))
		}
		h, err := w.SendCKB(context.Background(), *to, uint64(*amt*1e8))
		if err != nil {
			fail(err)
		}
		fmt.Println(h.Hex())
	default:
		fail(fmt.Errorf("unknown command %q", os.Args[1]))
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "ckbtool:", err)
	os.Exit(1)
}
