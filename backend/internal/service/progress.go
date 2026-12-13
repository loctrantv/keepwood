package service

import (
	"sort"
	"sync"
	"time"
)

const (
	maxStepsPerJob   = 60
	retainFinishedBy = 15 * time.Minute
)

// ProgressStep is one timestamped milestone emitted while a satellite check or payout period is running.
type ProgressStep struct {
	TS      string `json:"ts"`
	Stage   string `json:"stage"`
	Pct     int    `json:"pct"`
	Message string `json:"message"`
}

// JobStatus holds live processing state for one queued, running, or recently finished job.
type JobStatus struct {
	ID          string         `json:"id"`
	Kind        string         `json:"kind"` // analysis | period
	AnalysisID  string         `json:"analysis_id,omitempty"`
	PeriodID    string         `json:"period_id,omitempty"`
	ParcelID    string         `json:"parcel_id"`
	ParcelName  string         `json:"parcel_name"`
	PeriodStart string         `json:"period_start"`
	PeriodEnd   string         `json:"period_end"`
	State       string         `json:"state"` // queued | running | done | failed
	Stage       string         `json:"stage"`
	Pct         int            `json:"pct"`
	Message     string         `json:"message"`
	StartedAt   string         `json:"started_at"`
	UpdatedAt   string         `json:"updated_at"`
	ElapsedSec  float64        `json:"elapsed_s"`
	Steps       []ProgressStep `json:"steps"`
	started     time.Time
	finished    time.Time
}

// Tracker stores live progress in memory for running/queued jobs and briefly retains completed ones.
type Tracker struct {
	mu   sync.RWMutex
	jobs map[string]*JobStatus
}

func NewTracker() *Tracker { return &Tracker{jobs: map[string]*JobStatus{}} }

func (t *Tracker) Start(j JobStatus) {
	if t == nil {
		return
	}
	now := time.Now().UTC()
	ts := now.Format("2006-01-02T15:04:05.000Z")
	j.StartedAt, j.UpdatedAt = ts, ts
	j.started = now
	if j.Message != "" {
		j.Steps = []ProgressStep{{TS: ts, Stage: j.Stage, Pct: j.Pct, Message: j.Message}}
	} else {
		j.Steps = []ProgressStep{}
	}
	t.mu.Lock()
	t.pruneLocked(now)
	cp := j
	t.jobs[j.ID] = &cp
	t.mu.Unlock()
}

func (t *Tracker) Update(id, state, stage string, pct int, message string) {
	if t == nil || id == "" {
		return
	}
	now := time.Now().UTC()
	ts := now.Format("2006-01-02T15:04:05.000Z")
	t.mu.Lock()
	defer t.mu.Unlock()
	j, ok := t.jobs[id]
	if !ok {
		return
	}
	if state != "" {
		j.State = state
	}
	if stage != "" {
		j.Stage = stage
	}
	if pct >= 0 {
		j.Pct = pct
	}
	if message != "" {
		j.Message = message
		j.Steps = append(j.Steps, ProgressStep{TS: ts, Stage: j.Stage, Pct: j.Pct, Message: message})
		if len(j.Steps) > maxStepsPerJob {
			j.Steps = j.Steps[len(j.Steps)-maxStepsPerJob:]
		}
	}
	j.UpdatedAt = ts
	if state == "done" || state == "failed" {
		j.finished = now
	}
}

func (t *Tracker) SetAnalysisID(id, analysisID string) {
	if t == nil || id == "" {
		return
	}
	t.mu.Lock()
	if j, ok := t.jobs[id]; ok {
		j.AnalysisID = analysisID
	}
	t.mu.Unlock()
}

func (t *Tracker) Get(id string) *JobStatus {
	if t == nil || id == "" {
		return nil
	}
	t.mu.RLock()
	defer t.mu.RUnlock()
	j, ok := t.jobs[id]
	if !ok {
		return nil
	}
	return cloneJob(j)
}

func (t *Tracker) List() []*JobStatus {
	if t == nil {
		return []*JobStatus{}
	}
	now := time.Now().UTC()
	t.mu.Lock()
	t.pruneLocked(now)
	out := make([]*JobStatus, 0, len(t.jobs))
	for _, j := range t.jobs {
		if j.Kind == "analysis" && j.PeriodID != "" {
			continue // parent period job already carries live satellite progress
		}
		out = append(out, cloneJob(j))
	}
	t.mu.Unlock()
	rank := map[string]int{"running": 0, "queued": 1, "done": 2, "failed": 3}
	sort.Slice(out, func(i, j int) bool {
		ri, rj := rank[out[i].State], rank[out[j].State]
		if ri != rj {
			return ri < rj
		}
		return out[i].UpdatedAt > out[j].UpdatedAt
	})
	return out
}

func (t *Tracker) pruneLocked(now time.Time) {
	for id, j := range t.jobs {
		if !j.finished.IsZero() && now.Sub(j.finished) > retainFinishedBy {
			delete(t.jobs, id)
		}
	}
}

func cloneJob(j *JobStatus) *JobStatus {
	cp := *j
	end := time.Now().UTC()
	if !j.finished.IsZero() {
		end = j.finished
	}
	if !j.started.IsZero() {
		cp.ElapsedSec = float64(end.Sub(j.started).Milliseconds()) / 1000
	}
	cp.Steps = append([]ProgressStep(nil), j.Steps...)
	return &cp
}
