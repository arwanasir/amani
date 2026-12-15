import { supabase } from './supabase'

export type Profile = {
  roleType: string
  timezone: string
  workStart: string
  workEnd: string
  peakFocus: string
  tone: string
  dailyFocusGoalMin: number
  autonomy: string
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** Calls our Worker API with the signed-in user's access token. */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { data } = (await supabase?.auth.getSession()) ?? { data: null }
  const token = data?.session?.access_token
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed')
  return body as T
}

export const getProfile = () =>
  api<{ profile: Profile | null }>('/api/profile').then((r) => r.profile)

export const saveProfile = (p: Profile) =>
  api<{ ok: true }>('/api/profile', { method: 'PUT', body: JSON.stringify(p) })
