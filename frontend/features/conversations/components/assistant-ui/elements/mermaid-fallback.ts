import mermaid from "mermaid";

const config = {
  startOnLoad: false,
  securityLevel: "strict" as const,
  htmlLabels: false,
  suppressErrorRendering: true,
  secure: [
    "secure", "startOnLoad", "securityLevel", "maxTextSize", "maxEdges",
    "suppressErrorRendering", "htmlLabels", "themeCSS",
  ],
};

let nextID = 0;

export async function renderFallbackSVG(code: string, dark: boolean) {
  mermaid.initialize({...config, theme: dark ? "dark" : "default"});
  const container = document.createElement("div");
  container.setAttribute("aria-hidden", "true");
  container.style.position = "fixed";
  container.style.visibility = "hidden";
  document.body.append(container);
  try {
    const { svg } = await mermaid.render(`nitra-mermaid-${++nextID}`, code, container);
    return svg;
  } finally {
    container.remove();
  }
}
