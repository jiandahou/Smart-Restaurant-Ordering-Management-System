import { toast } from 'sonner'

// The restaurant picker and refresh control live at the top of the screen.
// Replace repeated success notices instead of stacking them over the next action.
export const menuToast = {
  success: (message: string, options?: { description?: string }) =>
    toast.success(message, { ...options, id: 'menu-saved', duration: 2200, position: 'bottom-center', closeButton: true }),
  error: (message: string, options?: { description?: string }) =>
    toast.error(message, { ...options, position: 'bottom-center', closeButton: true }),
  info: (message: string, options?: { description?: string }) =>
    toast.info(message, { ...options, position: 'bottom-center', closeButton: true }),
}
