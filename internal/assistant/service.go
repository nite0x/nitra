package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/nite0x/nitra/internal/acp"
	"github.com/nite0x/nitra/internal/agy"
	"github.com/nite0x/nitra/internal/codex"
	"github.com/nite0x/nitra/internal/cursor"
	"github.com/nite0x/nitra/internal/model"
	"github.com/nite0x/nitra/internal/opencode"
	"github.com/nite0x/nitra/internal/pi"
	"github.com/nite0x/nitra/internal/store"
)

const maxSegmentTurns = 24

type grantEntry struct {
	readOnly bool
	ctx      context.Context
	itemID   int64
	cancel   context.CancelFunc
}

type activeRun struct {
	readOnly bool
	stopping bool

	// A buffered, single-use reply channel for the currently visible card.
	approvalReply chan any

	itemID   int64
	segment  Segment
	provider string
	model    string
	cancel   context.CancelFunc
	stopFn   func()
	finished chan struct{}
}

type Service struct {
	Store      *store.Store
	DataDir    string
	MCPCommand []string
	Deps       ToolDeps

	openCodex    func(context.Context) (codex.LiveClient, error)
	openAgy      func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)
	openCursor   func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)
	openOpenCode func(context.Context, ...string) (acp.Client, acp.InitializeResult, error)
	openPi       pi.OpenRPCFunc

	parent   *Service
	children map[int64]*Service
	holders  int
	topic    int64
	titles   sync.WaitGroup
	mu       sync.Mutex
	closed   bool
	run      *activeRun
	state    LiveState
	changed  chan struct{}
	grants   map[string]*grantEntry
	shutdown chan struct{}
}

func New(st *store.Store, dataDir string, mcpCommand []string, deps ToolDeps) *Service {
	s := &Service{
		Store: st, children: map[int64]*Service{},
		DataDir:      dataDir,
		MCPCommand:   append([]string{}, mcpCommand...),
		Deps:         deps,
		openCodex:    codex.OpenLive,
		openAgy:      agy.OpenACP,
		openCursor:   cursor.OpenACP,
		openOpenCode: opencode.OpenACP,
		openPi:       pi.OpenRPC,
		state:        LiveState{Status: "idle", Provider: model.ProviderCodex},
		grants:       map[string]*grantEntry{},
		shutdown:     make(chan struct{}),
	}
	if p, err := s.GetProfile(context.Background()); err == nil {
		s.state.Provider = p.Provider
		s.state.Model = p.Model
		s.state.UnreadCount = p.UnreadCount
		s.state.MemoryCount = p.MemoryCount
	}
	return s
}

func (s *Service) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	children := s.children
	run := s.run
	var stop func()
	if run != nil {
		stop = run.stopFn
	}
	for token, g := range s.grants {
		if g.cancel != nil {
			g.cancel()
		}
		delete(s.grants, token)
	}
	close(s.shutdown)
	if s.changed != nil {
		close(s.changed)
		s.changed = nil
	}
	s.mu.Unlock()
	s.titles.Wait()
	for _, child := range children {
		child.Close()
	}
	if run != nil {
		if stop != nil {
			stop()
		}
		run.cancel()
		<-run.finished
	}
}

func (s *Service) LiveSnapshot() LiveState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked()
}

func (s *Service) snapshotLocked() LiveState {
	cp := s.state
	cp.Tools = append([]ToolActivity{}, s.state.Tools...)
	cp.MemoryUpdates = append([]MemoryUpdateRef{}, s.state.MemoryUpdates...)
	return cp
}

func (s *Service) notifyState(fn func(*LiveState)) {
	s.mu.Lock()
	fn(&s.state)
	s.state.Revision++
	if s.changed != nil {
		close(s.changed)
		s.changed = nil
	}
	s.mu.Unlock()
}

func (s *Service) WaitChange(ctx context.Context, lastRevision uint64) (LiveState, bool) {
	s.mu.Lock()
	if s.closed {
		st := s.snapshotLocked()
		s.mu.Unlock()
		return st, false
	}
	if s.state.Revision != lastRevision {
		st := s.snapshotLocked()
		s.mu.Unlock()
		return st, true
	}
	if s.changed == nil {
		s.changed = make(chan struct{})
	}
	ch := s.changed
	shutdown := s.shutdown
	s.mu.Unlock()

	select {
	case <-ch:
		return s.LiveSnapshot(), true
	case <-shutdown:
		return s.LiveSnapshot(), false
	case <-ctx.Done():
		return s.LiveSnapshot(), false
	}
}

func (s *Service) issueGrant(ctx context.Context, itemID int64) (string, func()) {
	gCtx, cancel := context.WithCancel(ctx)

	token := model.NewID() + model.NewID()
	s.mu.Lock()
	readOnly := s.run != nil && s.run.itemID == itemID && s.run.readOnly
	s.grants[token] = &grantEntry{ctx: gCtx, itemID: itemID, cancel: cancel, readOnly: readOnly}
	s.mu.Unlock()
	return token, func() {
		cancel()
		s.mu.Lock()
		delete(s.grants, token)
		s.mu.Unlock()
	}
}

func (s *Service) NewTopic(ctx context.Context) (TimelineItem, error) {
	s.mu.Lock()
	busy := s.run != nil
	s.mu.Unlock()
	if busy {
		return TimelineItem{}, errors.New("助手正在回复中，请稍候或先停止当前回复")
	}
	profile, err := s.GetProfile(ctx)
	if err != nil {
		return TimelineItem{}, err
	}
	if profile.ActiveSegmentID != "" {
		if err := s.rollSegment(ctx, profile.ActiveSegmentID); err != nil {
			return TimelineItem{}, err
		}
		if err := s.setActiveSegment(ctx, ""); err != nil {
			return TimelineItem{}, err
		}
	}
	item, err := s.AppendTimeline(ctx, "", KindTopicDivider, "新话题", TimelinePayload{})
	if err != nil {
		return TimelineItem{}, err
	}
	_, _ = s.MarkRead(ctx, item.ID)
	s.notifyState(func(st *LiveState) {
		st.LatestItemID = item.ID
	})
	return item, nil
}

func (s *Service) Stop(ctx context.Context) error {
	s.mu.Lock()
	run := s.run
	if run == nil {
		s.mu.Unlock()
		return nil
	}
	stop := run.stopFn
	run.stopping = true
	s.mu.Unlock()
	if stop != nil {
		stop()
	}
	run.cancel()
	select {
	case <-run.finished:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) SendMessage(ctx context.Context, text string) (TimelineItem, TimelineItem, error) {
	return s.SendTurn(ctx, text, false)
}

func (s *Service) SendTurn(ctx context.Context, text string, newTopic bool) (TimelineItem, TimelineItem, error) {
	return s.SendRequest(ctx, text, newTopic, "")
}

// SendRequest deduplicates lost HTTP responses before issuing a new grant.
func (s *Service) SendRequest(ctx context.Context, text string, newTopic bool, request string) (TimelineItem, TimelineItem, error) {
	return s.SendWithPolicy(ctx, text, newTopic, request, false)
}

// SendWithPolicy restricts the turn's tool grant independently of model output.
func (s *Service) SendWithPolicy(ctx context.Context, text string, newTopic bool, request string, readOnly bool) (TimelineItem, TimelineItem, error) {
	ctx = s.scoped(ctx)
	if s.parent != nil && newTopic {
		return TimelineItem{}, TimelineItem{}, errors.New("use a new topic ID")
	}
	text = strings.TrimSpace(text)
	if len(request) > 128 {
		return TimelineItem{}, TimelineItem{}, errors.New("invalid request_id")
	}
	if request != "" {
		var reply int64
		var topic bool
		err := s.Store.DB.QueryRowContext(ctx, "SELECT reply,new_topic FROM assistant_send_requests WHERE request_id=?", request).Scan(&reply, &topic)
		if err == nil {
			items, _, err := s.ListTimeline(ctx, reply+1, 2)
			if err != nil {
				return TimelineItem{}, TimelineItem{}, err
			}
			if len(items) != 2 || items[1].ID != reply || items[0].Kind != KindUserMessage || items[0].ID != reply-1 || items[0].Content != text || topic != newTopic {
				return TimelineItem{}, TimelineItem{}, errors.New("request_id conflict")
			}
			return items[0], items[1], nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return TimelineItem{}, TimelineItem{}, err
		}
	}
	if text == "" || len(text) > 64000 {
		return TimelineItem{}, TimelineItem{}, errors.New("请输入消息内容（最多 64000 字节）")
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return TimelineItem{}, TimelineItem{}, errors.New("Bot 正在关闭")
	}
	if s.run != nil {
		s.mu.Unlock()
		return TimelineItem{}, TimelineItem{}, errors.New("Bot 正在处理上一条消息，请稍候")
	}
	s.mu.Unlock()

	profile, err := s.GetProfile(ctx)
	if err != nil {
		return TimelineItem{}, TimelineItem{}, err
	}
	if len(s.MCPCommand) == 0 {
		return TimelineItem{}, TimelineItem{}, errors.New("当前执行环境无法启动 Bot 内置工具")
	}

	tx, err := s.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return TimelineItem{}, TimelineItem{}, err
	}
	defer tx.Rollback()
	db := turnStore{tx}
	if newTopic {
		if err = db.rollSegment(ctx, profile.ActiveSegmentID); err != nil {
			return TimelineItem{}, TimelineItem{}, err
		}
		profile.ActiveSegmentID = ""
		if _, err = db.AppendTimeline(ctx, "", KindTopicDivider, "新话题", TimelinePayload{}); err != nil {
			return TimelineItem{}, TimelineItem{}, err
		}
	}
	var first bool
	if s.parent != nil {
		if err = tx.QueryRowContext(ctx, "SELECT NOT EXISTS(SELECT 1 FROM yolu_assistant_timeline WHERE topic=? AND kind='user_message')", s.topic).Scan(&first); err != nil {
			return TimelineItem{}, TimelineItem{}, err
		}
		if err = db.ensureTopic(ctx, text); err != nil {
			return TimelineItem{}, TimelineItem{}, err
		}
		if err = tx.QueryRowContext(ctx, "SELECT segment FROM assistant_topics WHERE id=?", s.topic).Scan(&profile.ActiveSegmentID); err != nil {
			return TimelineItem{}, TimelineItem{}, err
		}
	}
	seg, fresh, err := db.resolveSegment(ctx, profile)
	if err != nil {
		return TimelineItem{}, TimelineItem{}, err
	}

	userItem, err := db.AppendTimeline(ctx, seg.ID, KindUserMessage, text, TimelinePayload{
		Provider: profile.Provider,
		Model:    profile.Model,
	})
	if err != nil {
		return TimelineItem{}, TimelineItem{}, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE assistant_once SET source=? WHERE source IS NULL AND topic=?", userItem.ID, scope(ctx)); err != nil {
		return TimelineItem{}, TimelineItem{}, err
	}
	replyPayload := TimelinePayload{
		Provider: profile.Provider,
		Model:    profile.Model,
		Status:   "streaming",
	}
	replyItem, err := db.AppendTimeline(ctx, seg.ID, KindAssistantReply, "", replyPayload)
	if err != nil {
		return TimelineItem{}, TimelineItem{}, err
	}

	if request != "" {
		if _, err = tx.ExecContext(ctx, "INSERT INTO assistant_send_requests(request_id,reply,new_topic) VALUES(?,?,?)", request, replyItem.ID, newTopic); err != nil {
			return TimelineItem{}, TimelineItem{}, err
		}
	}
	runCtx, cancel := context.WithCancel(context.Background())
	run := &activeRun{
		readOnly: readOnly,
		itemID:   replyItem.ID,
		segment:  seg,
		provider: profile.Provider,
		model:    profile.Model,
		cancel:   cancel,
		finished: make(chan struct{}),
	}

	s.mu.Lock()
	if s.closed || s.run != nil {
		s.mu.Unlock()
		cancel()
		return TimelineItem{}, TimelineItem{}, errors.New("Bot 当前忙碌，请稍候")
	}
	if err := tx.Commit(); err != nil {
		s.mu.Unlock()
		cancel()
		return TimelineItem{}, TimelineItem{}, err
	}
	s.run = run
	s.holders++
	if first && profile.Provider == model.ProviderCodex && s.Deps.Title != nil && !readOnly {
		s.holders++
		s.titles.Go(func() { defer s.release(); s.generateTitle(userItem.ID, profile.Model, text) })
	}
	s.state.Busy = true
	s.state.Status = "running"
	s.state.Provider = profile.Provider
	s.state.Model = profile.Model
	s.state.ActiveItemID = replyItem.ID
	s.state.StreamText = ""
	s.state.Tools = nil
	s.state.MemoryUpdates = nil
	s.state.Error = ""
	s.state.LatestItemID = replyItem.ID
	s.state.Revision++
	if s.changed != nil {
		close(s.changed)
		s.changed = nil
	}
	s.mu.Unlock()

	if s.parent == nil {
		_, _ = s.MarkRead(ctx, replyItem.ID)
	}
	go s.executeTurn(s.scoped(runCtx), run, profile, fresh, text)
	return userItem, replyItem, nil
}

func (s *Service) resolveSegment(ctx context.Context, profile Profile) (Segment, bool, error) {
	return turnStore{s.Store.DB}.resolveSegment(ctx, profile)
}

func (s turnStore) resolveSegment(ctx context.Context, profile Profile) (Segment, bool, error) {
	if profile.ActiveSegmentID != "" {
		if seg, err := s.getSegment(ctx, profile.ActiveSegmentID); err == nil &&
			seg.Status == "active" &&
			seg.Provider == profile.Provider &&
			seg.Model == profile.Model &&
			seg.TurnCount < maxSegmentTurns {
			return seg, false, nil
		}
		_ = s.rollSegment(ctx, profile.ActiveSegmentID)
	}
	now := nowUnixMilli()
	seg := Segment{
		ID:        model.NewID(),
		Provider:  profile.Provider,
		Model:     profile.Model,
		Status:    "active",
		TurnCount: 0,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := s.saveSegment(ctx, seg); err != nil {
		return Segment{}, false, err
	}
	if err := s.setActiveSegment(ctx, seg.ID); err != nil {
		return Segment{}, false, err
	}
	return seg, true, nil
}

// ExecuteTool validates a short-lived turn grant and runs a built-in Nitra
// Assistant MCP tool in the running backend.
func (s *Service) ExecuteTool(ctx context.Context, token string, req ToolRequest) (any, int, error) {
	s.mu.Lock()
	grant, ok := s.grants[token]
	closed := s.closed
	s.mu.Unlock()
	if !ok && s.parent == nil && !closed {
		s.mu.Lock()
		var owner *Service
		for _, child := range s.children {
			child.mu.Lock()
			found := child.grants[token] != nil
			child.mu.Unlock()
			if found {
				owner = child
				break
			}
		}
		s.mu.Unlock()
		if owner != nil {
			return owner.ExecuteTool(owner.scoped(ctx), token, req)
		}
	}
	if closed || !ok || grant == nil || grant.ctx.Err() != nil {
		return nil, 403, errors.New("Bot 工具授权已失效")
	}

	if grant.readOnly {
		switch req.Tool {
		case "list_projects", "get_project", "list_sessions", "get_session_summary", "search_conversations",
			"agent_list", "agent_status", "agent_result", "agent_runs", "agent_links",
			"list_tasks", "get_task", "list_issues", "personal_memory_search", "personal_memory_list":
		default:
			return nil, 403, errors.New("运行中心查询仅允许读取")
		}
	}
	ctx = WithSource(ctx, grant.itemID-1)
	// Legacy task and issue queries cannot constrain every related record by environment.
	switch req.Tool {
	case "list_tasks", "list_issues", "get_task":
		policy, err := s.Access(ctx)
		if err != nil || !policy.AllProjects || !policy.History {
			return nil, 403, errors.New("请先核对项目与历史访问范围")
		}
	}
	if strings.HasPrefix(req.Tool, "personal_memory_") {
		p, err := s.Access(ctx)
		if err != nil || !p.Memory {
			return nil, 403, errors.New("Bot 记忆已关闭")
		}
		if (req.Tool == "personal_memory_upsert" || req.Tool == "personal_memory_delete") && !s.ExplicitMemory(ctx, grant.itemID) {
			return nil, 403, errors.New("请明确指定记忆操作")
		}
	}
	switch req.Tool {
	case "dispatch_task", "agent_list", "agent_status", "agent_result", "agent_delegate", "agent_continue", "agent_plan", "agent_control", "agent_runs", "agent_stop", "agent_link", "agent_links", "project_preference":
		if s.Deps.Delegation == nil {
			return nil, 503, errors.New("Bot 委派服务不可用")
		}
		toolCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		stop := context.AfterFunc(grant.ctx, cancel)
		defer stop()
		res, err := s.Deps.Delegation(toolCtx, grant.itemID, req.Tool, req.Input)
		if err != nil {
			return nil, 400, err
		}
		return res, 200, nil

	case "list_projects":
		var in struct {
			Query string `json:"query"`
		}
		_ = json.Unmarshal(req.Input, &in)
		if s.Deps.ListProjects == nil {
			return nil, 503, errors.New("项目查询服务不可用")
		}
		res, err := s.Deps.ListProjects(ctx, in.Query)
		return res, statusForErr(err), err

	case "get_project":
		var in struct {
			ProjectID     string `json:"project_id"`
			EnvironmentID string `json:"environment_id"`
			Refresh       bool   `json:"refresh"`
		}
		if err := json.Unmarshal(req.Input, &in); err != nil || in.ProjectID == "" || in.EnvironmentID == "" {
			return nil, 400, errors.New("请提供有效的 project_id 和 environment_id")
		}
		if s.Deps.GetProject == nil {
			return nil, 503, errors.New("项目详情服务不可用")
		}
		res, err := s.Deps.GetProject(ctx, in.ProjectID, in.EnvironmentID, in.Refresh)
		return res, statusForErr(err), err

	case "list_sessions":
		var in struct {
			Status string `json:"status"`
			Query  string `json:"query"`
			Limit  int    `json:"limit"`
		}
		_ = json.Unmarshal(req.Input, &in)
		if s.Deps.ListSessions == nil {
			return nil, 503, errors.New("会话查询服务不可用")
		}
		res, err := s.Deps.ListSessions(ctx, in.Status, in.Query, in.Limit)
		return res, statusForErr(err), err

	case "get_session_summary":
		var in struct {
			SessionID     string `json:"session_id"`
			EnvironmentID string `json:"environment_id"`
		}
		if err := json.Unmarshal(req.Input, &in); err != nil || in.SessionID == "" {
			return nil, 400, errors.New("请提供有效的 session_id")
		}
		if s.Deps.GetSessionSummary == nil {
			return nil, 503, errors.New("会话详情服务不可用")
		}
		res, err := s.Deps.GetSessionSummary(ctx, in.SessionID, in.EnvironmentID)
		return res, statusForErr(err), err

	case "search_conversations":
		var in struct {
			Query string `json:"query"`
			Limit int    `json:"limit"`
		}
		if err := json.Unmarshal(req.Input, &in); err != nil || strings.TrimSpace(in.Query) == "" {
			return nil, 400, errors.New("请提供搜索关键词")
		}
		if s.Deps.SearchConversations == nil {
			return nil, 503, errors.New("历史对话检索服务不可用")
		}
		res, err := s.Deps.SearchConversations(ctx, in.Query, in.Limit)
		if err == nil && s.parent != nil {
			src, e := s.DispatchOrigin(ctx, grant.itemID)
			access, accessErr := s.Access(ctx)
			if e == nil && accessErr == nil && access.AllProjects && access.History && topicSearch.MatchString(src.Text) && strings.Contains(strings.ToLower(src.Text), strings.ToLower(strings.TrimSpace(in.Query))) {
				if data, ok := res.(map[string]any); ok {
					matches, e := s.Topics(ctx, in.Query, 0, nil)
					if e == nil {
						data["bot_topics"] = topicExcerpts(matches, s.topic)
					}
				}
			}
		}
		return res, statusForErr(err), err

	case "list_tasks":
		var in struct {
			Query     string `json:"query"`
			Status    string `json:"status"`
			ProjectID string `json:"project_id"`
		}
		_ = json.Unmarshal(req.Input, &in)
		if s.Deps.ListTasks == nil {
			return nil, 503, errors.New("任务查询服务不可用")
		}
		res, err := s.Deps.ListTasks(ctx, in.Query, in.Status, in.ProjectID)
		return res, statusForErr(err), err

	case "get_task":
		var in struct {
			TaskID string `json:"task_id"`
		}
		if err := json.Unmarshal(req.Input, &in); err != nil || strings.TrimSpace(in.TaskID) == "" {
			return nil, 400, errors.New("请提供有效的 task_id")
		}
		if s.Deps.GetTask == nil {
			return nil, 503, errors.New("任务详情服务不可用")
		}
		res, err := s.Deps.GetTask(ctx, in.TaskID)
		return res, statusForErr(err), err

	case "list_issues":
		var in struct {
			Query string `json:"query"`
			Limit int    `json:"limit"`
		}
		_ = json.Unmarshal(req.Input, &in)
		if s.Deps.ListIssues == nil {
			return nil, 503, errors.New("Issue 查询服务不可用")
		}
		res, err := s.Deps.ListIssues(ctx, in.Query, in.Limit)
		return res, statusForErr(err), err

	case "personal_memory_search", "personal_memory_list":
		var in struct {
			Query    string `json:"query"`
			Category string `json:"category"`
			Limit    int    `json:"limit"`
		}
		_ = json.Unmarshal(req.Input, &in)
		if in.Limit <= 0 || in.Limit > 50 {
			in.Limit = 20
		}
		items, err := s.ListMemories(ctx, in.Query, in.Category, in.Limit)
		if err != nil {
			return nil, 500, err
		}
		visible := items[:0]
		for _, m := range items {
			if !m.Excluded && !strings.HasPrefix(m.TopicKey, "bot-project/") {
				visible = append(visible, m)
			}
		}
		return map[string]any{"memories": visible}, 200, nil

	case "personal_memory_upsert":
		var in MemoryUpsertInput
		if err := json.Unmarshal(req.Input, &in); err != nil {
			return nil, 400, errors.New("记忆参数无效")
		}
		if in.Excluded != nil || strings.HasPrefix(strings.ToLower(strings.TrimSpace(in.TopicKey)), "bot-project/") {
			return nil, 403, errors.New("请使用项目偏好工具")
		}
		if in.ID != 0 {
			existing, e := s.GetMemory(ctx, in.ID)
			if e != nil || existing.Excluded || strings.HasPrefix(existing.TopicKey, "bot-project/") {
				return nil, 403, errors.New("未授权的记忆")
			}
		}
		in.Source = "manual"
		in.SourceItemID = grant.itemID
		mem, action, err := s.UpsertMemory(ctx, in)
		if err != nil {
			return nil, 400, err
		}
		s.recordMemoryUpdate(grant.itemID, MemoryUpdateRef{
			ID: mem.ID, Action: action, Title: mem.Title, Category: mem.Category,
		})
		return map[string]any{"memory": mem, "action": action}, 200, nil

	case "personal_memory_delete":
		var in struct {
			ID int64 `json:"id"`
		}
		if err := json.Unmarshal(req.Input, &in); err != nil || in.ID <= 0 {
			return nil, 400, errors.New("请提供有效的记忆 ID")
		}
		if in.ID != 0 {
			existing, e := s.GetMemory(ctx, in.ID)
			if e != nil || existing.Excluded || strings.HasPrefix(existing.TopicKey, "bot-project/") {
				return nil, 403, errors.New("未授权的记忆")
			}
		}
		mem, err := s.DeleteMemory(ctx, in.ID)
		if err != nil {
			return nil, 404, fmt.Errorf("未找到记忆 #%d", in.ID)
		}
		s.recordMemoryUpdate(grant.itemID, MemoryUpdateRef{
			ID: mem.ID, Action: "deleted", Title: mem.Title, Category: mem.Category,
		})
		return map[string]any{"deleted_id": mem.ID, "title": mem.Title}, 200, nil

	default:
		return nil, 400, errors.New("未知的 Bot 工具：" + req.Tool)
	}
}

func (s *Service) recordMemoryUpdate(itemID int64, ref MemoryUpdateRef) {
	s.notifyState(func(st *LiveState) {
		if st.ActiveItemID != itemID {
			return
		}
		for i, existing := range st.MemoryUpdates {
			if existing.ID == ref.ID {
				st.MemoryUpdates[i] = ref
				return
			}
		}
		st.MemoryUpdates = append(st.MemoryUpdates, ref)
	})
}

func statusForErr(err error) int {
	if err == nil {
		return 200
	}
	return 503
}
