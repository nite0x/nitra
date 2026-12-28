import {renderToStaticMarkup} from "react-dom/server"
import {syncListFilter} from "@/shared/ui/list-controls"
import {ProjectIcon} from "@/shared/ui/resource-icons"
import {conversationDefaults} from "@/shared/lib/preferences"
import {setupSplitResize} from "@/shared/lib/split-resize"
import {conversationPathKey, conversationEnvironmentKey} from "@/shared/lib/workspace-identity"
import {mainCreationProjects} from "@/entities/projects/creation"
import {conversationStatusMatches} from "@/entities/conversations/status"
import {conversationContext, isGeneralConversationDirectory} from "@/entities/conversations/context"
import {createOperations} from "../model/operations"
import {notifyWorkspace} from "../interactions"

export const sharedUI = {
  syncListFilter, conversationDefaults, notifyWorkspace,
  conversationPathKey, conversationEnvironmentKey, createOperations, setupSplitResize,
  mainCreationProjects, conversationStatusMatches, conversationContext, isGeneralConversationDirectory,
  resourceIconBadge: (props: Parameters<typeof ProjectIcon>[0]) => renderToStaticMarkup(<ProjectIcon {...props} />),
}
