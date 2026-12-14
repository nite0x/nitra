import {uiText} from "../../i18n"
import {Button} from "../primitives/button"
import {Feedback} from "./message"

export function QueryError({error, retry}: {error: string; retry?: () => void}) {
  if (!error) return null
  return (
    <Feedback tone="error" className="ui-query-error flex w-auto">
      <span>{error}</span>
      {retry && (
        <Button type="button" size="sm" variant="outline" onClick={retry}>
          {uiText("重试")}
        </Button>
      )}
    </Feedback>
  )
}
