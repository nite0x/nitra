import type {ITheme} from "@xterm/xterm"

export function readTerminalTheme(): ITheme {
  const style = getComputedStyle(document.documentElement)
  const color = (name: string, fallback: string) =>
    style.getPropertyValue(`--nitra-terminal-${name}`).trim() || fallback
  // The terminal stays dark even in light mode. Use the bright accent
  // counterpart for cursor and selection independently of the UI scheme.
  const accent = style.getPropertyValue("--nitra-terminal-accent").trim() || "#c4c6cf"
  return {
    background: color("background", "#1c2130"),
    foreground: color("foreground", "#d8deed"),
    cursor: accent,
    cursorAccent: color("background", "#1c2130"),
    selectionBackground: accent + "40",
    selectionInactiveBackground: accent + "25",
    scrollbarSliderBackground: "#8992ae30",
    scrollbarSliderHoverBackground: "#8992ae55",
    scrollbarSliderActiveBackground: "#8992ae70",
    black: "#343c50",
    red: "#ec9b9e",
    green: "#a3d6ac",
    yellow: "#e6c791",
    blue: "#a4b8f5",
    magenta: "#c5a8ed",
    cyan: "#91cdd9",
    white: color("foreground", "#d8deed"),
    brightBlack: "#8c96b0",
    brightRed: "#f4b2b4",
    brightGreen: "#b7e4bd",
    brightYellow: "#f2d7ab",
    brightBlue: "#bacbff",
    brightMagenta: "#d7bff7",
    brightCyan: "#b0e1e9",
    brightWhite: "#f0f3fc",
  }
}
