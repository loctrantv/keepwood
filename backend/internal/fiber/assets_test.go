package fiber

import (
	"encoding/binary"
	"encoding/hex"
	"strings"
	"testing"
)

// The expected value is the udt_script attribute fnn v0.10.1 put in a real SUSD invoice (parse_invoice).
func TestMoleculeSUSD(t *testing.T) {
	want := "0x5900000010000000300000003100000025c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb01240000006ff0537e5c2510e58ecf8c82766d42e8ff281c993a90189b85178ba6ee19cdc000000000"
	a := DefaultAssets()["SUSD"]
	if !a.Matches(want) {
		got, _ := a.UDT.Molecule()
		t.Fatalf("molecule mismatch: %x", got)
	}
	if DefaultAssets()["RUSD"].Matches(want) || DefaultAssets()["CKB"].Matches(want) {
		t.Fatal("other assets must not match")
	}
	if !DefaultAssets()["CKB"].Matches("") {
		t.Fatal("a CKB invoice has no udt_script")
	}
}

func TestMoleculeArgsLengthEdgeCases(t *testing.T) {
	codeHash := "0x" + strings.Repeat("ab", 32)
	for _, n := range []int{0, 16, 20, 32, 36, 48, 49, 64} {
		s := &Script{CodeHash: codeHash, HashType: "type", Args: "0x" + strings.Repeat("cd", n)}
		got, err := s.Molecule()
		if err != nil {
			t.Fatalf("len=%d: unexpected err: %v", n, err)
		}
		wantLen := 16 + 32 + 1 + 4 + n
		if len(got) != wantLen {
			t.Fatalf("len=%d: got %d bytes, want %d", n, len(got), wantLen)
		}
		if binary.LittleEndian.Uint32(got[0:4]) != uint32(wantLen) ||
			binary.LittleEndian.Uint32(got[4:8]) != 16 ||
			binary.LittleEndian.Uint32(got[8:12]) != 48 ||
			binary.LittleEndian.Uint32(got[12:16]) != 49 {
			t.Fatalf("len=%d: bad header %x", n, got[:16])
		}
		if got[48] != 1 {
			t.Fatalf("len=%d: bad hash_type byte %d", n, got[48])
		}
		if binary.LittleEndian.Uint32(got[49:53]) != uint32(n) {
			t.Fatalf("len=%d: bad args length %d", n, binary.LittleEndian.Uint32(got[49:53]))
		}
		if hex.EncodeToString(got[53:]) != strings.Repeat("cd", n) {
			t.Fatalf("len=%d: bad args payload", n)
		}
	}
}
