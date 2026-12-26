import { type ReactNode, useRef, useState } from 'react'
import { AlertCircle, ArrowDownAZ, ArrowUpZA, Check, ChevronLeft, ChevronRight, Ellipsis, RefreshCw, Search, SlidersHorizontal, X, type LucideIcon } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { pageSizes, type DirectoryParams } from './useDirectory'
import '@/styles/directory.css'

export function RefreshDirectory({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <Button variant="outline" disabled={busy} className="dir-refresh" aria-label="Refresh" title="Refresh" onClick={onClick}>
      <RefreshCw className={busy ? 'animate-spin' : undefined} /><span>Refresh</span>
    </Button>
  )
}

export function DirectoryError({ error, onRetry, busy, children }: {
  error?: string | null; onRetry: () => void; busy: boolean; children?: ReactNode
}) {
  if (!error) return null
  return (
    <div className="dir-error" role="alert">
      <AlertCircle aria-hidden="true" /><div>{children} {error}</div>
      <Button variant="outline" disabled={busy} onClick={onRetry}>Retry</Button>
    </div>
  )
}

export function DirectorySearch({ label, placeholder, value, onChange }: {
  label: string; placeholder: string; value: string; onChange: (text: string) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  function clear() {
    onChange('')
    ref.current?.focus()
  }
  return (
    <div className="dir-search">
      <Search aria-hidden="true" />
      <Input ref={ref} aria-label={label} placeholder={placeholder} value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape' && value) clear() }} />
      {value && <Button size="icon-sm" variant="ghost" aria-label="Clear search" onClick={clear}><X /></Button>}
    </div>
  )
}

type Action = {
  label: string
  icon: LucideIcon
  danger?: boolean
  caution?: boolean
  disabled?: boolean
} & ({ href: string } | { onSelect: (trigger: HTMLButtonElement) => void; opensDialog?: boolean })

export function DirectoryActions({ label, items, disabled }: { label: string; items: Action[]; disabled?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const movingFocus = useRef(false)
  return (
    <DropdownMenu.Root modal={false} onOpenChange={(open) => { if (open) movingFocus.current = false }}>
      <DropdownMenu.Trigger asChild>
        <Button ref={trigger} variant="outline" size="icon" className="dir-more" aria-label={label} title={label} disabled={disabled}>
          <Ellipsis />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <div role="region" aria-label={label}>
          <DropdownMenu.Content tabIndex={0} className="dir-action-menu" align="end" sideOffset={6} collisionPadding={10}
            aria-label={label} onCloseAutoFocus={(event) => { if (movingFocus.current) event.preventDefault() }}>
            {items.map((item) => {
              const content = <><item.icon aria-hidden="true" />{item.label}</>
              return 'href' in item
                ? <DropdownMenu.Item key={item.label} asChild><Link to={item.href}>{content}</Link></DropdownMenu.Item>
                : <DropdownMenu.Item key={item.label} disabled={item.disabled} data-danger={item.danger} data-caution={item.caution}
                    onSelect={() => {
                      movingFocus.current = !!item.opensDialog
                      if (trigger.current) item.onSelect(trigger.current)
                    }}>{content}</DropdownMenu.Item>
            })}
          </DropdownMenu.Content>
        </div>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export function DirectorySort<T extends string>({ label, choices, value, direction, onChange }: {
  label: string; choices: Record<T, string>; value: T; direction: 'asc' | 'desc'
  onChange: (key: T, direction: 'asc' | 'desc') => void
}) {
  const Icon = direction === 'asc' ? ArrowDownAZ : ArrowUpZA
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button variant="outline" className="dir-sort" title={label} aria-label={label + ', ' + choices[value] + (direction === 'asc' ? ' ascending' : ' descending')}>
          <Icon /><span>{choices[value]}</span>
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <div role="region" aria-label={label}>
          <DropdownMenu.Content tabIndex={0} className="dir-action-menu" align="end" sideOffset={6} collisionPadding={10} aria-label={label}>
            <DropdownMenu.Label>Sort by</DropdownMenu.Label>
            <DropdownMenu.RadioGroup value={value} onValueChange={(next) => onChange(next as T, direction)}>
              {(Object.keys(choices) as T[]).map((key) => (
                <DropdownMenu.RadioItem key={key} value={key}>{choices[key]}<DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator />
            <DropdownMenu.RadioGroup value={direction} onValueChange={(next) => onChange(value, next === 'asc' ? 'asc' : 'desc')}>
              <DropdownMenu.RadioItem value="asc">Ascending<DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>
              <DropdownMenu.RadioItem value="desc">Descending<DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator></DropdownMenu.RadioItem>
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </div>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export type DirectoryChip = { label: string; remove: () => void }
type Chip = DirectoryChip | false

export function DirectoryFilters({ subject, chips, onReset, children }: {
  subject: string; chips: Chip[]; onReset: () => void; children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const count = chips.filter(Boolean).length
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="dir-filter" title="Filters" aria-label={'Filter ' + subject}>
          <SlidersHorizontal /><span>Filters</span>{count > 0 && <b>{count}</b>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={'Filter ' + subject} className="dir-filter-panel" data-subject={subject} collisionPadding={10}>
        <div className="dir-filter-title"><h2>Filters</h2><Button size="sm" variant="ghost" disabled={!count} onClick={onReset}>Reset</Button></div>
        {children}
        <Button onClick={() => setOpen(false)}>Done</Button>
      </PopoverContent>
    </Popover>
  )
}

export function DirectoryChips({ chips, onReset }: { chips: Chip[]; onReset: () => void }) {
  if (!chips.some(Boolean)) return null
  return (
    <div className="dir-chips" role="group" aria-label="Active filters">
      {chips.map((chip) => chip && (
        <Button key={chip.label} variant="secondary" size="sm" aria-label={'Remove ' + chip.label} onClick={chip.remove}>
          {chip.label}<X />
        </Button>
      ))}
      <Button variant="ghost" size="sm" onClick={onReset}>Clear all</Button>
    </div>
  )
}

export function FilterSelect({ label, value, choices, onChange }: {
  label: string; value: string; choices: Record<string, string>; onChange: (value: string) => void
}) {
  return (
    <div className="dir-field">
      <span>{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger aria-label={'Filter by ' + label.toLowerCase()}><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {Object.entries(choices).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

export function DirectoryPager({ params, total, pages, subject, disabled }: {
  params: DirectoryParams; total: number; pages: number; subject: string; disabled: boolean
}) {
  const { page, pageSize, paginate, resize } = params
  if (!total || (total <= pageSizes[0] && pageSize === pageSizes[0])) return null
  function go(next: number) {
    paginate(next)
    const top = document.querySelector<HTMLElement>('[data-directory-start]')
    top?.focus({ preventScroll: true })
    top?.scrollIntoView({ block: 'start' })
  }
  return (
    <nav className="dir-pager" aria-label={subject + ' pages'}>
      <span>{(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}</span>
      <Select value={String(pageSize)} onValueChange={(v) => resize(Number(v))} disabled={disabled}>
        <SelectTrigger aria-label={subject + ' per page'}><SelectValue /></SelectTrigger>
        <SelectContent position="popper">
          {pageSizes.map((size) => <SelectItem key={size} value={String(size)}>{size} / page</SelectItem>)}
        </SelectContent>
      </Select>
      {pages > 1 && <div>
        <Button variant="outline" size="icon" aria-label="Previous page" disabled={disabled || page <= 1} onClick={() => go(page - 1)}>
          <ChevronLeft />
        </Button>
        <span>Page {page} of {pages}</span>
        <Button variant="outline" size="icon" aria-label="Next page" disabled={disabled || page >= pages} onClick={() => go(page + 1)}>
          <ChevronRight />
        </Button>
      </div>}
    </nav>
  )
}
