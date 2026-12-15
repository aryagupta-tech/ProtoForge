export interface StageContext {
  log: (message: string) => void
}

export interface StageOutput<T> {
  artifact: T
  /** LLM provider used, or null for deterministic stages. */
  provider: string | null
}

export interface Stage<I, O> {
  id: string
  /** Bump when the stage logic or its output schema changes; invalidates the cache. */
  version: number
  run: (input: I, ctx: StageContext) => Promise<StageOutput<O>>
}
