package platform

import (
	"time"

	"golang.org/x/sys/windows"
)

func BootTimeUnix() int64 {
	now := time.Now()
	uptime := windows.DurationSinceBoot()
	if uptime <= 0 {
		return 0
	}
	return now.Add(-uptime).Unix()
}
