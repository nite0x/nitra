import { uiText } from "@/shared/i18n"

export function BatchProgress({ output }: { output?: string }) {
  if (!output) return null
  try {
    const { advanced, batch_size: total } = JSON.parse(output.trimEnd().split("\n").at(-1) || "")
    if (
      !Number.isSafeInteger(advanced) ||
      !Number.isSafeInteger(total) ||
      advanced < 0 ||
      total <= 0 ||
      advanced > total
    )
      return null
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <progress
          className="h-1.5 flex-1 accent-primary"
          aria-label={uiText("批次进度")}
          value={advanced}
          max={total}
        />
        {advanced} / {total}
      </div>
    )
  } catch {
    return null
  }
}
