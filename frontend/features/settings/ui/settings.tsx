import {
  Activity,
  Bot,
  ChevronRight,
  KeyRound,
  Menu,
  MessageSquare,
  Plug,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Terminal,
  TextQuote,
  Ticket,
} from "lucide-react"
import {Fragment, type ReactNode} from "react"
import {AgentIcon} from "@/entities/conversations/agent-icon"
import {uiText} from "@/shared/i18n"
import {Feedback} from "@/shared/ui/feedback/message"
import {Check} from "@/shared/ui/forms/check"
import {Field} from "@/shared/ui/forms/field"
import {HelpTip} from "@/shared/ui/help-tip"
import {SectionHeading} from "@/shared/ui/layout/section-heading"
import {Button} from "@/shared/ui/primitives/button"

import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {AppearanceFields} from "./appearance"
import {LanguageFields, ShortcutFields} from "./preferences"

const agents = [
  ["codex", "Codex"],
  ["agy", "Antigravity"],
  ["cursor", "Cursor"],
  ["opencode", "OpenCode"],
  ["pi", "Pi"],
] as const
function diagnosticFields(id: string, button: string, title: string, description: string, action: string) {
  return (
    <>
      <SectionHeading className="settings-card-heading" id={`${id}DiagnosticsTitle`} title={uiText(title)}>
        {uiText(description)}
      </SectionHeading>
      <div className="detail-actions codex-diagnostic-actions">
        <Button type="button" variant="outline" size="sm" id={button}>
          {uiText(action)}
        </Button>
      </div>
      <p id={`${id}DiagnosticsStatus`} className="settings-help" role="status">
        {uiText("尚未检测")}
      </p>
      <div id={`${id}DiagnosticsResults`} />
    </>
  )
}
export function SettingsPage() {
  const groups: {
    id: string
    label: string
    Icon: typeof SlidersHorizontal
    cards: (keyof typeof cards)[]
    category?: string
    headerAction?: ReactNode
  }[] = [
    {
      category: uiText("使用偏好"),
      id: "settings-general",
      label: uiText("外观与布局"),
      Icon: SlidersHorizontal,
      cards: [
        "appearanceTitle",
        "languageTitle",
        "resourcePanelTitle",
        "sidebarListTitle",
        "composerActivityMount",
      ],
    },
    {
      id: "settings-conversation",
      label: uiText("对话"),
      Icon: MessageSquare,
      cards: ["chatInputHeading", "sessionTitleHeading"],
    },
    {
      category: uiText("Agent"),
      id: "settings-defaults",
      label: uiText("模型与权限"),
      Icon: Bot,
      headerAction: (
        <Button
          type="button"
          id="conversationDefaultsReload"
          variant="ghost"
          size="sm"
          className="settings-reload-button"
          disabled
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          <span>{uiText("刷新可用模型")}</span>
        </Button>
      ),
      cards: ["defaultAgentHeading", "conversationDefaultsHeading"],
    },
    {
      id: "settings-instructions",
      label: uiText("提示词与增强"),
      Icon: TextQuote,
      cards: ["agentPromptsHeading"],
    },
    {
      id: "settings-keys",
      label: uiText("API 密钥"),
      Icon: KeyRound,
      cards: ["piKeyHeading"],
    },
    {
      category: uiText("环境与集成"),
      id: "settings-environment",
      label: uiText("执行环境"),
      Icon: Terminal,
      cards: ["environmentSettingsTitle", "terminalTitle"],
    },
    {
      id: "settings-access",
      label: "MCP",
      Icon: Plug,
      cards: ["mcpSettingsTitle", "remoteMCPTitle"],
    },
    {
      id: "settings-remote",
      label: uiText("远程访问"),
      Icon: Radio,
      cards: ["backgroundTitle", "browserAccessTitle"],
    },
    {
      id: "settings-issue-sources",
      label: uiText("Issue 来源"),
      Icon: Ticket,
      cards: ["issueSourcesHeading"],
    },
    {
      category: uiText("故障排查"),
      id: "settings-diagnostics",
      label: uiText("诊断"),
      Icon: Activity,
      cards: [
        "codexDiagnosticsTitle",
        "agyDiagnosticsTitle",
        "cursorDiagnosticsTitle",
        "opencodeDiagnosticsTitle",
        "piDiagnosticsTitle",
      ],
    },
  ]
  const cards = {
    composerActivityMount: <div id="composerActivityMount" />,
    issueSourcesHeading: <div id="issueSourcesMount" />,
    agentPromptsHeading: <div id="agentInstructionsMount" />,
    appearanceTitle: (
      <form id="appearanceForm">
        <AppearanceFields />
      </form>
    ),
    resourcePanelTitle: <div id="resourcePanelPreferenceMount" />,
    sidebarListTitle: <div id="sidebarListPreferenceMount" />,
    languageTitle: (
      <form id="languageForm">
        <LanguageFields />
      </form>
    ),
    piKeyHeading: (
      <details className="key-editor">
        <summary>
          Pi &amp; OpenCode <span>{uiText("配置密钥")}</span>
        </summary>
        <form id="piKeyForm" autoComplete="off">
          <SectionHeading className="settings-card-heading" id="piKeyHeading" title="Pi & OpenCode API Key">
            {uiText(
              "密钥以明文保存在本机 Pi 的 auth.json 中，与 Pi CLI 共用。保存会替换该提供商原有的 API Key。",
            )}
          </SectionHeading>
          <div className="settings-context-grid">
            <Field id="piProvider" label={uiText("提供商 ID")}>
              <Input
                id="piProvider"
                list="piProviders"
                defaultValue="openai"
                required
                spellCheck={false}
                autoCapitalize="none"
              />
              <datalist id="piProviders">
                {["openai", "anthropic", "google", "openrouter", "deepseek", "xai", "mistral"].map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </Field>
            <Field id="piKey" label="API Key">
              <Input id="piKey" type="password" autoComplete="new-password" required spellCheck={false} />
            </Field>
          </div>
          <div id="openCodeSyncRow">
            <Check
              id="openCodeSync"
              defaultChecked
              label={uiText("同时保存到 OpenCode，并切换到 Nitra 的 OpenAI 账号")}
            />
          </div>
          <div className="detail-actions codex-diagnostic-actions">
            <Button type="submit" size="sm">
              {uiText("保存 API Key")}
            </Button>
            <span role="status" id="piKeyStatus" className="settings-inline-status" />
          </div>
        </form>
      </details>
    ),
    defaultAgentHeading: (
      <form id="defaultAgentForm">
        <SectionHeading
          className="settings-card-heading"
          id="defaultAgentHeading"
          title={uiText("新对话")}
          actions={<span id="defaultAgentStatus" role="status" className="settings-inline-status" />}
        />
        <div className="settings-context-grid">
          <Field id="environmentSelect" label={uiText("执行环境")} className="settings-environment-field">
            <NativeSelect id="environmentSelect" size="sm">
              <Option value="local">{uiText("本机")}</Option>
            </NativeSelect>
            <small id="environmentStatus" role="status" className="sr-only" />
          </Field>
          <Field id="defaultAgentSelect" label={uiText("默认 Agent")}>
            <span hidden>
              {agents.map(([agent]) => (
                <span key={agent} data-icon-for={agent}>
                  <AgentIcon agent={agent} decorative />
                </span>
              ))}
            </span>
            <NativeSelect id="defaultAgentSelect" size="sm" disabled>
              <Option value="codex">Codex</Option>
              <Option value="agy">Antigravity (AGY)</Option>
              <Option value="cursor">Cursor</Option>
              <Option value="opencode">OpenCode</Option>
              <Option value="pi">Pi</Option>
            </NativeSelect>
          </Field>
        </div>
        <Feedback id="defaultAgentError" tone="error" className="mt-3" hidden />
        <Button type="button" id="defaultAgentRetry" variant="outline" size="sm" className="mt-2" hidden>
          {uiText("重试保存")}
        </Button>
      </form>
    ),
    conversationDefaultsHeading: (
      <form id="conversationDefaultsForm">
        <SectionHeading
          className="settings-card-heading"
          id="conversationDefaultsHeading"
          title={uiText("各 Agent 的配置")}
          actions={<span id="conversationDefaultsStatus" role="status" className="settings-inline-status" />}
        >
          {uiText("按执行环境和引擎分别保存，仅用于新建对话。已有对话可单独调整。")}
        </SectionHeading>
        <button type="button" id="agentBack" hidden>
          ‹ {uiText("所有 Agent")}
        </button>
        <div className="settings-agent-field">
          <span id="conversationDefaultProvider-label" className="settings-field-label">
            {uiText("配置 Agent")}
          </span>
          <fieldset
            id="conversationDefaultProviderGroup"
            className="settings-segments settings-provider-tabs"
            aria-label={uiText("配置 Agent")}
            disabled
          >
            {agents.map(([agent, name]) => (
              <label key={agent}>
                <input
                  type="radio"
                  className="sr-only"
                  name="conversation_default_provider"
                  value={agent}
                  defaultChecked={agent === "codex"}
                />
                <span className="agent-symbol">
                  <AgentIcon agent={agent} decorative size={17} />
                </span>
                <span>
                  {name}{" "}
                  <small hidden data-default={agent}>
                    {uiText("默认")}
                  </small>
                  <span className="agent-summary" data-summary={agent}>
                    {uiText("沿用默认")}
                  </span>
                </span>
                <ChevronRight size={14} />
              </label>
            ))}
          </fieldset>
        </div>
        <fieldset id="conversationDefaultsFields" disabled>
          <div className="settings-field-grid settings-model-fields">
            <Field id="conversationDefaultModel" label={uiText("默认模型")}>
              <NativeSelect id="conversationDefaultModel" size="sm">
                <Option value="">{uiText("沿用 Codex 默认模型")}</Option>
              </NativeSelect>
            </Field>
            <Field id="conversationDefaultSpeed" label={uiText("默认响应速度")}>
              <NativeSelect id="conversationDefaultSpeed" size="sm">
                <Option value="">{uiText("沿用 Codex 默认速度")}</Option>
              </NativeSelect>
            </Field>
          </div>
          <div className="field">
            <div className="settings-label">
              <span id="conversationDefaultEffort-label" className="settings-field-label">
                {uiText("默认思考强度")}
              </span>
              <HelpTip id="conversationDefaultEffortHelp" label={uiText("默认思考强度")}>
                {uiText("更高的思考强度通常需要更多时间。默认值由所选模型决定。")}
              </HelpTip>
            </div>
            <NativeSelect
              id="conversationDefaultEffortSelect"
              size="sm"
              aria-labelledby="conversationDefaultEffort-label"
              aria-describedby="conversationDefaultEffortHelp"
            />
          </div>
          <div className="field">
            <div className="settings-label">
              <span id="conversationDefaultPermission-label" className="settings-field-label">
                {uiText("默认权限")}
              </span>
              <HelpTip id="conversationDefaultPermissionHelp" label={uiText("默认权限")}>
                <span />
              </HelpTip>
            </div>
            <NativeSelect
              id="conversationDefaultPermission"
              size="sm"
              aria-labelledby="conversationDefaultPermission-label"
              aria-describedby="conversationDefaultPermissionHelp"
            />
          </div>
        </fieldset>
        <Feedback id="conversationDefaultsError" tone="error" className="mt-3" hidden />
        <Button
          type="button"
          id="conversationDefaultsRetry"
          variant="outline"
          size="sm"
          className="mt-2"
          hidden
        >
          {uiText("重试保存")}
        </Button>
      </form>
    ),
    chatInputHeading: (
      <form id="chatInputForm">
        <ShortcutFields />
      </form>
    ),
    sessionTitleHeading: (
      <form id="sessionTitleForm">
        <div className="settings-row">
          <div className="settings-row-info">
            <div className="settings-label">
              <h3 id="sessionTitleHeading">{uiText("自动生成标题")}</h3>
              <HelpTip id="sessionTitleHelp" label={uiText("自动生成标题")}>
                <span id="settingsTitleEnv" /> {uiText("首条消息发送后生成标题，保留手动名称。")}{" "}
                {uiText(
                  "仅影响当前环境的新对话标题。沿用 Codex 登录，额外消耗一次模型请求；生成失败时使用首条消息作为备用标题。",
                )}
              </HelpTip>
            </div>
          </div>
          <div className="settings-row-control">
            <fieldset id="sessionTitleFields" className="settings-inline-fieldset" disabled>
              <Field id="sessionTitleModel" label={uiText("标题模型")} className="settings-inline-field">
                <NativeSelect id="sessionTitleModel" size="sm">
                  <Option value="">{uiText("跟随正文模型")}</Option>
                </NativeSelect>
              </Field>
            </fieldset>
          </div>
        </div>
        <p id="sessionTitleStatus" role="status" className="settings-help" />
        <Feedback id="sessionTitleError" tone="error" className="mt-3" hidden />
      </form>
    ),
    environmentSettingsTitle: (
      <>
        <SectionHeading
          className="settings-card-heading"
          id="environmentSettingsTitle"
          title={uiText("执行环境与目录")}
          actions={
            <div className="detail-actions">
              <Button type="button" variant="outline" size="sm" id="reconnectEnvironment" hidden>
                {uiText("重新连接")}
              </Button>
              <Button type="button" variant="outline" size="sm" id="addEnvironment">
                {uiText("连接 WSL")}
              </Button>
            </div>
          }
        >
          {uiText("目录与终端使用「模型与权限」中选择的执行环境；MCP 接入和浏览器访问由本机管理。")}
        </SectionHeading>
        <dl className="settings-facts">
          <div>
            <dt>{uiText("当前执行环境")}</dt>
            <dd>
              <span id="settingsEnvironment" />
            </dd>
          </div>
          <div>
            <dt>{uiText("新 Worktree 根目录")}</dt>
            <dd>
              <code id="settingsRoot">{uiText("正在读取…")}</code>
            </dd>
          </div>
        </dl>
      </>
    ),
    terminalTitle: (
      <form id="terminalForm">
        <fieldset id="terminalSettingsFields" disabled>
          <div className="settings-row">
            <div className="settings-row-info">
              <div className="settings-label">
                <h3 id="terminalTitle">{uiText("终端工具")}</h3>
                <HelpTip id="terminalHelp" label={uiText("终端工具")}>
                  <span id="terminalHint" />
                </HelpTip>
              </div>
            </div>
            <div className="settings-row-control">
              <Field id="terminalKind" label={uiText("终端工具")} className="settings-inline-field">
                <NativeSelect id="terminalKind" name="kind" size="sm">
                  <Option value="auto">{uiText("系统终端")}</Option>
                </NativeSelect>
              </Field>
            </div>
          </div>
          <div id="terminalCustomFields" className="settings-subpanel" hidden>
            <div className="settings-field-grid">
              <Field
                id="terminalPath"
                label={uiText("终端程序路径")}
                required
                help={uiText("填写终端可执行文件的完整路径，无需引号或参数。")}
                helpDisplay="tooltip"
              >
                <Input id="terminalPath" name="path" autoComplete="off" spellCheck={false} />
              </Field>
              <Field id="terminalStyle" label={uiText("启动方式")}>
                <NativeSelect id="terminalStyle" name="style" size="sm">
                  <Option value="otty">Otty</Option>
                  <Option value="windows-terminal">Windows Terminal</Option>
                  <Option value="command">{uiText("其他终端（支持 -e 程序 参数）")}</Option>
                </NativeSelect>
              </Field>
            </div>
            <div className="settings-actions">
              <Button type="submit" variant="default" size="sm" id="saveTerminal">
                {uiText("保存终端设置")}
              </Button>
            </div>
          </div>
          <p id="terminalSaveStatus" role="status" className="settings-help" />
          <Feedback id="terminalStatus" role="status" className="mt-3 bg-muted text-muted-foreground" />
          <Feedback id="terminalError" tone="error" className="mt-3" hidden />
        </fieldset>
      </form>
    ),
    mcpSettingsTitle: (
      <>
        <SectionHeading
          className="settings-card-heading"
          id="mcpSettingsTitle"
          title={uiText("MCP 接入")}
          actions={
            <Button type="button" variant="ghost" size="sm" id="mcpSettingsReload" disabled>
              {uiText("刷新状态")}
            </Button>
          }
        >
          {uiText("安装到本机 Agent，让它只读查询 Nitra 的项目、对话和 Git 状态。")}
        </SectionHeading>
        <ul id="mcpAgentRows" className="m-0 list-none divide-y divide-border p-0">
          {[
            {id: "codex", name: "Codex"},
            {id: "claude", name: "Claude Code"},
          ].map((agent) => (
            <li
              key={agent.id}
              data-mcp-agent={agent.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5 first:pt-0 last:pb-0"
            >
              <div>
                <p className="m-0 text-sm font-medium">{agent.name}</p>
                <p
                  className="m-0 mt-0.5 text-xs text-muted-foreground"
                  id={`mcp-agent-${agent.id}-status`}
                  data-mcp-status
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-mcp-install
                aria-describedby={`mcp-agent-${agent.id}-status`}
                disabled
              >
                {uiText("安装到 {0}", agent.name)}
              </Button>
            </li>
          ))}
        </ul>
        <Feedback id="mcpSettingsError" tone="error" className="mt-3" hidden />
        <p id="mcpSettingsStatus" className="settings-help" role="status" />
      </>
    ),
    remoteMCPTitle: (
      <form id="remoteMCPForm">
        <SectionHeading className="settings-card-heading" id="remoteMCPTitle" title={uiText("远程 MCP")}>
          {uiText(
            "在回环端口提供 Streamable HTTP 与 OAuth 2.1，配合 Cloudflare Tunnel 供 ChatGPT 管理 Nitra。",
          )}
        </SectionHeading>
        <fieldset id="remoteMCPFields" disabled>
          <Check id="remoteMCPEnabled" label={uiText("启用远程 MCP")} />
          <div className="settings-field-grid">
            <Field id="remoteMCPPublicUrl" label={uiText("公网 HTTPS 地址")}>
              <Input
                id="remoteMCPPublicUrl"
                type="url"
                placeholder="https://nitra-mcp.example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field id="remoteMCPPort" label={uiText("访问端口")}>
              <Input id="remoteMCPPort" type="number" min={1024} max={65535} defaultValue={4319} required />
            </Field>
          </div>
          <Check id="remoteMCPAllowManage" defaultChecked label={uiText("允许远程委派与控制")} />
          <Check id="remoteMCPAllowEdit" label={uiText("允许远程编辑委派")} />
          <div id="remoteMCPConnection" hidden>
            <Field id="remoteMCPCode" label={uiText("配对码")}>
              <Input id="remoteMCPCode" readOnly autoComplete="off" spellCheck={false} />
            </Field>
            <div className="detail-actions">
              <Button type="button" id="copyRemoteMCPCode" variant="outline" size="sm">
                {uiText("复制配对码")}
              </Button>
              <Button type="button" id="resetRemoteMCPCode" variant="outline" size="sm">
                {uiText("更换配对码")}
              </Button>
              <Button type="button" id="revokeRemoteMCPTokens" variant="outline" size="sm">
                {uiText("撤销令牌")}
              </Button>
            </div>
            <ul id="remoteMCPAddresses" className="browser-access-addresses" />
          </div>
          <div className="settings-actions">
            <Button type="submit" variant="outline" size="sm" id="saveRemoteMCP">
              {uiText("保存远程 MCP 设置")}
            </Button>
          </div>
        </fieldset>
        <p id="remoteMCPStatus" role="status" className="settings-help" />
      </form>
    ),
    backgroundTitle: (
      <>
        <SectionHeading className="settings-card-heading" id="backgroundTitle" title={uiText("后台运行")}>
          {uiText("关闭窗口或退出客户端时，正在执行的任务会继续运行。开启此项后，空闲服务也会保留。")}
        </SectionHeading>
        <fieldset id="backgroundFields" className="settings-checkbox-group" disabled>
          <Check id="backgroundEnabled" label={uiText("关闭窗口后继续运行")} />
          <div className="detail-actions">
            <span role="status" id="backgroundStatus" className="settings-inline-status" />
            <Button type="button" id="stopBackground" variant="outline" size="sm">
              {uiText("停止后台服务")}
            </Button>
          </div>
        </fieldset>
        <dialog id="stopBackgroundDialog" aria-labelledby="stopBackgroundTitle">
          <h3 id="stopBackgroundTitle">{uiText("停止后台服务？")}</h3>
          <p id="stopBackgroundImpact">
            {uiText(
              "所有浏览器将断开连接，正在运行的本地 Agent 和终端将被中断。重新打开 Nitra 可再次启动服务。",
            )}
          </p>
          <div className="dialog-footer">
            <Button type="button" id="cancelBackgroundStop" variant="outline" size="sm">
              {uiText("取消")}
            </Button>
            <Button type="button" id="confirmBackgroundStop" variant="destructive" size="sm">
              {uiText("停止后台服务")}
            </Button>
          </div>
        </dialog>
      </>
    ),
    browserAccessTitle: (
      <>
        <form id="browserAccessForm">
          <SectionHeading
            className="settings-card-heading"
            id="browserAccessTitle"
            title={uiText("浏览器访问")}
          >
            {uiText(
              "仅监听 127.0.0.1。使用 nitra serve --public-origin 配置 HTTPS 反向代理以供其他设备访问。",
            )}
          </SectionHeading>
          <fieldset id="browserAccessFields" disabled>
            <Check id="browserAccessEnabled" label={uiText("允许 Web 访问")} />
            <p className="settings-help" id="browserAccessWarning" hidden>
              {uiText("配对后，浏览器用户可以通过 Agent 操作本机项目。请仅与可信设备配对。")}
            </p>
            <details>
              <summary>{uiText("高级设置")}</summary>
              <Field id="browserAccessPort" label={uiText("监听端口 · 127.0.0.1")}>
                <Input
                  id="browserAccessPort"
                  type="number"
                  min={1024}
                  max={65535}
                  defaultValue={4318}
                  required
                />
              </Field>
            </details>
            <div className="settings-actions">
              <Button type="submit" variant="outline" size="sm" id="saveBrowserAccess">
                {uiText("保存浏览器访问设置")}
              </Button>
            </div>
            <div id="browserAccessConnection" hidden>
              <ul id="browserAccessAddresses" className="browser-access-addresses" />
              <Field
                id="browserAccessCode"
                label={uiText("一次性配对码")}
                help={uiText("配对码有效期为 5 分钟，最多尝试 5 次。已配对设备可访问 24 小时。")}
                helpDisplay="tooltip"
              >
                <Input
                  id="browserAccessCode"
                  readOnly
                  placeholder={uiText("请生成新的配对码")}
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
              <div className="detail-actions">
                <Button type="button" id="copyBrowserAccessCode" variant="outline" size="sm">
                  {uiText("复制配对码")}
                </Button>
                <Button type="button" id="resetBrowserAccessCode" variant="outline" size="sm">
                  {uiText("生成配对码")}
                </Button>
                <span id="browserAccessExpiry" className="settings-inline-status" />
              </div>
              <SectionHeading
                className="settings-card-heading"
                id="browserDevicesTitle"
                title={uiText("已配对设备")}
                actions={
                  <div className="detail-actions">
                    <Button type="button" id="refreshBrowserDevices" variant="ghost" size="sm">
                      {uiText("刷新")}
                    </Button>
                    <Button type="button" id="revokeBrowserDevices" variant="outline" size="sm">
                      {uiText("撤销全部设备")}
                    </Button>
                  </div>
                }
              />
              <ul id="browserDevices" className="browser-access-addresses" />
            </div>
          </fieldset>
          <p id="browserAccessStatus" role="status" className="settings-help" />
        </form>
        <form id="browserAccessLogout" action="/browser-logout" method="post" target="_top" hidden>
          <HelpTip id="browserAccessLogoutHelp" label={uiText("浏览器访问")}>
            {uiText("请在主机上的 Nitra 中配置浏览器访问")}
          </HelpTip>
          <Button type="submit" variant="outline" size="sm" className="mt-3">
            {uiText("退出浏览器登录")}
          </Button>
        </form>
      </>
    ),
    codexDiagnosticsTitle: (
      <>
        <SectionHeading
          className="settings-card-heading"
          id="codexDiagnosticsTitle"
          title={uiText("Codex 安装检测")}
        >
          {uiText(
            "检测不会发送模型请求。升级后，如有对话仍在使用旧版本，请在相关操作结束后退出并停止 Nitra 后台，再重新打开。",
          )}
        </SectionHeading>
        <div className="detail-actions codex-diagnostic-actions">
          <Button type="button" variant="outline" size="sm" id="checkCodex">
            {uiText("检测当前环境")}
          </Button>
          <Button type="button" size="sm" variant="ghost" id="checkAllCodex">
            {uiText("检测全部已登记环境")}
          </Button>
          <Button type="button" size="sm" variant="ghost" id="copyCodexDiagnostics" disabled>
            {uiText("复制检测报告")}
          </Button>
        </div>
        <p id="codexDiagnosticsStatus" className="settings-help" role="status">
          {uiText("尚未检测")}
        </p>
        <p id="codexUnregistered" className="settings-help" hidden />
        <div id="codexDiagnosticsResults" />
        <textarea
          id="codexDiagnosticsCopy"
          className="codex-report-copy"
          aria-label={uiText("检测报告（可全选复制）")}
          readOnly
          hidden
        />
      </>
    ),
    agyDiagnosticsTitle: diagnosticFields(
      "agy",
      "checkAgy",
      "Antigravity (AGY) 检测",
      "检测仅执行 ACP 初始化与只读列表探活，不会发送模型请求。如提示未登录，请在终端执行 agy 或 agy acp --login。",
      "检测 Antigravity",
    ),
    cursorDiagnosticsTitle: diagnosticFields(
      "cursor",
      "checkCursor",
      "Cursor Agent 检测",
      "检测仅执行 ACP 初始化、认证与只读列表探活，不会发送模型请求。如提示未登录，请在终端执行 cursor-agent login。",
      "检测 Cursor",
    ),
    opencodeDiagnosticsTitle: diagnosticFields(
      "opencode",
      "checkOpenCode",
      "OpenCode 检测",
      "检测仅执行 ACP 初始化与只读列表探活，不会发送模型请求。如提示未登录，请在终端执行 opencode auth login。",
      "检测 OpenCode",
    ),
    piDiagnosticsTitle: diagnosticFields(
      "pi",
      "checkPi",
      "Pi 检测",
      "检测仅启动临时 Pi RPC 连接并查询状态与可用模型，不会发送模型请求。如提示无可用模型，请在终端运行 pi 并执行 /login。",
      "检测 Pi",
    ),
  }
  return (
    <div className="settings-shell">
      <header className="desktop-pane-header">
        <h1>{uiText("设置")}</h1>
        <button
          type="button"
          id="categoryToggle"
          aria-expanded="false"
          aria-controls="categoryNav"
          aria-label={uiText("设置分类")}
        >
          <Menu size={16} />
        </button>
      </header>
      <div className="settings-layout">
        <button type="button" id="categoryShade" aria-label={uiText("关闭")} tabIndex={-1} />
        <nav id="categoryNav" className="settings-index" aria-label={uiText("设置分类")}>
          <label className="settings-search">
            <Search size={14} />
            <input type="search" placeholder={uiText("搜索设置")} aria-label={uiText("搜索设置")} />
          </label>
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {group.category && <span className="settings-category">{group.category}</span>}
              <button
                type="button"
                aria-controls={group.id}
                aria-label={group.label}
                aria-current={index === 0 ? "location" : undefined}
                data-settings-section={group.id}
              >
                <group.Icon aria-hidden="true" />
                <span>{group.label}</span>
              </button>
            </Fragment>
          ))}
        </nav>
        <div className="settings-sections">
          <div className="settings-sections-inner">
            {groups.map((group) => (
              <section
                id={group.id}
                hidden={group.id !== "settings-general"}
                className="settings-section"
                key={group.id}
                aria-labelledby={`${group.id}-title`}
              >
                <div className="settings-section-header">
                  <div className="settings-section-title-group">
                    <h2 id={`${group.id}-title`} tabIndex={-1}>
                      {group.label}
                    </h2>
                  </div>
                  {group.headerAction}
                </div>
                {group.id === "settings-diagnostics" && (
                  <div className="diagnostic-summary">
                    <span role="status" id="diagnosticTotals" />
                    <div className="detail-actions">
                      <Button type="button" size="sm" variant="outline" id="diagnoseCurrent">
                        {uiText("检测当前环境")}
                      </Button>
                      <Button type="button" size="sm" id="diagnoseAll">
                        {uiText("检测全部已登记环境")}
                      </Button>
                    </div>
                    <label>
                      <input type="checkbox" id="onlyProblems" /> {uiText("只看异常")}
                    </label>
                  </div>
                )}
                <div className="settings-group">
                  {group.cards.map((id) => (
                    <section key={id} aria-labelledby={id} className="settings-card">
                      {group.id === "settings-diagnostics" ? (
                        <details>
                          <summary>
                            {
                              (
                                {
                                  codex: "Codex",
                                  agy: "Antigravity",
                                  cursor: "Cursor",
                                  opencode: "OpenCode",
                                  pi: "Pi",
                                } as Record<string, string>
                              )[id.split("Diagnostics")[0]]
                            }{" "}
                            · <span>{uiText("尚未检测")}</span>
                          </summary>
                          {cards[id]}
                        </details>
                      ) : (
                        cards[id]
                      )}
                      {id === "terminalTitle" && (
                        <button type="button" className="settings-link" data-jump="settings-defaults">
                          {uiText("前往模型与权限")} →
                        </button>
                      )}
                      {id === "sessionTitleHeading" && (
                        <button
                          type="button"
                          className="settings-link"
                          data-jump="settings-general"
                          data-target="composerActivityMount"
                        >
                          {uiText("输入框动效")} · {uiText("前往外观与布局")} →
                        </button>
                      )}
                    </section>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
