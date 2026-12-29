package session

import (
	"errors"
	"testing"
)

func TestReserveShutdownBlocksAdmissionAndRollsBack(t *testing.T) {
	s := &Service{chatRuntime: chatRuntime{streamShutdown: make(chan struct{})}}
	_, finish, err := s.beginCreation(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.ReserveShutdown(false); ok {
		t.Fatal("automatic shutdown interrupted provider startup")
	}
	finish()
	s.active = map[*ChatRun]struct{}{{}: {}}
	if _, ok := s.ReserveShutdown(false); ok {
		t.Fatal("automatic shutdown interrupted a turn")
	}
	release, ok := s.ReserveShutdown(true)
	if !ok {
		t.Fatal("confirmed shutdown refused")
	}
	release(false)
	select {
	case <-s.streamShutdown:
		t.Fatal("reservation cancelled streams")
	default:
	}
	_, finish, err = s.beginCreation(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	finish()
	release, ok = s.ReserveShutdown(true)
	if !ok {
		t.Fatal("retry failed")
	}
	release(true)
	select {
	case <-s.streamShutdown:
	default:
		t.Fatal("streams not closed")
	}
	if _, _, err := s.beginCreation(t.Context()); !errors.Is(err, errChatClosing) {
		t.Fatalf("late admission: %v", err)
	}
}
