package store

import "context"

// AllPeriods returns every period, oldest period first. Used by the stats aggregate.
func (s *Store) AllPeriods(ctx context.Context) ([]*Period, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+periodCols+` FROM periods ORDER BY period_start, created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Period{}
	for rows.Next() {
		p, err := scanPeriod(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// AllAnalyses returns every finished analysis (without heavy overlay PNGs), oldest period first.
const analysisStatsCols = `id,parcel_id,period_start,period_end,job,result,reason,bundle,bundle_sha256,'',anchor_tx,error,created_at,updated_at`

func (s *Store) AllAnalyses(ctx context.Context) ([]*Analysis, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT `+analysisStatsCols+` FROM analyses WHERE job='done' ORDER BY period_start, created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Analysis{}
	for rows.Next() {
		a, err := scanAnalysis(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// EventTimes returns, per period, the first time each of the given event kinds was logged (RFC3339).
func (s *Store) EventTimes(ctx context.Context, kinds ...string) (map[string]map[string]string, error) {
	q := `SELECT period_id, kind, MIN(ts) FROM events WHERE kind IN (`
	args := make([]any, len(kinds))
	for i, k := range kinds {
		if i > 0 {
			q += ","
		}
		q += "?"
		args[i] = k
	}
	rows, err := s.db.QueryContext(ctx, q+`) GROUP BY period_id, kind`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]map[string]string{}
	for rows.Next() {
		var id, kind, ts string
		if err := rows.Scan(&id, &kind, &ts); err != nil {
			return nil, err
		}
		if out[id] == nil {
			out[id] = map[string]string{}
		}
		out[id][kind] = ts
	}
	return out, rows.Err()
}
