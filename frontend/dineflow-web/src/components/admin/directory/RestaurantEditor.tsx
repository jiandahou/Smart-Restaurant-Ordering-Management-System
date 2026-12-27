import { useEffect, useMemo, useState, type HTMLAttributes } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { Building2, CalendarClock, CircleCheck, ChevronsUpDown, CreditCard, Download, ImageIcon, RefreshCw, SlidersHorizontal, TriangleAlert } from 'lucide-react'
import { useForm, useWatch, type FieldErrors } from 'react-hook-form'
import { getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'
import { toast } from 'sonner'
import { z } from 'zod'
import { createRestaurant, previewStripeBusinessProfileImport, updateRestaurant, type Restaurant, type RestaurantRequest, type StripeBusinessProfileImport, type StripeBusinessProfileImportField } from '@/api/auth'
import { countryOptions, currencyOptions, getCountryDefaults, getTimezoneOptions, inferCountryCode, normalizeCountryCode, timezoneBelongsToCountry, type CurrencyOption, type TimezoneOption } from '@/lib/localeOptions'
import { abnDigitCount, isValidAbn, normalizeAbn } from '@/lib/abn'
import { resolvePublicAssetUrl } from '@/api/publicMenu'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { createDefaultOpeningHours, openingHoursDaySchema, parseOpeningHoursJson, parseSpecialOpeningDaysJson, serializeOpeningHours, serializeSpecialOpeningDays, specialOpeningDaySchema, OpeningHoursEditor } from '@/components/restaurant/openingHours'
import { formatDate } from './directoryDate'

const restaurantSchema = z.object({
  name: z.string().trim().min(2, 'Restaurant name must be at least 2 characters.').max(120),
  address: z.string().trim().min(5, 'Enter the restaurant address.').max(300),
  phoneCountryCode: z.string().length(2, 'Select a dialing country.'),
  phoneNationalNumber: z
    .string()
    .trim()
    .min(6, 'Enter a valid phone number.')
    .max(24)
    .regex(/^[()\-\s\d]+$/, 'Use digits and standard phone symbols only.'),
  legalBusinessName: z.string().trim().min(2, 'Enter the registered legal business name.').max(160),
  abn: z.string().trim().superRefine((value, context) => {
    // Length alone let 12345678901 through, and it reached a live restaurant record.
    if (normalizeAbn(value).length !== abnDigitCount) {
      context.addIssue({ code: 'custom', message: 'ABN must contain 11 digits.' })
      return
    }

    if (!isValidAbn(value)) {
      context.addIssue({
        code: 'custom',
        message: 'That ABN is not valid — its check digits do not match. Confirm it on the Australian Business Register.',
      })
    }
  }),
  gstRegistered: z.boolean(),
  pricesIncludeGst: z.boolean(),
  businessContactEmail: z.email('Enter a valid business email.'),
  refundContactEmail: z.email('Enter a valid refund contact email.'),
  customerSurchargeNotice: z.string().trim().max(300).optional(),
  countryCode: z.string().length(2, 'Select a country.'),
  timezone: z.string().min(1, 'Select a timezone.'),
  currency: z.string().length(3, 'Select a currency.'),
  imageUrl: z
    .string()
    .trim()
    .max(2048, 'Image URL must be 2048 characters or fewer.')
    .refine(
      (value) => value === '' || value.startsWith('/') || /^https?:\/\//i.test(value),
      'Use an http(s) URL or an app-relative path starting with /.',
    ),
  paymentPolicy: z.enum(['PrepayRequired', 'PayAtCounterAllowed']),
  isActive: z.boolean(),
  acceptingOrders: z.boolean(),
  openingHours: z.array(openingHoursDaySchema).length(7, 'Set opening hours for all seven days.'),
  specialOpeningDays: z.array(specialOpeningDaySchema),
}).superRefine((values, context) => {
  const countryCode = getSupportedPhoneCountryCode(values.phoneCountryCode)
  const parsedPhone = parsePhoneNumberFromString(cleanNationalPhoneInput(values.phoneNationalNumber), countryCode)

  if (!parsedPhone?.isValid()) {
    context.addIssue({
      code: 'custom',
      path: ['phoneNationalNumber'],
      message: 'Enter a valid phone number for the selected dialing country.',
    })
  }
})

type RestaurantFormValues = z.infer<typeof restaurantSchema>
type RestaurantFormTab = 'basic' | 'business' | 'advanced' | 'hours'
function createEmptyRestaurant(): RestaurantFormValues {
  return {
    name: '',
    address: '',
    phoneCountryCode: 'AU',
    phoneNationalNumber: '',
    legalBusinessName: '',
    abn: '',
    gstRegistered: false,
    pricesIncludeGst: true,
    businessContactEmail: '',
    refundContactEmail: '',
    customerSurchargeNotice: '',
    countryCode: 'AU',
    timezone: 'Australia/Adelaide',
    currency: 'AUD',
    imageUrl: '',
    paymentPolicy: 'PayAtCounterAllowed',
    isActive: true,
    acceptingOrders: true,
    openingHours: createDefaultOpeningHours(),
    specialOpeningDays: [],
  }
}



function toPayload(values: RestaurantFormValues): RestaurantRequest {
  return {
    name: values.name.trim(),
    address: values.address.trim(),
    phone: formatPhoneForPayload(values.phoneCountryCode, values.phoneNationalNumber),
    legalBusinessName: values.legalBusinessName.trim(),
    abn: normalizeAbn(values.abn),
    gstRegistered: values.gstRegistered,
    pricesIncludeGst: values.pricesIncludeGst,
    businessContactEmail: values.businessContactEmail.trim(),
    refundContactEmail: values.refundContactEmail.trim(),
    customerSurchargeNotice: values.customerSurchargeNotice?.trim() || null,
    countryCode: normalizeCountryCode(values.countryCode),
    timezone: values.timezone,
    currency: values.currency,
    imageUrl: values.imageUrl.trim() || null,
    paymentPolicy: values.paymentPolicy,
    isActive: values.isActive,
    acceptingOrders: values.acceptingOrders,
    openingHoursJson: serializeOpeningHours(values.openingHours),
    specialOpeningDaysJson: serializeSpecialOpeningDays(values.specialOpeningDays),
  }
}

type RestaurantFormDialogProps = {
  onClose: () => void
  restaurant?: Restaurant
  onSaved: () => Promise<void> | void
}

type LocaleOption = {
  value: string
  label: string
  description?: string
  flagCountryCode?: string
  meta?: string
  searchValue: string
}

type LocaleComboboxProps = {
  value: string
  options: LocaleOption[]
  placeholder: string
  searchPlaceholder: string
  emptyMessage: string
  onChange: (value: string) => void
}

function CountryFlag({ countryCode }: { countryCode: string }) {
  return <span className={`country-flag fi fi-${countryCode.toLowerCase()}`} aria-hidden="true" />
}

type PhoneCountryOption = {
  code: CountryCode
  name: string
  dialCode: string
  searchValue: string
}

const defaultPhoneCountryCode: CountryCode = 'AU'

function getSupportedPhoneCountryCode(countryCode: string | null | undefined): CountryCode {
  const normalizedCountryCode = normalizeCountryCode(countryCode)
  return isSupportedCountry(normalizedCountryCode as CountryCode)
    ? (normalizedCountryCode as CountryCode)
    : defaultPhoneCountryCode
}

function getPhoneCallingCode(countryCode: string | null | undefined) {
  return getCountryCallingCode(getSupportedPhoneCountryCode(countryCode))
}

function cleanNationalPhoneInput(value: string) {
  return value.replace(/[^\d()\-\s]/g, '')
}

function splitPhoneForForm(phone: string | null | undefined, fallbackCountryCode: string | null | undefined) {
  const fallbackPhoneCountryCode = getSupportedPhoneCountryCode(fallbackCountryCode)
  const trimmedPhone = phone?.trim() ?? ''

  if (!trimmedPhone) {
    return {
      phoneCountryCode: fallbackPhoneCountryCode,
      phoneNationalNumber: '',
    }
  }

  const parsedPhone = parsePhoneNumberFromString(trimmedPhone, fallbackPhoneCountryCode)
  if (parsedPhone?.country) {
    return {
      phoneCountryCode: parsedPhone.country,
      phoneNationalNumber: parsedPhone.formatNational(),
    }
  }

  const fallbackCallingCode = getPhoneCallingCode(fallbackPhoneCountryCode)

  return {
    phoneCountryCode: fallbackPhoneCountryCode,
    phoneNationalNumber: cleanNationalPhoneInput(
      trimmedPhone
        .replace(new RegExp(`^\\+?${fallbackCallingCode}\\s*`), '')
        .replace(/^\+/, ''),
    ).trim(),
  }
}

function formatPhoneForPayload(countryCode: string, nationalNumber: string) {
  const phoneCountryCode = getSupportedPhoneCountryCode(countryCode)
  const cleanedNationalNumber = cleanNationalPhoneInput(nationalNumber).trim()
  const parsedNationalPhone = parsePhoneNumberFromString(cleanedNationalNumber, phoneCountryCode)

  if (parsedNationalPhone?.isValid()) {
    return parsedNationalPhone.formatInternational()
  }

  const rawInternationalNumber = `+${getPhoneCallingCode(phoneCountryCode)} ${cleanedNationalNumber}`
  const parsedPhone = parsePhoneNumberFromString(rawInternationalNumber, phoneCountryCode)

  if (!parsedPhone?.isValid()) {
    throw new Error('Enter a valid phone number for the selected dialing country.')
  }

  return parsedPhone.formatInternational()
}

function LocaleCombobox({
  value,
  options,
  placeholder,
  searchPlaceholder,
  emptyMessage,
  onChange,
}: LocaleComboboxProps) {
  const [open, setOpen] = useState(false)
  const selectedOption = options.find((option) => option.value === value)

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <FormControl>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="locale-combobox-trigger"
          >
            <span className="locale-combobox-selection">
              {selectedOption?.flagCountryCode ? <CountryFlag countryCode={selectedOption.flagCountryCode} /> : null}
              {selectedOption ? (
                <span className="locale-combobox-selected-copy">
                  <strong>{selectedOption.label}</strong>
                  {selectedOption.meta ? <small>{selectedOption.meta}</small> : null}
                </span>
              ) : (
                <strong>{placeholder}</strong>
              )}
            </span>
            <ChevronsUpDown size={16} />
          </Button>
        </FormControl>
      </PopoverTrigger>
      <PopoverContent aria-label={placeholder} className="locale-combobox-content" align="start" side="bottom" sideOffset={6}>
        <Command className="locale-combobox-command">
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList className="locale-combobox-list">
            <CommandEmpty>{emptyMessage}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.searchValue}
                  data-checked={option.value === value}
                  onSelect={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                >
                  <div className="locale-combobox-option-row">
                    {option.flagCountryCode ? <CountryFlag countryCode={option.flagCountryCode} /> : null}
                    <div className="locale-combobox-option">
                      <strong>{option.label}</strong>
                      {option.description ? <span>{option.description}</span> : null}
                      {option.meta ? <code>{option.meta}</code> : null}
                    </div>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function PhoneCountryCombobox({
  value,
  options,
  onChange,
}: {
  value: string
  options: PhoneCountryOption[]
  onChange: (countryCode: CountryCode) => void
}) {
  const [open, setOpen] = useState(false)
  const selectedOption = options.find((option) => option.code === value) ?? options[0]

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Phone dialing country"
          className="phone-country-trigger"
        >
          <span>
            <CountryFlag countryCode={selectedOption.code} />
            <strong>+{selectedOption.dialCode}</strong>
          </span>
          <ChevronsUpDown size={15} />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Phone dialing country" className="phone-country-content" align="start" side="bottom" sideOffset={6}>
        <Command className="locale-combobox-command">
          <CommandInput placeholder="Search country or dial code..." />
          <CommandList className="phone-country-list">
            <CommandEmpty>No dialing countries found.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.code}
                  value={option.searchValue}
                  data-checked={option.code === selectedOption.code}
                  onSelect={() => {
                    onChange(option.code)
                    setOpen(false)
                  }}
                >
                  <div className="phone-country-option">
                    <CountryFlag countryCode={option.code} />
                    <div>
                      <strong>{option.name}</strong>
                      <span>{option.code} - +{option.dialCode}</span>
                    </div>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function InternationalPhoneInput({
  countryCode,
  nationalNumber,
  options,
  onCountryChange,
  onNationalNumberChange,
  onBlur,
  className,
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  ...containerProps
}: {
  countryCode: string
  nationalNumber: string
  options: PhoneCountryOption[]
  onCountryChange: (countryCode: CountryCode) => void
  onNationalNumberChange: (value: string) => void
  onBlur?: () => void
} & HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...containerProps}
      className={['international-phone-input', className].filter(Boolean).join(' ')}
    >
      <PhoneCountryCombobox value={countryCode} options={options} onChange={onCountryChange} />
      <Input
        id={id}
        type="tel"
        inputMode="tel"
        value={nationalNumber}
        placeholder="412 345 678"
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        onBlur={onBlur}
        onChange={(event) => onNationalNumberChange(cleanNationalPhoneInput(event.target.value))}
      />
    </div>
  )
}


export function RestaurantEditor({ restaurant, onSaved, onClose }: RestaurantFormDialogProps) {
  const [discardDialogOpen, setDiscardDialogOpen] = useState(false)
  const [stripeImportOpen, setStripeImportOpen] = useState(false)
  const [stripeImportLoading, setStripeImportLoading] = useState(false)
  const [stripeImportError, setStripeImportError] = useState<string | null>(null)
  const [stripeImportPreview, setStripeImportPreview] = useState<StripeBusinessProfileImport | null>(null)
  const [selectedStripeFields, setSelectedStripeFields] = useState<Set<StripeBusinessProfileImportField>>(new Set())
  const [failedImagePreviewUrl, setFailedImagePreviewUrl] = useState('')
  const [formTab, setFormTab] = useState<RestaurantFormTab>('basic')
  const editing = Boolean(restaurant)
  const timezoneOptions = useMemo(() => getTimezoneOptions(), [])
  const form = useForm<RestaurantFormValues>({
    resolver: zodResolver(restaurantSchema),
    defaultValues: createEmptyRestaurant(),
  })
  const selectedCountryCode = useWatch({ control: form.control, name: 'countryCode' })
  const selectedPhoneCountryCode = useWatch({ control: form.control, name: 'phoneCountryCode' })
  const imageUrl = useWatch({ control: form.control, name: 'imageUrl' })
  const { isDirty, isSubmitting } = form.formState

  useEffect(() => {
    const restaurantCountryCode = restaurant?.countryCode || inferCountryCode(restaurant?.currency, restaurant?.timezone)
    const restaurantPhone = splitPhoneForForm(restaurant?.phone, restaurantCountryCode)

    form.reset(
      restaurant
        ? {
            name: restaurant.name,
            address: restaurant.address,
            phoneCountryCode: restaurantPhone.phoneCountryCode,
            phoneNationalNumber: restaurantPhone.phoneNationalNumber,
            legalBusinessName: restaurant.legalBusinessName,
            abn: restaurant.abn ?? '',
            gstRegistered: restaurant.gstRegistered,
            pricesIncludeGst: restaurant.pricesIncludeGst,
            businessContactEmail: restaurant.businessContactEmail,
            refundContactEmail: restaurant.refundContactEmail,
            customerSurchargeNotice: restaurant.customerSurchargeNotice ?? '',
            countryCode: restaurantCountryCode,
            timezone: restaurant.timezone,
            currency: restaurant.currency,
            imageUrl: restaurant.imageUrl ?? '',
            paymentPolicy: restaurant.paymentPolicy,
            isActive: restaurant.isActive,
            acceptingOrders: restaurant.acceptingOrders,
            openingHours: parseOpeningHoursJson(restaurant.openingHoursJson),
            specialOpeningDays: parseSpecialOpeningDaysJson(restaurant.specialOpeningDaysJson),
          }
        : createEmptyRestaurant(),
    )
  }, [form, restaurant])

  const countryComboboxOptions = useMemo<LocaleOption[]>(
    () =>
      countryOptions.map((country) => ({
        value: country.code,
        label: `${country.name} (${country.code})`,
        description: `${country.defaultCurrency} - ${country.defaultTimezone}`,
        flagCountryCode: country.code,
        searchValue: `${country.name} ${country.code} ${country.defaultCurrency} ${country.defaultTimezone}`,
      })),
    [],
  )

  const phoneCountryOptions = useMemo<PhoneCountryOption[]>(
    () =>
      countryOptions
        .filter((country) => isSupportedCountry(country.code as CountryCode))
        .map((country) => ({
          code: country.code as CountryCode,
          name: country.name,
          dialCode: getCountryCallingCode(country.code as CountryCode),
          searchValue: `${country.name} ${country.code} +${getCountryCallingCode(country.code as CountryCode)}`,
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    [],
  )

  const currencyComboboxOptions = useMemo<LocaleOption[]>(
    () =>
      currencyOptions.map((currency: CurrencyOption) => ({
        value: currency.code,
        label: `${currency.code} - ${currency.name}`,
        searchValue: `${currency.code} ${currency.name}`,
      })),
    [],
  )

  const timezoneComboboxOptions = useMemo<LocaleOption[]>(() => {
    const normalizedCountryCode = normalizeCountryCode(selectedCountryCode)

    return [...timezoneOptions]
      .sort((left, right) => {
        const leftRecommended = timezoneBelongsToCountry(left, normalizedCountryCode) ? 0 : 1
        const rightRecommended = timezoneBelongsToCountry(right, normalizedCountryCode) ? 0 : 1

        return leftRecommended - rightRecommended || left.value.localeCompare(right.value)
      })
      .map((timezone: TimezoneOption) => {
        const countryCodes = timezone.countryCodes?.join(', ') ?? timezone.countryCode

        return {
          value: timezone.value,
          label: timezone.label,
          description: timezoneBelongsToCountry(timezone, normalizedCountryCode) ? 'Recommended for selected country' : undefined,
          meta: countryCodes,
          searchValue: `${timezone.value} ${countryCodes ?? ''}`,
        }
      })
  }, [selectedCountryCode, timezoneOptions])

  const applyCountryDefaults = (countryCode: string, force = false) => {
    const nextDefaults = getCountryDefaults(countryCode)

    if (force || !form.getValues('currency')) {
      form.setValue('currency', nextDefaults.defaultCurrency, { shouldDirty: true, shouldValidate: true })
    }

    if (force || !form.getValues('timezone')) {
      form.setValue('timezone', nextDefaults.defaultTimezone, { shouldDirty: true, shouldValidate: true })
    }
  }

  const handleCountryChange = (nextCountryCode: string) => {
    const previousCountryCode = form.getValues('countryCode')
    const previousDefaults = getCountryDefaults(previousCountryCode)
    const currentCurrency = form.getValues('currency')
    const currentTimezone = form.getValues('timezone')
    const nextDefaults = getCountryDefaults(nextCountryCode)

    form.setValue('countryCode', nextCountryCode, { shouldDirty: true, shouldValidate: true })

    if (!currentCurrency || currentCurrency === previousDefaults.defaultCurrency) {
      form.setValue('currency', nextDefaults.defaultCurrency, { shouldDirty: true, shouldValidate: true })
    }

    if (!currentTimezone || currentTimezone === previousDefaults.defaultTimezone) {
      form.setValue('timezone', nextDefaults.defaultTimezone, { shouldDirty: true, shouldValidate: true })
    }
  }

  const stripeAbnImported = stripeImportPreview?.taxIdStatus === 'Imported'

  const getStripeImportCurrentValue = (field: StripeBusinessProfileImportField) => {
    switch (field) {
      case 'name':
      case 'legalBusinessName':
      case 'abn':
      case 'address':
      case 'businessContactEmail':
      case 'refundContactEmail':
      case 'countryCode':
      case 'currency':
        return form.getValues(field)?.trim() ?? ''
      case 'phone': {
        const nationalNumber = form.getValues('phoneNationalNumber').trim()
        if (!nationalNumber) return ''

        try {
          return formatPhoneForPayload(form.getValues('phoneCountryCode'), nationalNumber)
        } catch {
          return nationalNumber
        }
      }
    }
  }

  const handleOpenStripeImport = async () => {
    if (!restaurant) return

    setStripeImportOpen(true)
    setStripeImportLoading(true)
    setStripeImportError(null)
    setStripeImportPreview(null)
    setSelectedStripeFields(new Set())

    try {
      const preview = await previewStripeBusinessProfileImport(restaurant.id)
      setStripeImportPreview(preview)
      setSelectedStripeFields(new Set(
        preview.suggestions
          .filter((suggestion) => !getStripeImportCurrentValue(suggestion.field))
          .map((suggestion) => suggestion.field),
      ))
    } catch (error) {
      setStripeImportError(error instanceof Error ? error.message : 'Stripe business details could not be loaded.')
    } finally {
      setStripeImportLoading(false)
    }
  }

  const toggleStripeImportField = (field: StripeBusinessProfileImportField, checked: boolean) => {
    setSelectedStripeFields((current) => {
      const next = new Set(current)
      if (checked) next.add(field)
      else next.delete(field)
      return next
    })
  }

  const applyStripeImport = () => {
    if (!stripeImportPreview) return

    for (const suggestion of stripeImportPreview.suggestions) {
      if (!selectedStripeFields.has(suggestion.field)) continue

      switch (suggestion.field) {
        case 'phone': {
          const suggestedCountry = stripeImportPreview.suggestions
            .find((item) => item.field === 'countryCode')?.value
          const phone = splitPhoneForForm(
            suggestion.value,
            suggestedCountry || form.getValues('countryCode'),
          )
          form.setValue('phoneCountryCode', phone.phoneCountryCode, { shouldDirty: true, shouldValidate: true })
          form.setValue('phoneNationalNumber', phone.phoneNationalNumber, { shouldDirty: true, shouldValidate: true })
          break
        }
        case 'abn':
          form.setValue('abn', suggestion.value.replace(/\D/g, ''), { shouldDirty: true, shouldValidate: true })
          break
        case 'countryCode':
          form.setValue('countryCode', normalizeCountryCode(suggestion.value), { shouldDirty: true, shouldValidate: true })
          break
        case 'currency':
          form.setValue('currency', suggestion.value.toUpperCase(), { shouldDirty: true, shouldValidate: true })
          break
        default:
          form.setValue(suggestion.field, suggestion.value, { shouldDirty: true, shouldValidate: true })
      }
    }

    setFormTab('business')
    setStripeImportOpen(false)
    toast.success('Stripe suggestions applied', {
      description: 'Review the imported values, then select Save changes to update the restaurant.',
    })
  }

  const handleSubmit = async (values: RestaurantFormValues) => {
    try {
      if (restaurant) {
        const response = await updateRestaurant(restaurant.id, toPayload(values))
        toast.success('Restaurant updated', { description: response.message })
      } else {
        await createRestaurant(toPayload(values))
        toast.success('Restaurant created')
      }

      onClose()
      await onSaved()
    } catch (error) {
      toast.error(editing ? 'Could not update restaurant' : 'Could not create restaurant', {
        description: error instanceof Error ? error.message : 'The request failed.',
      })
    }
  }

  const handleInvalidSubmit = (errors: FieldErrors<RestaurantFormValues>) => {
    const first = Object.keys(errors)[0] as keyof RestaurantFormValues
    if (['legalBusinessName', 'abn', 'businessContactEmail', 'refundContactEmail', 'customerSurchargeNotice'].includes(first)) {
      setFormTab('business')
    } else if (first === 'openingHours' || first === 'specialOpeningDays') {
      setFormTab('hours')
    } else if (['paymentPolicy', 'isActive', 'acceptingOrders'].includes(first)) {
      setFormTab('advanced')
    } else {
      setFormTab('basic')
    }
    requestAnimationFrame(() => form.setFocus(first))
  }

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (nextOpen || isSubmitting) return
    if (isDirty) setDiscardDialogOpen(true)
    else onClose()
  }

  return (
    <>
      <Dialog open onOpenChange={handleDialogOpenChange}>
        <DialogContent className="venue-editor" showCloseButton={!isSubmitting}>
          <DialogHeader>
            <DialogTitle>{editing ? 'Edit restaurant' : 'Create restaurant'}</DialogTitle>
            <DialogDescription>{restaurant?.name ?? 'Set up the restaurant profile, payment policy and opening hours.'}</DialogDescription>
          </DialogHeader>
          <Form {...form}>
            <form className="restaurant-form" noValidate onSubmit={form.handleSubmit(handleSubmit, handleInvalidSubmit)}>
              <Tabs value={formTab} onValueChange={(value) => setFormTab(value as RestaurantFormTab)} className="restaurant-form-tabs">
                <TabsList className="restaurant-form-tabs-list" aria-label="Restaurant form sections">
                  <TabsTrigger value="basic"><Building2 />Profile</TabsTrigger>
                  <TabsTrigger value="business"><CreditCard />Business</TabsTrigger>
                  <TabsTrigger value="advanced"><SlidersHorizontal />Ordering</TabsTrigger>
                  <TabsTrigger value="hours"><CalendarClock />Hours</TabsTrigger>
                </TabsList>
                <TabsContent value="basic" className="restaurant-form-tab-panel">
                  <div className="restaurant-form-grid restaurant-form-core-grid">
                    <FormField
                      control={form.control}
                      name="name"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-wide">
                          <FormLabel>Restaurant name</FormLabel>
                          <FormControl>
                            <Input placeholder="DineFlow Central" {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="phoneNationalNumber"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-stack-top restaurant-phone-field">
                          <FormLabel>Phone</FormLabel>
                          <FormControl>
                            <InternationalPhoneInput
                              countryCode={selectedPhoneCountryCode}
                              nationalNumber={field.value}
                              options={phoneCountryOptions}
                              onCountryChange={(countryCode) => {
                                form.setValue('phoneCountryCode', countryCode, { shouldDirty: true, shouldValidate: true })
                              }}
                              onNationalNumberChange={field.onChange}
                              onBlur={field.onBlur}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="countryCode"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-stack-top">
                          <FormLabel>Country</FormLabel>
                          <LocaleCombobox
                            value={field.value}
                            options={countryComboboxOptions}
                            placeholder="Select country"
                            searchPlaceholder="Search countries..."
                            emptyMessage="No countries found."
                            onChange={handleCountryChange}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="locale-defaults-button"
                            onClick={() => applyCountryDefaults(form.getValues('countryCode'), true)}
                          >
                            Apply country defaults
                          </Button>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="currency"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Currency</FormLabel>
                          <LocaleCombobox
                            value={field.value}
                            options={currencyComboboxOptions}
                            placeholder="Select currency"
                            searchPlaceholder="Search currencies..."
                            emptyMessage="No currencies found."
                            onChange={field.onChange}
                          />
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="timezone"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-wide">
                          <FormLabel>Timezone</FormLabel>
                          <LocaleCombobox
                            value={field.value}
                            options={timezoneComboboxOptions}
                            placeholder="Select timezone"
                            searchPlaceholder="Search timezones..."
                            emptyMessage="No timezones found."
                            onChange={field.onChange}
                          />
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="address"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-wide">
                          <FormLabel>Address</FormLabel>
                          <FormControl>
                            <Textarea rows={2} placeholder="123 King William Street, Adelaide SA 5000" {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="imageUrl"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-wide">
                          <FormLabel className="inline-flex items-center gap-2">
                            <ImageIcon size={14} />
                            Restaurant image URL
                          </FormLabel>
                          <FormControl>
                            <Input
                              placeholder="/seed-menu/veg-spring-rolls.svg or https://..."
                              {...field}
                              onChange={(event) => {
                                field.onChange(event)
                              }}
                            />
                          </FormControl>
                          <p className="text-xs text-muted-foreground">
                            Used as the public ordering hero image. Leave blank to use the default gradient card.
                          </p>
                          {imageUrl.trim() && failedImagePreviewUrl !== imageUrl ? (
                            <div className="restaurant-image-preview">
                              <img
                                src={resolvePublicAssetUrl(imageUrl) ?? undefined}
                                alt="Restaurant image preview"
                                onError={() => setFailedImagePreviewUrl(imageUrl)}
                              />
                              <span>Preview</span>
                            </div>
                          ) : imageUrl.trim() && failedImagePreviewUrl === imageUrl ? (
                            <p className="restaurant-image-preview-error" role="status">
                              This image could not be loaded. Check the URL or app-relative path.
                            </p>
                          ) : null}
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </TabsContent>
                <TabsContent value="business" className="restaurant-form-tab-panel">
                  {restaurant?.stripeConnectStatus && restaurant.stripeConnectStatus !== 'NotConnected' ? (
                    <div className="restaurant-stripe-import-banner">
                      <div>
                        <p>Connected Stripe business details</p>
                        <span>Review suggestions before saving.</span>
                      </div>
                      <Button type="button" variant="outline" size="sm" onClick={() => void handleOpenStripeImport()}>
                        <Download size={15} />
                        Import from Stripe
                      </Button>
                    </div>
                  ) : null}
                  <div className="restaurant-form-grid">
                    <FormField control={form.control} name="legalBusinessName" render={({ field }) => (
                      <FormItem><FormLabel>Legal business name</FormLabel><FormControl><Input placeholder="Example Hospitality Pty Ltd" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="abn" render={({ field }) => (
                      <FormItem><FormLabel>ABN</FormLabel><FormControl><Input inputMode="numeric" placeholder="11 digits" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="businessContactEmail" render={({ field }) => (
                      <FormItem><FormLabel>Business contact email</FormLabel><FormControl><Input type="email" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="refundContactEmail" render={({ field }) => (
                      <FormItem><FormLabel>Refund contact email</FormLabel><FormControl><Input type="email" {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="gstRegistered" render={({ field }) => (
                      <FormItem><div className="flex items-center justify-between rounded-lg border p-3"><FormLabel>GST registered</FormLabel><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl></div><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="pricesIncludeGst" render={({ field }) => (
                      <FormItem><div className="flex items-center justify-between rounded-lg border p-3"><FormLabel>Displayed prices include GST</FormLabel><FormControl><Switch checked={field.value} onCheckedChange={field.onChange} /></FormControl></div><FormMessage /></FormItem>
                    )} />
                    <FormField control={form.control} name="customerSurchargeNotice" render={({ field }) => (
                      <FormItem className="restaurant-form-wide"><FormLabel>Surcharge notice (disclosure only)</FormLabel><FormControl><Textarea placeholder="A surcharge of 10% applies on Sundays." {...field} /></FormControl><FormMessage /></FormItem>
                    )} />
                  </div>
                </TabsContent>
                <TabsContent value="advanced" className="restaurant-form-tab-panel">
                  <div className="restaurant-form-grid restaurant-advanced-grid">
                    <FormField
                      control={form.control}
                      name="acceptingOrders"
                      render={({ field }) => (
                        <FormItem className="restaurant-status-field restaurant-form-wide">
                          <div>
                            <FormLabel>Accepting orders</FormLabel>
                            <p>Pause incoming customer orders without deactivating the restaurant.</p>
                          </div>
                          <FormControl>
                            <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Accepting orders" />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="paymentPolicy"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-wide">
                          <FormLabel>Customer payment</FormLabel>
                          <Select value={field.value} onValueChange={field.onChange}>
                            <FormControl>
                              <SelectTrigger aria-label="Customer payment policy"><SelectValue placeholder="Select payment policy" /></SelectTrigger>
                            </FormControl>
                            <SelectContent position="popper">
                              <SelectItem value="PrepayRequired">Online payment required</SelectItem>
                              <SelectItem value="PayAtCounterAllowed">Online or pay at counter</SelectItem>
                            </SelectContent>
                          </Select>
                          <p className="text-xs text-muted-foreground">
                            This controls whether an unpaid counter order may enter the staff workflow.
                          </p>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="isActive"
                      render={({ field }) => (
                        <FormItem className="restaurant-status-field restaurant-form-wide">
                          <div>
                            <FormLabel>Operating status</FormLabel>
                            <p>Inactive restaurants remain available for historical records but cannot operate normally.</p>
                          </div>
                          <FormControl>
                            <Switch checked={field.value} onCheckedChange={field.onChange} aria-label="Restaurant active status" />
                          </FormControl>
                        </FormItem>
                      )}
                    />
                  </div>
                </TabsContent>
                <TabsContent value="hours" className="restaurant-form-tab-panel">
                  <div className="restaurant-form-grid">
                    <FormField
                      control={form.control}
                      name="openingHours"
                      render={({ field }) => (
                        <FormItem className="restaurant-form-wide">
                          <FormLabel className="inline-flex items-center gap-2">
                            <CalendarClock size={14} />
                            Opening hours
                          </FormLabel>
                          <OpeningHoursEditor value={field.value} onChange={field.onChange} />
                          <p className="text-xs text-muted-foreground">
                            Orders are blocked automatically outside these local restaurant hours.
                          </p>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                </TabsContent>
              </Tabs>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={isSubmitting} onClick={() => handleDialogOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? 'Saving restaurant' : editing ? 'Save changes' : 'Create restaurant'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
        </DialogContent>
      </Dialog>
      <Dialog open={stripeImportOpen} onOpenChange={setStripeImportOpen}>
        <DialogContent className="venue-import max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Import business details from Stripe</DialogTitle>
            <DialogDescription>
              Select the Stripe values to copy into the restaurant form. This preview never updates the restaurant by itself.
            </DialogDescription>
          </DialogHeader>

          {stripeImportLoading ? (
            <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <RefreshCw className="animate-spin" size={17} />
              Retrieving connected account details
            </div>
          ) : stripeImportError ? (
            <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
              <p className="font-medium text-destructive">Could not load Stripe business details</p>
              <p className="mt-1 text-sm text-muted-foreground">{stripeImportError}</p>
              <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void handleOpenStripeImport()}>
                <RefreshCw size={15} />
                Try again
              </Button>
            </div>
          ) : stripeImportPreview ? (
            <div className="space-y-4">
              <div
                className={`rounded-xl border p-3 text-sm ${
                  stripeAbnImported ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-amber-500/30 bg-amber-500/5'
                }`}
              >
                <div className="flex items-start gap-2">
                  {stripeAbnImported ? (
                    <CircleCheck className="mt-0.5 shrink-0 text-emerald-600" size={17} />
                  ) : (
                    <TriangleAlert className="mt-0.5 shrink-0 text-amber-600" size={17} />
                  )}
                  <div>
                    <p className="font-medium">
                      {stripeAbnImported
                        ? 'ABN came from Stripe — tax settings still need confirmation'
                        : 'Manual confirmation is still required'}
                    </p>
                    <p className="mt-1 text-muted-foreground">
                      {stripeAbnImported
                        ? 'Stripe returned the ABN registered on this connected account. Check that it matches the trading entity.'
                        : stripeImportPreview.taxIdProvided
                          ? 'Stripe confirms that a business tax ID was supplied, but it does not expose the complete ABN to DineFlow. Add the ABN to the connected account’s Stripe tax details so a future import can fill it in, or enter it here.'
                          : 'Stripe did not expose a complete ABN for this connected account, so enter it here.'}
                      {' '}GST registration, whether displayed prices include GST, surcharge disclosure, and refund policy are never inferred from Stripe — confirm them yourself.
                    </p>
                  </div>
                </div>
              </div>

              {stripeImportPreview.suggestions.length > 0 ? (
                <div className="space-y-2">
                  {stripeImportPreview.suggestions.map((suggestion) => {
                    const currentValue = getStripeImportCurrentValue(suggestion.field)
                    const alreadyMatches = currentValue.trim().toLocaleLowerCase()
                      === suggestion.value.trim().toLocaleLowerCase()

                    return (
                      <label
                        key={suggestion.field}
                        className={`grid gap-3 rounded-xl border p-3 sm:grid-cols-[auto_1fr_1fr] ${
                          alreadyMatches ? 'bg-muted/30' : 'cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="mt-1 size-4"
                          checked={selectedStripeFields.has(suggestion.field)}
                          disabled={alreadyMatches}
                          onChange={(event) => toggleStripeImportField(suggestion.field, event.target.checked)}
                          aria-label={`Import ${suggestion.label}`}
                        />
                        <div className="min-w-0">
                          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Current · {suggestion.label}</span>
                          <p className="mt-1 break-words text-sm font-medium">{currentValue || 'Blank'}</p>
                        </div>
                        <div className="min-w-0 rounded-lg bg-primary/5 p-2">
                          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Stripe suggestion</span>
                          <p className="mt-1 break-words text-sm font-medium">{suggestion.value}</p>
                          <p className="mt-1 text-xs text-muted-foreground">Source: {suggestion.source}</p>
                          {alreadyMatches ? <p className="mt-1 text-xs text-emerald-700">Already matches</p> : null}
                        </div>
                      </label>
                    )
                  })}
                </div>
              ) : (
                <div className="rounded-xl border p-4 text-sm text-muted-foreground">
                  Stripe did not return any business profile fields that can be imported.
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                Retrieved {formatDate(stripeImportPreview.retrievedAt)}. Applying values only changes this unsaved form.
              </p>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setStripeImportOpen(false)}>Cancel</Button>
            <Button
              type="button"
              disabled={!stripeImportPreview || selectedStripeFields.size === 0 || stripeImportLoading}
              onClick={applyStripeImport}
            >
              Apply {selectedStripeFields.size || ''} selected {selectedStripeFields.size === 1 ? 'field' : 'fields'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discardDialogOpen} onOpenChange={setDiscardDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your restaurant changes have not been saved. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDiscardDialogOpen(false)
                onClose()
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
