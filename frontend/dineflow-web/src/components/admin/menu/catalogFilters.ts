import { CircleCheck, EyeOff, PackageX, ShieldQuestion, Star, Warehouse } from 'lucide-react'
import type { MenuItemStatusFilter } from '@/lib/adminMenuManagement'

export type CatalogFilters = {
  q: string
  category: string
  categoryStatus: string
  itemStatus: MenuItemStatusFilter
}

export const clearFilters: CatalogFilters = { q: '', category: '', categoryStatus: 'all', itemStatus: 'all' }
export const states = [
  { key: 'live', label: 'Live', Icon: CircleCheck },
  { key: 'sold-out', label: 'Sold out', Icon: PackageX },
  { key: 'hidden', label: 'Hidden', Icon: EyeOff },
  { key: 'low-stock', label: 'Low stock', Icon: Warehouse },
  { key: 'watched', label: 'Watched', Icon: Star },
  { key: 'allergens-undeclared', label: 'No allergen info', Icon: ShieldQuestion },
] as const

export function readFilters(params: URLSearchParams, categoryMode: boolean): CatalogFilters {
  const categoryStatus = params.get('categoryStatus')
  const state = states.find(({ key }) => key === params.get('itemStatus'))
  return {
    q: params.get('q') ?? '',
    category: categoryMode ? '' : params.get('category') ?? '',
    categoryStatus: categoryStatus === 'active' || categoryStatus === 'inactive' ? categoryStatus : 'all',
    itemStatus: categoryMode ? 'all' : state?.key ?? 'all',
  }
}
