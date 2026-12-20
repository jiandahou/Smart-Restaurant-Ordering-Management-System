import { MenuOptionFormDialog, OptionGroupFormDialog } from './MenuOptionDialogs'
import { getNextDisplayOrder, moveOrderedEntries } from './menuOrder'
import {
  Archive,
  Check,
  ChevronDown,
  ArrowDown,
  ArrowUp,
  GripVertical,
  Layers3,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import {
  archiveMenuOption,
  archiveMenuOptionGroup,
  createMenuOption,
  createMenuOptionGroup,
  deleteMenuOption,
  deleteMenuOptionGroup,
  reorderMenuOptionGroups,
  reorderMenuOptions,
  updateMenuOption,
  updateMenuOptionGroup,
  type MenuItem,
  type MenuOption,
  type MenuOptionGroup,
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
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { useState } from 'react'
import { menuToast } from './menuToast'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { describeOptionAdjustment } from '@/lib/menuOptionPricing'

type MenuOptionPreset = {
  id: string
  label: string
  description: string
  group: Pick<MenuOptionGroup, 'name' | 'isRequired' | 'minSelections' | 'maxSelections'>
  options: Array<Pick<MenuOption, 'name' | 'priceAdjustment' | 'adjustmentType' | 'maxQuantity'>>
}

const menuOptionPresets: MenuOptionPreset[] = [
  {
    id: 'dietary-requests',
    label: 'Dietary requests',
    description: 'Halal, vegetarian, vegan, gluten-free.',
    group: {
      name: 'Dietary requests',
      isRequired: false,
      minSelections: 0,
      maxSelections: 4,
    },
    options: [
      { name: 'Halal request', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Vegetarian request', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Vegan request', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Gluten-free request', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
    ],
  },
  {
    id: 'spice-level',
    label: 'Spice level',
    description: 'Mild through extra hot.',
    group: {
      name: 'Spice level',
      isRequired: true,
      minSelections: 1,
      maxSelections: 1,
    },
    options: [
      { name: 'Mild', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Medium', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Hot', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Extra hot', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
    ],
  },
  {
    id: 'size',
    label: 'Size',
    description: 'Regular, large, family.',
    group: {
      name: 'Size',
      isRequired: true,
      minSelections: 1,
      maxSelections: 1,
    },
    options: [
      { name: 'Regular', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Large', priceAdjustment: 4, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Family', priceAdjustment: 10, adjustmentType: 0, maxQuantity: 1 },
    ],
  },
  {
    id: 'add-ons',
    label: 'Add-ons',
    description: 'Sauce, cheese, sides.',
    group: {
      name: 'Add-ons',
      isRequired: false,
      minSelections: 0,
      maxSelections: 3,
    },
    options: [
      { name: 'Extra sauce', priceAdjustment: 1.5, adjustmentType: 0, maxQuantity: 2 },
      { name: 'Extra cheese', priceAdjustment: 2, adjustmentType: 0, maxQuantity: 2 },
      { name: 'Side salad', priceAdjustment: 4, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Garlic bread', priceAdjustment: 5, adjustmentType: 0, maxQuantity: 1 },
    ],
  },
  {
    id: 'cooking-preference',
    label: 'Cooking preference',
    description: 'Less salt, no onion, well done.',
    group: {
      name: 'Cooking preference',
      isRequired: false,
      minSelections: 0,
      maxSelections: 2,
    },
    options: [
      { name: 'Less salt', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'No onion', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'No coriander', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
      { name: 'Well done', priceAdjustment: 0, adjustmentType: 0, maxQuantity: 1 },
    ],
  },
]

function getSelectionRule(group: MenuOptionGroup) {
  if (group.minSelections === group.maxSelections) {
    return group.minSelections === 1 ? 'Choose 1' : `Choose ${group.minSelections}`
  }

  if (group.minSelections === 0) {
    return `Up to ${group.maxSelections}`
  }

  return `Choose ${group.minSelections}-${group.maxSelections}`
}

function getAdjustmentLabel(option: MenuOption, money: Intl.NumberFormat) {
  // Named so staff see the same thing customers do, from the same rules.
  return describeOptionAdjustment(option, money) ?? 'No pricing rule'
}

function MenuOptionPresetPicker({
  item,
  onSaved,
}: {
  item: MenuItem
  onSaved: () => Promise<void> | void
}) {
  const [open, setOpen] = useState(false)
  const [applying, setApplying] = useState(false)
  const existing = new Set(item.optionGroups.map((group) => group.name.trim().toLowerCase()))

  const applyPreset = async (preset: MenuOptionPreset) => {
    if (applying || existing.has(preset.group.name.toLowerCase())) return
    setOpen(false)
    setApplying(true)

    try {
      const createdGroup = await createMenuOptionGroup(item.id, {
        ...preset.group,
        name: preset.group.name.trim(),
        displayOrder: getNextDisplayOrder(item.optionGroups ?? []),
      })

      const results = await Promise.allSettled(preset.options.map((option, index) => createMenuOption(item.id, createdGroup.id, {
        ...option,
        name: option.name.trim(),
        displayOrder: (index + 1) * 10,
      })))

      const failed = results.filter((result) => result.status === 'rejected').length
      if (failed) {
        menuToast.error('Preset added with missing options', {
          description: `${failed} options could not be created. Review the new group.`,
        })
        await onSaved()
        return
      }
      menuToast.success(`${preset.label} added`, {
        description: `Created ${preset.options.length} options for ${item.name}.`,
      })
      await onSaved()
    } catch (error) {
      menuToast.error('Could not add preset', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    } finally {
      setApplying(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button" size="sm" variant="outline" disabled={applying}
          className="catalog-option-preset-trigger" aria-label={`Add option preset to ${item.name}`}
        >
          <Layers3 />{applying ? 'Adding preset' : 'Quick preset'}<ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Option presets" className="catalog-option-preset-content">
        {menuOptionPresets.map((preset) => {
          const added = existing.has(preset.group.name.toLowerCase())
          return (
            <button
              type="button" key={preset.id} className="catalog-option-preset-option"
              onClick={() => void applyPreset(preset)} disabled={added || applying}
            >
              <span>{preset.label}{added && <span><Check aria-hidden="true" />Added</span>}</span>
              <small>{preset.description}</small>
            </button>
          )
        })}
      </PopoverContent>
    </Popover>
  )
}

export function MenuOptionEditor({
  item,
  money,
  onChanged,
}: {
  item: MenuItem
  money: Intl.NumberFormat
  onChanged: () => Promise<void> | void
}) {
  const [draggedGroupId, setDraggedGroupId] = useState<string | null>(null)
  const [dropTargetGroupId, setDropTargetGroupId] = useState<string | null>(null)
  const [draggedOption, setDraggedOption] = useState<{ groupId: string; optionId: string } | null>(null)
  const [dropTargetOptionId, setDropTargetOptionId] = useState<string | null>(null)
  const [reorderingOptions, setReorderingOptions] = useState(false)
  const groups = [...(item.optionGroups ?? [])]
    .sort((first, second) => first.displayOrder - second.displayOrder || first.name.localeCompare(second.name))

  const resetGroupDragState = () => {
    setDraggedGroupId(null)
    setDropTargetGroupId(null)
  }

  const resetOptionDragState = () => {
    setDraggedOption(null)
    setDropTargetOptionId(null)
  }

  const reorderGroups = async (targetGroupId: string, sourceGroupId = draggedGroupId) => {
    if (!sourceGroupId || sourceGroupId === targetGroupId || reorderingOptions) {
      resetGroupDragState()
      return
    }

    const reorderedGroups = moveOrderedEntries(groups, sourceGroupId, targetGroupId)

    if (reorderedGroups === groups) {
      resetGroupDragState()
      return
    }

    setReorderingOptions(true)
    resetGroupDragState()

    try {
      const response = await reorderMenuOptionGroups(item.id, reorderedGroups.map((group) => group.id))
      menuToast.success(response.message)
      await onChanged()
    } catch (error) {
      menuToast.error('Could not reorder option groups', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
      await onChanged()
    } finally {
      setReorderingOptions(false)
    }
  }

  const reorderOptions = async (
    group: MenuOptionGroup,
    targetOptionId: string,
    sourceOption = draggedOption,
  ) => {
    if (
      !sourceOption ||
      sourceOption.groupId !== group.id ||
      sourceOption.optionId === targetOptionId ||
      reorderingOptions
    ) {
      resetOptionDragState()
      return
    }

    const orderedOptions = [...group.options]
      .sort((first, second) => first.displayOrder - second.displayOrder || first.name.localeCompare(second.name))
    const reorderedOptions = moveOrderedEntries(orderedOptions, sourceOption.optionId, targetOptionId)

    if (reorderedOptions === orderedOptions) {
      resetOptionDragState()
      return
    }

    setReorderingOptions(true)
    resetOptionDragState()

    try {
      const response = await reorderMenuOptions(
        item.id,
        group.id,
        reorderedOptions.map((option) => option.id),
      )
      menuToast.success(response.message)
      await onChanged()
    } catch (error) {
      menuToast.error('Could not reorder options', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
      await onChanged()
    } finally {
      setReorderingOptions(false)
    }
  }

  const moveGroupStep = async (groupId: string, direction: 'up' | 'down') => {
    if (reorderingOptions) return
    const currentIndex = groups.findIndex((group) => group.id === groupId)
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= groups.length) return

    await reorderGroups(groups[targetIndex].id, groupId)
  }

  const moveOptionStep = async (
    group: MenuOptionGroup,
    optionId: string,
    direction: 'up' | 'down',
  ) => {
    if (reorderingOptions) return
    const orderedOptions = [...group.options]
      .sort((first, second) => first.displayOrder - second.displayOrder || first.name.localeCompare(second.name))
    const currentIndex = orderedOptions.findIndex((option) => option.id === optionId)
    const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= orderedOptions.length) return

    await reorderOptions(group, orderedOptions[targetIndex].id, { groupId: group.id, optionId })
  }

  const archiveGroup = async (group: MenuOptionGroup) => {
    try {
      await archiveMenuOptionGroup(item.id, group.id)
      menuToast.success('Option group archived')
      await onChanged()
    } catch (error) {
      menuToast.error('Could not archive option group', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  const enableGroup = async (group: MenuOptionGroup) => {
    try {
      await updateMenuOptionGroup(item.id, group.id, {
        name: group.name,
        isRequired: group.isRequired,
        minSelections: group.minSelections,
        maxSelections: group.maxSelections,
        displayOrder: group.displayOrder,
        isActive: true,
      })
      menuToast.success('Option group restored')
      await onChanged()
    } catch (error) {
      menuToast.error('Could not restore option group', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  const deleteGroup = async (group: MenuOptionGroup) => {
    try {
      await deleteMenuOptionGroup(item.id, group.id)
      menuToast.success('Option group deleted')
      await onChanged()
    } catch (error) {
      menuToast.error('Could not delete option group', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  const archiveOption = async (group: MenuOptionGroup, option: MenuOption) => {
    try {
      await archiveMenuOption(item.id, group.id, option.id)
      menuToast.success('Option archived')
      await onChanged()
    } catch (error) {
      menuToast.error('Could not archive option', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  const enableOption = async (group: MenuOptionGroup, option: MenuOption) => {
    try {
      await updateMenuOption(item.id, group.id, option.id, {
        name: option.name,
        priceAdjustment: option.priceAdjustment,
        adjustmentType: option.adjustmentType,
        maxQuantity: option.maxQuantity,
        displayOrder: option.displayOrder,
        isAvailable: true,
        // This send carries every field, so leaving these out would blank the option's allergen
        // declaration as a side effect of restoring it.
        allergens: option.allergens ?? null,
        mayContainAllergens: option.mayContainAllergens ?? null,
        crossContactStatement: option.crossContactStatement ?? null,
      })
      menuToast.success('Option restored')
      await onChanged()
    } catch (error) {
      menuToast.error('Could not restore option', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  const deleteOption = async (group: MenuOptionGroup, option: MenuOption) => {
    try {
      await deleteMenuOption(item.id, group.id, option.id)
      menuToast.success('Option deleted')
      await onChanged()
    } catch (error) {
      menuToast.error('Could not delete option', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  return (
    <div className="catalog-option-editor" role="group" aria-label={`${item.name} option groups`}>
      <div className="catalog-option-tools">
        <h4>{groups.length ? 'Option groups' : 'No option groups yet'}</h4>
        <MenuOptionPresetPicker item={item} onSaved={onChanged} />
        <OptionGroupFormDialog item={item} onSaved={onChanged} />
      </div>
      <div className="catalog-option-group-list">
        {groups.map((group) => (
          <div
            key={group.id}
            className={[
              'catalog-option-group-card',
              group.isActive ? '' : 'is-inactive',
              groups.length > 1 ? 'is-draggable' : '',
              draggedGroupId === group.id ? 'is-dragging' : '',
              dropTargetGroupId === group.id ? 'is-drop-target' : '',
            ].filter(Boolean).join(' ')}
            onDragEnter={() => {
              if (draggedGroupId && draggedGroupId !== group.id) {
                setDropTargetGroupId(group.id)
              }
            }}
            onDragOver={(event) => {
              if (draggedGroupId) {
                event.preventDefault()
              }
            }}
            onDrop={(event) => {
              if (!draggedGroupId) {
                return
              }

              event.preventDefault()
              void reorderGroups(group.id)
            }}
          >
            <div className="catalog-option-group-header">
              <div className="catalog-option-group-title">
                <button
                  type="button"
                  className="catalog-option-drag-handle"
                  draggable={!reorderingOptions && groups.length > 1}
                  disabled={reorderingOptions || groups.length < 2}
                  title={groups.length < 2 ? 'Add another option group to reorder.' : 'Drag to reorder option groups.'}
                  aria-label={`Reorder ${group.name}`}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move'
                    setDraggedGroupId(group.id)
                  }}
                  onDragEnd={resetGroupDragState}
                >
                  <GripVertical size={12} />
                </button>
                <strong>{group.name}</strong>
                <span>{getSelectionRule(group)}</span>
                <Badge
                  variant="outline"
                  className={group.isRequired ? 'catalog-option-state-badge is-required' : 'catalog-option-state-badge is-optional'}
                >
                  {group.isRequired ? 'Required' : 'Optional'}
                </Badge>
                {!group.isActive && <Badge variant="destructive">Inactive</Badge>}
              </div>
              <div className="catalog-option-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="catalog-option-icon-button"
                  disabled={reorderingOptions || groups[0]?.id === group.id}
                  onClick={() => void moveGroupStep(group.id, 'up')}
                  aria-label={`Move ${group.name} up`}
                  title="Move option group up"
                >
                  <ArrowUp size={12} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="catalog-option-icon-button"
                  disabled={reorderingOptions || groups[groups.length - 1]?.id === group.id}
                  onClick={() => void moveGroupStep(group.id, 'down')}
                  aria-label={`Move ${group.name} down`}
                  title="Move option group down"
                >
                  <ArrowDown size={12} />
                </Button>
                <MenuOptionFormDialog item={item} group={group} onSaved={onChanged} />
                <OptionGroupFormDialog item={item} group={group} onSaved={onChanged} />
                {group.isActive ? (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button is-danger" title="Archive option group" aria-label={`Archive ${group.name}`}>
                        <Archive size={12} />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent className="catalog-confirm">
                      <AlertDialogHeader>
                        <AlertDialogTitle>Archive {group.name}?</AlertDialogTitle>
                        <AlertDialogDescription>This hides the group from future ordering. Existing order history keeps its snapshots.</AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction variant="destructive" onClick={() => void archiveGroup(group)}>Archive group</AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                ) : (
                  <>
                    <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button is-enable" title="Restore option group" aria-label={`Restore ${group.name}`} onClick={() => void enableGroup(group)}>
                      <RotateCcw size={12} />
                    </Button>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button is-danger" title="Delete option group" aria-label={`Delete ${group.name}`}>
                          <Trash2 size={12} />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent className="catalog-confirm">
                        <AlertDialogHeader>
                          <AlertDialogTitle>Delete {group.name}?</AlertDialogTitle>
                          <AlertDialogDescription>This permanently removes the group and its options from this menu item. Existing order history keeps its snapshots.</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>Cancel</AlertDialogCancel>
                          <AlertDialogAction variant="destructive" onClick={() => void deleteGroup(group)}>Delete group</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </>
                )}
              </div>
            </div>
            <div className="catalog-option-chip-list">
              {group.options
                .toSorted((first, second) => first.displayOrder - second.displayOrder || first.name.localeCompare(second.name))
                .map((option, optionIndex, orderedOptions) => (
                  <span
                    key={option.id}
                    className={[
                      'catalog-option-chip',
                      option.isAvailable ? '' : 'is-unavailable',
                      group.options.length > 1 ? 'is-draggable' : '',
                      draggedOption?.optionId === option.id ? 'is-dragging' : '',
                      dropTargetOptionId === option.id ? 'is-drop-target' : '',
                    ].filter(Boolean).join(' ')}
                    onDragEnter={(event) => {
                      event.stopPropagation()
                      if (draggedOption?.groupId === group.id && draggedOption.optionId !== option.id) {
                        setDropTargetOptionId(option.id)
                      }
                    }}
                    onDragOver={(event) => {
                      if (draggedOption?.groupId === group.id) {
                        event.preventDefault()
                        event.stopPropagation()
                      }
                    }}
                    onDrop={(event) => {
                      if (draggedOption?.groupId !== group.id) {
                        return
                      }

                      event.preventDefault()
                      event.stopPropagation()
                      void reorderOptions(group, option.id)
                    }}
                  >
                    <button
                      type="button"
                      className="catalog-option-drag-handle"
                      draggable={!reorderingOptions && group.options.length > 1}
                      disabled={reorderingOptions || group.options.length < 2}
                      title={group.options.length < 2 ? 'Add another option to reorder.' : 'Drag to reorder options.'}
                      aria-label={`Reorder ${option.name}`}
                      onDragStart={(event) => {
                        event.stopPropagation()
                        event.dataTransfer.effectAllowed = 'move'
                        setDraggedOption({ groupId: group.id, optionId: option.id })
                      }}
                      onDragEnd={(event) => {
                        event.stopPropagation()
                        resetOptionDragState()
                      }}
                    >
                      <GripVertical size={11} />
                    </button>
                    <span className="catalog-option-chip-copy">
                      <strong>{option.name}</strong>
                      <small className="catalog-option-price" data-kind={option.adjustmentType}>{getAdjustmentLabel(option, money)}</small>
                      {option.maxQuantity > 1 && <small>max {option.maxQuantity}</small>}
                      {!option.isAvailable && <small className="catalog-option-hidden">Hidden</small>}
                    </span>
                    <span className="catalog-option-chip-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="catalog-option-icon-button"
                        disabled={reorderingOptions || optionIndex === 0}
                        onClick={() => void moveOptionStep(group, option.id, 'up')}
                        aria-label={`Move ${option.name} up`}
                        title="Move option up"
                      >
                        <ArrowUp size={11} />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="catalog-option-icon-button"
                        disabled={reorderingOptions || optionIndex === orderedOptions.length - 1}
                        onClick={() => void moveOptionStep(group, option.id, 'down')}
                        aria-label={`Move ${option.name} down`}
                        title="Move option down"
                      >
                        <ArrowDown size={11} />
                      </Button>
                      <MenuOptionFormDialog item={item} group={group} option={option} onSaved={onChanged} />
                      {option.isAvailable ? (
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button is-danger" title="Archive option" aria-label={`Archive ${option.name}`}>
                              <Archive size={12} />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent className="catalog-confirm">
                            <AlertDialogHeader>
                              <AlertDialogTitle>Archive {option.name}?</AlertDialogTitle>
                              <AlertDialogDescription>This hides the option from future ordering while preserving historical order snapshots.</AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction variant="destructive" onClick={() => void archiveOption(group, option)}>Archive option</AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      ) : (
                        <>
                          <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button is-enable" title="Restore option" aria-label={`Restore ${option.name}`} onClick={() => void enableOption(group, option)}>
                            <RotateCcw size={12} />
                          </Button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button type="button" variant="ghost" size="icon" className="catalog-option-icon-button is-danger" title="Delete option" aria-label={`Delete ${option.name}`}>
                                <Trash2 size={12} />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent className="catalog-confirm">
                              <AlertDialogHeader>
                                <AlertDialogTitle>Delete {option.name}?</AlertDialogTitle>
                                <AlertDialogDescription>This permanently removes the option from this menu item. Existing order history keeps its snapshots.</AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction variant="destructive" onClick={() => void deleteOption(group, option)}>Delete option</AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </>
                      )}
                    </span>
                  </span>
                ))}
              {group.options.length === 0 && <span className="catalog-option-empty">No options in this group</span>}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
