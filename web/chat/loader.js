var uiText = (message, ...values) => globalThis.NitraI18n ? globalThis.NitraI18n.text(message, ...values) : message.replace(/\{(\d+)\}/g, (match, index) => Number(index) < values.length ? String(values[Number(index)]) : match);
// Load the React chat island only when the user opens a conversation.
(() => {
  let loading, mounted, currentOverview, draftExecution, version = 0;
  window.WorkHubAssistant = {
    draftTitle() { return mounted?.draftTitle() || ''; },
    async open(options) {
      const current = ++version;
      currentOverview = options.overview;
      draftExecution = options.draftExecution;
      try {
        loading ||= import('/chat/assistant.js');
        const { bridge } = await loading;
        if (current !== version) return;
        mounted = bridge;
        bridge.open({...options, overview: currentOverview, draftExecution});
      } catch (error) {
        loading = null;
        if (current !== version) return;
        const target = document.getElementById('assistantChatRoot');
        target.textContent = uiText("聊天界面加载失败，请重新打开对话。");
        const close = document.createElement('button');
        close.type = 'button'; close.className = 'button secondary'; close.textContent = uiText("关闭");
        close.addEventListener('click', options.close); target.append(close);
      }
    },
    close() { version++; mounted?.close(); },
    async flushDraft() { return await (mounted?.flushDraft() ?? true); },
    updateOverview(overview) { currentOverview = overview; mounted?.updateOverview(overview); },
    selectDraftExecution(execution) { draftExecution = execution; mounted?.selectDraftExecution(execution); },
    updateSession(session) { mounted?.updateSession(session); }
  };
})();
