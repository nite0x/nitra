//go:build !darwin && !linux

package app

import "context"

const canTrackProcesses = false

func (*backgroundTrack) observe(context.Context) string         { return "unknown" }
func (*backgroundTrack) findLog(context.Context)                {}
func (backgroundTrack) tail() (string, error)                   { return "", errLogChanged }
func (backgroundTrack) processDirectory(context.Context) string { return "" }
func discoverPorts(context.Context, []liveRun)                  {}
func observeTracks(_ context.Context, tracks []backgroundTrack) {
	for i := range tracks {
		tracks[i].State = "unknown"
	}
}
