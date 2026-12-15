import {useSyncExternalStore} from "react"

type SendShortcut = "enter" | "ctrlEnter";

declare global {
  interface Window {
    NitraChatInput?: {
      current(): SendShortcut;
      update(shortcut: SendShortcut): void;
      apply(shortcut: SendShortcut): void;
    };
  }
}

export function sendShortcut(): SendShortcut {
  return window.NitraChatInput?.current() || "enter";
}

function subscribe(listener: () => void) {
  window.addEventListener("nitra:chat-input", listener);
  return () => window.removeEventListener("nitra:chat-input", listener);
}

export function useSendShortcut(): SendShortcut {
  return useSyncExternalStore(subscribe, sendShortcut, () => "enter");
}
