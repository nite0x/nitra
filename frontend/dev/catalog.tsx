import {Activity, Copy, Plus} from "lucide-react"
import {useEffect, useRef, useState} from "react"
import {createRoot} from "react-dom/client"
import {IconButton, PendingButton} from "@/shared/ui/actions/button"
import {FilterGroup} from "@/shared/ui/actions/filter-group"
import {Preview} from "@/shared/ui/data-display/code-preview"
import {StatusBadge, type StatusTone} from "@/shared/ui/data-display/status-badge"
import {DataTable} from "@/shared/ui/data-display/table"
import {EmptyState} from "@/shared/ui/feedback/empty-state"
import {LoadingState} from "@/shared/ui/feedback/loading-state"
import {Feedback} from "@/shared/ui/feedback/message"
import {QueryError} from "@/shared/ui/feedback/query-error"
import {Check} from "@/shared/ui/forms/check"
import {Field} from "@/shared/ui/forms/field"
import {SearchField} from "@/shared/ui/forms/search-field"
import {setupHelpTips} from "@/shared/ui/help-tip"
import {DetailTabs} from "@/shared/ui/layout/detail-tabs"
import {ModalFooter, ModalHeader} from "@/shared/ui/layout/dialog"
import {ResourceFilters, ResourceListHeader} from "@/shared/ui/layout/resource-list"
import {SectionHeading} from "@/shared/ui/layout/section-heading"
import {DetailHeader, ResourceListItem, WorkspaceLayout} from "@/shared/ui/layout/workspace"
import {Button} from "@/shared/ui/primitives/button"
import {Input} from "@/shared/ui/primitives/input"
import {NativeSelect, NativeSelectOption} from "@/shared/ui/primitives/native-select"
import {TableCell, TableRow} from "@/shared/ui/primitives/table"
import "@/shared/styles/base.css"
import "./catalog.css"

const tones: StatusTone[] = ["neutral", "success", "warning", "error", "accent"]

const resources = [
  {name: "Review directory access", status: "Waiting", tone: "warning"},
  {name: "Build preview", status: "Running", tone: "accent"},
  {name: "Update search index", status: "Running", tone: "accent"},
] as const

function ResourceExample() {
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState("All")
  const [error, setError] = useState(false)
  const matches = resources.filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()))
  const visible = matches.filter((row) => filter === "All" || row.status === filter)
  return (
    <section aria-labelledby="resource-example">
      <ResourceListHeader id="resource-example" title="Workspace activity">
        <Button variant="outline" size="sm" onClick={() => setError(true)}>
          Simulate error
        </Button>
      </ResourceListHeader>
      <ResourceFilters>
        <SearchField label="Search activity" value={query} onChange={setQuery} />
        <FilterGroup
          label="Activity status"
          value={filter}
          onChange={setFilter}
          options={["All", "Waiting", "Running"].map((value) => ({
            value,
            label: value,
            count: matches.filter((row) => value === "All" || row.status === value).length,
          }))}
        />
      </ResourceFilters>
      <QueryError error={error ? "Unable to refresh activity." : ""} retry={() => setError(false)} />
      <ul className="catalog-activity">
        {visible.map((row) => (
          <li key={row.name}>
            {row.name}
            <StatusBadge tone={row.tone}>{row.status}</StatusBadge>
          </li>
        ))}
      </ul>
      {!visible.length && <p role="status">No matching activity</p>}
    </section>
  )
}

function WorkspaceExample() {
  const [current, setCurrent] = useState<(typeof resources)[number]>(resources[0])
  const [reading, setReading] = useState(false)
  const [tab, setTab] = useState("overview")
  return (
    <section aria-labelledby="split-example" className="catalog-workspace">
      <WorkspaceLayout
        showDetail={reading}
        header={
          <ResourceListHeader id="split-example" title="List and detail">
            <span>Responsive workspace</span>
          </ResourceListHeader>
        }
        list={resources.map((row) => (
          <ResourceListItem
            key={row.name}
            icon={<Activity size={16} aria-hidden="true" />}
            title={row.name}
            description={row.status}
            selected={row === current}
            onSelect={() => {
              setCurrent(row)
              setReading(true)
            }}
          />
        ))}
        detail={
          <>
            <div className="ui-workspace-back">
              <Button variant="ghost" onClick={() => setReading(false)}>
                Back to list
              </Button>
            </div>
            <DetailHeader
              title={current.name}
              status={<StatusBadge tone={current.tone}>{current.status}</StatusBadge>}
            />
            <DetailTabs
              prefix="example"
              label="Details"
              items={[
                {id: "overview", label: "Overview"},
                {id: "output", label: "Output"},
              ]}
              value={tab}
              onChange={setTab}
              panelClassName="catalog-panel"
            >
              {(id) =>
                id === "output"
                  ? "No output yet"
                  : current.status === "Waiting"
                    ? "Review the access request in the conversation."
                    : "This job is running in the local workspace."
              }
            </DetailTabs>
          </>
        }
      />
    </section>
  )
}

function Catalog() {
  const [dark, setDark] = useState(false)
  const [pending, setPending] = useState(false)
  const [path, setPath] = useState("")
  const [validate, setValidate] = useState(false)
  const [result, setResult] = useState("")
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => setupHelpTips(document.body), [])
  const close = () => dialog.current?.close()
  return (
    <main>
      <header className="catalog-heading">
        <div>
          <h1>Shared components</h1>
          <p>Live examples of the components used by browser and desktop features.</p>
        </div>
        <Button
          variant="outline"
          aria-pressed={dark}
          onClick={() => {
            const next = !dark
            setDark(next)
            document.documentElement.dataset.colorTheme = next ? "dark" : "mint"
            document.documentElement.dataset.colorScheme = next ? "dark" : "light"
          }}
        >
          Dark appearance
        </Button>
      </header>
      <WorkspaceExample />
      <ResourceExample />
      <section aria-labelledby="actions-title">
        <SectionHeading id="actions-title" title="Actions" level={2} />
        <div className="catalog-row">
          <Button onClick={() => setResult("Primary action completed")}>Primary action</Button>
          <Button variant="outline">Secondary action</Button>
          <Button disabled>Disabled</Button>
          <IconButton label="Copy example" onClick={() => setResult("Copy action completed")}>
            <Copy aria-hidden="true" />
          </IconButton>
          <PendingButton pending={pending} pendingLabel="Saving…" onClick={() => setPending(true)}>
            Save example
          </PendingButton>
          <Button variant="ghost" onClick={() => setPending(false)}>
            Reset pending
          </Button>
        </div>
        <p role="status" aria-live="polite">
          {result}
        </p>
      </section>
      <section aria-labelledby="form-title">
        <SectionHeading id="form-title" title="Form fields" level={2}>
          Labels, help and validation share stable control IDs.
        </SectionHeading>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            setValidate(true)
          }}
        >
          <Field id="example-name" label="Name" help="A directly nested input inherits its help association.">
            <Input id="example-name" />
          </Field>
          <Field
            id="example-path"
            label="Repository path"
            required
            help="Enter an absolute repository path."
            error={validate && !path.startsWith("/") ? "Use an absolute path starting with /." : undefined}
          >
            {(control) => (
              <div className="catalog-row">
                <Input {...control} value={path} onChange={(event) => setPath(event.target.value)} />
                <IconButton label="Choose directory" onClick={() => setPath("/workspace/example")}>
                  <Plus aria-hidden="true" />
                </IconButton>
              </div>
            )}
          </Field>
          <Field
            id="example-environment"
            label="Environment"
            help="The operation runs in this environment."
            helpDisplay="tooltip"
          >
            <NativeSelect id="example-environment">
              <NativeSelectOption>Local</NativeSelectOption>
            </NativeSelect>
          </Field>
          <Check label="Remember selection" />
          <Button type="submit">Validate form</Button>
        </form>
      </section>
      <section aria-labelledby="feedback-title">
        <SectionHeading id="feedback-title" title="Feedback and states" level={2} />
        <Feedback>Changes saved. Informational feedback uses a polite status region.</Feedback>
        <Feedback tone="error">The operation failed. Error feedback uses an alert region.</Feedback>
        <LoadingState>Loading directories…</LoadingState>
        <div className="catalog-row">
          {tones.map((tone) => (
            <StatusBadge key={tone} tone={tone}>
              {tone}
            </StatusBadge>
          ))}
        </div>
        <EmptyState
          title="No results"
          description="Choose another filter or add a resource."
          actions={<Button variant="outline">Add a resource</Button>}
        />
      </section>
      <section aria-labelledby="data-title">
        <SectionHeading id="data-title" title="Data and dialogs" level={2} />
        <DataTable label="Example resources" headers={["Name", "Status"]}>
          <TableRow>
            <TableCell>Example</TableCell>
            <TableCell>Ready</TableCell>
          </TableRow>
        </DataTable>
        <Preview id="example-preview" title="Command preview" />
        <Button onClick={() => dialog.current?.showModal()}>Open example dialog</Button>
        <dialog ref={dialog} aria-labelledby="example-dialog-title">
          <ModalHeader
            id="example-dialog-title"
            title="Example dialog"
            closeLabel="Close example dialog"
            closeButton={{onClick: close}}
          />
          <p>The native dialog owns focus trapping, Escape and focus restoration.</p>
          <ModalFooter closeLabel="Cancel" closeButton={{onClick: close}}>
            <Button onClick={close}>Confirm</Button>
          </ModalFooter>
        </dialog>
      </section>
    </main>
  )
}

const root = document.getElementById("root")
if (root) createRoot(root).render(<Catalog />)
