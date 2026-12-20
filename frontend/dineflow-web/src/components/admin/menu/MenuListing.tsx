import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight, ChevronDown, Layers3, Pencil, Plus, ShieldQuestion, Star, Trash2, X,
} from 'lucide-react'
import {
  reorderMenuCategories, reorderMenuItems, updateMenuItemsState, updateMenuItemWatch,
  type MenuCategory, type MenuItem,
} from '@/api/auth'
import { DishArtwork } from '@/components/ordering/MenuArtwork'
import { Button } from '@/components/ui/button'
import { hasNoAllergenDeclaration } from '@/lib/adminMenuManagement'
import { ItemStatus, ItemStock } from './MenuItemControls'
import { MenuOptionEditor } from './MenuOptionEditor'
import { MenuReorderList } from './MenuReorderList'
import { menuVisibility, visibilityFields, type MenuVisibility } from './menuVisibility'
import type { MenuSection, SaveMenuChange } from './useMenuCatalog'

export type MenuDialog =
  | { type: 'item'; category: MenuCategory; item?: MenuItem }
  | { type: 'category'; category?: MenuCategory }
  | { type: 'delete'; target: MenuItem | MenuCategory }

type ListingProps = {
  restaurantId: string
  sections: MenuSection[]
  categoryMode: boolean
  money: Intl.NumberFormat
  busy: boolean
  sorting: boolean
  open: (dialog: MenuDialog) => void
  load: () => Promise<void>
  save: SaveMenuChange
}

type Actions = Pick<ListingProps, 'open' | 'busy'>

function CategoryRow({ category, items, open, busy }: MenuSection & Actions) {
  const photo = items.find((item) => item.imageUrl)
  return (
    <article className="catalog-category">
      {photo
        ? <DishArtwork name={photo.name} url={photo.imageUrl} className="catalog-thumb" />
        : <Layers3 className="catalog-thumb" aria-hidden="true" />}
      <div className="catalog-copy">
        <h2>{category.name}</h2>
        {category.description && <p>{category.description}</p>}
      </div>
      <span className="catalog-active" data-tone={category.isActive ? 'live' : 'hidden'}>
        {category.isActive ? 'Active' : 'Inactive'}
      </span>
      <Link
        className="catalog-items-link" aria-label={`View items in ${category.name}`}
        to={{ search: new URLSearchParams({ restaurant: category.restaurantId, category: category.id }).toString(), hash: '#menu-items' }}
      >{items.length} {items.length === 1 ? 'item' : 'items'}<ArrowRight aria-hidden="true" /></Link>
      <div className="catalog-actions">
        <Button variant="outline" size="sm" aria-label={`Edit ${category.name}`} disabled={busy} onClick={() => open({ type: 'category', category })}>
          <Pencil />Edit
        </Button>
        <Button
          variant="ghost" size="icon" aria-label={`Delete ${category.name}`} className="catalog-delete"
          title={items.length ? 'Move or delete all items in this category first' : 'Delete category'}
          disabled={busy || !!items.length} onClick={() => open({ type: 'delete', target: category })}
        ><Trash2 /></Button>
      </div>
    </article>
  )
}

type DishProps = Pick<ListingProps, 'money' | 'open' | 'busy' | 'load' | 'save'> & {
  item: MenuItem
  category: MenuCategory
  checked: boolean
  onSelect: (checked: boolean) => void
  changeStatus: (value: MenuVisibility) => void
}

function DishRow({ item, category, money, busy, checked, onSelect, changeStatus, open, save, load }: DishProps) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const options = item.optionGroups.reduce((sum, group) => sum + group.options.length, 0)
  return (
    <article className="catalog-dish" data-selected={checked} data-expanded={expanded}>
      <div className="catalog-row">
        <label className="catalog-select">
          <input type="checkbox" aria-label={`Select ${item.name}`} checked={checked} disabled={busy}
            onChange={(event) => onSelect(event.target.checked)} />
        </label>
        <DishArtwork name={item.name} url={item.imageUrl} className="catalog-thumb" />
        <div className="catalog-copy">
          <h3>{item.name}</h3>
          {item.description && <p>{item.description}</p>}
          {hasNoAllergenDeclaration(item) && (
            <span className="catalog-missing"><ShieldQuestion aria-hidden="true" />No allergen info</span>
          )}
        </div>
        <Button
          className="catalog-watch" variant="ghost" size="icon" aria-pressed={item.isWatched}
          title={item.isWatched ? 'Watched on the dashboard' : 'Watch on the dashboard'}
          aria-label={`${item.isWatched ? 'Stop watching' : 'Watch'} ${item.name}`} disabled={busy}
          onClick={() => void save('Could not update watch list', () => updateMenuItemWatch(item.id, !item.isWatched))}
        ><Star /></Button>
        <strong className="catalog-price">{money.format(item.price)}</strong>
        <div className="catalog-row-tools">
          <ItemStock item={item} disabled={busy} save={save} />
          <ItemStatus item={item} disabled={busy} onChange={changeStatus} />
          <button
            className="catalog-options" type="button" aria-label={`Manage options for ${item.name}`}
            aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={() => setExpanded(!expanded)}
          >
            {options ? <>{options} {options === 1 ? 'option' : 'options'}</> : item.optionGroups.length ? 'Options' : <><Plus aria-hidden="true" />Options</>}
            <ChevronDown aria-hidden="true" />
          </button>
          <div className="catalog-actions">
            <Button
              variant="ghost" size="icon" aria-label={`Edit ${item.name}`} title="Edit item"
              disabled={busy} onClick={() => open({ type: 'item', item, category })}
            ><Pencil /></Button>
            <Button
              variant="ghost" size="icon" aria-label={`Delete ${item.name}`} title="Delete item"
              className="catalog-delete" disabled={busy} onClick={() => open({ type: 'delete', target: item })}
            ><Trash2 /></Button>
          </div>
        </div>
      </div>
      {expanded && (
        <div id={id} inert={busy}>
          <MenuOptionEditor item={item} money={money} onChanged={load} />
        </div>
      )}
    </article>
  )
}

export function MenuListing({ restaurantId, sections, categoryMode, money, busy, sorting, open, save, load }: ListingProps) {
  const [selected, setSelected] = useState(new Set<string>())
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const allIds = sections.flatMap(({ items }) => items.map((item) => item.id))
  // A refresh or watch/stock change may have moved a selected dish out of this view.
  const visibleSelection = allIds.filter((id) => selected.has(id))
  const count = visibleSelection.length
  const setStatus = async (itemIds: string[], value: MenuVisibility) => {
    const success = await save('Could not change menu status', () =>
      updateMenuItemsState({ restaurantId, itemIds, ...visibilityFields(value) }))
    if (success) setSelected((previous) => {
      const remaining = new Set(previous)
      for (const id of itemIds) remaining.delete(id)
      return remaining
    })
  }

  if (categoryMode) {
    return sorting ? (
      <MenuReorderList
        entries={sections.map(({ category }) => category)} label="Category order" disabled={busy}
        onReorder={(categoryIds) => void save('Could not reorder categories', () => reorderMenuCategories({ restaurantId, categoryIds }))}
      />
    ) : sections.map((section) => <CategoryRow key={section.category.id} {...section} open={open} busy={busy} />)
  }

  return (
    <>
      {!sorting && !!allIds.length && (
        <div className="catalog-bulk" data-active={count > 0} role="group" aria-label="Bulk item actions">
          <label>
            <input
              type="checkbox" disabled={busy} aria-label="Select all visible items"
              ref={(input) => { if (input) input.indeterminate = !!count && count < allIds.length }}
              checked={count === allIds.length}
              onChange={(event) => setSelected(new Set(event.target.checked ? allIds : []))}
            />
            {count ? `${count} selected` : `Select all ${allIds.length} ${allIds.length === 1 ? 'item' : 'items'}`}
          </label>
          {count > 0 && (
            <div>
              {menuVisibility.map(({ value, Icon }) => (
                <Button key={value} variant="outline" size="sm" disabled={busy} onClick={() => void setStatus(visibleSelection, value)}>
                  <Icon />{value === 'live' ? 'Set live' : value === 'sold-out' ? 'Mark sold out' : 'Hide'}
                </Button>
              ))}
              <Button variant="ghost" size="icon-sm" aria-label="Clear selection" onClick={() => setSelected(new Set())}><X /></Button>
            </div>
          )}
        </div>
      )}
      {sections.map(({ category, items }) => {
        const expanded = sorting || !collapsed.has(category.id)
        return (
          <section key={category.id} className="catalog-group">
            <div className="catalog-group-heading">
              <h2>
                <button
                  type="button" disabled={sorting} aria-expanded={expanded}
                  onClick={() => setCollapsed(toggle(collapsed, category.id, expanded))}
                >
                  <ChevronDown aria-hidden="true" />{category.name}<span>{items.length}</span>
                </button>
              </h2>
              {!category.isActive && <span className="catalog-active" data-tone="hidden">Inactive category</span>}
              {!sorting && (
                <Button variant="ghost" size="sm" aria-label={`Add item to ${category.name}`} disabled={busy} onClick={() => open({ type: 'item', category })}>
                  <Plus />Add item
                </Button>
              )}
            </div>
            {expanded && (sorting
              ? <MenuReorderList
                  entries={items} label={`Item order in ${category.name}`} disabled={busy}
                  onReorder={(itemIds) => void save('Could not reorder items', () => reorderMenuItems({ categoryId: category.id, itemIds }))}
                />
              : items.map((item) => (
                <DishRow
                  key={item.id} item={item} category={category} checked={selected.has(item.id)}
                  onSelect={(checked) => setSelected(toggle(selected, item.id, checked))}
                  changeStatus={(value) => void setStatus([item.id], value)}
                  money={money} busy={busy} open={open} save={save} load={load}
                />
              ))
            )}
            {expanded && !items.length && <p className="catalog-no-items">No dishes in this category yet.</p>}
          </section>
        )
      })}
    </>
  )
}

function toggle(previous: Set<string>, id: string, enabled: boolean) {
  const next = new Set(previous)
  if (enabled) next.add(id)
  else next.delete(id)
  return next
}
