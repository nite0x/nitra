export function freshID() {
  const parts = crypto.getRandomValues(new Uint32Array(2))
  return ((parts[0] % 1048576) + 1) * 4294967296 + parts[1]
}

// Linking a conversation can precede the first visit to Bot.
export async function currentBotTopic(load: () => Promise<{last?: number; items: {id: number}[]}>) {
  const key = "nitra.bot.last"
  const cached = () => {
    const raw = localStorage.getItem(key)
    return raw !== null && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined
  }
  const current = cached()
  if (current !== undefined) return current
  const {last, items} = await load()
  const id = cached() ?? last ?? items[0]?.id ?? freshID()
  localStorage.setItem(key, String(id))
  return id
}
