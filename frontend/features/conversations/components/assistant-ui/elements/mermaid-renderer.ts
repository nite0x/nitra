import type {MermaidGraph} from "beautiful-mermaid";

type LayoutGraph = {
  layoutOptions: Record<string, string>;
  children: {id: string; ports?: {id: string; width: number; height: number}[]}[];
  edges: {sources: string[]; targets: string[]}[];
};

// Called before ELK routing by the Beautiful Mermaid adapter in build-chat.
// Share a port only for parallel peers with identical predecessors and successors.
// Never merge unrelated branches or rewrite paths after obstacle avoidance.
function configureRoutes(graph: MermaidGraph, layout: LayoutGraph) {
  if (graph.subgraphs.length || graph.edges.length < 3) return;
  Object.assign(layout.layoutOptions, {
    "elk.spacing.edgeNode": "22",
    "elk.layered.spacing.edgeNodeBetweenLayers": "20",
    "elk.layered.spacing.edgeEdgeBetweenLayers": "24",
  });
  if (graph.linkStyles.size) return;
  const nodes = new Map(layout.children.map(node => [node.id, node]));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  const separate = new Set<string>();
  for (const id of nodes.keys()) {
    incoming.set(id, []);
    outgoing.set(id, []);
  }
  for (const edge of graph.edges) {
    const {source, target} = edge;
    outgoing.get(source)?.push(target);
    incoming.get(target)?.push(source);
    if (edge.label || edge.style !== "solid" || edge.hasArrowStart || !edge.hasArrowEnd) {
      separate.add(source);
      separate.add(target);
    }
  }
  const groups = new Map<string, string[]>();
  for (const id of nodes.keys()) {
    if (separate.has(id)) continue;
    const key = JSON.stringify([incoming.get(id)?.sort(), outgoing.get(id)?.sort()]);
    const peers = groups.get(key) ?? [];
    peers.push(id);
    groups.set(key, peers);
  }
  const branches = new Map<string, number>();
  for (const peers of groups.values()) {
    if (peers.length < 3) continue;
    const group = branches.size;
    for (const id of peers) branches.set(id, group);
  }
  if (!branches.size) return;
  const port = (id: string, role: string) => {
    const node = nodes.get(id);
    if (!node) return id;
    const name = `${id}:${role}`;
    node.ports ??= [];
    const ports = node.ports;
    if (!ports.some(p => p.id === name)) ports.push({id: name, width: 0, height: 0});
    return name;
  };
  for (const edge of layout.edges) {
    const from = edge.sources[0];
    const to = edge.targets[0];
    if (branches.has(to) && !branches.has(from)) edge.sources[0] = port(from, `out:${branches.get(to)}`);
    if (branches.has(from) && !branches.has(to)) edge.targets[0] = port(to, `in:${branches.get(from)}`);
  }
}

// Round only flowchart elbows. Retain the original endpoints, arrow markers,
// labels and explicit stroke styles. Short segments must still reach the bend.
function roundFlowEdges(svg: string) {
  return svg.replace(/<polyline (class="edge" [^>]*?)points="([\d., e+-]+)"/g, (original, attrs: string, points: string) => {
    const vertices = points.trim().split(/\s+/).map(pair => pair.split(",").map(Number));
    if (vertices.length < 3 || vertices.some(v => v.length !== 2 || !v.every(Number.isFinite))) return original;
    let path = `M${vertices[0]}`;
    for (let i = 1; i < vertices.length - 1; i++) {
      const [x, y] = vertices[i];
      const [px, py] = vertices[i - 1];
      const [nx, ny] = vertices[i + 1];
      const incoming = Math.hypot(px - x, py - y);
      const outgoing = Math.hypot(nx - x, ny - y);
      const radius = Math.min(7, incoming / 2, outgoing / 2);
      if (!radius) continue;
      path += ` L${x + (px - x) * radius / incoming},${y + (py - y) * radius / incoming}`;
      path += ` Q${x},${y} ${x + (nx - x) * radius / outgoing},${y + (ny - y) * radius / outgoing}`;
    }
    return `<path ${attrs}d="${path} L${vertices.at(-1)}"`;
  });
}

async function renderSVG(code: string, dark: boolean) {
  const source = code.trim()
    .replace(/^(?:%%(?!\{).*\n\s*)*/, "")
    .replace(/^((?:graph|flowchart)\s+(?:TD|TB|LR|RL|BT))[ \t]*;/i, "$1\n")
    .replace(/;[ \t]*\r?$/gm, "");
  // Beautiful Mermaid parses one statement per line. Preserve full Mermaid
  // syntax for directives, front matter and semicolon-separated statements.
  if (/^(?:graph|flowchart|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?)\b/i.test(source)
      && !source.includes(";") && !source.includes("%%{") && !/-->\s*$/m.test(source)) {
    try {
      const {renderMermaidSVG, THEMES} = await import("beautiful-mermaid");
      const options = {
        configureRoutes,
        ...THEMES[dark ? "github-dark" : "github-light"],
        surface: dark ? "#21344d" : "#edf5ff",
        border: dark ? "#638bb9" : "#89b3e3",
        line: dark ? "#93acc5" : "#6884a0",
        accent: dark ? "#9ac5f5" : "#43688e",
        padding: 16,
        nodeSpacing: 38,
        layerSpacing: 66,
        transparent: true,
      };
      const svg = renderMermaidSVG(source, options);
      if (svg.includes("<text")) {
        // Scope shape colors to the renderer's default paints, leaving explicit Mermaid styles intact.
        const colors = dark
          ? ["#193e39", "#63bca8", "#47351c", "#d9a755", "#352e50", "#ab95db"]
          : ["#e1f6ee", "#56ab92", "#fff3d7", "#d8a04a", "#f1edff", "#a692db"];
        const [mint, green, amber, gold, lavender, purple] = colors;
        return roundFlowEdges(svg).replace("</style>", `
          .edge[stroke-width="1"] { stroke-width: 1.25 }
          .node[data-shape="rectangle"] rect { rx: 7px; ry: 7px }
          .node:is([data-shape="stadium"],[data-shape="circle"],[data-shape="rounded"]) {
            --_node-fill: ${mint}; --_node-stroke: ${green};
          }
          .node[data-shape="diamond"] { --_node-fill: ${amber}; --_node-stroke: ${gold} }
          .node[data-shape="cylinder"] { --_node-fill: ${lavender}; --_node-stroke: ${purple} }
          text:not(.mono) { font-family: system-ui, "PingFang SC", "Microsoft YaHei", sans-serif }
        </style>`);
      }
    } catch {
      // A supported diagram family may still use syntax outside the subset.
    }
  }
  const {renderFallbackSVG} = await import("./mermaid-fallback");
  return renderFallbackSVG(code, dark);
}

export async function renderDiagram(code: string, dark = false) {
  if (code.length > 50000) throw new Error("Mermaid diagram exceeds the size limit");
  const svg = await renderSVG(code, dark);
  // Keep untrusted diagrams isolated from the application DOM.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
