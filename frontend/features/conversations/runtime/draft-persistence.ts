import {uiText} from "@/shared/i18n"
import {cacheDraft, validDraft, type DraftRecord} from "./drafts"

type Request = <T>(path: string, options?: RequestInit) => Promise<T>;

// Own timestamps, debouncing and write ordering. The chat controller supplies
// the current draft and applies restores; persistence never owns message state.
export function createDraftPersistence(options: {
  request: Request;
  key: () => string;
  enabled: () => boolean;
  connected: () => boolean;
  submitting: () => boolean;
  capture: () => Omit<DraftRecord, "updated">;
  restore: (record: DraftRecord) => void;
  notice: (message: string) => void;
}) {
  let revision = 0, updated = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writes = Promise.resolve();
  let lastWriteSucceeded = true;
  let disposed = false;
  function restore(record: DraftRecord) { updated = record.updated; options.restore(record); }
  function write(key: string, record: DraftRecord, leaving = false) {
    cacheDraft(key, record);
    writes = writes.then(async () => {
      try {
        const body = JSON.stringify(record);
        // Only small final saves fit the browser's shared keepalive quota.
        const keepalive = leaving && new TextEncoder().encode(body).length <= 48 * 1024;
        await options.request(`/api/conversation-drafts?key=${encodeURIComponent(key)}`, {method: "POST", body, keepalive});
        lastWriteSucceeded = true;
        if (!disposed) options.notice("");
      } catch {
        lastWriteSucceeded = false;
        if (!disposed) options.notice(uiText("草稿暂未保存到后台，连接恢复后会重试，请保持页面打开"));
        if (!disposed && options.connected()) { clearTimeout(timer); timer = setTimeout(persist, 5000); }
      }
    });
  }
  function persist(leaving = false) {
    clearTimeout(timer);
    if (disposed || !options.enabled()) return;
    updated = Math.max(Date.now(), updated + 1);
    write(options.key(), {...options.capture(), updated}, leaving);
  }
  return {
    restore, persist, write,
    dispose() { disposed = true; clearTimeout(timer) },
    async flush() { persist(); await writes; return lastWriteSucceeded; },
    changed() {
      revision++;
      if (disposed || !options.enabled()) return;
      clearTimeout(timer);
      timer = setTimeout(persist, 350);
    },
    async load() {
      const observed = revision;
      try {
        const saved = await options.request<unknown>(`/api/conversation-drafts?key=${encodeURIComponent(options.key())}`);
        if (!disposed && options.connected() && revision === observed && validDraft(saved) && saved.updated >= updated && !options.submitting()) restore(saved);
      } catch { if (!disposed) options.notice(uiText("暂时无法恢复本地草稿，将在下次保存时重试")); }
    },
  };
}
