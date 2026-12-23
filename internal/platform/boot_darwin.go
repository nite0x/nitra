package platform

import "golang.org/x/sys/unix"

func BootTimeUnix() int64 {
	boot, err := unix.SysctlTimeval("kern.boottime")
	if err != nil {
		return 0
	}
	return boot.Sec
}
