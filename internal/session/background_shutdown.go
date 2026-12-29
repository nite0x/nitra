package session

// ReserveShutdown holds turn admission until every environment has agreed to
// shut down. A negative answer leaves chat and SSE clients untouched. Callers
// must call the returned release function, with commit=true only on success.
func (a *Service) ReserveShutdown(confirmed bool) (release func(commit bool), ok bool) {
	if !a.chatMu.TryLock() {
		return nil, false
	}
	if !confirmed && (len(a.active) != 0 || len(a.startups) != 0 || len(a.titleRuns) != 0) {
		a.chatMu.Unlock()
		return nil, false
	}
	return func(commit bool) {
		if commit && !a.chatsClosing {
			a.chatsClosing = true
			if a.streamShutdown != nil {
				close(a.streamShutdown)
			}
		}
		a.chatMu.Unlock()
	}, true
}
