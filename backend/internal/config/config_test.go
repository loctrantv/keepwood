package config

import (
	"reflect"
	"testing"
)

func TestSplitCSV(t *testing.T) {
	got := splitCSV("https://keepwood.pages.dev, http://localhost:5173 , ,https://demo.example.com")
	want := []string{"https://keepwood.pages.dev", "http://localhost:5173", "https://demo.example.com"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v, want %#v", got, want)
	}
}
