import {Search} from "lucide-react"
import {cn} from "../../lib/utils"
import {Input} from "../primitives/input"

export function SearchField({
  id,
  label,
  placeholder = label,
  value,
  onChange,
  className,
}: {
  id?: string
  label: string
  placeholder?: string
  value: string
  onChange: (value: string) => void
  className?: string
}) {
  return (
    <div className={cn("ui-search-field", className)}>
      <Search aria-hidden="true" />
      <Input
        type="search"
        id={id}
        className="pl-[32px]"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  )
}
