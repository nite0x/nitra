import {hostCapabilities} from "@/shared/lib/host-capabilities"
import {useLayoutEffect, useRef} from "react"
import {uiText} from "@/shared/i18n"
import {conversationPathKey} from "@/shared/lib/workspace-identity"
import {ConversationCreationIntro} from "@/shared/ui/conversation-surface"
import {renderCreationChoices, resetCreationChoices} from "@/shared/ui/creation-choices"
import type {ChatController} from "../runtime/controller"

export function PaneCreation({
  controller,
  cloud,
  terminal,
  setTerminal,
  disabled,
}: {
  controller: ChatController
  cloud: boolean
  terminal: boolean
  setTerminal: (value: boolean) => void
  disabled: boolean
}) {
  const {pane, overview, target, environment} = controller.options
  const select = useRef<HTMLSelectElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  const local = hostCapabilities.terminal && environment === "local" && !controller.isNitraAssistant()
  const paths = new Map<string, {id?: string; name: string; branch?: string}>()
  for (const project of overview?.projects || []) {
    if (project.error) continue
    const mainTree = project.worktrees?.find(
      (tree) => conversationPathKey(tree.path) === conversationPathKey(project.path),
    )
    if (!mainTree?.missing && !mainTree?.error && !mainTree?.prunable) {
      paths.set(project.path, {id: project.id, name: project.name})
    }
    for (const tree of project.worktrees || [])
      if (!tree.missing && !tree.error && !tree.prunable)
        paths.set(tree.path, {id: project.id, name: project.name, branch: tree.branch})
  }
  if (target?.cwd && !paths.has(target.cwd)) paths.set(target.cwd, {name: target.cwd})
  // biome-ignore lint/correctness/useExhaustiveDependencies: Synchronize the native options after React updates the select.
  useLayoutEffect(() => {
    const source = select.current,
      container = choices.current
    if (!terminal || !source || !container || !pane) return
    renderCreationChoices(source, container, undefined, {
      addDirectory: () => pane.host.dispatchEvent(new Event("workhub:creation-add-directory")),
      chooseFolder:
        environment === "local"
          ? async () => {
              const {path} = await controller.options.request<{path?: string}>("/api/dialogs/directory", {
                method: "POST",
                body: "{}",
              })
              if (!path) return
              const inspected = await controller.options.request<{directory: string; project_id?: string}>(
                "/api/session-bindings/inspect",
                {method: "POST", body: JSON.stringify({directory: path, access: "write"})},
              )
              pane.choose(inspected.directory || path, inspected.project_id)
            }
          : undefined,
    })
    return () => resetCreationChoices(container)
  }, [controller, pane, overview, target?.cwd, disabled, environment, terminal])
  return (
    <div className="conversation-creation-setup" data-inline-terminal-launcher="true">
      <ConversationCreationIntro
        kind={terminal ? "terminal" : cloud ? "cloud" : "ui"}
        switchHidden={!local}
        disabled={disabled}
        onKindChange={(kind) => {
          setTerminal(kind === "terminal")
          if (kind !== "terminal") controller.selectDraftExecution(kind === "cloud" ? "cloud" : "local")
        }}
      />
      <div
        className="session-browser-new-directory"
        hidden={!terminal || controller.isNitraAssistant()}
      >
        <span>{uiText("工作目录")}</span>
        <div className="creation-choices" ref={choices} />
        <select
          hidden
          ref={select}
          disabled={disabled}
          aria-label={uiText("工作目录")}
          value={target?.cwd || ""}
          onChange={(e) => pane?.choose(e.target.value, paths.get(e.target.value)?.id)}
        >
          <option value="">{uiText("默认目录（无需项目）")}</option>
          {[...paths].map(([path, item]) => (
            <option key={path} value={path} title={path} data-name={item.name} data-branch={item.branch}>
              {item.name}
              {item.branch ? " · " + item.branch : ""}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}
