package app

import (
	"testing"
)

func TestBackgroundPreferenceAndExitPolicy(t *testing.T) {
	a := testApp(t)
	a.shutdown = func() {}
	const path = "/api/settings/background"
	enabled, err := a.keepRunning(t.Context())
	if err != nil || enabled {
		t.Fatalf("expected opt-in: %t %v", enabled, err)
	}
	if code, _ := call(t, a, "PUT", path, map[string]bool{}); code != 400 {
		t.Fatal(code)
	}
	checkDetach := func(want int) {
		t.Helper()
		if code, _ := call(t, a, "POST", "/api/service/stop?detach=1", nil); code != want || a.Execution.Closing.Load() != (want == 200) {
			t.Fatalf("detach returned %d, want %d", code, want)
		}
	}
	for _, v := range []bool{true, false} {
		if code, _ := call(t, a, "PUT", path, map[string]bool{"enabled": v}); code != 200 {
			t.Fatal(code)
		}
		if got, err := a.keepRunning(t.Context()); err != nil || got != v {
			t.Fatalf("unexpected preference %t, %v", got, err)
		}
		if v {
			checkDetach(204)
		}
	}
	a.headless = true
	checkDetach(204)
	a.headless = false
	checkDetach(200)
}

func TestExplicitStopOverridesBackground(t *testing.T) {
	a := testApp(t)
	a.shutdown = func() {}
	a.headless = true
	if code, _ := call(t, a, "POST", "/api/settings/background/open", nil); code != 409 {
		t.Fatal(code)
	}
	if code, _ := call(t, a, "POST", "/api/service/stop?confirm=1", nil); code != 200 || !a.Execution.Closing.Load() {
		t.Fatal(code)
	}
}
