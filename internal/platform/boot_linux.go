package platform

import (
	"time"

	"golang.org/x/sys/unix"
)

func BootTimeUnix() int64 {
	now := time.Now()
	var uptime unix.Timespec
	if unix.ClockGettime(unix.CLOCK_BOOTTIME, &uptime) != nil || uptime.Sec <= 0 {
		return 0
	}
	return now.Add(-time.Duration(uptime.Nano())).Unix()
}
