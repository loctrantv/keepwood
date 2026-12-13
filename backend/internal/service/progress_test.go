package service

import (
	"fmt"
	"testing"
)

func TestTrackerLifecycleAndFiltering(t *testing.T) {
	tr := NewTracker()
	tr.Start(JobStatus{
		ID:          "per_1",
		Kind:        "period",
		PeriodID:    "per_1",
		ParcelID:    "par_1",
		ParcelName:  "Cat Tien",
		PeriodStart: "2026-01-01",
		PeriodEnd:   "2026-01-31",
		State:       "queued",
		Stage:       "queued",
		Pct:         2,
		Message:     "Queued",
	})
	// Child analysis belonging to per_1 should be hidden from global List(), but readable via Get().
	tr.Start(JobStatus{
		ID:         "ana_child",
		Kind:       "analysis",
		AnalysisID: "ana_child",
		PeriodID:   "per_1",
		ParcelID:   "par_1",
		State:      "running",
		Stage:      "s2_period",
		Pct:        40,
		Message:    "Reading Sentinel-2",
	})
	tr.Start(JobStatus{
		ID:         "ana_solo",
		Kind:       "analysis",
		AnalysisID: "ana_solo",
		ParcelID:   "par_2",
		State:      "running",
		Stage:      "grid",
		Pct:        12,
		Message:    "Preparing grid",
	})

	tr.Update("per_1", "running", "s2_period", 50, "Scene 1/2")
	tr.SetAnalysisID("per_1", "ana_child")

	got := tr.Get("per_1")
	if got == nil || got.AnalysisID != "ana_child" || got.Pct != 50 || len(got.Steps) != 2 {
		t.Fatalf("unexpected job snapshot: %+v", got)
	}

	// Ensure step history is capped at maxStepsPerJob.
	for i := 0; i < maxStepsPerJob+10; i++ {
		tr.Update("ana_solo", "running", "s2_period", 20, fmt.Sprintf("step %d", i))
	}
	if s := tr.Get("ana_solo"); len(s.Steps) != maxStepsPerJob {
		t.Fatalf("expected %d capped steps, got %d", maxStepsPerJob, len(s.Steps))
	}

	// Finish ana_solo and verify List() sorts running before done and omits child analysis.
	tr.Update("ana_solo", "done", "done", 100, "Completed")
	list := tr.List()
	if len(list) != 2 {
		t.Fatalf("expected 2 top-level jobs (child omitted), got %d", len(list))
	}
	if list[0].ID != "per_1" || list[1].ID != "ana_solo" {
		t.Fatalf("unexpected ordering: %s then %s", list[0].ID, list[1].ID)
	}
}
