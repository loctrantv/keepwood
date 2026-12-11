package fiber

import "testing"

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
