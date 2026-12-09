// One meaning for project statuses, same as public.cf_project_status in the database.
// "In Progress" is the stored value; screens call it "Active".

export type ProjectStatus = 'Planning' | 'In Progress' | 'On Hold' | 'Completed' | 'Cancelled' | 'Archived';

const ALIASES: Record<string, ProjectStatus> = {
  active: 'In Progress', 'in progress': 'In Progress', planning: 'Planning', completed: 'Completed', done: 'Completed',
  'on hold': 'On Hold', cancelled: 'Cancelled', canceled: 'Cancelled', archived: 'Archived',
};

export function canonicalProjectStatus(value: unknown): string {
  const text = String(value ?? '').trim();
  return ALIASES[text.replace(/_/g, ' ').replace(/\s+/g, ' ').toLowerCase()] || text;
}

/** Statuses a person can choose when editing a project (archive and restore have their own buttons). */
export const PROJECT_STATUS_CHOICES: { value: ProjectStatus; label: string }[] = [
  { value: 'Planning', label: 'Planning' },
  { value: 'In Progress', label: 'Active' },
  { value: 'On Hold', label: 'On hold' },
  { value: 'Completed', label: 'Completed' },
];

export function projectStatusLabel(value: unknown): string {
  const status = canonicalProjectStatus(value);
  return PROJECT_STATUS_CHOICES.find(choice => choice.value === status)?.label || status || 'Not set';
}

export function sameProjectStatus(a: unknown, b: unknown): boolean {
  return canonicalProjectStatus(a) === canonicalProjectStatus(b);
}
