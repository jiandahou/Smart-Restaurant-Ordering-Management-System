import { useState } from 'react'
import { type Restaurant } from '@/api/auth'
import { getCountryOption } from '@/lib/localeOptions'
import { paymentOptionsLabel } from '@/lib/paymentOptionsLabel'
import { buildTakeawayPublicUrl } from '@/lib/publicUrls'
import { resolvePublicAssetUrl } from '@/api/publicMenu'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Pencil } from 'lucide-react'
import { formatDate } from './directoryDate'
import { PublicOrderingLink } from './PublicOrderingLink'
import { VenueHours, VenueMark } from './VenueCard'

export function VenueDetails({ restaurant, access, onClose, onEdit }: {
  restaurant: Restaurant
  access: boolean
  onClose: () => void
  onEdit: () => void
}) {
  const country = getCountryOption(restaurant.countryCode)
  const image = resolvePublicAssetUrl(restaurant.imageUrl)
  const fields = [
    ['Address', restaurant.address || 'No address'],
    ['Phone', restaurant.phone || 'No phone'],
    ['Timezone', restaurant.timezone],
    ['Country', country ? country.name + ' (' + country.code + ')' : restaurant.countryCode],
    ['Currency', restaurant.currency],
    ['Status', restaurant.isActive ? 'Active' : 'Inactive'],
    ['Payment', paymentOptionsLabel(restaurant)],
    ['Created', formatDate(restaurant.createdAt)],
    ['Last updated', restaurant.updatedAt ? formatDate(restaurant.updatedAt) : 'Not updated'],
    ['Menu image', restaurant.imageUrl ? 'Configured' : 'Default hero'],
    ['Restaurant ID', restaurant.id],
  ]
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="venue-dialog">
        <DialogHeader>
          <DialogTitle>{restaurant.name}{access && ' public access'}</DialogTitle>
          <DialogDescription>{access ? 'Use this link or QR code for takeaway and general ordering.' : 'Restaurant profile'}</DialogDescription>
        </DialogHeader>
        <div className="venue-dialog-body" role="region" tabIndex={0} aria-label={restaurant.name + ' details'}>
          {!access && <>
            <div className="venue-profile-actions">
              {!image && <VenueMark restaurant={restaurant} />}
              <VenueHours restaurant={restaurant} />
              <Button variant="outline" size="sm" onClick={onEdit}><Pencil />Edit restaurant</Button>
            </div>
            {image && <img src={image} alt={restaurant.name + ' restaurant image'} />}
            <dl className="venue-facts">
              {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </>}
          <PublicOrderingLink title={restaurant.name + ' takeaway menu'} url={buildTakeawayPublicUrl(restaurant.id)} />
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function RestaurantDeleteAction({
  restaurant,
  onDelete,
  onClose,
}: {
  restaurant: Restaurant
  onClose: () => void
  onDelete: (restaurant: Restaurant) => Promise<void>
}) {
  const [confirmation, setConfirmation] = useState('')
  const [deleting, setDeleting] = useState(false)
  const matchesRestaurantName = confirmation.trim() === restaurant.name

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !deleting) onClose() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {restaurant.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This permanently removes the restaurant and may fail while related records still depend on it.
            Consider making the restaurant inactive instead if its history must remain available.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="restaurant-delete-confirmation">
          <label htmlFor={`delete-restaurant-${restaurant.id}`}>
            Type <strong>{restaurant.name}</strong> to confirm
          </label>
          <Input
            id={`delete-restaurant-${restaurant.id}`}
            value={confirmation}
            autoComplete="off"
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!matchesRestaurantName || deleting}
            onClick={(event) => {
              event.preventDefault()
              setDeleting(true)
              void onDelete(restaurant).finally(() => setDeleting(false))
            }}
          >
            {deleting ? 'Deleting restaurant' : 'Delete permanently'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
