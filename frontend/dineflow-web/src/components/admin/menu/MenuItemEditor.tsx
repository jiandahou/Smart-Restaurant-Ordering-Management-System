import { menuVisibility, visibilityFields, visibilityOf } from './menuVisibility'
import {
  ShieldCheck,
  ImageIcon,
  ImageUp,
  Utensils,
  X,
} from 'lucide-react'
import {
  describeError,
  errorCodeOf,
  createMenuItem,
  updateMenuItem,
  uploadMenuItemImage,
  type MenuCategory,
  type MenuItem,
} from '@/api/auth'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useEffect, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch, type UseFormReturn } from 'react-hook-form'
import { menuToast } from './menuToast'
import { z } from 'zod'
import { DishArtwork } from '@/components/ordering/MenuArtwork'
import { isWholeCents } from '@/lib/money'
import { Button } from '@/components/ui/button'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { describeMenuItemChanges, type MenuItemChange } from '@/lib/menuItemConflict'
import { allergenDisclosures, hasNoAllergenDeclaration } from '@/lib/adminMenuManagement'

const itemSchema = z.object({
  categoryId: z.string().min(1, 'Select a category.'),
  name: z.string().trim().min(1, 'Item name is required.').max(150),
  description: z.string().trim().max(1_000).optional(),
  // The server refuses a price finer than a cent, because no column or payment can carry the
  // remainder. Repeated here so the answer arrives while the field is still in front of the person
  // typing it, rather than as a failed save.
  price: z.number().min(0.01, 'Price must be at least 0.01.').max(1_000_000)
    .refine(isWholeCents, 'Price cannot be finer than a cent.'),
  imageUrl: z.string().trim().max(2_048).refine(
    (value) => !value || value.startsWith('/') || URL.canParse(value),
    'Enter a valid image URL.',
  ),
  displayOrder: z.number().int().min(0).max(10_000),
  isAvailable: z.boolean(),
  isSoldOut: z.boolean(),
  isVegetarian: z.boolean(),
  isVegan: z.boolean(),
  isGlutenFree: z.boolean(),
  isHalal: z.boolean(),
  allergens: z.string().trim().max(500).optional(),
  mayContainAllergens: z.string().trim().max(500).optional(),
  crossContactStatement: z.string().trim().max(1_000).optional(),
  spiceLevel: z.number().int().min(0).max(3),
  servingSize: z.string().trim().max(80).optional(),
  calories: z.number().int().min(0).max(10_000).nullable(),
  isPopular: z.boolean(),
  isRecommended: z.boolean(),
})

type ItemFormValues = z.infer<typeof itemSchema>
const maximumMenuImageBytes = 8 * 1024 * 1024
const allowedMenuImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])

const emptyItem: ItemFormValues = {
  categoryId: '',
  name: '',
  description: '',
  price: 0.01,
  imageUrl: '',
  displayOrder: 0,
  isAvailable: true,
  isSoldOut: false,
  isVegetarian: false,
  isVegan: false,
  isGlutenFree: false,
  isHalal: false,
  allergens: '',
  mayContainAllergens: '',
  crossContactStatement: '',
  spiceLevel: 0,
  servingSize: '',
  calories: null,
  isPopular: false,
  isRecommended: false,
}

/** The form's view of an item, used both when opening it and when loading someone else's version. */
function formValuesFrom(item: MenuItem): ItemFormValues {
  return {
    categoryId: item.categoryId,
    name: item.name,
    description: item.description ?? '',
    price: item.price,
    imageUrl: item.imageUrl ?? '',
    displayOrder: item.displayOrder,
    isAvailable: item.isAvailable,
    isSoldOut: item.isSoldOut,
    isVegetarian: item.isVegetarian,
    isVegan: item.isVegan,
    isGlutenFree: item.isGlutenFree,
    isHalal: item.isHalal,
    allergens: item.allergens ?? '',
    mayContainAllergens: item.mayContainAllergens ?? '',
    crossContactStatement: item.crossContactStatement ?? '',
    spiceLevel: item.spiceLevel,
    servingSize: item.servingSize ?? '',
    calories: item.calories,
    isPopular: item.isPopular,
    isRecommended: item.isRecommended,
  }
}

/** The server's current copy of the item, sent back with a conflict so it can be compared. */
function conflictingItemFromError(error: unknown): MenuItem | null {
  const details = (error as { details?: unknown })?.details
  const item = (details as { item?: unknown })?.item

  return item && typeof item === 'object' && 'id' in item ? item as MenuItem : null
}

function conflictsFromError(error: unknown): string[] {
  const details = (error as { details?: unknown })?.details
  const conflicts = (details as { conflicts?: unknown })?.conflicts

  return Array.isArray(conflicts) && conflicts.every((entry) => typeof entry === 'string')
    ? conflicts
    : [describeError(error, 'The dietary labels contradict the allergen information.').message]
}

export function MenuItemEditor({ restaurantId, categories, category, currency, nextOrder, item, onSaved, onClose }: {
  restaurantId: string
  categories: MenuCategory[]
  category: MenuCategory
  currency: string
  nextOrder: number
  item?: MenuItem
  onSaved: () => Promise<void>
  onClose: () => void
}) {
  const [baseline, setBaseline] = useState(item)
  const [removal, setRemoval] = useState<
    { values: ItemFormValues; previous: MenuItem; overwrite?: MenuItem } | null
  >(null)
  const [saving, setSaving] = useState(false)
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null)
  const [removeImage, setRemoveImage] = useState(false)
  const [dietaryConflicts, setDietaryConflicts] = useState<
    { values: ItemFormValues; conflicts: string[] } | null
  >(null)
  const [saveConflict, setSaveConflict] = useState<
    { values: ItemFormValues; current: MenuItem; changes: MenuItemChange[] } | null
  >(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const [imageInputKey, setImageInputKey] = useState(0)
  const form = useForm<ItemFormValues>({
    resolver: zodResolver(itemSchema),
    defaultValues: item ? formValuesFrom(item) : { ...emptyItem, displayOrder: nextOrder, categoryId: category.id },
  })

  useEffect(() => () => {
    if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl)
  }, [localPreviewUrl])

  const savedImageUrl = useWatch({ control: form.control, name: 'imageUrl' })
  const existingImage = removeImage ? null : savedImageUrl

  const handleImageChange = (file?: File) => {
    setImageError(null)

    if (!file) {
      setImageFile(null)
      setLocalPreviewUrl(null)
      return
    }

    if (!allowedMenuImageTypes.has(file.type)) {
      setImageFile(null)
      setLocalPreviewUrl(null)
      setImageError('Choose a JPG, PNG, or WebP image.')
      return
    }

    if (file.size > maximumMenuImageBytes) {
      setImageFile(null)
      setLocalPreviewUrl(null)
      setImageError('Menu image must be 8MB or smaller.')
      return
    }

    setImageFile(file)
    setLocalPreviewUrl(URL.createObjectURL(file))
    setRemoveImage(false)
  }

  const clearImage = () => {
    setImageFile(null)
    setLocalPreviewUrl(null)
    setRemoveImage(true)
    setImageError(null)
    setImageInputKey((current) => current + 1)
  }

  // Check against the latest version when overwriting another editor's changes, before uploading.
  const requestSave = (values: ItemFormValues, overwrite?: MenuItem) => {
    const previous = overwrite ?? baseline
    if (previous && values.isAvailable && !hasNoAllergenDeclaration(previous) && hasNoAllergenDeclaration(values)) {
      setRemoval({ values, previous, overwrite })
      return
    }
    return handleSubmit(values, false, overwrite)
  }

  const handleSubmit = async (
    values: ItemFormValues,
    acknowledgeDietaryConflicts = false,
    overwrite?: MenuItem,
  ) => {
    if (saving || imageError) return
    setSaving(true)
    try {
      let imageUrl = removeImage ? null : values.imageUrl.trim() || null

      if (imageFile) {
        const upload = await uploadMenuItemImage(restaurantId, imageFile)
        imageUrl = upload.imageUrl
        // A dietary or version confirmation can submit the same draft twice.
        form.setValue('imageUrl', imageUrl)
        values = { ...values, imageUrl }
        setImageFile(null)
      }

      const payload = {
        categoryId: values.categoryId,
        name: values.name.trim(),
        description: values.description?.trim() || null,
        price: values.price,
        imageUrl,
        isAvailable: values.isAvailable,
        isSoldOut: values.isSoldOut,
        isVegetarian: values.isVegetarian,
        isVegan: values.isVegan,
        isGlutenFree: values.isGlutenFree,
        isHalal: values.isHalal,
        allergens: values.allergens?.trim() || null,
        mayContainAllergens: values.mayContainAllergens?.trim() || null,
        crossContactStatement: values.crossContactStatement?.trim() || null,
        spiceLevel: values.spiceLevel,
        servingSize: values.servingSize?.trim() || null,
        calories: values.calories,
        isPopular: values.isPopular,
        isRecommended: values.isRecommended,
        displayOrder: values.displayOrder,
        acknowledgeDietaryConflicts,
      }
      const version = overwrite ?? baseline ?? item
      const response = item && version
        ? await updateMenuItem(item.id, {
            ...payload,
            // The version this form was opened with — or, once someone has chosen to save over a
            // conflict, the version they were shown.
            expectedUpdatedAt: version.updatedAt ?? version.createdAt,
            overwriteConflict: Boolean(overwrite),
          })
        : await createMenuItem({ restaurantId, ...payload })
      menuToast.success(item ? 'Menu item updated' : 'Menu item created', { description: response.message })
      onClose()
      await onSaved()
    } catch (error) {
      // The labels contradict the allergen text. Refusing outright would block legitimate wording,
      // so the person is shown exactly which words clash and has to say the item is correct.
      if (errorCodeOf(error) === 'dietary_conflict') {
        setDietaryConflicts({ values, conflicts: conflictsFromError(error) })
        return
      }

      // Someone else saved while this form was open. Their version comes back with the conflict, so
      // the choice can be made against what actually changed rather than in the dark.
      const current = errorCodeOf(error) === 'menu_item_conflict' ? conflictingItemFromError(error) : null

      if (current && baseline) {
        setSaveConflict({ values, current, changes: describeMenuItemChanges(baseline, current) })
        return
      }

      menuToast.error(item ? 'Could not update menu item' : 'Could not create menu item', {
        description: describeError(error, 'The request failed.').message,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
    {/*
      * Someone else saved this item while this form was open. The update carries every field, so
      * saving now would put their fields back as they were — which is what used to happen with no
      * warning at all. Their changes are listed so the choice is an informed one, and both ways out
      * are offered: take their version, or keep this one knowing what it replaces.
      */}
    <AlertDialog
      open={saveConflict !== null}
      onOpenChange={(next) => { if (!next) setSaveConflict(null) }}
    >
      <AlertDialogContent className="catalog-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>Someone else saved this item while you were editing</AlertDialogTitle>
          <AlertDialogDescription>
            {/* Radix keeps this mounted while it animates out, so the message is tied to the
                conflict still being there — otherwise it flips to its opposite as the box closes. */}
            {saveConflict === null
              ? ''
              : saveConflict.changes.length > 0
                ? 'Saving your version now would put these back as they were:'
                : 'Their save did not change any field this form covers, so saving is safe.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {saveConflict !== null && saveConflict.changes.length > 0 && (
          <ul className="menu-conflict-list">
            {saveConflict.changes.map((change) => (
              <li key={change.label}>
                <strong>{change.label}</strong>
                <span className="menu-conflict-from">{change.from}</span>
                <span aria-hidden="true">→</span>
                <span className="menu-conflict-to">{change.to}</span>
              </li>
            ))}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel
            onClick={() => {
              const pending = saveConflict
              setSaveConflict(null)
              if (!pending) return
              // Discards this editor's changes in favour of the saved version, and records the
              // version now on screen so the next save is measured against what was read.
              form.reset(formValuesFrom(pending.current))
              setBaseline(pending.current)
              setImageFile(null)
              setRemoveImage(false)
              setImageError(null)
              setLocalPreviewUrl(null)
              setImageInputKey((current) => current + 1)
              menuToast.info('Loaded their version', {
                description: 'Your unsaved changes to this item were discarded.',
              })
            }}
          >
            Load their version
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              const pending = saveConflict
              setSaveConflict(null)
              if (!pending) return
              setBaseline(pending.current)
              void requestSave(pending.values, pending.current)
            }}
          >
            Keep mine and overwrite
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog
      open={removal !== null}
      onOpenChange={(open) => { if (!open) setRemoval(null) }}
    >
      <AlertDialogContent className="catalog-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>Remove all allergen information?</AlertDialogTitle>
          <AlertDialogDescription>
            Customers will no longer see these warnings for {removal?.values.name}. Check the recipe and preparation details before removing them.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="dietary-conflict-list">
          {removal && allergenDisclosures(removal.previous).map((line, index) => <li key={index}>{line}</li>)}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            const pending = removal
            setRemoval(null)
            if (pending) void handleSubmit(pending.values, false, pending.overwrite)
          }}>
            Remove warnings and save
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog
      open={dietaryConflicts !== null}
      onOpenChange={(next) => { if (!next) setDietaryConflicts(null) }}
    >
      <AlertDialogContent className="catalog-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>These labels contradict the allergen information</AlertDialogTitle>
          <AlertDialogDescription>
            Saving this as it stands tells customers something the item's own allergen list denies.
            Someone relying on the label to stay safe would be misled.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="dietary-conflict-list">
          {dietaryConflicts?.conflicts.map((conflict) => <li key={conflict}>{conflict}</li>)}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back and fix it</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              const pending = dietaryConflicts
              setDietaryConflicts(null)
              if (pending) void handleSubmit(pending.values, true)
            }}
          >
            The labels are correct, save anyway
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="catalog-modal catalog-item-editor" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{item ? 'Edit menu item' : 'Create item'}</DialogTitle>
          <DialogDescription>{item?.name ?? category.name} · Prices in {currency}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form className="catalog-form" onSubmit={form.handleSubmit((values) => requestSave(values))}>
            <div className="catalog-form-scroll">
              <div className="catalog-item-top">
                <div className="catalog-image">
                  {localPreviewUrl
                    ? <img src={localPreviewUrl} alt="Selected menu item" />
                    : existingImage
                      ? <DishArtwork name={baseline?.name ?? ''} url={existingImage} />
                      : <ImageIcon aria-hidden="true" />}
                  <div>
                    <label htmlFor="item-image-file"><ImageUp aria-hidden="true" />Choose image</label>
                    <input
                      className="sr-only"
                      key={imageInputKey}
                      id="item-image-file"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={saving}
                      onChange={(event) => handleImageChange(event.target.files?.[0])}
                    />
                    <small>{imageFile?.name || 'JPG, PNG or WebP · Max 8 MB'}</small>
                    {(localPreviewUrl || existingImage) && (
                      <Button type="button" size="xs" variant="ghost" onClick={clearImage} disabled={saving}>
                        <X />Remove
                      </Button>
                    )}
                    {imageError && <>
                      <p role="alert">{imageError}</p>
                      <Button
                        variant="ghost" size="xs" type="button"
                        onClick={() => { handleImageChange(); setImageInputKey((key) => key + 1) }}
                      >Discard invalid file</Button>
                    </>}
                  </div>
                </div>
                <div className="catalog-form-grid">
                  <FormField control={form.control} name="name" render={({ field }) => (
                    <FormItem className="catalog-form-wide">
                      <FormLabel>Name</FormLabel>
                      <FormControl><Input placeholder="Grilled salmon" {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="categoryId" render={({ field }) => (
                    <FormItem className="catalog-form-wide">
                      <FormLabel>Category</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                        <SelectContent position="popper">
                          {categories.map((entry) => <SelectItem key={entry.id} value={entry.id}>
                            {entry.name}{!entry.isActive && ' (inactive)'}
                          </SelectItem>)}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="price" render={({ field }) => (
                    <FormItem><FormLabel>Price</FormLabel><FormControl><Input type="number" min={0.01} step={0.01} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl><FormMessage /></FormItem>
                  )} />
                  <FormField control={form.control} name="displayOrder" render={({ field }) => (
                    <FormItem><FormLabel>Display order</FormLabel><FormControl><Input type="number" min={0} max={10_000} {...field} onChange={(event) => field.onChange(event.target.valueAsNumber)} /></FormControl><FormMessage /></FormItem>
                  )} />
                </div>
              </div>
              <FormField control={form.control} name="description" render={({ field }) => (
                <FormItem className="catalog-form-wide"><FormLabel>Description</FormLabel><FormControl><Textarea rows={2} placeholder="Ingredients and customer-facing description" {...field} /></FormControl><FormMessage /></FormItem>
              )} />
              <fieldset className="catalog-item-state">
                <legend>Menu status</legend>
                <ItemVisibility form={form} />
              </fieldset>
              <section>
                <h3><ShieldCheck />Diet &amp; allergens</h3>
                <div className="catalog-diet">
                  {([
                    ['isVegetarian', 'Vegetarian'], ['isVegan', 'Vegan'],
                    ['isGlutenFree', 'Gluten-free'], ['isHalal', 'Halal'],
                  ] as const).map(([name, label]) => (
                    <FormField key={name} control={form.control} name={name} render={({ field }) => (
                      <FormItem className="catalog-switch">
                        <FormLabel>{label}</FormLabel>
                        <FormControl><Switch checked={field.value} onCheckedChange={(value) => {
                          field.onChange(value)
                          if (name === 'isVegan' && value) form.setValue('isVegetarian', true)
                          if (name === 'isVegetarian' && !value) form.setValue('isVegan', false)
                        }} /></FormControl>
                      </FormItem>
                    )} />
                  ))}
                </div>
                <div className="catalog-form-grid">
                  <FormField control={form.control} name="allergens" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Allergens</FormLabel>
                      <FormControl><Input placeholder="Milk, egg, peanuts, sesame" {...field} /></FormControl>
                      <p className="text-xs text-muted-foreground">Customer-facing warning. Separate entries with commas.</p>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="mayContainAllergens" render={({ field }) => (
                    <FormItem><FormLabel>May contain / cross-contact allergens</FormLabel><FormControl><Input placeholder="Peanut, tree nuts" {...field} /></FormControl><p className="text-xs text-muted-foreground">Use FSANZ required plain-English allergen names.</p><FormMessage /></FormItem>
                  )} />
                  <FormField control={form.control} name="crossContactStatement" render={({ field }) => (
                    <FormItem className="catalog-form-wide"><FormLabel>Preparation and cross-contact statement</FormLabel><FormControl><Textarea placeholder="Prepared in a shared kitchen and fryer." {...field} /></FormControl><FormMessage /></FormItem>
                  )} />
                </div>
              </section>
              <section>
                <h3><Utensils />Serving &amp; highlights</h3>
                <div className="catalog-serving">
                  <FormField control={form.control} name="spiceLevel" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Spice level</FormLabel>
                      <Select value={String(field.value)} onValueChange={(value) => field.onChange(Number(value))}>
                        <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                        <SelectContent>
                          <SelectItem value="0">Not spicy</SelectItem>
                          <SelectItem value="1">Mild</SelectItem>
                          <SelectItem value="2">Medium</SelectItem>
                          <SelectItem value="3">Hot</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="servingSize" render={({ field }) => (
                    <FormItem><FormLabel>Serving size</FormLabel><FormControl><Input placeholder="1 bowl · serves 2" {...field} /></FormControl><FormMessage /></FormItem>
                  )} />
                  <FormField control={form.control} name="calories" render={({ field }) => (
                    <FormItem>
                      <FormLabel>Calories (kcal)</FormLabel>
                      <FormControl>
                        <Input
                          type="number"
                          min={0}
                          max={10_000}
                          value={field.value ?? ''}
                          placeholder="Optional"
                          onChange={(event) => field.onChange(event.target.value === '' ? null : event.target.valueAsNumber)}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>
                <div className="catalog-form-grid">
                  <FormField control={form.control} name="isPopular" render={({ field }) => (
                    <FormItem className="catalog-switch"><div><FormLabel>Popular</FormLabel><p>Highlight frequently ordered favourites.</p></div><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl></FormItem>
                  )} />
                  <FormField control={form.control} name="isRecommended" render={({ field }) => (
                    <FormItem className="catalog-switch"><div><FormLabel>Recommended</FormLabel><p>Mark as a restaurant recommendation.</p></div><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl></FormItem>
                  )} />
                </div>
              </section>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button type="submit" disabled={saving || Boolean(imageError)}>
                {saving ? (imageFile ? 'Uploading image' : 'Saving') : item ? 'Save changes' : 'Create item'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
    </>
  )
}

function ItemVisibility({ form }: { form: UseFormReturn<ItemFormValues> }) {
  const [isAvailable, isSoldOut] = useWatch({ control: form.control, name: ['isAvailable', 'isSoldOut'] })
  const current = visibilityOf({ isAvailable, isSoldOut })

  return (
    <div>
      {menuVisibility.map(({ value, label, Icon, help }) => (
        <button
          type="button" key={value} aria-pressed={current === value} data-tone={value}
          onClick={() => {
            const fields = visibilityFields(value)
            form.setValue('isAvailable', fields.isAvailable)
            form.setValue('isSoldOut', fields.isSoldOut)
          }}
        >
          <Icon aria-hidden="true" />{label}<small>{help}</small>
        </button>
      ))}
    </div>
  )
}
