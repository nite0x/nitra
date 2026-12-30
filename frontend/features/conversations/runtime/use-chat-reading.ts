import {useLayoutEffect, useRef} from "react"
import type {ThreadRuntime} from "@assistant-ui/react"
import {holdOffscreenMessages} from "./resize-history"
import {setupOverlayScrollbar} from "@/shared/lib/overlay-scrollbar"
import type {DraftRecord} from "./drafts"

export interface ConversationReadingController {
  reading: DraftRecord["reading"];
  opening: boolean;
  subscribe: (listener: () => void) => () => void;
  latestMessage: () => string;
  readingChanged: () => void;
  getReadingSnapshot: () => {entries: readonly unknown[]; liveEntries?: readonly unknown[]; loading: boolean; historyError: string; cursor: unknown};
}

// Track a message anchor so reflow and prepending history preserve the text in view.
export function useChatReading(controller: ConversationReadingController, thread: ThreadRuntime) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const reader = container.current;
    const viewport = reader?.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]');
    if (!reader || !viewport) return;
    const disposeScrollbar = setupOverlayScrollbar(viewport);
    const header = reader.parentElement?.querySelector(':scope > .conversation-surface-header');
    const syncHeaderHeight = () => {
      if (!header) return;
      const height = `${header.getBoundingClientRect().height}px`;
      if (reader.style.getPropertyValue('--chat-header-height') !== height) reader.style.setProperty('--chat-header-height', height);
    };
    syncHeaderHeight();
    let frame = 0;
    let restoring = false;
    let restoredTop: number | undefined;
    let initialized = false;
    let disposed = false;
    const visible = () => !disposed && viewport.isConnected && !!viewport.ownerDocument.documentElement && !viewport.ownerDocument.documentElement.hasAttribute('data-workspace-inactive') && !viewport.closest('[hidden]') && (typeof viewport.checkVisibility !== 'function' || viewport.checkVisibility());
    // Cache border boxes supplied by the browser without forcing layout
    // of content-visibility:auto rows. Observe only long histories.
    const heights = new WeakMap<Element, number>();
    const observed = new Set<HTMLElement>();
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
      for (const entry of entries) {
        const size = entry.borderBoxSize?.[0]?.blockSize;
        if (size && !entry.target.hasAttribute('data-chat-resize-held')) heights.set(entry.target, size);
      }
    });
    let messageIndex: {nodes: HTMLElement[]; byID: Map<string, HTMLElement>} | undefined;
    const messages = () => {
      if (!messageIndex) {
        const nodes = [...viewport.querySelectorAll<HTMLElement>('[data-chat-message-id]')];
        messageIndex = {nodes, byID: new Map(nodes.map(node => [node.dataset.chatMessageId!, node]))};
        if (sizes) {
          const next = new Set(nodes.length >= 20 ? nodes : []);
          for (const node of observed) if (!next.has(node)) {
            sizes.unobserve(node);
            observed.delete(node);
          }
          for (const node of next) if (!observed.has(node)) {
            sizes.observe(node, {box:'border-box'});
            observed.add(node);
          }
        }
      }
      return messageIndex;
    };
    // Message roots are in reading order. Probe their live geometry without
    // measuring every preceding message on each scroll through a long thread.
    let lastIndex = 0;
    const firstVisibleMessage = (top: number) => {
      const {nodes} = messages();
      // Small scrolls usually stay in the same message. Check both edges
      // of the ordered interval, including gaps and overlapping margins.
      const candidate = nodes[lastIndex];
      if (candidate) {
        const rect = candidate.getBoundingClientRect();
        if (rect.bottom > top && (!lastIndex || nodes[lastIndex - 1].getBoundingClientRect().bottom <= top))
          return {node: candidate, top: rect.top};
      }
      let start = 0, end = nodes.length;
      while (start < end) {
        const middle = (start + end) >>> 1;
        if (nodes[middle].getBoundingClientRect().bottom > top) end = middle;
        else start = middle + 1;
      }
      lastIndex = start;
      const node = nodes[start];
      return node && {node, top: node.getBoundingClientRect().top};
    };
    let latestEntries: readonly unknown[] | undefined, latestLiveEntries: readonly unknown[] | undefined, latest = "";
    const latestMessage = () => {
      const state = controller.getReadingSnapshot();
      if (state.entries !== latestEntries || state.liveEntries !== latestLiveEntries) {
        latestEntries = state.entries; latestLiveEntries = state.liveEntries;
        latest = controller.latestMessage();
      }
      return latest;
    };
    // Anchor to the readable edge below the header, including for saved offsets.
    const readingTop = () => viewport.getBoundingClientRect().top + (Number.parseFloat(getComputedStyle(viewport).scrollPaddingTop) || 0);
    const loadEarlier = () => {
      const state = controller.getReadingSnapshot();
      if (!initialized || restoring || !visible() || controller.opening || state.loading || state.historyError || !state.cursor) return;
      // Prefetch before the reader reaches the top, after restoring the anchor.
      // A short page can keep filling the viewport, but opening a long thread
      // at its latest message must not fetch its entire history.
      const fits = viewport.scrollHeight <= viewport.clientHeight;
      if (viewport.scrollTop <= 240 && (!controller.reading.bottom || fits || viewport.scrollTop <= 1)) {
        // The normal 80px bottom tolerance also covers the top of a nearly
        // full viewport. Loading there must preserve its anchor, not its bottom.
        if (!fits) controller.reading.bottom = false;
        void thread.loadEarlier();
      }
    };
    const record = () => {
      if (restoring || !initialized || !visible()) return;
      const bottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 80;
      // A scroll event from following the tail can arrive after the next
      // message has grown the scroll range. Only an upward move can leave it.
      if (controller.reading.bottom && !bottom && viewport.scrollTop >= controller.reading.top) return;
      const top = readingTop();
      const anchor = firstVisibleMessage(top);
      controller.reading = {top: viewport.scrollTop, bottom, anchor: anchor?.node.dataset.chatMessageId || "", offset: anchor ? anchor.top - top : 0, latest: bottom ? latestMessage() : controller.reading.latest};
      if (bottom) reader.removeAttribute("data-chat-unread");
      controller.readingChanged();
    };
    let held: ReturnType<typeof holdOffscreenMessages>;
    let resizing: false | "drag" | "toggle" = false;
    const onScroll = () => {
      // A native scroll caused by restore() can arrive after an offscreen
      // placeholder was measured. Keep the original reader anchor for the
      // next layout pass instead of recording that transient position.
      const {anchor} = controller.reading;
      // Replacement messages can reuse the same coordinates with a new ID.
      const restored = restoredTop === viewport.scrollTop && (!anchor || messages().byID.has(anchor));
      restoredTop = undefined;
      if (!resizing && !restored) { record(); loadEarlier(); }
    };
    const restore = () => {
      frame = 0;
      if (!visible()) return;
      syncHeaderHeight();
      const saved = controller.reading;
      const anchor = !saved.bottom && saved.anchor ? messages().byID.get(saved.anchor) : undefined;
      restoring = true;
      const top = viewport.scrollTop;
      viewport.scrollTop = saved.bottom ? viewport.scrollHeight : anchor ? viewport.scrollTop + anchor.getBoundingClientRect().top - readingTop() - saved.offset : saved.top;
      if (top !== viewport.scrollTop) restoredTop = viewport.scrollTop;
      if (saved.bottom) saved.top = viewport.scrollTop;
      restoring = false;
      if (!controller.opening) {
        initialized = true;
        if (saved.bottom) saved.latest = latestMessage();
        reader.toggleAttribute("data-chat-unread",!saved.bottom && latestMessage() !== saved.latest);
      }
      if (!resizing) loadEarlier();
    };
    const schedule = () => {
      if (frame || resizing || !visible()) return;
      frame = requestAnimationFrame(() => {
        restore();
        // Composer collapse and a new message can cancel out in the observed
        // border box while content-visibility updates the actual scroll range.
        if (controller.reading.bottom && !frame) frame = requestAnimationFrame(restore);
      });
    };
    const layout = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.phase === 'before') record();
      else if (detail?.visible) schedule();
    };
    const observer = new MutationObserver(records => {
      // Streaming and parking only change descendants of a message root.
      if (records.some(record => record.type === 'attributes' ||
        record.type === 'childList' && !(record.target as Element).closest('[data-chat-message-id]'))) {
        messageIndex = undefined;
        if (!resizing) messages();
      }
      schedule();
    });
    observer.observe(viewport.querySelector('[data-slot="aui_message-group"]') || viewport, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-chat-message-id']});
    messages();
    const blockSizes = new Map<Element, number>();
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
      // A change in line count, header height or viewport height can move the
      // bottom. A width-only notification between those changes cannot.
      let heightChanged = false;
      for (const entry of entries) {
        const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        if (blockSizes.get(entry.target) !== height) {
          blockSizes.set(entry.target, height);
          heightChanged = true;
        }
      }
      if (resizing && controller.reading.bottom && !heightChanged) return;
      // A historical anchor can move even if height changes above and below
      // it cancel out. Restore it after layout and before paint in every case.
      if (resizing || held) restore(); else schedule();
    });
    if (header) resize?.observe(header, {box: 'border-box'});
    resize?.observe(viewport);
    if (viewport.firstElementChild) resize?.observe(viewport.firstElementChild);
    viewport.addEventListener('scroll', onScroll, {passive: true});
    const flushHeld = () => {
      if (resizing || !held) return;
      held.flush(); held = undefined;
      schedule();
    };
    const resizeHistory = (event: Event) => {
      const {phase, continuous = true, afterMeasure} = (event as CustomEvent<{phase: string; continuous?: boolean; afterMeasure?: (write: () => void) => void}>).detail;
      if (phase === "start") {
        if (resizing || !visible()) return;
        record(); resizing = continuous ? "drag" : "toggle";
        cancelAnimationFrame(frame); frame = 0;
        if (!continuous) return;
        const rows = messages().nodes;
        sizes?.disconnect();
        if (held) held.resume(rows, afterMeasure);
        else held = holdOffscreenMessages(viewport, rows, heights, afterMeasure);
      } else if (resizing) {
        const dragged = resizing === "drag";
        resizing = false;
        messages();
        if (dragged) {
          for (const node of observed) sizes?.observe(node, {box:'border-box'});
          held?.finish(() => { held = undefined; schedule(); });
        }
        schedule();
      }
    };
    // Native Find and Select All also work while focus is on the host divider.
    // Ordinary typing and clicking should not have to restore the whole thread.
    const findOrSelect = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && ['f', 'g', 'a'].includes(event.key.toLowerCase())) flushHeld();
    };
    window.addEventListener('keydown', findOrSelect, true);

    window.addEventListener('beforeprint', flushHeld);
    const resizeTarget = viewport.closest('.workspace-conversation-pane') || window;
    resizeTarget.addEventListener('workhub:reader-resize', resizeHistory);
    window.addEventListener('workhub:chat-layout', layout);
    let previous = controller.getReadingSnapshot();
    let opening = controller.opening;
    const unsubscribe = controller.subscribe(() => {
      const next = controller.getReadingSnapshot();
      if (next.entries !== previous.entries || next.liveEntries !== previous.liveEntries || next.loading !== previous.loading || next.cursor !== previous.cursor || opening !== controller.opening) schedule();
      previous = next; opening = controller.opening;
    });
    schedule();
    return () => {
      held?.flush(); held = undefined;
      window.removeEventListener('keydown', findOrSelect, true);
      window.removeEventListener('beforeprint', flushHeld);
      resizeTarget.removeEventListener('workhub:reader-resize', resizeHistory);
      record(); disposed = true; cancelAnimationFrame(frame); observer.disconnect(); resize?.disconnect(); sizes?.disconnect();
      disposeScrollbar();
      reader.style.removeProperty('--chat-header-height');
      viewport.removeEventListener('scroll', onScroll); window.removeEventListener('workhub:chat-layout', layout);
      unsubscribe();
    };
  }, [controller, thread]);
  const latest = () => {
    controller.reading.bottom = true;
    controller.reading.latest = controller.latestMessage();
    controller.readingChanged();
    const viewport = container.current?.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]');
    // Override any browser/CSS smooth animation: intermediate scroll events
    // must never turn an explicit latest request back into an old-message anchor.
    if (viewport) {
      viewport.scrollTo({top:viewport.scrollHeight, behavior:"instant"});
      controller.reading.top = viewport.scrollTop;
    }
  };
  return {container, latest};
}
