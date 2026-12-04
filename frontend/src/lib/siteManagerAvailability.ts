import { supabase } from './supabase';

const CLOSED = new Set(['completed', 'cancelled', 'archived']);
const isClosed = (status: unknown) => CLOSED.has(String(status || '').trim().toLowerCase().replace(/\s+/g, '_'));

/**
 * A site manager works on one active project at a time (enforced in the database).
 * Marks site managers who are already on another active project so the picker can
 * show "On <project>" and stop them being selected.
 */
export async function withSiteManagerAvailability<T extends { id: string | null }>(
  users: T[],
  currentProjectId?: string | null,
): Promise<(T & { unavailable_reason?: string })[]> {
  if (!users.length) return users;
  try {
    const { data: rows, error } = await supabase
      .from('site_manager_sites')
      .select('project_id,site_manager_id')
      .in('site_manager_id', users.map(user => String(user.id)));
    if (error || !Array.isArray(rows)) return users;
    const otherIds = [...new Set(rows.map(row => row.project_id).filter(id => id && id !== currentProjectId))];
    if (!otherIds.length) return users;
    const { data: projects } = await supabase.from('projects').select('id,name,status').in('id', otherIds);
    const active = new Map<string, string>(
      (Array.isArray(projects) ? projects : [])
        .filter(project => !isClosed(project.status))
        .map(project => [String(project.id), String(project.name || 'another project')] as [string, string]),
    );
    return users.map(user => {
      const busy = rows.find(row => row.site_manager_id === user.id && active.has(String(row.project_id)));
      return busy ? { ...user, unavailable_reason: `On ${active.get(String(busy.project_id))}` } : user;
    });
  } catch {
    return users;
  }
}
