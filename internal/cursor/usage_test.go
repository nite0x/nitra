package cursor

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type usageTransport func(*http.Request) (*http.Response, error)

func (f usageTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestUsageQueriesAccountWithPrivateCredentialAndFallsBack(t *testing.T) {
	reads := 0
	client := &http.Client{Transport: usageTransport(func(r *http.Request) (*http.Response, error) {
		reads++
		if r.URL.Host != "api2.cursor.sh" || r.Header.Get("Authorization") != "Bearer private-token" {
			t.Fatal("wrong origin or auth")
		}
		body := `{"enabled":false}`
		if reads == 2 {
			if r.Method != "GET" || r.URL.Path != "/auth/usage-summary" {
				t.Fatal(r.URL)
			}
			body = `{"billingCycleEnd":"2030-01-01T00:00:00Z","individualUsage":{"plan":{"autoPercentUsed":0,"apiPercentUsed":105},"onDemand":{"enabled":true,"used":123,"limit":null}}}`
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	result, err := readUsage(context.Background(), client, "private-token")
	if err != nil || reads != 2 || len(result.Windows) != 3 || *result.Windows[0].UsedPercent != 0 || *result.Windows[1].UsedPercent != 105 || result.Windows[2].LimitCents != nil || result.ResetAt == 0 {
		t.Fatalf("%+v %v", result, err)
	}
	raw := `{"billingCycleEnd":"1893456000000","planUsage":{"totalPercentUsed":42},"spendLimitUsage":{"individualUsed":500,"individualLimit":1000}}`
	result, err = parseUsage([]byte(raw))
	if err != nil || result.ResetAt != 1893456000 || len(result.Windows) != 2 || *result.Windows[1].UsedPercent != 50 {
		t.Fatalf("%+v %v", result, err)
	}
	for _, raw := range []string{`{}`, `{"planUsage":{}}`, `{"teamUsage":{"used":100}}`, `{"planUsage":{"apiPercentUsed":-1}}`} {
		if _, err := parseUsage([]byte(raw)); err == nil {
			t.Fatal("fabricated quota", raw)
		}
	}
	result, err = parseUsage([]byte(`{"isUnlimited":true}`))
	if err != nil || !result.Unlimited || len(result.Windows) != 0 {
		t.Fatal(result, err)
	}
}

func TestUsageRejectsUnauthorizedWithoutExposingResponse(t *testing.T) {
	client := &http.Client{Transport: usageTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 401, Body: io.NopCloser(strings.NewReader("private provider details"))}, nil
	})}
	if _, err := readUsage(context.Background(), client, "private-token"); err != ErrUsageAuth {
		t.Fatal(err)
	}
}
