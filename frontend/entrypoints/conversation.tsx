import {createRoot, type Root} from "react-dom/client"
import {Activity} from "react"
import {flushSync} from "react-dom"
import {ChatController, conversationKey as key, type ChatOptions} from "@/features/conversations/runtime/controller"
import {ChatPanel} from "@/features/conversations/ui/panel"
import "@/features/conversations/ui/chat.css";
import {reuseValue} from "@/features/conversations/runtime/state"
import {createControllerCache} from "@/features/conversations/runtime/controller-cache"
import {RenderBoundary} from "@/shared/ui/feedback/render-boundary"

let active: ChatController | undefined;
type ReadingView = {host: HTMLDivElement; root: Root};
const views = new Map<ChatController, ReadingView>();
const controllers = createControllerCache<ChatController>(8, controller => controller === active, controller => {
  const view = views.get(controller);
  view?.root.unmount(); view?.host.remove(); views.delete(controller);
});
function renderView(controller: ChatController, visible: boolean, synchronous = false) {
  const view = views.get(controller);
  if (!view) return;
  const render = () => view.root.render(<Activity mode={visible ? "visible" : "hidden"}>
    <RenderBoundary><ChatPanel controller={controller} /></RenderBoundary>
  </Activity>);
  if (synchronous) flushSync(render);
  else render();
}
function hideActiveView() {
  if (!active) return;
  // Suspend effects so native controls return to their controller-owned slots
  // before detaching the reader and its duplicate IDs.
  renderView(active, false, true);
  views.get(active)?.host.remove();
  active = undefined;
}
export const bridge = {
  draftTitle: () => "",
  selectDraftExecution: (execution: NonNullable<ChatOptions["draftExecution"]>) => active?.selectDraftExecution(execution, false),
  flushDraft: () => controllers.flush(),
  open(options: ChatOptions) {
    const container = document.getElementById("assistantChatRoot");
    if (!container) throw new Error("Missing conversation mount: assistantChatRoot");
    let controller = controllers.get(key(options));
    if (!controller) { controller = new ChatController(options); controllers.set(key(options), controller); }
    if (active !== controller) hideActiveView();
    const current = controller;
    controller.options = {...options, created(session) {
      controllers.delete(key(options, null)); controllers.set(key(options, session.id), current);
      options.created(session);
    }};
    if (options.draftExecution) controller.selectDraftExecution(options.draftExecution, false);
    active = controller;
    let view = views.get(controller);
    const retained = !!view;
    if (!view) {
      const host = document.createElement("div"); host.className = "chat-retained-view";
      view = {host, root:createRoot(host)}; views.set(controller, view);
    }
    if (view.host.parentElement !== container) container.append(view.host);
    // A retained composer must handle input as soon as its DOM is exposed.
    // Fresh mounts stay asynchronous so the host can apply its focus flags.
    renderView(controller, true, retained);
    void controllers.trim();
  },
  close() { hideActiveView(); void controllers.trim(); },
  updateOverview(overview: ChatOptions['overview']) {
    if (!active) return;
    const next = reuseValue(active.options.overview, overview);
    if (next === active.options.overview) return;
    active.options.overview = next;
    renderView(active, true);
  },
  updateSession(session: NonNullable<ChatOptions['session']>) { active?.updateSession(session); },
};
export {mountConversationDrawer,renderConversationPane,unmountConversationPane} from "@/features/conversations/ui/pane"
