package session

import (
	"strings"
	"testing"
)

func TestAssistantFileDestinations(t *testing.T) {
	text := "/Users/dev/work [report](/Users/dev/review.html) [log](</private/var/folders/a/b/T/my log.txt>)"
	got := safeExecutionEntry(HistoryEntry{Kind: "assistant", Text: text}).Text
	if got != "~/work [report](/Users/dev/review.html) [log](</private/var/folders/a/b/T/my log.txt>)" {
		t.Fatal(got)
	}
	if strings.Contains(redactExecutionText(text), "/Users/dev") || strings.Contains(redactEntryText("[key](/Users/dev/.ssh/id_rsa)", true), "id_rsa") {
		t.Fatal("sensitive text was exposed")
	}
}
