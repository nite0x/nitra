import assert from "node:assert/strict"
import {createRequire} from "node:module"
import {before, test} from "node:test"
import {build} from "esbuild"
import type {BrowserProps, BrowserRequest} from "../frontend/features/files/ui/browser"

const {JSDOM, VirtualConsole} = createRequire(import.meta.url)("jsdom")
let bundle = ""
let viewerBundle = ""
before(async () => {
  const browser = await build({
    entryPoints: ["frontend/features/files/ui/browser.tsx"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "Browser",
    jsx: "automatic",
    define: {"process.env.NODE_ENV": '"production"'},
  })
  bundle = `${browser.outputFiles[0].text}\nwindow.Browser = Browser;`
  const viewer = await build({
    entryPoints: ["frontend/features/files/ui/viewer.ts"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "Viewer",
    jsx: "automatic",
    plugins: [
      {
        name: "renderer-lifecycle-fixture",
        setup(builder) {
          builder.onResolve({filter: /^@pierre\/diffs$/}, () => ({path: "renderer", namespace: "fixture"}))
          builder.onLoad({filter: /.*/, namespace: "fixture"}, () => ({
            contents: `class File {
            constructor(options) {this.options = options; this.themes = []; this.cleaned = false; window.renderers.push(this)}
            render({containerWrapper}) {containerWrapper.textContent = 'Rendered file'}
            setThemeType(theme) {this.themes.push(theme)}
            setSelectedLines() {}
            cleanUp() {this.cleaned = true}
          }
          export {File, File as FileDiff}; export const parsePatchFiles = () => [];`,
            loader: "js",
          }))
        },
      },
    ],
  })
  viewerBundle = `${viewer.outputFiles[0].text}\nwindow.Viewer = Viewer;`
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return {promise, resolve, reject}
}
async function until(check: () => unknown) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.ok(check(), "File browser did not reach the expected state")
}
function fixture() {
  const errors: unknown[] = []
  const console = new VirtualConsole()
  console.on("jsdomError", (error: unknown) => errors.push(error))
  const dom = new JSDOM('<div id="files"></div><div id="other"></div>', {
    url: "http://localhost",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: console,
  })
  const window = dom.window
  window.WorkHubFileDisplay = {
    render(container: HTMLElement, preview: {text: string}) {
      container.textContent = preview.text
      return () => container.replaceChildren()
    },
  }
  window.eval(bundle)
  const mount = (props?: BrowserProps, id = "files") =>
    window.Browser.mountFileBrowser(window.document.getElementById(id), props)
  return {
    window,
    errors,
    mount,
    close() {
      mount()
      mount(undefined, "other")
      window.close()
    },
  }
}
const directory = (...paths: string[]) => ({
  entries: paths.map((path) => ({path, name: path, directory: false})),
  truncated: false,
})
const changedFiles = {
  files: [
    {path: "one.ts", index: " ", working: "M"},
    {path: "two.ts", index: " ", working: "M"},
  ],
  branch: "main",
}

test("Markdown file references with a line start in source view", async () => {
  const h = fixture()
  try {
    const request: BrowserRequest = (async (path: string) =>
      path.includes("&dir=")
        ? directory("README.md")
        : {format: "file", text: "# Heading\n\nReferenced line"}) as BrowserRequest
    h.mount({
      project: "repo",
      path: "/repo",
      environment: "local",
      request,
      reference: {path: "README.md", line: 3, version: 1},
    })
    const document = h.window.document
    await until(() => document.querySelector("#changesText")?.textContent.includes("Referenced line"))
    assert.equal(document.querySelector(".file-preview-modes button[aria-pressed=true]")?.textContent, "源码")
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("changing a retained file browser resource aborts its old preview and never carries selection into the new resource", async () => {
  const h = fixture()
  const late = deferred<{text: string}>()
  const calls: {path: string; environment?: string; signal?: AbortSignal | null}[] = []
  const request: BrowserRequest = (async (
    path: string,
    options: RequestInit & {environment?: string} = {},
  ) => {
    calls.push({path, environment: options.environment, signal: options.signal})
    const url = new URL(path, "http://localhost")
    if (!url.searchParams.has("file")) return directory("one.ts")
    if (options.environment === "local") return late.promise
    return {text: "new environment content", format: "file"}
  }) as BrowserRequest
  try {
    const props = {project: "one", path: "/repo", environment: "local", request, initialMode: "all"}
    h.mount(props)
    await until(() => h.window.document.querySelector('[data-change-file="one.ts"]'))
    h.window.document.querySelector('[data-change-file="one.ts"]').click()
    await until(() => calls.some((call) => call.path.includes("file=one.ts")))
    const preview = calls.find((call) => call.path.includes("file=one.ts"))
    h.mount({...props, project: "two", environment: "remote"})
    assert.equal(preview?.signal?.aborted, true)
    await until(() => calls.some((call) => call.environment === "remote"))
    assert.equal(
      calls.some((call) => call.environment === "remote" && call.path.includes("file=")),
      false,
    )
    late.resolve({text: "late old environment content"})
    await until(() => h.window.document.querySelector('[data-change-file="one.ts"]'))
    assert.equal(h.window.document.body.textContent.includes("late old environment content"), false)
    assert.equal(h.window.document.querySelector('[aria-pressed="true"][data-change-file]'), null)
    h.window.document.querySelector('[data-change-file="one.ts"]').click()
    await until(
      () => h.window.document.querySelector("#changesText")?.textContent === "new environment content",
    )
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("late project metadata preserves a session file's selection and reading surface", async () => {
  const h = fixture()
  let reads = 0
  const request: BrowserRequest = (async (path: string) => {
    reads++
    return new URL(path, "http://localhost").searchParams.has("file")
      ? {text: "selected session file", format: "file"}
      : directory("one.ts")
  }) as BrowserRequest
  try {
    const props = {session: "session-one", path: "/repo", environment: "local", request, initialMode: "all"}
    h.mount(props)
    await until(() => h.window.document.querySelector('[data-change-file="one.ts"]'))
    h.window.document.querySelector('[data-change-file="one.ts"]').click()
    await until(
      () => h.window.document.querySelector("#changesText")?.textContent === "selected session file",
    )
    const reading = h.window.document.querySelector("#changesText")
    reading.scrollTop = 77
    const before = reads
    h.mount({...props, project: "late-project"})
    assert.equal(h.window.document.querySelector("#changesText"), reading)
    assert.equal(reading.scrollTop, 77)
    assert.equal(
      h.window.document.querySelector('[data-change-file="one.ts"]').getAttribute("aria-pressed"),
      "true",
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.equal(reads, before)
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("invalid saved splitter dimensions retain finite keyboard separator values", async () => {
  const h = fixture()
  try {
    h.window.localStorage.setItem(
      "workhub:file-tree-size:v1",
      JSON.stringify({width: "Infinity", height: -5}),
    )
    h.mount({
      project: "one",
      path: "/repo",
      environment: "local",
      request: (async () => directory()) as BrowserRequest,
      initialMode: "all",
    })
    const splitter = h.window.document.querySelector('[role="separator"]')
    assert.equal(splitter.getAttribute("aria-valuenow"), "220")
    assert.ok(h.window.document.getElementById(splitter.getAttribute("aria-controls")))
    assert.match(
      h.window.document.querySelector(".file-split-layout").getAttribute("style"),
      /--file-tree-height: 150px/,
    )
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("directory errors and contents belong to the current request and recover without remounting the resource", async () => {
  const h = fixture()
  const fresh = deferred<ReturnType<typeof directory>>()
  try {
    const props = {project: "one", path: "/repo", environment: "local", initialMode: "all"}
    h.mount({
      ...props,
      request: (async () => {
        throw new Error("directory failed")
      }) as BrowserRequest,
    })
    await until(() =>
      h.window.document
        .querySelector('.browser-files [role="alert"]')
        ?.textContent.includes("directory failed"),
    )
    h.mount({...props, request: (async () => fresh.promise) as BrowserRequest})
    await until(() => !h.window.document.querySelector('.browser-files [role="alert"]'))
    assert.match(h.window.document.querySelector(".browser-files").textContent, /正在读取目录/)
    fresh.resolve(directory("new.ts"))
    await until(() => h.window.document.querySelector('[data-change-file="new.ts"]'))
    const another = deferred<ReturnType<typeof directory>>()
    h.mount({...props, request: (async () => another.promise) as BrowserRequest})
    await until(() => !h.window.document.querySelector('[data-change-file="new.ts"]'))
    another.resolve(directory("replacement.ts"))
    await until(() => h.window.document.querySelector('[data-change-file="replacement.ts"]'))
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("a successful preview cannot erase a failed changes refresh and another pane remains isolated", async () => {
  const h = fixture()
  let failList = false
  const request: BrowserRequest = (async (path: string) => {
    const url = new URL(path, "http://localhost")
    if (!url.searchParams.has("file")) {
      if (failList) throw new Error("changes unavailable")
      return changedFiles
    }
    return {text: `contents of ${url.searchParams.get("file")}`, format: "text"}
  }) as BrowserRequest
  try {
    const props = {project: "one", path: "/repo", environment: "local", request}
    h.mount(props)
    h.mount({...props, path: "/other", idPrefix: "otherChanges"}, "other")
    await until(() => h.window.document.querySelector("#changesText")?.textContent === "contents of one.ts")
    await until(
      () => h.window.document.querySelector("#otherChangesText")?.textContent === "contents of one.ts",
    )
    failList = true
    h.window.document.querySelector("#changesRefresh").click()
    await until(() =>
      h.window.document.querySelector("#changesError")?.textContent.includes("changes unavailable"),
    )
    h.window.document.querySelector('#changesFiles [data-change-file="two.ts"]').click()
    await until(() => h.window.document.querySelector("#changesText")?.textContent === "contents of two.ts")
    assert.match(h.window.document.querySelector("#changesError").textContent, /changes unavailable/)
    assert.equal(h.window.document.querySelector("#changesError").hidden, false)
    assert.equal(h.window.document.querySelector("#otherChangesText").textContent, "contents of one.ts")
    assert.equal(h.window.document.querySelector("#otherChangesError").hidden, true)
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("file rendering follows saved light and dark appearance without replacing its renderer and releases its observer", async () => {
  const dom = new JSDOM('<html data-color-scheme="dark"><body><div id="preview"></div></body></html>', {
    runScripts: "outside-only",
  })
  const window = dom.window
  try {
    window.renderers = []
    window.CSSStyleSheet = class {
      replaceSync() {}
    }
    window.eval(viewerBundle)
    window.Viewer.installFileDisplay(window)
    const container = window.document.querySelector("#preview")
    const dispose = window.WorkHubFileDisplay.render(
      container,
      {name: "file.ts", text: "const answer = 42", format: "file"},
      true,
    )
    const renderer = window.renderers[0]
    assert.equal(renderer.options.themeType, "dark")
    assert.equal(renderer.options.theme.dark, "pierre-dark")
    window.document.documentElement.dataset.colorScheme = "light"
    await until(() => renderer.themes.length === 1)
    assert.equal(renderer.themes[0], "light")
    assert.equal(window.renderers.length, 1)
    dispose()
    assert.equal(renderer.cleaned, true)
    assert.equal(container.textContent, "")
    window.document.documentElement.dataset.colorScheme = "dark"
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(renderer.themes.length, 1)
  } finally {
    window.close()
  }
})

test("pane file views report automatic diff selection and preserve their mode when restored", async () => {
  const h = fixture()
  const reports: [string, string][] = []
  const request: BrowserRequest = (async (path: string) => {
    const url = new URL(path, "http://localhost")
    if (url.searchParams.has("file")) return {text: "selected diff", format: "text"}
    return {...changedFiles, files: changedFiles.files.map((file) => ({...file, index: "M"}))}
  }) as BrowserRequest
  const props = {
    project: "one",
    path: "/repo",
    environment: "remote",
    request,
    initialMode: "working",
    onSelectFile: (path: string, mode: string) => reports.push([path, mode]),
  }
  try {
    h.mount(props)
    await until(() => reports.some(([path, mode]) => path === "one.ts" && mode === "working"))
    h.window.document.querySelector('[data-change-file="two.ts"]').click()
    await until(() => reports.at(-1)?.[0] === "two.ts")
    h.mount()
    h.mount({...props, initialMode: "index", reference: {path: "two.ts", mode: "index", version: 1}})
    await until(() => reports.some(([path, mode]) => path === "two.ts" && mode === "index"))
    assert.equal(h.window.document.querySelector("#changesMode").value, "index")
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})

test("diff listing settles when selection rerenders the host with a new callback", async () => {
  const h = fixture()
  let listings = 0
  let selections = 0
  const request: BrowserRequest = (async (url: string) => {
    if (!new URL(url, "http://localhost").searchParams.has("file")) {
      listings++
      return changedFiles
    }
    return {text: "diff content", format: "text"}
  }) as BrowserRequest
  const render = () =>
    h.mount({
      project: "one",
      path: "/repo",
      environment: "local",
      request,
      initialMode: "working",
      onSelectFile() {
        selections++
        if (selections < 8) queueMicrotask(render)
      },
    })
  try {
    render()
    await until(() => selections > 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(listings, 1, "host callbacks must not reload the diff list")
    assert.equal(selections, 1)
  } finally {
    h.close()
  }
})

test("project breadcrumbs, source and image controls stay scoped to the selected checkout", async () => {
  const h = fixture()
  const doc = h.window.document
  const modes: string[] = []
  let reveals = 0
  const file = "src/nested/app.ts"
  const image = "photo.png"
  const request: BrowserRequest = (async (path: string) => {
    const query = new URL(path, "http://localhost").searchParams
    if (query.has("dir")) return directory(file, image)
    if (!query.has("file")) return {branch: "main", files: [{path: file, working: "M", index: "M"}]}
    if (query.get("file") === image) return {format: "image", data_url: "data:image/png;base64,AAAA"}
    const mode = query.get("mode")
    modes.push(mode || "")
    return mode === "all" ? {format: "file", text: "working source"} : {format: "patch", text: mode}
  }) as BrowserRequest
  try {
    h.mount({
      project: "repo",
      path: "/work/repo",
      environment: "local",
      initialMode: "index",
      request,
      compactContext: {
        term: "",
        field: null,
        toggle: null,
        search() {},
        reveal() {
          reveals++
        },
      },
    })
    const content = () => doc.querySelector("#changesText")?.textContent
    await until(() => content() === "index")
    const crumbs = doc.querySelector(".file-preview-path")
    assert.equal(crumbs.title, "/work/repo/src/nested/app.ts")
    assert.deepEqual(
      Array.from(crumbs.querySelectorAll("button"), (el: Element) => el.textContent),
      ["src", "nested"],
    )
    assert.equal(crumbs.querySelector(".viewer-filename").textContent, "app.ts")
    assert.equal(doc.querySelector(".viewer-menu [data-action=copy-path]").dataset.path, file)
    doc.querySelector(".file-preview-modes button:last-child").click()
    await until(() => content() === "working source")
    assert.equal(doc.querySelector('[data-change-scope="index"]').getAttribute("aria-pressed"), "true")
    doc.querySelector(".file-preview-modes button:first-child").click()
    await until(() => content() === "index")
    assert.deepEqual(modes, ["index", "all", "index"])
    crumbs.querySelector("button").click()
    await until(() => doc.querySelector('[data-change-file="photo.png"]'))
    assert.equal(reveals, 1)
    doc.querySelector('[data-change-file="photo.png"]').click()
    await until(() => doc.querySelector(".file-image-preview img"))
    const img = doc.querySelector(".file-image-preview img")
    Object.defineProperties(img, {naturalWidth: {value: 1600}, width: {value: 600}})
    doc.querySelector('[aria-label="缩小"]').click()
    await until(() => img.style.width === "300px")
    doc.querySelector('[aria-label="恢复原始尺寸"]').click()
    await until(() => img.style.width === "1600px")
    assert.deepEqual(h.errors, [])
  } finally {
    h.close()
  }
})
