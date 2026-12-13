package fiber

import (
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math"
	"strings"
)

// Script is a CKB script as Fiber's RPC encodes it.
type Script struct {
	CodeHash string `json:"code_hash"`
	HashType string `json:"hash_type"`
	Args     string `json:"args"`
}

// Molecule encodes the script as a CKB molecule table: total size, 3 field offsets, code_hash (32 bytes),
// hash_type (1 byte), args (4-byte length + bytes). All integers little endian.
func (s *Script) Molecule() ([]byte, error) {
	code, err := hex.DecodeString(strings.TrimPrefix(s.CodeHash, "0x"))
	if err != nil || len(code) != 32 {
		return nil, fmt.Errorf("bad code_hash")
	}
	args, err := hex.DecodeString(strings.TrimPrefix(s.Args, "0x"))
	if err != nil {
		return nil, fmt.Errorf("bad args")
	}
	ht, ok := map[string]byte{"data": 0, "type": 1, "data1": 2, "data2": 4}[s.HashType]
	if !ok {
		return nil, fmt.Errorf("bad hash_type")
	}
	const header = 16
	total := header + 32 + 1 + 4 + len(args)
	out := make([]byte, 0, total)
	out = binary.LittleEndian.AppendUint32(out, uint32(total))
	out = binary.LittleEndian.AppendUint32(out, uint32(header))
	out = binary.LittleEndian.AppendUint32(out, uint32(header+32))
	out = binary.LittleEndian.AppendUint32(out, uint32(header+33))
	out = append(out, code...)
	out = append(out, ht)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(args)))
	return append(out, args...), nil
}

func (s *Script) Equal(o *Script) bool {
	if s == nil || o == nil {
		return s == o
	}
	return strings.EqualFold(s.CodeHash, o.CodeHash) && s.HashType == o.HashType && strings.EqualFold(s.Args, o.Args)
}

// Asset is what a payout period pays in: native CKB, or a UDT such as the RUSD stablecoin.
// Fiber works in base units and does not apply decimals; Keepwood converts at the edges.
type Asset struct {
	Symbol   string  `json:"symbol"`
	Decimals int     `json:"decimals"`
	UDT      *Script `json:"udt_type_script,omitempty"` // nil for CKB
	MaxPer   float64 `json:"max_per_period"`            // demo cap per period, in display units
}

func (a Asset) unit() float64 { return math.Pow10(a.Decimals) }

// ToBase converts a display amount (e.g. 1.5 RUSD) to base units, rounding to the nearest unit.
func (a Asset) ToBase(v float64) uint64 { return uint64(math.Round(v * a.unit())) }

// FromBase converts base units to a display amount.
func (a Asset) FromBase(v uint64) float64 { return float64(v) / a.unit() }

// Format renders base units as "1.5 RUSD".
func (a Asset) Format(v uint64) string { return fmt.Sprintf("%.6g %s", a.FromBase(v), a.Symbol) }

// SUSDTestnet is Sapa USD, a community testnet stablecoin (xUDT, 8 decimals) recommended in the
// Fiber dev log of 2026-12-09 while the RUSD faucet is unavailable. Faucet: https://susd.truthixify.dev/
var SUSDTestnet = &Script{
	CodeHash: "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb",
	HashType: "type",
	Args:     "0x6ff0537e5c2510e58ecf8c82766d42e8ff281c993a90189b85178ba6ee19cdc000000000",
}

// RUSDTestnet is the Stable++ RUSD stablecoin on CKB testnet, as whitelisted in fnn's testnet config.
// Its amounts use 8 decimals (a 20 RUSD faucet claim is 2,000,000,000 base units).
var RUSDTestnet = &Script{
	CodeHash: "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a",
	HashType: "type",
	Args:     "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b",
}

// Assets lists what periods can pay in, keyed by symbol.
type Assets map[string]Asset

func DefaultAssets() Assets {
	return Assets{
		"CKB":  {Symbol: "CKB", Decimals: 8, MaxPer: 50},
		"SUSD": {Symbol: "SUSD", Decimals: 8, UDT: SUSDTestnet, MaxPer: 5},
		"RUSD": {Symbol: "RUSD", Decimals: 8, UDT: RUSDTestnet, MaxPer: 5},
	}
}

// ForScript finds the asset a channel is funded in (nil script = CKB).
func (as Assets) ForScript(s *Script) (Asset, bool) {
	for _, a := range as {
		if a.UDT.Equal(s) {
			return a, true
		}
	}
	return Asset{}, false
}
