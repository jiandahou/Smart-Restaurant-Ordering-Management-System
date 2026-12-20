import { useId, useState } from 'react'
import { ArrowUpDown, Check, Search, SlidersHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { getMenuMetrics } from '@/lib/adminMenuManagement'
import type { MenuSection } from './useMenuCatalog'
import { states, clearFilters, type CatalogFilters } from './catalogFilters'

type FilterControls = {
  filters: CatalogFilters
  change: (values: Partial<CatalogFilters>) => void
  sections: MenuSection[]
  sorting: boolean
}

export function MenuStates({ filters, sections, change, sorting }: FilterControls) {
  const items = sections.flatMap((entry) => entry.items)
  const metrics = getMenuMetrics(sections.map((entry) => entry.category), items)
  const counts = {
    live: metrics.live, 'sold-out': metrics.soldOut, hidden: metrics.hidden,
    'low-stock': metrics.lowStock, watched: items.filter((item) => item.isWatched).length,
    'allergens-undeclared': metrics.allergensUndeclared,
  }
  return (
    <div className="catalog-states" role="group" aria-label="Filter menu by item status">
      {states.map(({ key, label, Icon }) => (
        <button
          key={key} type="button" data-tone={key} disabled={sorting}
          aria-pressed={filters.itemStatus === key}
          onClick={() => change({ itemStatus: key === filters.itemStatus ? 'all' : key })}
        >
          <Icon aria-hidden="true" />
          <strong>{counts[key]}</strong>
          <span>{label}</span>
        </button>
      ))}
    </div>
  )
}

export function MenuToolbar({
  filters, sections, change, sorting, categoryMode, onSort, canSort, hasFilters,
}: FilterControls & {
  categoryMode: boolean
  onSort: () => void
  canSort: boolean
  hasFilters: boolean
}) {
  const { category, q, categoryStatus } = filters
  const [expanded, setExpanded] = useState(!!category || categoryStatus !== 'all')
  const controlsId = useId()
  const showControls = expanded || sorting
  return (
    <div className="catalog-toolbar">
      <div className="catalog-search">
        <Search aria-hidden="true" />
        <Input
          aria-label="Search the full menu" placeholder={categoryMode ? 'Search categories or items' : 'Search dishes or allergens'}
          value={q} onChange={(event) => change({ q: event.target.value })} disabled={sorting}
        />
        {q && <Button variant="ghost" size="icon-sm" aria-label="Clear search" onClick={() => change({ q: '' })}><X /></Button>}
      </div>
      <Button
        className="catalog-filter-toggle" variant="outline" size="icon" aria-label="Filters and sorting"
        aria-controls={controlsId} aria-expanded={showControls} onClick={() => setExpanded(!showControls)}
        data-filtered={!!category || categoryStatus !== 'all'} disabled={sorting}
      >
        <SlidersHorizontal />
      </Button>
      <div className="catalog-selectors" id={controlsId} data-open={showControls}>
        {!categoryMode && (
          <Select value={category || 'all'} onValueChange={(value) => change({ category: value === 'all' ? '' : value })} disabled={sorting}>
            <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
            <SelectContent position="popper" className="catalog-choices">
              <SelectItem value="all">All categories</SelectItem>
              {sections.map(({ category }) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
              {category && !sections.some((entry) => entry.category.id === category) && <SelectItem value={category}>Unknown category</SelectItem>}
            </SelectContent>
          </Select>
        )}
        <Select value={categoryStatus} onValueChange={(categoryStatus) => change({ categoryStatus })} disabled={sorting}>
          <SelectTrigger aria-label="Category status"><SelectValue /></SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="active">Active categories</SelectItem>
            <SelectItem value="inactive">Inactive categories</SelectItem>
          </SelectContent>
        </Select>
        {hasFilters && !canSort
          ? <Button variant="secondary" className="catalog-sort" onClick={() => change(clearFilters)}><X />Clear filters</Button>
          : <Button
              className="catalog-sort" variant={sorting ? 'default' : 'outline'}
              aria-pressed={sorting} onClick={onSort} disabled={!canSort && !sorting}
            >{sorting ? <><Check />Done</> : <><ArrowUpDown />Reorder</>}</Button>}
      </div>
    </div>
  )
}
