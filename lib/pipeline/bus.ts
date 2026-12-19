/** In-memory per-project event log + subscribers. Late SSE subscribers get the full history first. */
import type { StageEvent } from '@/lib/schemas'

type Listener = (e: StageEvent) => void
const logs = new Map<string, { events: StageEvent[]; listeners: Set<Listener>; done: boolean }>()

function entry(id: string) {
  let e = logs.get(id)
  if (!e) logs.set(id, (e = { events: [], listeners: new Set(), done: false }))
  return e
}

export function emit(projectId: string, event: StageEvent): void {
  const e = entry(projectId)
  e.events.push(event)
  if (event.type === 'run_finished') e.done = true
  for (const l of e.listeners) l(event)
}

/** A background job may only publish results for the run that queued it. */
export function resetRun(projectId: string): () => boolean {
  const e = entry(projectId)
  const events: StageEvent[] = []
  e.events = events
  e.done = false
  return () => e.events === events
}

export function subscribe(projectId: string, listener: Listener): { history: StageEvent[]; done: boolean; unsubscribe: () => void } {
  const e = entry(projectId)
  e.listeners.add(listener)
  return { history: [...e.events], done: e.done, unsubscribe: () => e.listeners.delete(listener) }
}

/** Whether this process has any events for the project (false after a server restart). */
export function hasRun(projectId: string): boolean {
  return (logs.get(projectId)?.events.length ?? 0) > 0
}

/** Stages that started, completed, failed or were skipped in the current run. */
export function touchedStages(projectId: string): Set<string> {
  return new Set((logs.get(projectId)?.events ?? []).filter((e) => e.type === 'stage_completed' || e.type === 'stage_failed' || e.type === 'stage_skipped').map((e) => e.stage))
}
