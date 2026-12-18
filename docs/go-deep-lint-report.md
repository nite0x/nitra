# Nitra Go 后端深度静态分析报告

**生成日期：** 2025-12-18  
**仓库：** `github.com/nite0x/nitra`  
**Go 工具链：** go1.27.4  
**分析器：** golangci-lint v2.16.0（配置见 `.golangci.deep.yml`）+ staticcheck（`internal/app`）

---

## 1. 执行摘要

| 维度 | 结论 |
|------|------|
| **默认 golangci-lint** | 约 45 条/包，以 `errcheck`（测试里 `Close()`）为主，对架构与安全信号弱 |
| **深度配置扫描** | `internal/` 合计 **347 条**（单 linter 默认最多展示 50 条，实际可能更多） |
| **最高风险类型** | 超高认知复杂度、staticcheck 逻辑缺陷、路径污点、defer+Fatal |
| **架构缺口** | `internal/app` 内裸 SQL（`runs.go`、`background.go`）**未被 gosec 标记**（静态字符串，非拼接 SQL） |
| **CI 现状** | 已跑 `go vet`、`govulncheck`；**未**接入 golangci-lint |

**总体判断：** 后端可构建、测试覆盖较好，但 **`session` 与 `app` 存在多个 75–163 复杂度的核心函数**，长期维护成本高；`app` 层跨表 SQL 与文档中的分层不一致，需靠自定义规则（depguard / Semgrep）才能机器检出。

---

## 2. 分析范围与方法

### 2.1 范围

- **生产 Go 文件：** 约 311 个（`internal/**`，不含 `_test.go`）
- **重点包：** `internal/app`（组装与 HTTP）、`internal/session`（会话核心）
- **全量：** `./internal/...`

### 2.2 工具与配置

```bash
golangci-lint run --config .golangci.deep.yml ./internal/...
staticcheck ./internal/app/...
```

启用的 linter：`staticcheck`, `gosec`, `gocognit`, `gocyclo`, `gocritic`, `contextcheck`, `noctx`, `errcheck`, `bodyclose`, `rowserrcheck`, `sqlclosecheck`, `errorlint`, `dupl`, `revive`, `unused` 等。

测试文件中已排除部分 `gosec` / `dupl` 及 `Close` 类 `errcheck` 噪音（见配置 `issues.exclude-rules`）。

### 2.3 与现有 CI 的对比

| 检查项 | CI（checks.yml） | 本报告 |
|--------|------------------|--------|
| `go vet` | ✅ | 部分覆盖（govet 在 golangci 默认集内） |
| `govulncheck` | ✅ | 未重复 |
| `go test -race` | ✅ 部分包 | 未重复 |
| golangci-lint 深度 | ❌ | ✅ |

---

## 3. 问题统计

### 3.1 按包（深度配置）

| 包 | 报告条数 | 说明 |
|----|----------|------|
| `internal/app/...` | **144** | 组装层、Run 聚合、桌面/MCP |
| `internal/session/...` | **260** | 会话、Provider 驱动、Run 投影 |
| `internal/...`（合计） | **347** | 含 store、execution、codex 等 |

> golangci-lint 默认 **每个 linter 最多输出 50 条**，表中为截断后的计数；`gocognit`、`contextcheck`、`revive`、`gosec` 等可能仍有未展示的同类问题。

### 3.2 全仓库 `internal/` 按 linter 分类

| Linter | 条数（上限 50） | 主要含义 |
|--------|------------------|----------|
| contextcheck | 50 | context 未向下传递 |
| gocognit | 50 | 认知复杂度 ≥ 30 |
| errcheck | 50 | 未检查 error 返回值 |
| gosec | 50 | 安全规则（污点、子进程、文件权限等） |
| revive | 50 | 风格 / 导出注释等 |
| noctx | 35 | 应使用 `NewRequestWithContext` 等 |
| staticcheck | 20 | 逻辑与 API 误用 |
| errorlint | 9 | error 包装/比较方式 |
| unused | 9 | 未使用符号 |
| gocritic | 10 | 代码异味（含 exitAfterDefer） |
| gocyclo | 5 | 圈复杂度 ≥ 30 |
| bodyclose | 3 | HTTP body 未关闭 |
| dupl | 3 | 重复代码块 |
| unconvert | 3 | 多余类型转换 |

### 3.3 `staticcheck` 单独扫描 `internal/app`

**15 条**，其中高价值：

| 文件 | 规则 | 说明 |
|------|------|------|
| `internal/app/run.go:122` | **SA4023** | 与 `runDesktopHost` 返回值的比较恒为 true，疑似 dead logic |
| 多处 MCP/assistant | ST1005 | error 字符串首字母大写 |
| 测试辅助 | U1000 | 未使用的变量/函数 |

---

## 4. 高优先级发现（建议优先人工review）

### 4.1 逻辑与生命周期（P0）

| 位置 | 规则 | 描述 |
|------|------|------|
| `internal/app/run.go:122` | staticcheck SA4023 | `err != nil` 比较对 `runDesktopHost` 可能永远为 true |
| `internal/app/run.go:150` | gocritic exitAfterDefer | `log.Fatal` 前有 `defer unlock()`，锁可能无法释放 |

### 4.2 安全污点（P1，需人工确认是否为真实漏洞）

| 位置 | 规则 | 描述 |
|------|------|------|
| `internal/app/file_open.go:79` | gosec G703 | 用户路径 → `os.Lstat` 污点链 |
| `internal/app/pane_layout.go:83` | gosec G705 | 数据写入 `ResponseWriter` 的 XSS 污点 |
| `internal/app/desktop_service.go` | G304 | 变量路径读文件 |
| `internal/app/mcp_settings.go` | G204 | 子进程参数可能受污染 |
| `internal/session/conversation_turns.go` | G118 | goroutine 使用 `context.Background` 而非请求 context |

### 4.3 认知复杂度 Top（P1–P2，重构候选）

**`internal/app`**

| 函数 | 复杂度 |
|------|--------|
| `(*App).runsHandler` | **75** |
| `Run` | **75** |
| `(*App).resourceIconsHandler` | 63 |
| `discoverPorts` | 62 |
| `(*App).setupAssistant` | 56 |
| `(*App).backgroundHandler` | 46 |

**`internal/session`**

| 函数 | 复杂度 |
|------|--------|
| `(*Service).driveCodexTurn` | **163** |
| `(*Service).driveACPTurn` | **146** |
| `(*Service).drivePiTurn` | **136** |
| `(*piLiveReducer).applyLiveEvent` | 111 |
| `(*Service).SessionsHandler` | **98** |
| `(*Service).repoObserver` | 92 |
| `(*acpUpdateReducer).applyToolCall` | 84 |

### 4.4 架构 / 分层（工具未自动报，人工归类 P1）

`internal/app` 中 **直接访问 `Store.DB`** 的 SQL（文档建议 SQL 集中在 `store` / 领域服务）：

| 文件 | 操作 |
|------|------|
| `runs.go:79` | `QueryContext` — task_runs 与 sessions 等多表 JOIN |
| `runs.go:150` | `QueryContext` — background_tracks 全局列表 |
| `background.go` | `ExecContext` / `QueryContext` — background_tracks CRUD |

gosec **不会**对常量 SQL 字符串报 G201/G202；需 **depguard** 或 **Semgrep** 才能 CI 拦截此类模式。

---

## 5. 中等优先级与噪音

### 5.1 可分批处理

- **errcheck / rows.Close**：`runs.go`、`background.go` 等应对 `rows.Close()` 检查错误
- **noctx**：测试与少量生产代码仍用 `http.NewRequest` 而非 `NewRequestWithContext`
- **contextcheck**：HTTP handler 链上大量「应传递 context」提示，部分为误报，需按调用链筛选
- **revive**：导出符号缺少注释等风格项

### 5.2 测试噪音（已部分在配置中排除）

- 测试中 `conn.Close()`、`server.Close()` 未检查 — 深度扫仍可能在未排除路径出现
- gosec 对测试绑定 `0.0.0.0`、Cookie 属性等在 `_test.go` 中已配置排除

---

## 6. 与「默认扫描」的差异

| 模式 | `internal/app` 约条数 | 主要内容 |
|------|------------------------|----------|
| 默认 golangci-lint | ~45 | 几乎全是 errcheck |
| `.golangci.deep.yml` | **144** | 复杂度 9 + gosec 20 + context 31 + … |
| staticcheck 单独 | **15** | 精悍逻辑问题 |

---

## 7. 建议行动路线图

### 阶段 A — 快速、低风险（1–2 天）

1. 修复 **SA4023**（`run.go:122`）与 **exitAfterDefer**（`run.go:150`）
2. 为 `runs.go` / `background.go` 的 `rows.Close()` 补上 err 处理
3. CI 增加：`staticcheck ./...`（噪音低于全量 golangci）

### 阶段 B — 架构守门（约 1 周）

1. 增加 **depguard** 或 **Semgrep**：禁止 `internal/app` 直接 `QueryContext`/`ExecContext`
2. 将 `runs.go` 中 SQL 迁到 `task.Service` / `store` 只读方法
3. 文档与 `docs/architecture.md` 对齐

### 阶段 C — 结构债（持续）

1. 拆分 `runsHandler`、`driveCodexTurn`（>100 复杂度）
2. 深度 golangci 改为 **每周/nightly**，不作为 PR 硬门槛
3. 逐步启用 `go test -race ./...` 全量（若 CI 时间允许）

---

## 8. Agent 自动化修复流程

仓库内已提供 **go:fix** 流水线（`scripts/go-fix/`）：

```bash
npm run go:fix:cycle          # 扫描 → 生成下一批 Agent 任务
# Cursor Agent: @reports/go-fix/batch-current.md
npm run go:fix:verify         # go build + staticcheck + golangci
npm run go:fix:done           # 确认修复 → 刷新队列 → 下一批
```

每周一 CI [`.github/workflows/go-fix-scan.yml`](../.github/workflows/go-fix-scan.yml) 上传 `go-fix-report` artifact。本地规则：`.cursor/rules/go-fix.mdc`。

---

## 9. 复现命令

```bash
# 安装（需 v2，与 Go 1.27+ 匹配）
go install github.com/golangci/golangci-lint/v2/cmd/golangci-lint@latest

# 深度扫描
cd /path/to/nitra
golangci-lint run --config .golangci.deep.yml ./internal/app/...
golangci-lint run --config .golangci.deep.yml ./internal/session/...
golangci-lint run --config .golangci.deep.yml ./internal/...

# 查看未被折叠的同类问题
golangci-lint run --config .golangci.deep.yml --max-same-issues 0 ./internal/app/...

# staticcheck
go install honnef.co/go/tools/cmd/staticcheck@latest
staticcheck ./internal/app/...

# 现有 CI 等价
go vet ./...
go run golang.org/x/vuln/cmd/govulncheck@v1.9.0 ./...
```

---

## 10. 附录：配置文件

深度扫描使用仓库根目录 **[`.golangci.deep.yml`](../.golangci.deep.yml)**（opt-in，未接入 CI）。

---

*本报告由自动化工具生成，所有 gosec/contextcheck 项均需结合业务上下文人工确认，不可机械清零。*