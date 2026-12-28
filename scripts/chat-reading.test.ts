import assert from "node:assert/strict"
import {before, test} from "node:test"
import {build} from "esbuild"
import {JSDOM, VirtualConsole} from "jsdom"
import type {ConversationReadingController} from "../frontend/features/conversations/runtime/use-chat-reading"

let bundle = ""
before(async () => {
  const result = await build({
    stdin: {contents: `
      import {useChatReading} from "./frontend/features/conversations/runtime/use-chat-reading";
      import {createRoot} from "react-dom/client";
      import {flushSync} from "react-dom";
      const thread = {loadEarlier: async () => {}};
      function Reader({controller, html}) {
        const {container} = useChatReading(controller, thread);
        return <div ref={container} dangerouslySetInnerHTML={{__html:html}} />;
      }
      export function mount(controller, html) {
        const root = createRoot(document.getElementById("root"));
        flushSync(() => root.render(<Reader controller={controller} html={html} />));
        return () => root.unmount();
      }
    `, loader: "tsx", resolveDir: process.cwd()},
    bundle: true, write: false, format: "iife", globalName: "ReadingTest", jsx: "automatic",
    define: {"process.env.NODE_ENV": '"production"'},
  })
  bundle = result.outputFiles[0].text + "\nwindow.ReadingTest = ReadingTest;"
})

const settle = () => new Promise(resolve => setTimeout(resolve, 30))
function mount(t: {after: (callback: () => void) => void}, observeResize = false) {
  const errors: unknown[] = []
  const console = new VirtualConsole()
  console.on("jsdomError", error => errors.push(error))
  const dom = new JSDOM('<div id="root"></div>', {url:"http://localhost", runScripts:"outside-only", pretendToBeVisual:true, virtualConsole:console})
  const w = dom.window
  let latestReads = 0, rectReads = 0, heightChange = 0
  const listeners = new Set<() => void>()
  let entries: readonly unknown[] = []
  const controller: ConversationReadingController = {
    reading: {top:0, bottom:true, anchor:"", offset:0}, opening:false,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    latestMessage() { latestReads++; return `latest-${entries.length}` },
    readingChanged() {},
    getReadingSnapshot: () => ({entries, loading:false, historyError:"", cursor:null}),
  }
  const originalRect = w.HTMLElement.prototype.getBoundingClientRect
  w.HTMLElement.prototype.getBoundingClientRect = function() {
    const id = this.dataset.chatMessageId
    if (!id) return originalRect.call(this)
    rectReads++
    const index = Number(this.dataset.messageIndex), top = index * 100 + (index >= 100 ? heightChange : 0) - viewport.scrollTop
    return {top, bottom:top + 100, height:100, left:0, right:800, width:800, x:0, y:top, toJSON() {}}
  }
  const sizeObservers: {callback: ResizeObserverCallback; nodes: Set<Element>}[] = []
  if (observeResize) Object.assign(w, {ResizeObserver: class {
    nodes = new Set<Element>()
    constructor(callback: ResizeObserverCallback) { sizeObservers.push({callback, nodes: this.nodes}) }
    observe(node: Element) { this.nodes.add(node) }
    unobserve(node: Element) { this.nodes.delete(node) }
    disconnect() { this.nodes.clear() }
  }})
  w.eval(bundle)
  const bridge = (w as unknown as {ReadingTest: {mount(controller: ConversationReadingController, html: string): () => void}}).ReadingTest
  const unmount = bridge.mount(controller, `<div data-slot="aui_thread-viewport"><div data-slot="aui_message-group">${Array.from({length:256}, (_, index) => `<div data-chat-message-id="m${index}" data-message-index="${index}"><p>Message ${index}</p></div>`).join("")}</div></div>`)
  const viewport = w.document.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]')!
  Object.defineProperties(viewport, {clientHeight:{value:500}, scrollHeight:{configurable:true,get:()=>25600 + heightChange}})
  let disposed = false
  const dispose = () => {if (!disposed) {disposed = true; unmount()}}
  t.after(() => { dispose(); dom.window.close(); assert.deepEqual(errors, []) })
  return {
    w, viewport, controller, listeners, dispose,
    scroll(top: number) {viewport.scrollTop = top; viewport.dispatchEvent(new w.Event("scroll"))},
    measureRows() {
      for (const o of sizeObservers) {
        const entries = [...o.nodes].filter(n=>n.hasAttribute("data-chat-message-id")).map(target =>
          ({target, borderBoxSize:[{blockSize:100}]} as unknown as ResizeObserverEntry))
        if (entries.length) o.callback(entries, {} as ResizeObserver)
      }
    },
    resizeContent(height: number) {
      const target = viewport.firstElementChild!
      const entry = {target, borderBoxSize:[{blockSize:height}]} as unknown as ResizeObserverEntry
      for (const o of sizeObservers) if (o.nodes.has(target)) o.callback([entry], {} as ResizeObserver)
    },
    counts: () => ({rectReads, latestReads}),
    grow() {heightChange = 80; w.document.querySelector('[data-chat-message-id="m99"] p')!.firstChild!.textContent = "Expanded message"},
    update() {entries = [{}]; for (const listener of listeners) listener()},
  }
}

test("long-thread scrolling finds the same reading anchor with bounded geometry reads", async t => {
  const h = mount(t)
  await settle()
  const before = h.counts().rectReads
  h.scroll(23115)
  assert.equal(h.controller.reading.anchor, "m231")
  assert.equal(h.controller.reading.offset, -15)
  assert(h.counts().rectReads - before <= 12, "scrolling must not measure hundreds of preceding messages")
  h.grow()
  await settle()
  assert.equal(h.viewport.scrollTop, 23195, "content reflow above the anchor preserves the visible text")
  assert.equal(h.controller.reading.anchor, "m231")
  assert.equal(h.controller.reading.offset, -15)
})

test("unchanged history reuses its read marker while new content refreshes it", async t => {
  const h = mount(t)
  await settle()
  const before = h.counts().latestReads
  for (let index = 0; index < 10; index++) h.scroll(25100 - index)
  assert.equal(h.counts().latestReads, before)
  h.update()
  await settle()
  h.scroll(25100)
  assert.equal(h.counts().latestReads, before + 1)
  assert.equal(h.controller.reading.latest, "latest-1")
})

test("message replacement and ID changes invalidate the anchor index, and teardown releases its subscription", async t => {
  const h = mount(t)
  await settle()
  h.scroll(23115)
  const previous = h.w.document.querySelector<HTMLElement>('[data-chat-message-id="m231"]')!
  const replacement = previous.cloneNode(true) as HTMLElement
  previous.replaceWith(replacement)
  await settle()
  h.viewport.scrollTop = 23200
  h.w.dispatchEvent(new h.w.CustomEvent("workhub:chat-layout", {detail:{visible:true}}))
  await settle()
  assert.equal(h.viewport.scrollTop, 23115)
  replacement.dataset.chatMessageId = "renamed"
  await settle()
  h.scroll(23115)
  assert.equal(h.controller.reading.anchor, "renamed")
  h.viewport.scrollTop = 23200
  h.w.dispatchEvent(new h.w.CustomEvent("workhub:chat-layout", {detail:{visible:true}}))
  await settle()
  assert.equal(h.viewport.scrollTop, 23115)
  h.dispose()
  assert.equal(h.listeners.size, 0)
})

test("live resizing holds only distant messages, reveals approaching messages, and restores the reading anchor",async t=>{
  const h=mount(t,true)
  await settle()
  h.measureRows()
  const {w,viewport}=h
  viewport.getBoundingClientRect=()=>({top:0,bottom:500,height:500,width:800}) as DOMRect
  const observed=new Set<Element>()
  let reveal:(node:Element)=>void=()=>{}
  Object.assign(w,{IntersectionObserver:class {
    constructor(callback:(entries:{isIntersecting:boolean;target:Element}[])=>void) {reveal=node=>callback([{isIntersecting:true,target:node}])}
    observe(node:Element){observed.add(node)}
    unobserve(node:Element){observed.delete(node)}
    disconnect(){observed.clear()}
  }})
  h.scroll(10015)
  const anchor=h.controller.reading.anchor
  const distant=viewport.querySelector<HTMLElement>('[data-chat-message-id=m1]')!
  const original=distant.querySelector('p')!
  const media=viewport.querySelector('[data-chat-message-id=m2]')!
  media.append(w.document.createElement('video'))
  const focused=viewport.querySelector('[data-chat-message-id=m3]')!
  const input=w.document.createElement('input')
  focused.append(input); input.focus()
  const selected=viewport.querySelector('[data-chat-message-id=m4] p')!
  const range=w.document.createRange()
  range.selectNodeContents(selected)
  w.getSelection()!.removeAllRanges()
  w.getSelection()!.addRange(range)
  assert.equal(w.getSelection()!.toString(),selected.textContent)
  w.dispatchEvent(new w.CustomEvent('workhub:reader-resize',{detail:{phase:'start',continuous:false}}))
  assert.equal(observed.size,0,"single-width changes do not park distant rows")
  assert.equal(viewport.querySelector('[data-chat-resize-held]'),null)
  w.dispatchEvent(new w.CustomEvent('workhub:reader-resize',{detail:{phase:'end'}}))
  const beforeDrag = h.counts().rectReads
  w.dispatchEvent(new w.CustomEvent('workhub:reader-resize',{detail:{phase:'start'}}))
  assert.ok(h.counts().rectReads-beforeDrag <= 30, "probe boundaries without measuring all 256 rows")
  assert.equal(original.isConnected,true, "streamed bodies stay mounted throughout a drag")
  original.textContent='Updated during the drag'
  assert.equal(media.hasAttribute('data-chat-resize-held'),false)
  assert.equal(focused.hasAttribute('data-chat-resize-held'),false)
  assert.equal(selected.isConnected,true)
  assert.equal(distant.style.getPropertyValue('--chat-resize-block-size'),'100px')
  assert.ok(observed.has(distant))
  assert.equal(viewport.querySelector('[data-chat-message-id=m100]')?.hasAttribute('data-chat-resize-held'),false)
  reveal(distant)
  assert.equal(distant.querySelector('p'),original)
  assert.equal(distant.textContent,'Updated during the drag')
  assert.equal(distant.hasAttribute('data-chat-resize-held'),false)
  w.dispatchEvent(new w.CustomEvent('workhub:reader-resize',{detail:{phase:'end'}}))
  const remaining=observed.size
  assert.ok(remaining>0,'release returns before all distant messages are laid out')
  await new Promise(resolve=>setTimeout(resolve,55))
  assert.ok(observed.size<remaining && observed.size>0,'offscreen rows resume layout in batches')
  w.dispatchEvent(new w.CustomEvent('workhub:reader-resize',{detail:{phase:'start'}}))
  const paused=observed.size
  await new Promise(resolve=>setTimeout(resolve,55))
  assert.equal(observed.size,paused,'another gesture pauses the pending work')
  w.dispatchEvent(new w.CustomEvent('workhub:reader-resize',{detail:{phase:'end'}}))
  w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'z'}))
  assert.equal(observed.size,paused,'typing should not have to restore the whole history')
  w.dispatchEvent(new w.KeyboardEvent('keydown',{key:'f',metaKey:true}))
  assert.equal(observed.size,0)
  assert.equal(viewport.querySelector('[data-chat-resize-held]'),null)
  assert.equal(h.controller.reading.anchor,anchor)
  assert.equal(viewport.scrollTop,10015)
})

test("width-only callbacks avoid redundant bottom scrolling but still restore a historical anchor", async t => {
  const h = mount(t, true)
  await settle()
  const resize = (detail: string) => h.w.dispatchEvent(new h.w.CustomEvent('workhub:reader-resize', {detail:{phase:detail}}))
  h.scroll(25100)
  resize('start')
  let heightReads = 0
  Object.defineProperty(h.viewport, 'scrollHeight', {get() {heightReads++; return 25600}})
  h.resizeContent(25600)
  const first = heightReads
  assert.ok(first > 0)
  h.resizeContent(25600)
  assert.equal(heightReads, first)
  h.resizeContent(25680)
  assert.ok(heightReads > first)
  resize('end')
  await settle()
  h.scroll(10015)
  resize('start')
  const before = h.counts().rectReads
  h.resizeContent(25680)
  assert.ok(h.counts().rectReads > before)
  resize('end')
})
