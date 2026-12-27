import { CircleCheck, EyeOff, PackageX } from 'lucide-react'
import type { MenuItem } from '@/api/auth'

export const menuVisibility = [
  { value: 'live', label: 'Live', Icon: CircleCheck, help: 'Visible and orderable' },
  { value: 'sold-out', label: 'Sold out', Icon: PackageX, help: 'Visible, orders paused' },
  { value: 'hidden', label: 'Hidden', Icon: EyeOff, help: 'Off the menu' },
] as const

export type MenuVisibility = (typeof menuVisibility)[number]['value']

export function visibilityOf(item: Pick<MenuItem, 'isAvailable' | 'isSoldOut'>): MenuVisibility {
  return !item.isAvailable ? 'hidden' : item.isSoldOut ? 'sold-out' : 'live'
}

export function visibilityFields(value: MenuVisibility) {
  return { isAvailable: value !== 'hidden', isSoldOut: value === 'sold-out' }
}
