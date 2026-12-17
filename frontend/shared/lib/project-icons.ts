import {
  Box,
  AppWindow,
  Layers,
  LayoutGrid,
  Terminal,
  Code,
  Server,
  GitBranch,
  GitFork,
  Bug,
  Cpu,
  Cloud,
  Globe,
  Monitor,
  Smartphone,
  Braces,
  Workflow,
  Network,
  Database,
  Container,
  Wrench,
  Shield,
  Puzzle,
  Bot,
  Brain,
  Sparkles,
  Rocket,
  Zap,
  Atom,
  WandSparkles,
  FlaskConical,
  Orbit,
  Folder,
  File,
  Archive,
  Bookmark,
  Calendar,
  Clipboard,
  ListChecks,
  Mail,
  Users,
  BookOpen,
  Notebook,
  ChartColumn,
  ChartPie,
  TrendingUp,
  Wallet,
  CreditCard,
  Coins,
  Briefcase,
  Table,
  Star,
  Heart,
  Diamond,
  Hexagon,
  Triangle,
  Circle,
  Compass,
  Flag,
  Leaf,
  Flame,
  Music,
  Camera,
  Palette,
  Image,
  Coffee,
  Gamepad2,
  Sun,
  Moon,
} from "lucide-react"

export const projectIcons = [
  {id: "box", Icon: Box, category: "开发", zh: "软件包", en: "Box", aliases: "package"},
  {
    id: "appwindow",
    Icon: AppWindow,
    category: "开发",
    zh: "应用窗口",
    en: "AppWindow",
    aliases: "web frontend 前端",
  },
  {id: "layers", Icon: Layers, category: "开发", zh: "组件图层", en: "Layers", aliases: "service 服务"},
  {id: "layoutgrid", Icon: LayoutGrid, category: "开发", zh: "网格", en: "LayoutGrid", aliases: "admin 管理"},
  {id: "terminal", Icon: Terminal, category: "开发", zh: "终端", en: "Terminal", aliases: "cli shell"},
  {id: "code", Icon: Code, category: "开发", zh: "代码", en: "Code", aliases: "dev"},
  {id: "server", Icon: Server, category: "开发", zh: "服务器", en: "Server", aliases: "backend 后端"},
  {id: "gitbranch", Icon: GitBranch, category: "开发", zh: "分支", en: "GitBranch", aliases: "git"},
  {id: "gitfork", Icon: GitFork, category: "开发", zh: "分叉", en: "GitFork", aliases: "fork"},
  {id: "bug", Icon: Bug, category: "开发", zh: "问题修复", en: "Bug", aliases: "debug"},
  {id: "cpu", Icon: Cpu, category: "开发", zh: "计算芯片", en: "Cpu", aliases: "processor"},
  {id: "cloud", Icon: Cloud, category: "开发", zh: "云计算", en: "Cloud", aliases: "hosting"},
  {id: "globe", Icon: Globe, category: "开发", zh: "网站", en: "Globe", aliases: "internet"},
  {id: "monitor", Icon: Monitor, category: "开发", zh: "显示器", en: "Monitor", aliases: "desktop"},
  {
    id: "smartphone",
    Icon: Smartphone,
    category: "开发",
    zh: "手机",
    en: "Smartphone",
    aliases: "mobile ios android 移动",
  },
  {id: "braces", Icon: Braces, category: "开发", zh: "大括号", en: "Braces", aliases: "json"},
  {id: "workflow", Icon: Workflow, category: "开发", zh: "工作流", en: "Workflow", aliases: "pipeline"},
  {id: "network", Icon: Network, category: "开发", zh: "网络", en: "Network", aliases: "api gateway 网关"},
  {id: "database", Icon: Database, category: "开发", zh: "数据库", en: "Database", aliases: "db sql"},
  {id: "container", Icon: Container, category: "开发", zh: "容器", en: "Container", aliases: "docker"},
  {id: "wrench", Icon: Wrench, category: "开发", zh: "工具", en: "Wrench", aliases: "tools"},
  {id: "shield", Icon: Shield, category: "开发", zh: "安全", en: "Shield", aliases: "security"},
  {id: "puzzle", Icon: Puzzle, category: "开发", zh: "插件", en: "Puzzle", aliases: "plugin"},
  {id: "bot", Icon: Bot, category: "AI", zh: "智能体机器人", en: "Bot", aliases: "agent"},
  {id: "brain", Icon: Brain, category: "AI", zh: "大脑记忆", en: "Brain", aliases: "memory"},
  {
    id: "sparkles",
    Icon: Sparkles,
    category: "AI",
    zh: "灵感闪光",
    en: "Sparkles",
    aliases: "ai llm 人工智能",
  },
  {id: "rocket", Icon: Rocket, category: "AI", zh: "火箭", en: "Rocket", aliases: "launch"},
  {id: "zap", Icon: Zap, category: "AI", zh: "闪电", en: "Zap", aliases: "speed"},
  {id: "atom", Icon: Atom, category: "AI", zh: "原子", en: "Atom", aliases: "physics"},
  {
    id: "wandsparkles",
    Icon: WandSparkles,
    category: "AI",
    zh: "魔法棒",
    en: "WandSparkles",
    aliases: "magic",
  },
  {id: "flask", Icon: FlaskConical, category: "AI", zh: "试验实验", en: "FlaskConical", aliases: "lab"},
  {id: "orbit", Icon: Orbit, category: "AI", zh: "轨道", en: "Orbit", aliases: "space"},
  {id: "folder", Icon: Folder, category: "办公", zh: "文件夹", en: "Folder", aliases: "directory"},
  {id: "file", Icon: File, category: "办公", zh: "文件", en: "File", aliases: "document"},
  {id: "archive", Icon: Archive, category: "办公", zh: "归档", en: "Archive", aliases: "storage"},
  {id: "bookmark", Icon: Bookmark, category: "办公", zh: "书签", en: "Bookmark", aliases: "save"},
  {id: "calendar", Icon: Calendar, category: "办公", zh: "日历", en: "Calendar", aliases: "date"},
  {id: "clipboard", Icon: Clipboard, category: "办公", zh: "剪贴板", en: "Clipboard", aliases: "copy"},
  {id: "listchecks", Icon: ListChecks, category: "办公", zh: "清单任务", en: "ListChecks", aliases: "todo"},
  {id: "mail", Icon: Mail, category: "办公", zh: "邮件", en: "Mail", aliases: "email"},
  {id: "users", Icon: Users, category: "办公", zh: "用户客户", en: "Users", aliases: "crm team"},
  {
    id: "book",
    Icon: BookOpen,
    category: "办公",
    zh: "文档知识库",
    en: "BookOpen",
    aliases: "knowledge docs wiki",
  },
  {id: "notebook", Icon: Notebook, category: "办公", zh: "笔记", en: "Notebook", aliases: "notes"},
  {id: "chartcolumn", Icon: ChartColumn, category: "数据", zh: "柱状图", en: "ChartColumn", aliases: "bar"},
  {id: "chartpie", Icon: ChartPie, category: "数据", zh: "饼图", en: "ChartPie", aliases: "analytics"},
  {
    id: "trendingup",
    Icon: TrendingUp,
    category: "数据",
    zh: "趋势交易金融",
    en: "TrendingUp",
    aliases: "trade finance",
  },
  {id: "wallet", Icon: Wallet, category: "数据", zh: "钱包", en: "Wallet", aliases: "money"},
  {id: "creditcard", Icon: CreditCard, category: "数据", zh: "信用卡", en: "CreditCard", aliases: "payment"},
  {id: "coins", Icon: Coins, category: "数据", zh: "硬币", en: "Coins", aliases: "currency"},
  {
    id: "briefcase",
    Icon: Briefcase,
    category: "数据",
    zh: "工作公文包",
    en: "Briefcase",
    aliases: "business",
  },
  {id: "table", Icon: Table, category: "数据", zh: "表格", en: "Table", aliases: "sheet"},
  {id: "star", Icon: Star, category: "其他", zh: "星星", en: "Star", aliases: "favorite"},
  {id: "heart", Icon: Heart, category: "其他", zh: "爱心", en: "Heart", aliases: "like"},
  {id: "diamond", Icon: Diamond, category: "其他", zh: "钻石", en: "Diamond", aliases: "gem"},
  {id: "hexagon", Icon: Hexagon, category: "其他", zh: "六边形", en: "Hexagon", aliases: "polygon"},
  {id: "triangle", Icon: Triangle, category: "其他", zh: "三角形", en: "Triangle", aliases: "shape"},
  {id: "circle", Icon: Circle, category: "其他", zh: "圆形", en: "Circle", aliases: "round"},
  {id: "compass", Icon: Compass, category: "其他", zh: "探索指南针", en: "Compass", aliases: "navigation"},
  {id: "flag", Icon: Flag, category: "其他", zh: "旗帜", en: "Flag", aliases: "milestone"},
  {id: "leaf", Icon: Leaf, category: "其他", zh: "叶子", en: "Leaf", aliases: "nature"},
  {id: "flame", Icon: Flame, category: "其他", zh: "火焰", en: "Flame", aliases: "hot"},
  {id: "music", Icon: Music, category: "其他", zh: "音乐", en: "Music", aliases: "audio"},
  {id: "camera", Icon: Camera, category: "其他", zh: "相机", en: "Camera", aliases: "photo"},
  {id: "palette", Icon: Palette, category: "其他", zh: "调色板", en: "Palette", aliases: "design"},
  {id: "image", Icon: Image, category: "其他", zh: "图片", en: "Image", aliases: "picture"},
  {id: "coffee", Icon: Coffee, category: "其他", zh: "咖啡", en: "Coffee", aliases: "drink"},
  {id: "gamepad2", Icon: Gamepad2, category: "其他", zh: "游戏", en: "Gamepad2", aliases: "game"},
  {id: "sun", Icon: Sun, category: "其他", zh: "太阳", en: "Sun", aliases: "light"},
  {id: "moon", Icon: Moon, category: "其他", zh: "月亮", en: "Moon", aliases: "night"},
]
export const projectColors = [
  {id: "slate", name: "灰蓝", hex: "#697386"},
  {id: "brown", name: "棕色", hex: "#92735E"},
  {id: "coral", name: "珊瑚红", hex: "#C06068"},
  {id: "orange", name: "橙色", hex: "#CD7840"},
  {id: "amber", name: "琥珀", hex: "#B88D30"},
  {id: "olive", name: "橄榄绿", hex: "#78963E"},
  {id: "green", name: "绿色", hex: "#399460"},
  {id: "teal", name: "青绿", hex: "#238E7D"},
  {id: "cyan", name: "青色", hex: "#258FA3"},
  {id: "blue", name: "蓝色", hex: "#367FC1"},
  {id: "indigo", name: "靛蓝", hex: "#526ACB"},
  {id: "violet", name: "紫色", hex: "#7557BF"},
  {id: "orchid", name: "兰紫", hex: "#9856BC"},
  {id: "magenta", name: "洋红", hex: "#B45296"},
  {id: "rose", name: "玫瑰", hex: "#BF5677"},
  {id: "graphite", name: "石墨", hex: "#525963"},
]

export type ShortcutIcon = {icon: string; color: string; logoAssetId?: string; png?: string}
export type Icons = Record<string, ShortcutIcon>
const byName = new Map(projectIcons.map((item) => [item.id, item]))
export function iconFor(id: string) {
  return byName.get(id) || projectIcons[0]
}
export function colorFor(id: string) {
  return projectColors.find((item) => item.id === id) || projectColors[0]
}

function hashIdentity(identity: string) {
  let hash = 2166136261
  for (const char of identity) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619) >>> 0
  return hash
}
function semanticIcon(name: string) {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
  return projectIcons.find((item) =>
    [item.id, ...item.aliases.split(" ")].some(
      (word) => words.includes(word) || (/[一-龥]/.test(word) && name.includes(word)),
    ),
  )?.id
}
export function assignIcon(
  identity: string,
  name = "",
  used: Icons = {},
  old?: ShortcutIcon,
  shuffle?: ShortcutIcon,
): ShortcutIcon {
  const seed = shuffle ? Math.floor(Math.random() * 0xffffffff) : hashIdentity(identity)
  const preferred = shuffle ? undefined : old && byName.has(old.icon) ? old.icon : semanticIcon(name)
  const fixedColor = !shuffle && old && projectColors.find((c) => c.id === old.color)?.id
  const taken = new Set(
    Object.entries(used)
      .filter(([key, v]) => key !== identity && v && !v.logoAssetId)
      .map(([, v]) => v.icon + ":" + v.color),
  )
  let first: ShortcutIcon | undefined
  for (let i = 0; i < projectIcons.length; i++) {
    const icon = preferred || projectIcons[(seed + i) % projectIcons.length].id
    if (icon === shuffle?.icon) continue
    for (let j = 0; j < projectColors.length; j++) {
      const color = fixedColor || projectColors[((seed >>> 12) + j) % projectColors.length].id
      if (color === shuffle?.color) continue
      const candidate = {icon, color, ...(!shuffle && old?.logoAssetId ? {logoAssetId: old.logoAssetId} : {})}
      first ??= candidate
      if (!taken.has(icon + ":" + color) || fixedColor) return candidate
    }
    if (preferred) break
  }
  return first ?? {icon: "box", color: "slate"}
}

// The shell, retained pages and search can be loaded as separate bundles.
type IconState = {
  logos: Map<string, string>
  saved: Map<string, Icons>
  draft?: {environment: string; key: string; value: ShortcutIcon}
}
const host = globalThis as typeof globalThis & {nitraProjectIcons?: IconState}
host.nitraProjectIcons ??= {logos: new Map(), saved: new Map<string, Icons>()}
export const iconState: IconState = host.nitraProjectIcons
export function currentIcon(environment: string, key: string) {
  const draft = iconState.draft
  return draft?.environment === environment && draft.key === key
    ? draft.value
    : iconState.saved.get(environment)?.[key]
}
export function notifyIcons() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("nitra:project-icons"))
}
