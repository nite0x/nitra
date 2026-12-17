import {useEffect, useRef, useState} from "react"
import {flushSync} from "react-dom"
import {uiText} from "@/shared/i18n"
import {LoadingState} from "@/shared/ui/feedback/loading-state"
import {Feedback} from "@/shared/ui/feedback/message"
import {createRecoverableRoot} from "@/shared/ui/feedback/root"
import {Check} from "@/shared/ui/forms/check"
import {Field} from "@/shared/ui/forms/field"
import {SectionHeading} from "@/shared/ui/layout/section-heading"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption as Option} from "@/shared/ui/primitives/native-select"
import {Textarea} from "@/shared/ui/primitives/textarea"
import type {SettingsHost} from "../model/contracts"
import {
  configurationDefaults,
  type IssueConnection,
  type IssuePlugin,
  type IssueProvider,
  type IssueScope,
  type IssueSyncState,
  type SourceInventory,
  scopeIdentity,
  validSyncInterval,
} from "../model/issue-sources"

const emptyInventory: SourceInventory = {
  providers: [],
  connections: [],
  scopes: [],
  syncStates: [],
  plugins: [],
}
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
type Request = SettingsHost["request"]
type Mutation = (label: string, work: () => Promise<unknown>) => Promise<void>

function ConfigFields({
  provider,
  value,
  onChange,
}: {
  provider?: IssueProvider
  value: Record<string, unknown>
  onChange: (value: Record<string, unknown>) => void
}) {
  const entries = Object.entries(provider?.configuration?.properties || {})
  return (
    <>
      {entries.map(([key, property]) => {
        const id = `issue-source-config-${key}`
        const required = provider?.configuration?.required?.includes(key)
        const set = (next: unknown) => onChange({...value, [key]: next})
        return (
          <Field
            key={key}
            id={id}
            label={property.title || key}
            required={required}
            help={property.description}
            helpDisplay="tooltip"
          >
            {property.enum ? (
              <NativeSelect
                id={id}
                value={String(value[key] ?? "")}
                onChange={(event) =>
                  set(
                    property.type === "number" || property.type === "integer"
                      ? Number(event.target.value)
                      : event.target.value,
                  )
                }
              >
                <Option value="">{uiText("请选择")}</Option>
                {property.enum.map((option) => (
                  <Option key={String(option)} value={String(option)}>
                    {String(option)}
                  </Option>
                ))}
              </NativeSelect>
            ) : property.type === "boolean" ? (
              <NativeSelect
                id={id}
                value={String(value[key] ?? false)}
                onChange={(event) => set(event.target.value === "true")}
              >
                <Option value="false">{uiText("否")}</Option>
                <Option value="true">{uiText("是")}</Option>
              </NativeSelect>
            ) : property.type === "object" || property.type === "array" ? (
              <Textarea
                id={id}
                value={
                  typeof value[key] === "string"
                    ? value[key]
                    : JSON.stringify(value[key] ?? (property.type === "array" ? [] : {}))
                }
                onChange={(event) => set(event.target.value)}
                rows={3}
              />
            ) : (
              <Input
                id={id}
                type={property.type === "number" || property.type === "integer" ? "number" : "text"}
                value={String(value[key] ?? "")}
                onChange={(event) =>
                  set(
                    event.target.type === "number"
                      ? event.target.value === ""
                        ? ""
                        : Number(event.target.value)
                      : event.target.value,
                  )
                }
              />
            )}
          </Field>
        )
      })}
    </>
  )
}

function ConnectionForm({
  providers,
  request,
  mutate,
  disabled,
}: {
  providers: IssueProvider[]
  request: Request
  mutate: Mutation
  disabled: boolean
}) {
  const [providerID, setProviderID] = useState("")
  const [config, setConfig] = useState<Record<string, unknown>>({})
  const [credentialMode, setCredentialMode] = useState("reference")
  const [interval, setInterval] = useState("300")
  const form = useRef<HTMLFormElement>(null)
  const selected = providers.find((provider) => provider.id === (providerID || providers[0]?.id))
  const submit = () => {
    const element = form.current
    if (!element || !selected || !element.reportValidity()) return
    const data = new FormData(element)
    const tokenField = element.elements.namedItem("token") as HTMLInputElement | null
    const token = credentialMode === "token" ? String(data.get("token") || "") : undefined
    if (tokenField) tokenField.value = ""
    const parsedConfig = {...configurationDefaults(selected), ...config}
    try {
      for (const [key, property] of Object.entries(selected.configuration?.properties || {})) {
        if (
          (property.type === "object" || property.type === "array") &&
          typeof parsedConfig[key] === "string"
        )
          parsedConfig[key] = JSON.parse(parsedConfig[key] as string)
      }
    } catch (cause) {
      void mutate(uiText("配置无效"), () => Promise.reject(cause))
      return
    }
    const body = {
      provider_id: selected.id,
      name: String(data.get("name") || ""),
      credential_ref: credentialMode === "reference" ? String(data.get("credential_ref") || "") : "",
      token,
      enabled: true,
      allow_write: data.get("allow_write") === "on",
      sync_interval_seconds: Number(interval),
      config: parsedConfig,
    }
    void mutate(uiText("连接已保存"), async () => {
      await request("/api/issue-connections", {method: "POST", body: JSON.stringify(body)})
      element.reset()
      setConfig(configurationDefaults(selected))
    })
  }
  return (
    <details className="source-form">
      <summary className="cursor-pointer text-sm font-medium">{uiText("添加来源连接")}</summary>
      <form
        ref={form}
        className="mt-3 space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <fieldset className="space-y-3" disabled={disabled || !selected}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="issueSourceProvider" label={uiText("来源")}>
              {" "}
              <NativeSelect
                id="issueSourceProvider"
                value={selected?.id || ""}
                onChange={(event) => {
                  setProviderID(event.target.value)
                  setConfig(
                    configurationDefaults(providers.find((provider) => provider.id === event.target.value)),
                  )
                }}
              >
                {providers.map((provider) => (
                  <Option key={provider.id} value={provider.id}>
                    {provider.name}
                  </Option>
                ))}
              </NativeSelect>
            </Field>
            <Field id="issueSourceName" label={uiText("连接名称")} required>
              <Input id="issueSourceName" name="name" maxLength={120} />
            </Field>
          </div>
          <Field
            id="issueCredentialMode"
            label={uiText("认证方式")}
            help={uiText(
              "令牌只发送到后端的系统凭据存储；系统凭据存储不可用时，请在执行环境中设置环境变量并填写引用。前端不保存令牌。",
            )}
            helpDisplay="tooltip"
          >
            <NativeSelect
              id="issueCredentialMode"
              value={credentialMode}
              onChange={(event) => setCredentialMode(event.target.value)}
            >
              <Option value="reference">{uiText("环境变量或已保存凭据")}</Option>
              <Option value="token">{uiText("保存到系统凭据存储")}</Option>
            </NativeSelect>
          </Field>
          {credentialMode === "reference" ? (
            <Field
              id="issueCredentialRef"
              label={uiText("凭据引用")}
              help={uiText("例如 env:GITHUB_TOKEN 或 env:LINEAR_API_KEY；插件无需认证时可以留空。")}
              helpDisplay="tooltip"
            >
              <Input
                id="issueCredentialRef"
                name="credential_ref"
                placeholder="env:ISSUE_SOURCE_TOKEN"
                autoComplete="off"
              />
            </Field>
          ) : (
            <Field id="issueSourceToken" label={uiText("访问令牌")} required>
              <Input id="issueSourceToken" name="token" type="password" autoComplete="new-password" />
            </Field>
          )}
          <Field
            id="issueSyncInterval"
            label={uiText("同步间隔（秒）")}
            help={uiText("设为 0 仅手动同步，自动同步间隔为 30 到 86400 秒。")}
            helpDisplay="tooltip"
          >
            <Input
              id="issueSyncInterval"
              type="number"
              min={0}
              max={86400}
              value={interval}
              onChange={(event) => setInterval(event.target.value)}
              aria-invalid={!validSyncInterval(interval)}
            />
          </Field>
          <ConfigFields
            provider={selected}
            value={{...configurationDefaults(selected), ...config}}
            onChange={setConfig}
          />
          <Check name="allow_write" label={uiText("允许经用户确认后回写评论和状态")} />
          <Button type="submit" size="sm" disabled={!validSyncInterval(interval)}>
            {uiText("保存连接")}
          </Button>
        </fieldset>
      </form>
    </details>
  )
}

function ScopeManager({
  connection,
  scopes,
  request,
  mutate,
  disabled,
}: {
  connection: IssueConnection
  scopes: IssueScope[]
  request: Request
  mutate: Mutation
  disabled: boolean
}) {
  const [remote, setRemote] = useState<IssueScope[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [manual, setManual] = useState({external_id: "", name: "", kind: "repository"})
  const alive = useRef(true)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      abort.current?.abort()
    }
  }, [])
  const discover = async () => {
    if (loading) return
    const controller = new AbortController()
    abort.current?.abort()
    abort.current = controller
    setLoading(true)
    setError("")
    try {
      const result = await request<{scopes: IssueScope[]}>(
        `/api/issue-connections/${encodeURIComponent(connection.id)}/scopes`,
        {signal: controller.signal},
      )
      if (!controller.signal.aborted) setRemote(result.scopes || [])
    } catch (cause) {
      if (!controller.signal.aborted) setError(message(cause))
    } finally {
      if (alive.current) setLoading(false)
    }
  }
  const configured = new Set(scopes.map(scopeIdentity))
  const add = (scope: IssueScope) =>
    mutate(uiText("同步范围已添加"), () =>
      request("/api/issue-scopes", {
        method: "POST",
        body: JSON.stringify({...scope, id: undefined, connection_id: connection.id, enabled: true}),
      }),
    )
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-xs">{uiText("同步范围")}</strong>
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled || loading}
          onClick={() => void discover()}
        >
          {loading ? uiText("正在读取…") : uiText("选择 Repository / Team / Project")}
        </Button>
      </div>
      {error && <Feedback tone="error">{error}</Feedback>}
      {scopes.length === 0 && (
        <p className="text-xs text-muted-foreground">
          {uiText("尚未选择同步范围。添加范围后手动同步，或等待自动同步。")}
        </p>
      )}
      <ul className="space-y-2">
        {scopes.map((scope) => (
          <li
            key={scope.id || scopeIdentity(scope)}
            className="flex min-w-0 flex-wrap items-center gap-2 text-xs"
          >
            <span className="min-w-0 flex-1 break-words">
              {scope.name || scope.external_id} <span className="text-muted-foreground">{scope.kind}</span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              onClick={() =>
                void mutate(uiText("同步范围已移除"), () =>
                  request(`/api/issue-scopes/${encodeURIComponent(scope.id || "")}`, {method: "DELETE"}),
                )
              }
            >
              {uiText("移除范围")}
            </Button>
          </li>
        ))}
      </ul>
      {remote.length > 0 && (
        <div className="max-h-64 overflow-auto rounded border border-border p-2">
          <ul className="space-y-1">
            {remote.map((scope) => (
              <li key={scopeIdentity(scope)} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="min-w-0 flex-1 break-words">
                  {scope.name} <span className="text-muted-foreground">{scope.kind}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={disabled || configured.has(scopeIdentity(scope))}
                  onClick={() => void add(scope)}
                >
                  {configured.has(scopeIdentity(scope)) ? uiText("已添加") : uiText("添加")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">{uiText("按标识添加范围")}</summary>
        <form
          className="mt-2 grid gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void add(manual)
          }}
        >
          <Field id={`scopeKind-${connection.id}`} label={uiText("范围类型")}>
            <Input
              id={`scopeKind-${connection.id}`}
              value={manual.kind}
              onChange={(event) => setManual({...manual, kind: event.target.value})}
              required
              disabled={disabled}
            />
          </Field>
          <Field id={`scopeID-${connection.id}`} label={uiText("范围标识")}>
            <Input
              id={`scopeID-${connection.id}`}
              value={manual.external_id}
              onChange={(event) => setManual({...manual, external_id: event.target.value})}
              placeholder="owner/repository"
              required
              disabled={disabled}
            />
          </Field>
          <Field id={`scopeName-${connection.id}`} label={uiText("显示名称")}>
            <Input
              id={`scopeName-${connection.id}`}
              value={manual.name}
              onChange={(event) => setManual({...manual, name: event.target.value})}
              disabled={disabled}
            />
          </Field>
          <Button
            type="submit"
            variant="outline"
            size="xs"
            disabled={disabled || !manual.external_id.trim() || !manual.kind.trim()}
          >
            {uiText("添加同步范围")}
          </Button>
        </form>
      </details>
    </div>
  )
}

function ConnectionEditor({
  connection,
  provider,
  request,
  mutate,
  disabled,
}: {
  connection: IssueConnection
  provider?: IssueProvider
  request: Request
  mutate: Mutation
  disabled: boolean
}) {
  const form = useRef<HTMLFormElement>(null)
  const [config, setConfig] = useState(connection.config)
  return (
    <form
      ref={form}
      className="space-y-3 rounded border border-border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        const element = form.current
        if (!element?.reportValidity()) return
        const data = new FormData(element)
        const tokenField = element.elements.namedItem("token") as HTMLInputElement | null
        const token = String(data.get("token") || "")
        if (tokenField) tokenField.value = ""
        const nextConfig = {...config}
        try {
          for (const [key, property] of Object.entries(provider?.configuration?.properties || {})) {
            if (
              (property.type === "object" || property.type === "array") &&
              typeof nextConfig[key] === "string"
            )
              nextConfig[key] = JSON.parse(nextConfig[key] as string)
          }
        } catch (cause) {
          void mutate(uiText("配置无效"), () => Promise.reject(cause))
          return
        }
        void mutate(uiText("连接已保存"), () =>
          request(`/api/issue-connections/${encodeURIComponent(connection.id)}`, {
            method: "PUT",
            body: JSON.stringify({
              ...connection,
              name: String(data.get("name") || ""),
              credential_ref: String(data.get("credential_ref") || ""),
              token: token || undefined,
              config: nextConfig,
            }),
          }),
        )
      }}
    >
      <fieldset disabled={disabled || !provider} className="space-y-3">
        <Field id={`sourceName-${connection.id}`} label={uiText("连接名称")} required>
          <Input
            id={`sourceName-${connection.id}`}
            name="name"
            defaultValue={connection.name}
            maxLength={120}
          />
        </Field>
        <Field id={`sourceCredential-${connection.id}`} label={uiText("凭据引用")}>
          <Input
            id={`sourceCredential-${connection.id}`}
            name="credential_ref"
            defaultValue={connection.credential_ref}
            autoComplete="off"
          />
        </Field>
        <Field
          id={`sourceToken-${connection.id}`}
          label={uiText("替换访问令牌")}
          help={uiText("留空保留现有凭据；填写后保存到后端系统凭据存储。")}
          helpDisplay="tooltip"
        >
          <Input
            id={`sourceToken-${connection.id}`}
            name="token"
            type="password"
            autoComplete="new-password"
          />
        </Field>
        <ConfigFields provider={provider} value={config} onChange={setConfig} />
        <Button type="submit" variant="outline" size="sm">
          {uiText("保存连接配置")}
        </Button>
      </fieldset>
    </form>
  )
}

function ConnectionCard({
  connection,
  provider,
  scopes,
  syncStates,
  request,
  mutate,
  disabled,
}: {
  connection: IssueConnection
  provider?: IssueProvider
  scopes: IssueScope[]
  syncStates: IssueSyncState[]
  request: Request
  mutate: Mutation
  disabled: boolean
}) {
  const [interval, setInterval] = useState(String(connection.sync_interval_seconds))
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const writeCapable = provider?.capabilities.some(
    (capability) => capability === "comment.create" || capability === "issue.transition",
  )
  const running = syncStates.some((state) => state.status === "syncing" || state.status === "running")
  const update = (change: Partial<IssueConnection>) =>
    mutate(uiText("连接已保存"), () =>
      request(`/api/issue-connections/${encodeURIComponent(connection.id)}`, {
        method: "PUT",
        body: JSON.stringify({...connection, ...change}),
      }),
    )
  return (
    <article className="min-w-0 space-y-3 rounded-md border border-border p-3" aria-label={connection.name}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="m-0 break-words text-sm font-semibold">{connection.name}</h4>
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {provider?.name || connection.provider_id} ·{" "}
            {connection.enabled ? uiText("已启用") : uiText("已禁用")}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          onClick={() =>
            void mutate(uiText("连接验证成功"), async () => {
              await request(`/api/issue-connections/${encodeURIComponent(connection.id)}/validate`, {
                method: "POST",
              })
            })
          }
        >
          {uiText("验证连接")}
        </Button>
      </div>
      {!provider && (
        <Feedback tone="error">{uiText("来源插件不可用，已保存的 Issue 和任务关联仍然保留。")}</Feedback>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={disabled || !connection.enabled || !provider || scopes.length === 0 || running}
          onClick={() =>
            void mutate(uiText("已请求同步"), () =>
              request(`/api/issue-connections/${encodeURIComponent(connection.id)}/sync`, {method: "POST"}),
            )
          }
        >
          {uiText("立即同步")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled || !running}
          onClick={() =>
            void mutate(uiText("已请求取消同步"), () =>
              request(`/api/issue-connections/${encodeURIComponent(connection.id)}/cancel`, {method: "POST"}),
            )
          }
        >
          {uiText("取消同步")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled}
          onClick={() => void update({enabled: !connection.enabled})}
        >
          {connection.enabled ? uiText("禁用") : uiText("启用")}
        </Button>
      </div>
      <div className="space-y-1 text-xs" role="status">
        {syncStates.map((state) => (
          <div key={state.scope_id} className="break-words">
            <span>
              {scopes.find((scope) => scope.id === state.scope_id)?.name || state.scope_id}: {state.status}
            </span>
            {state.last_synced_at && (
              <time className="ml-2 text-muted-foreground" dateTime={state.last_synced_at}>
                {new Date(state.last_synced_at).toLocaleString()}
              </time>
            )}
            {state.error && (
              <Feedback className="mt-1" tone="error">
                {state.error}
              </Feedback>
            )}
          </div>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer text-xs font-medium">{uiText("连接配置与同步范围")}</summary>
        <div className="mt-3 space-y-3">
          <p className="break-all text-xs text-muted-foreground">
            {uiText("凭据引用")}: {connection.credential_ref || uiText("无需凭据")}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <Field
              id={`interval-${connection.id}`}
              label={uiText("同步间隔（秒）")}
              className="min-w-0 flex-1"
            >
              <Input
                id={`interval-${connection.id}`}
                type="number"
                min={0}
                max={86400}
                value={interval}
                disabled={disabled}
                onChange={(event) => setInterval(event.target.value)}
                aria-invalid={!validSyncInterval(interval)}
              />
            </Field>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={
                disabled ||
                !validSyncInterval(interval) ||
                Number(interval) === connection.sync_interval_seconds
              }
              onClick={() => void update({sync_interval_seconds: Number(interval)})}
            >
              {uiText("保存间隔")}
            </Button>
          </div>
          <Check
            label={uiText("允许经用户确认后回写评论和状态")}
            checked={connection.allow_write}
            disabled={disabled || !writeCapable}
            onChange={(event) => void update({allow_write: event.target.checked})}
          />
          <ConnectionEditor
            connection={connection}
            provider={provider}
            request={request}
            mutate={mutate}
            disabled={disabled}
          />
          <ScopeManager
            connection={connection}
            scopes={scopes}
            request={request}
            mutate={mutate}
            disabled={disabled || !provider}
          />
          <Check
            label={uiText("确认移除连接并保留本地历史")}
            checked={confirmRemoval}
            disabled={disabled}
            onChange={(event) => setConfirmRemoval(event.target.checked)}
          />
          <Button
            type="button"
            variant="destructive"
            size="xs"
            disabled={disabled || !confirmRemoval}
            onClick={() =>
              void mutate(uiText("连接已移除，本地历史已保留"), () =>
                request(`/api/issue-connections/${encodeURIComponent(connection.id)}`, {method: "DELETE"}),
              )
            }
          >
            {uiText("移除连接")}
          </Button>
        </div>
      </details>
    </article>
  )
}

function PluginSettings({
  plugins,
  request,
  mutate,
  disabled,
}: {
  plugins: IssuePlugin[]
  request: Request
  mutate: Mutation
  disabled: boolean
}) {
  const [manifestPath, setManifestPath] = useState("")
  const [trusted, setTrusted] = useState(false)
  const [removal, setRemoval] = useState("")
  return (
    <details className="source-form">
      <summary className="cursor-pointer text-sm font-medium">{uiText("第三方来源插件")}</summary>
      <div className="mt-3 space-y-3">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {uiText(
            "第三方来源以当前系统账号的权限运行。Manifest 权限只是声明，不提供操作系统沙箱隔离。仅注册你信任的本地程序。",
          )}
        </p>
        {plugins.length > 0 && (
          <ul className="space-y-3">
            {plugins.map((plugin) => (
              <li key={plugin.id} className="space-y-2 text-xs">
                <strong className="break-words">
                  {plugin.name} {plugin.version}
                </strong>
                <p className="break-all text-muted-foreground">{plugin.manifest_path}</p>
                {plugin.error && <Feedback tone="error">{plugin.error}</Feedback>}
                <div className="flex flex-wrap items-center gap-2">
                  <Check
                    label={uiText("确认取消注册此插件")}
                    checked={removal === plugin.id}
                    disabled={disabled}
                    onChange={(event) => setRemoval(event.target.checked ? plugin.id : "")}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={disabled || removal !== plugin.id}
                    onClick={() =>
                      void mutate(uiText("插件已取消注册"), () =>
                        request(`/api/issue-plugins/${encodeURIComponent(plugin.id)}`, {method: "DELETE"}),
                      )
                    }
                  >
                    {uiText("取消注册")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            void mutate(uiText("插件已注册"), async () => {
              await request("/api/issue-plugins", {
                method: "POST",
                body: JSON.stringify({manifest_path: manifestPath, trusted}),
              })
              setManifestPath("")
              setTrusted(false)
            })
          }}
        >
          <Field id="issuePluginManifest" label={uiText("本地 Manifest 绝对路径")}>
            <Input
              id="issuePluginManifest"
              value={manifestPath}
              onChange={(event) => setManifestPath(event.target.value)}
              disabled={disabled}
              placeholder="/path/to/provider/manifest.json"
              required
            />
          </Field>
          <Check
            label={uiText("我信任此插件并允许它以当前账号运行")}
            checked={trusted}
            onChange={(event) => setTrusted(event.target.checked)}
            disabled={disabled}
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={disabled || !trusted || !manifestPath.trim()}
          >
            {uiText("注册本地插件")}
          </Button>
        </form>
      </div>
    </details>
  )
}

export function IssueSourceSettings({
  host,
  environment,
  readOnly,
}: {
  host: SettingsHost
  environment: string
  readOnly: boolean
}) {
  const [inventory, setInventory] = useState(emptyInventory)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [offline, setOffline] = useState(typeof navigator !== "undefined" && !navigator.onLine)
  const pending = useRef(false)
  const alive = useRef(true)
  const generation = useRef(0)
  const activeReads = useRef(new Set<AbortController>())
  const request: Request = (path, options) => host.request(path, {...options, environment})
  const load = async (initial = false) => {
    const current = ++generation.current
    const abort = new AbortController()
    activeReads.current.add(abort)
    if (initial) setLoading(true)
    try {
      const [providers, connections, scopes, states, plugins] = await Promise.all([
        request<{providers: IssueProvider[]}>("/api/issue-providers", {signal: abort.signal}),
        request<{connections: IssueConnection[]}>("/api/issue-connections", {signal: abort.signal}),
        request<{scopes: IssueScope[]}>("/api/issue-scopes", {signal: abort.signal}),
        request<{sync_states: IssueSyncState[]}>("/api/issue-sync-states", {signal: abort.signal}),
        request<{plugins: IssuePlugin[]}>("/api/issue-plugins", {signal: abort.signal}),
      ])
      if (alive.current && current === generation.current && !abort.signal.aborted) {
        setInventory({
          providers: providers.providers || [],
          connections: connections.connections || [],
          scopes: scopes.scopes || [],
          syncStates: states.sync_states || [],
          plugins: plugins.plugins || [],
        })
        setError("")
      }
    } catch (cause) {
      if (alive.current && current === generation.current && !abort.signal.aborted) setError(message(cause))
    } finally {
      activeReads.current.delete(abort)
      if (alive.current && current === generation.current) setLoading(false)
    }
  }
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    alive.current = true
    void loadRef.current(true)
    const reads = activeReads.current
    const interval = window.setInterval(() => {
      if (host.context().view === "settings" && document.visibilityState !== "hidden" && !pending.current)
        void loadRef.current()
    }, 5000)
    const online = () => {
      setOffline(false)
      void loadRef.current()
    }
    const offlineListener = () => setOffline(true)
    window.addEventListener("online", online)
    window.addEventListener("offline", offlineListener)
    return () => {
      alive.current = false
      for (const read of reads) read.abort()
      clearInterval(interval)
      window.removeEventListener("online", online)
      window.removeEventListener("offline", offlineListener)
    }
  }, [host])
  const mutate: Mutation = async (label, work) => {
    if (pending.current || readOnly || offline) return
    pending.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await work()
      if (alive.current) {
        setNotice(label)
        await load()
      }
    } catch (cause) {
      if (alive.current) setError(message(cause))
    } finally {
      pending.current = false
      if (alive.current) setBusy(false)
    }
  }
  const disabled = busy || readOnly || offline
  return (
    <div className="space-y-4" aria-busy={loading || busy}>
      <SectionHeading
        id="issueSourcesHeading"
        title={uiText("内置来源")}
        className="settings-card-heading"
        actions={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={loading || busy}
            onClick={() => void load(true)}
          >
            {uiText("刷新")}
          </Button>
        }
      >
        {uiText("Issue 保留来源平台的所有权。只有配置连接并选择同步范围后才会同步。回写仍需逐次明确确认。")}
      </SectionHeading>
      {offline && (
        <Feedback>{uiText("当前离线。已缓存的 Issue 仍可查看；连接和同步操作将在联网后可用。")}</Feedback>
      )}
      {error && <Feedback tone="error">{error}</Feedback>}
      {notice && <Feedback>{notice}</Feedback>}
      {loading && <LoadingState>{uiText("正在加载来源配置…")}</LoadingState>}
      {inventory.providers.map((provider) => (
        <div className="source-row" key={provider.id}>
          <div>
            {provider.name}
            <small>
              {provider.external ? uiText("已安装") : uiText("内置")} ·{" "}
              {uiText(
                "{0} 个连接",
                inventory.connections.filter((c) => c.provider_id === provider.id).length,
              )}
            </small>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || loading}
            onClick={() => {
              const input = document.querySelector<HTMLSelectElement>("#issueSourceProvider")
              const details = input?.closest("details")
              if (!details || !input) return
              details.open = true
              if (input.value !== provider.id) {
                input.value = provider.id
                input.dispatchEvent(new Event("change", {bubbles: true}))
              }
              document.getElementById("issueSourceName")?.focus()
            }}
          >
            {uiText("添加")}
          </Button>
        </div>
      ))}
      {inventory.connections.map((connection) => (
        <ConnectionCard
          key={connection.id}
          connection={connection}
          provider={inventory.providers.find((provider) => provider.id === connection.provider_id)}
          scopes={inventory.scopes.filter(
            (scope) => scope.connection_id === connection.id && scope.enabled !== false,
          )}
          syncStates={inventory.syncStates.filter((state) => state.connection_id === connection.id)}
          request={request}
          mutate={mutate}
          disabled={disabled}
        />
      ))}
      <ConnectionForm
        providers={inventory.providers}
        request={request}
        mutate={mutate}
        disabled={disabled || loading}
      />
      <PluginSettings
        plugins={inventory.plugins}
        request={request}
        mutate={mutate}
        disabled={disabled || loading}
      />
    </div>
  )
}

export function mountIssueSourceSettings(host: SettingsHost) {
  const container = document.getElementById("issueSourcesMount")
  if (!container) return {refresh() {}, dispose() {}}
  const root = createRecoverableRoot(container)
  let last = ""
  const refresh = () => {
    const context = host.context()
    const key = JSON.stringify([context.environment, context.readOnly])
    if (key === last) return
    last = key
    flushSync(() =>
      root.render(
        <IssueSourceSettings
          key={context.environment}
          host={host}
          environment={context.environment}
          readOnly={context.readOnly}
        />,
      ),
    )
  }
  refresh()
  return {refresh, dispose: () => root.unmount()}
}
