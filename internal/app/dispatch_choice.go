package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/nite0x/nitra/internal/assistant"
	"github.com/nite0x/nitra/internal/model"
)

// Only the host writes these fields. The client sends a proposal ID and one
// option key. Neither the model nor a button supplies the original instruction.
type dispatchQuestion struct {
	RequireConfirmation bool               `json:"require_confirmation,omitempty"`
	OverrideIsolation   *bool              `json:"override_isolation,omitempty"`
	LastAnswer          int64              `json:"last_answer,omitempty"`
	Suggestion          dispatchSuggestion `json:"suggestion"`
	Field               string             `json:"field"`
	Choices             map[string]string  `json:"choices"`
	Project             string             `json:"project,omitempty"`
	Agent               string             `json:"agent,omitempty"`
	Task                string             `json:"task,omitempty"`
	Branch              string             `json:"branch,omitempty"`
	Directory           string             `json:"directory,omitempty"`
	Isolate             bool               `json:"isolate,omitempty"`
	Confirmed           bool               `json:"-"`
	Proposal            string             `json:"-"`
}

func (s *delegationService) question(ctx context.Context, src assistant.DispatchSource, q dispatchQuestion, field, title string, options map[string]string) (any, error) {
	if len(options) == 0 {
		return nil, errors.New(title)
	}
	q.Field, q.Choices = field, options
	args, err := json.Marshal(q)
	if err != nil {
		return nil, err
	}
	p := assistant.ActionProposal{ID: model.NewID(), Action: "dispatch_choice", Status: "pending", Title: title, Arguments: args}
	if q.Proposal == "" {
		err = s.bot.OfferSelection(ctx, src, p)
	} else {
		err = s.replaceQuestion(ctx, src, q.Proposal, p)
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"status": "information_required", "question": title, "choices": options}, nil
}

// Rotate the option token on every transition so a stale click cannot
// approve a later step, even after a restart.
func (s *delegationService) replaceQuestion(ctx context.Context, src assistant.DispatchSource, old string, p assistant.ActionProposal) error {
	db := s.bot.Store.DB
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var item int64
	err = tx.QueryRowContext(ctx, "UPDATE assistant_selections SET id=? WHERE id=? AND topic=? AND source=? RETURNING item", p.ID, old, src.Topic, src.ID).Scan(&item)
	if err != nil {
		return err
	}
	raw, err := json.Marshal(assistant.TimelinePayload{Proposal: &p})
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "UPDATE yolu_assistant_timeline SET content=?,payload=?,updated_at=? WHERE id=?", p.Title, string(raw), time.Now().UnixMilli(), item)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err == nil {
		s.bot.SelectionChanged(item)
	}
	return err
}

func (s *delegationService) loadQuestion(ctx context.Context, topic int64, id string, source int64) (src assistant.DispatchSource, p assistant.ActionProposal, err error) {
	var raw string
	src.Topic = topic
	err = s.bot.Store.DB.QueryRowContext(ctx, `SELECT u.id,u.content,u.segment_id,c.payload FROM assistant_selections a
 JOIN yolu_assistant_timeline u ON u.id=a.source JOIN yolu_assistant_timeline c ON c.id=a.item
 WHERE a.topic=? AND (a.id=? OR a.source=?) AND json_extract(c.payload,'$.proposal.action')='dispatch_choice'`, topic, id, source).Scan(&src.ID, &src.Text, &src.Segment, &raw)
	if err != nil {
		return
	}
	var payload assistant.TimelinePayload
	if err = json.Unmarshal([]byte(raw), &payload); err == nil && payload.Proposal != nil {
		p = *payload.Proposal
	}
	return
}

func (s *delegationService) dispatchChoice(ctx context.Context, raw json.RawMessage) (any, error) {
	var input struct{ ID, Choice string }
	if err := json.Unmarshal(raw, &input); err != nil || input.ID == "" {
		return nil, errors.New("invalid choice")
	}
	src, err := s.bot.DispatchOrigin(ctx, 0)
	if err != nil {
		return nil, err
	}
	s.planning.Lock()
	defer s.planning.Unlock()
	return s.answer(ctx, src, input.ID, input.Choice)
}

func (s *delegationService) answer(ctx context.Context, current assistant.DispatchSource, id, choice string) (any, error) {
	var source int64
	if id == "" {
		// A free-text reply can address only the immediately preceding user request.
		if err := s.bot.Store.DB.QueryRowContext(ctx, `SELECT a.source FROM assistant_selections a JOIN yolu_assistant_timeline card ON card.id=a.item
 WHERE COALESCE(json_extract(card.payload,'$.proposal.arguments.last_answer'),a.source)=
 (SELECT id FROM yolu_assistant_timeline WHERE topic=? AND kind='user_message' AND id<? ORDER BY id DESC LIMIT 1)`, current.Topic, current.ID).Scan(&source); err != nil {
			return nil, err
		}
	}
	src, p, err := s.loadQuestion(ctx, current.Topic, id, source)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errors.New("请使用当前话题中的待处理卡片")
	}
	if err != nil {
		return nil, err
	}
	if p.Status != "pending" {
		return map[string]string{"status": p.Status}, nil
	}
	var q dispatchQuestion
	if err = json.Unmarshal(p.Arguments, &q); err != nil {
		return nil, err
	}
	q.Proposal = p.ID
	if current.ID != 0 {
		q.LastAnswer = current.ID
	}
	choice = strings.Trim(strings.TrimSpace(choice), "。！!")
	switch strings.ToLower(choice) {
	case "cancel", "取消", "算了", "停止":
		p.Status = "rejected"
		return map[string]string{"status": "cancelled"}, s.replaceQuestion(ctx, src, p.ID, p)
	}
	if id == "" {
		var match string
		for key, label := range q.Choices {
			if strings.EqualFold(choice, label) || strings.EqualFold(choice, key) || strings.EqualFold(choice, "用"+label) || strings.EqualFold(choice, "选择"+label) || key == "confirm" && (choice == "确认" || choice == "执行" || choice == "好的") {
				if match != "" {
					return nil, errors.New("请从卡片选择具体目标")
				}
				match = key
			}
		}
		choice = match
	}
	if _, ok := q.Choices[choice]; !ok {
		return nil, errors.New("请从当前卡片的选项中选择")
	}
	switch q.Field {
	case "project":
		q.Project = choice
	case "agent":
		q.Agent = choice
	case "task":
		q.Task = choice
	case "confirm":
		switch choice {
		case "confirm":
			q.Confirmed = true
		case "change_agent":
			options, _, err := s.dispatchAgents(ctx, q.Suggestion.Kind)
			if err != nil {
				return nil, err
			}
			return s.question(ctx, src, q, "agent", "请选择执行 Agent", options)
		case "isolate", "reuse":
			isolate := choice == "isolate"
			q.OverrideIsolation = &isolate
		default:
			return nil, errBotScope
		}
	default:
		return nil, errors.New("invalid choice field")
	}
	return s.planDispatch(assistant.WithSource(ctx, src.ID), src, q)
}
