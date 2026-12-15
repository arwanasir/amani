import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

/**
 * Browser client. Uses the PUBLISHABLE key only (safe to expose).
 * Never put the secret key in any VITE_ variable: those end up in the bundle.
 * Null when the env vars are missing, so the app can show a clear message.
 */
export const supabase = url && key ? createClient(url, key) : null
