import { Eye } from 'lucide-react'
import { DishArtwork } from '@/components/ordering/MenuArtwork'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { lowStockThreshold } from '@/lib/adminMenuManagement'
import type { MenuSection } from './useMenuCatalog'

export function MenuPreview({ name, sections, money, disabled }: {
  name: string
  sections: MenuSection[]
  money: Intl.NumberFormat
  disabled: boolean
}) {
  const visible = sections
    .filter(({ category }) => category.isActive)
    .map(({ category, items }) => ({ category, items: items.filter((item) => item.isAvailable) }))
    .filter(({ items }) => items.length)

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" disabled={disabled} aria-label="Customer preview"><Eye />Preview</Button>
      </DialogTrigger>
      <DialogContent className="catalog-modal catalog-preview">
        <DialogHeader tabIndex={0}>
          <DialogTitle>{name}</DialogTitle>
          <DialogDescription>Customer preview · Sold-out dishes stay on the menu.</DialogDescription>
        </DialogHeader>
        <div tabIndex={0} role="region" aria-label="Menu preview" className="catalog-preview-content">
          {visible.map(({ category, items }) => (
            <section key={category.id}>
              <h3>{category.name}</h3>
              {category.description && <p>{category.description}</p>}
              <div className="catalog-preview-grid">
                {items.map((item) => (
                  <article key={item.id}>
                    <DishArtwork name={item.name} url={item.imageUrl} />
                    <div>
                      <h4>{item.name}</h4>
                      {item.description && <p>{item.description}</p>}
                      <strong>{money.format(item.price)}</strong>
                      {item.isSoldOut || item.stockQuantity === 0
                        ? <span data-tone="sold-out">Sold out</span>
                        : item.stockQuantity !== null && item.stockQuantity <= lowStockThreshold &&
                          <span data-tone="low-stock">{item.stockQuantity} left</span>}
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ))}
          {!visible.length && (
            <div className="catalog-empty">
              <Eye aria-hidden="true" />
              <h3>Nothing is visible to customers yet</h3>
              <p>Activate a category and make at least one item available.</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
