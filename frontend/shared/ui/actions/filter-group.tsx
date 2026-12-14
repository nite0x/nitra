import {cn} from "../../lib/utils"

export function FilterGroup<T extends string | number>({
  label,
  options,
  value,
  onChange,
  className,
}: {
  label: string
  options: readonly {value: T; label: string; count?: number}[]
  value: T
  onChange: (value: T) => void
  className?: string
}) {
  return (
    <fieldset className={cn("ui-filter-group", className)}>
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
          {option.count != null && <span> {option.count}</span>}
        </button>
      ))}
    </fieldset>
  )
}
