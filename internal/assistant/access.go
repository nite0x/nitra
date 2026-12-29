package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

type AccessPolicy struct {
	AllProjects bool     `json:"all_projects"`
	Projects    []string `json:"projects"`
	Feedback    string   `json:"feedback"`
	Bound       string   `json:"bound"`
	History     bool     `json:"history"`
	Delegate    bool     `json:"delegate"`
	Edit        bool     `json:"edit"`
	Memory      bool     `json:"memory"`
	AutoMemory  bool     `json:"auto_memory"`
	Once        []string `json:"once"`
	Active      []string `json:"active,omitempty"`
	granted     []string
}

func (p AccessPolicy) Allows(environment, project string) bool {
	key := environment + "/" + project
	return p.AllProjects || project != "" && (slices.Contains(p.Projects, key) || slices.Contains(p.granted, key))
}

func (p AccessPolicy) AllowsEnvironment(env string) bool {
	match := func(key string) bool { return strings.HasPrefix(key, env+"/") }
	return p.AllProjects || slices.ContainsFunc(p.Projects, match) || slices.ContainsFunc(p.granted, match)
}

type sourceKey struct{}

func WithSource(ctx context.Context, id int64) context.Context {
	return context.WithValue(ctx, sourceKey{}, id)
}

// One-shot grants are assigned in the same transaction as the originating
// user message. Children of that request may read the grant until revoked.
func (s *Service) Access(ctx context.Context) (AccessPolicy, error) {
	p := AccessPolicy{AllProjects: true, Projects: []string{}, Once: []string{}, History: true, Delegate: true, Edit: true, Memory: true}
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT p.policy,g.project,g.source FROM (SELECT (SELECT policy FROM assistant_access WHERE id=1) policy) p LEFT JOIN assistant_once g ON g.topic=? OR g.source=?`, scope(ctx), ctx.Value(sourceKey{}))
	if err != nil {
		return p, err
	}
	defer rows.Close()
	source, _ := ctx.Value(sourceKey{}).(int64)
	first := true
	for rows.Next() {
		var policy, key sql.NullString
		var id sql.NullInt64
		if err = rows.Scan(&policy, &key, &id); err != nil {
			return p, err
		}
		if first && policy.Valid {
			if err = json.Unmarshal([]byte(policy.String), &p); err != nil {
				return p, err
			}
			p.Once = []string{}
		}
		first = false
		if !key.Valid {
			continue
		}
		if !id.Valid {
			p.Once = append(p.Once, key.String)
		} else {
			p.Active = append(p.Active, key.String)
			if source == id.Int64 {
				p.granted = append(p.granted, key.String)
			}
		}
	}
	return p, rows.Err()
}

func (s *Service) SetAccess(ctx context.Context, p AccessPolicy) error {
	once := p.Once
	p.Once, p.Active = []string{}, nil
	if p.Projects == nil {
		p.Projects = []string{}
	}
	if p.Feedback != "" && !p.AllProjects && !slices.Contains(p.Projects, p.Feedback) || p.Bound != "" && !p.AllProjects && !slices.Contains(p.Projects, p.Bound) {
		return errors.New("默认项目必须在长期授权范围内")
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, "INSERT INTO assistant_access VALUES(1,?) ON CONFLICT(id) DO UPDATE SET policy=excluded.policy", string(raw)); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "DELETE FROM assistant_once WHERE topic=?", scope(ctx)); err != nil {
		return err
	}
	for _, key := range once {
		if _, err = tx.ExecContext(ctx, "INSERT INTO assistant_once(project,topic) VALUES(?,?)", key, scope(ctx)); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Service) SelectionChanged(id int64) {
	s.dispatchChanged(id)
}

func (s *Service) OfferSelection(ctx context.Context, src DispatchSource, p ActionProposal) error {
	if src.ID == 0 {
		return nil
	}
	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	item, err := (turnStore{tx}).AppendTimeline(WithTopic(ctx, src.Topic), src.Segment, KindActionProposal, p.Title, TimelinePayload{Proposal: &p})
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO assistant_selections(id,source,item,topic) VALUES(?,?,?,?) ON CONFLICT(source) DO NOTHING`, p.ID, src.ID, item.ID, src.Topic)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	if err = tx.Commit(); err == nil {
		s.dispatchChanged(item.ID)
	}
	return err
}
