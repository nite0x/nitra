/** Absolute indices keep browser state valid when the oldest entry expires. */
export class NavigationHistory<T extends {key:string}> {
  private entries:T[] = []
  private start = 0
  private cursor = -1
  constructor(private readonly limit = 100) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Invalid navigation history size")
  }
  get index() {return this.cursor}
  at(index:number) {return this.entries[index-this.start]}
  getHistory() {return this.entries.slice()}
  clear() {this.entries = []; this.start = 0; this.cursor = -1}
  push(entry:T):T {
    if (this.at(this.cursor)?.key === entry.key) return this.replace(entry)
    this.entries.splice(++this.cursor-this.start,Infinity,entry)
    if (this.entries.length > this.limit) {this.entries.shift(); this.start++}
    return entry
  }
  replace(entry:T):T {
    if (this.cursor < 0) return this.push(entry)
    this.entries[this.cursor-this.start] = entry
    return entry
  }
  goTo(index:number) {
    const entry = this.at(index)
    if (entry) this.cursor = index
    return entry
  }
  back() {return this.goTo(this.cursor-1)}
  forward() {return this.goTo(this.cursor+1)}
  canGoBack() {return this.cursor > this.start}
  canGoForward() {return this.cursor+1 < this.start+this.entries.length}
}
