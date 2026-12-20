import {
  createMenuCategory,
  updateMenuCategory,
  type MenuCategory,
} from '@/api/auth'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { menuToast } from './menuToast'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

const categorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required.').max(100),
  description: z.string().trim().max(500).optional(),
  displayOrder: z.number().int().min(0).max(10_000),
  isActive: z.boolean(),
})

type CategoryFormValues = z.infer<typeof categorySchema>
const emptyCategory: CategoryFormValues = {
  name: '',
  description: '',
  displayOrder: 0,
  isActive: true,
}

export function MenuCategoryEditor({ restaurantId, category, nextOrder, onClose, onSaved }: {
  restaurantId: string
  category?: MenuCategory
  nextOrder: number
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const form = useForm<CategoryFormValues>({
    resolver: zodResolver(categorySchema),
    defaultValues: category ? {
      name: category.name,
      description: category.description ?? '',
      displayOrder: category.displayOrder,
      isActive: category.isActive,
    } : { ...emptyCategory, displayOrder: nextOrder },
  })

  const handleSubmit = async (values: CategoryFormValues) => {
    try {
      const payload = {
        name: values.name.trim(),
        description: values.description?.trim() || null,
        displayOrder: values.displayOrder,
        isActive: values.isActive,
      }
      const response = category
        ? await updateMenuCategory(category.id, payload)
        : await createMenuCategory({ restaurantId, ...payload })
      menuToast.success(category ? 'Category updated' : 'Category created', { description: response.message })
      onClose()
      await onSaved()
    } catch (error) {
      menuToast.error(category ? 'Could not update category' : 'Could not create category', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !form.formState.isSubmitting) onClose() }}>
      <DialogContent className="catalog-modal">
        <DialogHeader>
          <DialogTitle>{category ? 'Edit category' : 'Create category'}</DialogTitle>
          <DialogDescription>Choose where the category appears on the customer menu.</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="catalog-form" onSubmit={form.handleSubmit((values) => handleSubmit(values))}>
            <div className="catalog-form-grid">
              <FormField control={form.control} name="name" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>Name</FormLabel>
                  <FormControl><Input placeholder="Main dishes" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="displayOrder" render={({ field }) => (
                <FormItem>
                  <FormLabel>Display order</FormLabel>
                  <FormControl><Input type="number" min={0} max={10_000} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="isActive" render={({ field }) => (
                <FormItem className="catalog-switch">
                  <div><FormLabel>Active</FormLabel><p>Inactive categories are hidden from the public menu.</p></div>
                  <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                </FormItem>
              )} />
              <FormField control={form.control} name="description" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>Description</FormLabel>
                  <FormControl><Textarea rows={3} placeholder="Optional category description" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={form.formState.isSubmitting}>Cancel</Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? 'Saving' : category ? 'Save changes' : 'Create category'}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
