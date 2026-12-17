// Observe the public network and timer lifetimes without replacing their behavior.
export async function trackRunResources(page) {
  await page.addInitScript(() => {
    const fetch = window.fetch
    const interval = window.setInterval
    const clear = window.clearInterval
    const clocks = new Set()
    const streams = new Set()
    window.fetch = function(path,opts) {
      if (path === "/api/runs/events") {
        streams.add(opts.signal)
        opts.signal.addEventListener("abort", () => streams.delete(opts.signal), {once:true})
      }
      return fetch.call(this,path,opts)
    }
    window.setInterval = function(fn,ms,...args) {
      const id = interval.call(this,fn,ms,...args)
      if (ms === 1000) clocks.add(id)
      return id
    }
    window.clearInterval = function(id) {
      clocks.delete(id)
      clear.call(this,id)
    }
    window.resources = () => ({clocks:clocks.size,streams:streams.size})
  })
  return () => page.evaluate(() => window.resources())
}
