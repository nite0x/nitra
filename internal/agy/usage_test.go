package agy

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestParseQuotaKeepsUnknownAndExhaustedWindowsDistinct(t *testing.T) {
	groups, err := parseQuota([]byte(`{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini","buckets":[{"id":"weekly","remaining_fraction":0,"reset_time":"2030-01-01T12:00:00Z"},{"id":"5h","reset_time":"1970-01-01T00:00:00Z"},{"remaining_fraction":2}]}]}}}`))
	if err != nil || len(groups) != 1 || len(groups[0].Buckets) != 3 {
		t.Fatalf("invalid groups: %v %v", groups, err)
	}
	b := groups[0].Buckets
	if b[0].Remaining == nil || *b[0].Remaining != 0 || b[0].ResetTime == "" || b[1].Remaining != nil || b[1].ResetTime != "" || b[2].Remaining != nil {
		t.Fatalf("incorrect buckets: %+v", b)
	}
	for _, invalid := range []string{`{}`, `{"status":"ERROR","command":{"data":{"groups":[]}}}`, `{"status":"SUCCESS"}`} {
		if _, err := parseQuota([]byte(invalid)); err == nil {
			t.Errorf("accepted %s", invalid)
		}
	}
}

func TestQuotaFailureDiagnosticsAreActionableAndPrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX CLI fixtures")
	}
	for _, tc := range []struct {
		name, log string
		want      error
	}{
		{"dns", "lookup daily-cloudcode-pa.googleapis.com: i/o timeout", ErrQuotaDNS},
		{"network", "loadCodeAssist: context deadline exceeded", ErrQuotaNetwork},
		{"auth", "You are not logged into Antigravity", ErrQuotaAuth},
		{"cli", "private-account-and-token", ErrQuotaCLI},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bin := filepath.Join(t.TempDir(), "agy")
			script := "#!/bin/sh\nprintf '%s' '" + tc.log + "' > \"$2\"\nexit 1\n"
			if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv("AGY_CLI_PATH", bin)
			_, err := ReadQuota(context.Background())
			if err != tc.want {
				t.Fatalf("%v", err)
			}
		})
	}
}
