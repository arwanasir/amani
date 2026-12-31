import { supabase } from './supabase'

export type Profile = {
  /** What Amani calls the user. Set in the chat. */
  displayName?: string | null
  roleType: string
  timezone: string
  workStart: string
  workEnd: string
  peakFocus: string
  tone: string
  dailyFocusGoalMin: number
  autonomy: string
  /** Websites to block while a focus session is running (bare domains). */
  blockedSites: string[]
  /** Most nudges Amani may send per day (0 = none). Reminders you ask for do not count. */
  maxNudgesPerDay?: number
  waterEveryMin?: number
}

export class ApiError extends Error {
  status: number
  /** Short machine code from the API, e.g. daily_limit. */
  code: string
  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.status = status
    this.code = code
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
  if (!res.ok) throw new ApiError(res.status, body.error ?? 'request_failed', body.message)
  return body as T
}

export const getProfile = () =>
  api<{ profile: Profile | null }>('/api/profile').then((r) => r.profile)

export const saveProfile = (p: Profile) =>
  api<{ ok: true }>('/api/profile', { method: 'PUT', body: JSON.stringify(p) })

export const saveTimezone = (timezone: string) =>
  api<{ ok: true }>('/api/profile/timezone', { method: 'PUT', body: JSON.stringify({ timezone }) })

export type Block = {
  kind: 'task' | 'break' | 'commitment'
  taskId: string | null
  title: string
  startsAt: string
  endsAt: string
}
export type Plan = {
  id: string
  day: string
  status: 'proposed' | 'approved'
  flagged: boolean
  explanation: string | null
}
export type Unscheduled = { taskId: string; title: string; remainingMin: number }
export type CurrentPlan = {
  day: string
  plan: Plan | null
  /** True when an approved plan exists for the day (a proposed plan is then a re-plan). */
  hasApproved?: boolean
  blocks?: Block[]
  unscheduled?: Unscheduled[]
}

export const getCurrentPlan = () => api<CurrentPlan>('/api/plans/current')

export type DayResponse =
  | { plan: Plan; blocks: Block[]; unscheduled: Unscheduled[] }
  | { outOfScope: { category: string; message: string } }
  | { noTasks: true; message: string }

export const planDay = (text: string) =>
  api<DayResponse>('/api/day', { method: 'POST', body: JSON.stringify({ text }) })

export const decidePlan = (id: string, action: 'approve' | 'reject') =>
  api<{ ok: true }>(`/api/plans/${id}/${action}`, { method: 'POST' })

export type Commitment = {
  id: string
  title: string
  daysOfWeek: number[]
  startTime: string
  endTime: string
}

export const getCommitments = () =>
  api<{ commitments: Commitment[] }>('/api/commitments').then((r) => r.commitments)

export const addCommitment = (c: Omit<Commitment, 'id'>) =>
  api<{ commitment: Commitment }>('/api/commitments', {
    method: 'POST',
    body: JSON.stringify(c),
  }).then((r) => r.commitment)

export const deleteCommitment = (id: string) =>
  api<{ ok: true }>(`/api/commitments/${id}`, { method: 'DELETE' })

export type Fact = { key: string; value: string; category: string; updatedAt: string }

export const getFacts = () => api<{ facts: Fact[] }>('/api/facts').then((r) => r.facts)

export const deleteFact = (key: string) =>
  api<{ ok: true }>('/api/facts', { method: 'DELETE', body: JSON.stringify({ key }) })

export type PastDay = { day: string; focusedMin: number; summary: string | null }
export type PastDayDetail = { day: string; timezone: string; blocks: (Block & { done: boolean })[]; focusedMin: number }

export const getDays = () => api<{ days: PastDay[] }>('/api/days').then((r) => r.days)

export const getDay = (day: string) => api<PastDayDetail>(`/api/days/${day}`)

export const deleteDay = (day: string) => api<{ ok: true }>(`/api/days/${day}`, { method: 'DELETE' })

export const forgetEverything = () =>
  api<{ ok: true }>('/api/memory', { method: 'DELETE', body: JSON.stringify({ confirm: 'FORGET' }) })

export type CheckInStatus = 'on_track' | 'behind' | 'done_early' | 'skipped'
export type CheckInResponse = {
  checkInId: string
  replan: {
    planId: string
    status: 'proposed' | 'approved'
    autoApplied: boolean
    flagged: boolean
    explanation: string
  } | null
}

export const sendCheckIn = (status: CheckInStatus, doneTaskIds: string[]) =>
  api<CheckInResponse>('/api/checkins', {
    method: 'POST',
    body: JSON.stringify({ status, doneTaskIds }),
  })

export type FocusSession = {
  id: string
  taskId: string | null
  goal: string | null
  plannedMin: number
  startedAt: string
  endedAt: string | null
  actualMin: number | null
  blockedAttempts: number
}
export type FocusToday = {
  day: string
  /** Server clock (ms), used to correct a wrong clock on this device. */
  now: number
  goalMin: number
  focusedMin: number
  active: FocusSession | null
  sessions: FocusSession[]
}

export const getFocusToday = () => api<FocusToday>('/api/focus/today')

export const startFocus = (input: { plannedMin: number; goal?: string; taskId?: string }) =>
  api<{ session: FocusSession }>('/api/focus/start', { method: 'POST', body: JSON.stringify(input) })

export const endFocus = (id: string, taskDone: boolean, blockedAttempts?: number) =>
  api<{ session: FocusSession }>(`/api/focus/${id}/end`, {
    method: 'POST',
    body: JSON.stringify({ taskDone, blockedAttempts }),
  })

export type PraiseFacts = {
  focusedMin: number
  goalMin: number
  percentOfGoal: number
  sessions: number
  longestSessionMin: number
  tasksDone: number
  tasksTotal: number
  blockedAttempts: number
}
export type PraiseResponse = {
  message: string
  /** none = nothing to celebrate yet, no model call was made. */
  source: 'model' | 'template' | 'none'
  facts: PraiseFacts
}

export const getPraise = () => api<PraiseResponse>('/api/praise', { method: 'POST' })

export type RunTotals = { runs: number; tokens: number; actualCostUsd: number; listCostUsd: number }
export type RunsResponse = {
  summary: { kinds: (RunTotals & { kind: string })[]; total: RunTotals }
  latest: {
    id: string
    kind: string
    status: string
    /** Plain words for what happened, when the server has them. */
    label: string | null
    model: string | null
    inputTokens: number
    outputTokens: number
    listCostUsd: number
    durationMs: number
    createdAt: string
    tools: string[]
    text: string | null
  }[]
}
export const getRuns = () => api<RunsResponse>('/api/runs')

export const deleteAccount = () =>
  api<{ ok: true }>('/api/account', { method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE' }) })

export type ChatMessage = {
  id: string
  role: 'agent' | 'user'
  text: string
  /** Quick replies offered with an agent message. */
  chips: string[]
  mood: 'idle' | 'happy'
  /** An inline plan with Approve / Change / Why buttons. */
  card?: PlanCardData | OpenCardData | null
  /** True for proactive messages (reminders and check-ins Amani sent on its own). */
  nudge?: boolean
  createdAt: string
}

/** A button that opens another screen. */
export type OpenCardData = { type: 'open'; view: 'focus'; auto?: boolean }

export type PlanCardData = {
  type: 'plan'
  /** "replan" cards come from a check-in or "show my plan": no Change button. */
  kind?: 'plan' | 'replan'
  planId: string
  day: string
  flagged: boolean
  explanation: string | null
  timezone: string
  original: string
  blocks: Block[]
  unscheduled: Unscheduled[]
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone

export const getChat = () =>
  api<{ messages: ChatMessage[]; needsProfile: boolean }>(
    `/api/chat?tz=${encodeURIComponent(browserZone())}`,
  )

export const sendChat = (text: string) =>
  api<{ messages: ChatMessage[]; profileChanged: boolean }>('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ text, tz: browserZone() }),
  })

export const sendChatAction = (
  messageId: string,
  action: 'approve' | 'reject' | 'why' | 'change',
) =>
  api<{ messages: ChatMessage[] }>('/api/chat/action', {
    method: 'POST',
    body: JSON.stringify({ messageId, action }),
  })

export const getUnreadNudges = () =>
  api<{ count: number; items?: { id: string; text: string }[] }>('/api/nudges/unread')
export const resetDemo = () =>
  api<{ ok: true }>('/api/demo/reset', { method: 'POST', body: JSON.stringify({ confirm: 'RESET', tz: browserZone() }) })

export const markNudgesRead = () => api<{ ok: true }>('/api/nudges/read', { method: 'POST' })

export type HomeData = {
  /** Server clock (ms), used to correct a wrong clock on this device. */
  now: number
  today: string
  /** The day the plan is for: today, or tomorrow once working hours are over. */
  day: string
  timezone: string
  name: string | null
  status: 'proposed' | 'approved' | null
  blocks: (Block & { done: boolean })[]
  unscheduled: Unscheduled[]
  proposal: {
    planId: string
    flagged: boolean
    explanation: string | null
    isReplan: boolean
    changes: { kind: 'moved' | 'added' | 'removed'; title: string; from: string | null; to: string | null }[]
  } | null
  focus: {
    goalMin: number
    focusedMin: number
    active: { taskId: string | null; goal: string | null; plannedMin: number; startedAt: string } | null
  }
  watching: { at: string; kind: 'reminder' | 'block_start' | 'behind' | 'midday' | 'eod'; title: string | null } | null
  actions: { at: string; label: string }[]
}

export const getHome = () => api<HomeData>('/api/home')
