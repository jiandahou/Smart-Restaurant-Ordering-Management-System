import { getNextDisplayOrder } from './menuOrder'
import {
  Pencil,
  Plus,
} from 'lucide-react'
import {
  createMenuOption,
  createMenuOptionGroup,
  updateMenuOption,
  updateMenuOptionGroup,
  type MenuItem,
  type MenuOption,
  type MenuOptionGroup,
} from '@/api/auth'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { menuToast } from './menuToast'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

const optionGroupSchema = z.object({
  name: z.string().trim().min(1, 'Group name is required.').max(120),
  isRequired: z.boolean(),
  minSelections: z.number().int().min(0).max(100),
  maxSelections: z.number().int().min(1).max(100),
  displayOrder: z.number().int().min(0).max(10_000),
  isActive: z.boolean(),
}).superRefine((value, context) => {
  if (value.isRequired && value.minSelections < 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Required groups need at least 1 minimum selection.',
      path: ['minSelections'],
    })
  }

  if (value.minSelections > value.maxSelections) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Minimum selections cannot exceed maximum selections.',
      path: ['maxSelections'],
    })
  }
})

const optionSchema = z.object({
  name: z.string().trim().min(1, 'Option name is required.').max(140),
  priceAdjustment: z.number().min(-1_000_000).max(1_000_000),
  adjustmentType: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  maxQuantity: z.number().int().min(1).max(100),
  displayOrder: z.number().int().min(0).max(10_000),
  isAvailable: z.boolean(),
  // Held to the same limits as the dish's own fields, so a declaration cannot be truncated on one
  // and not the other.
  allergens: z.string().trim().max(500).optional(),
  mayContainAllergens: z.string().trim().max(500).optional(),
  crossContactStatement: z.string().trim().max(1_000).optional(),
}).superRefine((value, context) => {
  if (value.adjustmentType === 1 && value.priceAdjustment > 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Remove adjustments must be zero or negative.',
      path: ['priceAdjustment'],
    })
  }

  if (value.adjustmentType !== 1 && value.priceAdjustment < 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Add and replace adjustments must be zero or positive.',
      path: ['priceAdjustment'],
    })
  }
})

type OptionGroupFormValues = z.infer<typeof optionGroupSchema>
type OptionFormValues = z.infer<typeof optionSchema>
const emptyOptionGroup: OptionGroupFormValues = {
  name: '',
  isRequired: false,
  minSelections: 0,
  maxSelections: 1,
  displayOrder: 0,
  isActive: true,
}

const emptyOption: OptionFormValues = {
  name: '',
  priceAdjustment: 0,
  adjustmentType: 0,
  maxQuantity: 1,
  displayOrder: 0,
  isAvailable: true,
}

export function OptionGroupFormDialog({
  item,
  group,
  onSaved,
}: {
  item: MenuItem
  group?: MenuOptionGroup
  onSaved: () => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const form = useForm<OptionGroupFormValues>({ resolver: zodResolver(optionGroupSchema), defaultValues: emptyOptionGroup })

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      form.reset(group ? {
        name: group.name,
        isRequired: group.isRequired,
        minSelections: group.minSelections,
        maxSelections: group.maxSelections,
        displayOrder: group.displayOrder,
        isActive: group.isActive,
      } : {
        ...emptyOptionGroup,
        displayOrder: getNextDisplayOrder(item.optionGroups ?? []),
      })
    }

    setOpen(nextOpen)
  }

  const handleSubmit = async (values: OptionGroupFormValues) => {
    try {
      const payload = {
        name: values.name.trim(),
        isRequired: values.isRequired,
        minSelections: values.minSelections,
        maxSelections: values.maxSelections,
        displayOrder: values.displayOrder,
      }

      if (group) {
        await updateMenuOptionGroup(item.id, group.id, { ...payload, isActive: values.isActive })
      } else {
        await createMenuOptionGroup(item.id, payload)
      }

      menuToast.success(group ? 'Option group updated' : 'Option group added')
      handleOpenChange(false)
      await onSaved()
    } catch (error) {
      menuToast.error(group ? 'Could not update option group' : 'Could not add option group', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={(open) => { if (!form.formState.isSubmitting) handleOpenChange(open) }}>
      <DialogTrigger asChild>
        {group ? (
          <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button" title="Edit option group" aria-label={`Edit ${group.name}`}>
            <Pencil size={13} />
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" className="catalog-option-add-button">
            <Plus size={14} />Add group
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="catalog-modal catalog-option-dialog">
        <DialogHeader>
          <DialogTitle>{group ? 'Edit option group' : `Add options to ${item.name}`}</DialogTitle>
          <DialogDescription>{item.name} · Set how many choices a customer can make.</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="catalog-form" onSubmit={form.handleSubmit((values) => handleSubmit(values))}>
            <div className="catalog-form-grid">
              <FormField control={form.control} name="name" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>Group name</FormLabel>
                  <FormControl><Input placeholder="Add-ons" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="minSelections" render={({ field }) => (
                <FormItem>
                  <FormLabel>Minimum choices</FormLabel>
                  <FormControl><Input type="number" min={0} max={100} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="maxSelections" render={({ field }) => (
                <FormItem>
                  <FormLabel>Maximum choices</FormLabel>
                  <FormControl><Input type="number" min={1} max={100} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl>
                  <p className="text-xs text-muted-foreground">Different choices per item.</p>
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
              <FormField control={form.control} name="isRequired" render={({ field }) => (
                <FormItem className="catalog-switch">
                  <div><FormLabel>Required</FormLabel><p>Customers must choose from this group.</p></div>
                  <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                </FormItem>
              )} />
              {group && <FormField control={form.control} name="isActive" render={({ field }) => (
                <FormItem className="catalog-switch">
                  <div><FormLabel>Active</FormLabel><p>Inactive groups are hidden from ordering.</p></div>
                  <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                </FormItem>
              )} />}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={form.formState.isSubmitting} onClick={() => handleOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? 'Saving' : group ? 'Save group' : 'Add group'}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

export function MenuOptionFormDialog({
  item,
  group,
  option,
  onSaved,
}: {
  item: MenuItem
  group: MenuOptionGroup
  option?: MenuOption
  onSaved: () => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const form = useForm<OptionFormValues>({ resolver: zodResolver(optionSchema), defaultValues: emptyOption })

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      form.reset(option ? {
        name: option.name,
        priceAdjustment: option.priceAdjustment,
        adjustmentType: option.adjustmentType,
        maxQuantity: option.maxQuantity,
        displayOrder: option.displayOrder,
        isAvailable: option.isAvailable,
        allergens: option.allergens ?? '',
        mayContainAllergens: option.mayContainAllergens ?? '',
        crossContactStatement: option.crossContactStatement ?? '',
      } : {
        ...emptyOption,
        displayOrder: getNextDisplayOrder(group.options ?? []),
      })
    }

    setOpen(nextOpen)
  }

  const handleSubmit = async (values: OptionFormValues) => {
    try {
      const payload = {
        name: values.name.trim(),
        priceAdjustment: values.priceAdjustment,
        adjustmentType: values.adjustmentType,
        maxQuantity: values.maxQuantity,
        displayOrder: values.displayOrder,
        allergens: values.allergens?.trim() || null,
        mayContainAllergens: values.mayContainAllergens?.trim() || null,
        crossContactStatement: values.crossContactStatement?.trim() || null,
      }

      if (option) {
        await updateMenuOption(item.id, group.id, option.id, { ...payload, isAvailable: values.isAvailable })
      } else {
        await createMenuOption(item.id, group.id, payload)
      }

      menuToast.success(option ? 'Option updated' : 'Option added')
      handleOpenChange(false)
      await onSaved()
    } catch (error) {
      menuToast.error(option ? 'Could not update option' : 'Could not add option', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={(open) => { if (!form.formState.isSubmitting) handleOpenChange(open) }}>
      <DialogTrigger asChild>
        {option ? (
          <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button" title="Edit option" aria-label={`Edit ${option.name}`}>
            <Pencil size={12} />
          </Button>
        ) : (
          <Button type="button" variant="secondary" size="sm" className="catalog-option-add-button">
            <Plus size={14} />Option
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="catalog-modal catalog-option-dialog">
        <DialogHeader>
          <DialogTitle>{option ? 'Edit option' : `Add option to ${group.name}`}</DialogTitle>
          <DialogDescription>{item.name} · {group.name}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="catalog-form" onSubmit={form.handleSubmit((values) => handleSubmit(values))}>
            <div className="catalog-form-grid">
              <FormField control={form.control} name="name" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>Option name</FormLabel>
                  <FormControl><Input placeholder="Extra sauce" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="adjustmentType" render={({ field }) => (
                <FormItem>
                  <FormLabel>Price type</FormLabel>
                  <Select value={String(field.value)} onValueChange={(value) => field.onChange(Number(value) as 0 | 1 | 2)}>
                    <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                    <SelectContent position="popper">
                      <SelectItem value="0">Add</SelectItem>
                      <SelectItem value="1">Remove</SelectItem>
                      <SelectItem value="2">Replace</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="priceAdjustment" render={({ field }) => (
                <FormItem>
                  <FormLabel>Price adjustment</FormLabel>
                  <FormControl><Input type="number" step={0.01} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              {/* A dish's declaration describes the dish as listed. Adding satay sauce changes the
                  plate, and only the option knows what it brings with it. */}
              <FormField control={form.control} name="allergens" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>Allergens in this option</FormLabel>
                  <FormControl><Input placeholder="Peanut, soy" {...field} value={field.value ?? ''} /></FormControl>
                  <p className="text-xs text-muted-foreground">
                    What this modifier itself contains. Shown to the customer when they select it, and added to the dish's own declaration.
                  </p>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="mayContainAllergens" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>May contain</FormLabel>
                  <FormControl><Input placeholder="Tree nuts" {...field} value={field.value ?? ''} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="crossContactStatement" render={({ field }) => (
                <FormItem className="catalog-form-wide">
                  <FormLabel>Cross-contact</FormLabel>
                  <FormControl><Input placeholder="Prepared on shared equipment" {...field} value={field.value ?? ''} /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="maxQuantity" render={({ field }) => (
                <FormItem>
                  <FormLabel>Max quantity</FormLabel>
                  <FormControl><Input type="number" min={1} max={100} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl>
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
              {option && <FormField control={form.control} name="isAvailable" render={({ field }) => (
                <FormItem className="catalog-switch">
                  <div><FormLabel>Available</FormLabel><p>Unavailable options remain in admin but cannot be chosen.</p></div>
                  <FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl>
                </FormItem>
              )} />}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={form.formState.isSubmitting} onClick={() => handleOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>{form.formState.isSubmitting ? 'Saving' : option ? 'Save option' : 'Add option'}</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
