import { useCallback, useEffect, useRef, useState } from 'react'
import { menuToast } from './menuToast'
import {
  getAdminMenuCategories,
  getAdminMenuItems,
  type MenuCategory,
  type MenuItem,
} from '@/api/auth'
import { byDisplayOrder } from './menuOrder'

export type MenuSection = { category: MenuCategory; items: MenuItem[] }

function groupMenu(categories: MenuCategory[], items: MenuItem[]): MenuSection[] {
  const groups = new Map<string, MenuItem[]>()
  for (const item of items) {
    const group = groups.get(item.categoryId)
    if (group) group.push(item)
    else groups.set(item.categoryId, [item])
  }
  return categories.toSorted(byDisplayOrder).map((category) => ({
    category,
    items: (groups.get(category.id) ?? []).sort(byDisplayOrder),
  }))
}

// Mounted once per restaurant. Always refresh both halves together so a failed
// request can never make a nonempty category look safe to delete or reorder.
export function useMenuCatalog(restaurantId: string) {
  const [sections, setSections] = useState<MenuSection[] | null>(null)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(Boolean(restaurantId))
  const [saving, setSaving] = useState(false)
  const request = useRef(0)
  const load = useCallback(async (notify = false) => {
    if (!restaurantId) return
    const current = ++request.current
    setLoading(true)
    const [categories, items] = await Promise.allSettled([
      getAdminMenuCategories(restaurantId),
      getAdminMenuItems(restaurantId),
    ])
    if (current !== request.current) return
    setLoading(false)
    if (categories.status === 'fulfilled' && items.status === 'fulfilled') {
      setSections(groupMenu(categories.value, items.value))
      setError(undefined)
      if (notify) menuToast.success('Full menu refreshed')
    } else {
      const failure = categories.status === 'rejected' ? categories.reason
        : items.status === 'rejected' ? items.reason : null
      setError(failure instanceof Error ? failure.message : 'Could not load the full menu.')
    }
  }, [restaurantId])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void load() })
    return () => {
      active = false
      request.current = -1
    }
  }, [load])

  // Even a stock or watch update may advance the server's edit version.
  const save = async (label: string, change: () => Promise<{ message: string }>) => {
    if (saving || loading || error) return false
    setSaving(true)
    try {
      const result = await change()
      menuToast.success(result.message)
      await load()
      return true
    } catch (err) {
      menuToast.error(label, { description: err instanceof Error ? err.message : 'The request failed.' })
      return false
    } finally {
      setSaving(false)
    }
  }

  return { sections, error, load, save, loading, busy: loading || saving }
}

export type SaveMenuChange = ReturnType<typeof useMenuCatalog>['save']
