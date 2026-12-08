// Sales task choices (Sales Pipeline "Add task" and My Works) — client-safe, no server imports.
// Stored as plain text on Todo.taskType / Todo.outcome, so a Freshsales import may bring other
// names (its own task types / outcomes); those still show, they just aren't offered in new tasks.
export const TASK_TYPES = ['Call', 'WhatsApp', 'Email', 'Meeting', 'Follow up'] as const
export const TASK_OUTCOMES = ['Interested', 'No response', 'Not interested', 'Call back later', 'Not able to reach'] as const

// Where a task came from: made in the ERP, or imported from Freshsales (Todo.freshsalesTaskId).
export type TaskSource = 'all' | 'erp' | 'freshsales'
export const TASK_SOURCE_LABEL: Record<TaskSource, string> = { all: 'All tasks', erp: 'ERP only', freshsales: 'Freshsales only' }
export const taskSourceMatches = (source: TaskSource, freshsalesTaskId: string | null | undefined) =>
  source === 'all' || (source === 'freshsales') === !!freshsalesTaskId
