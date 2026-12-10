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
      return busy ? { ...user, unavailable_reason: `On ${active.get(String(busy.project_id))} · one active project per site manager` } : user;
    });
  } catch {
    return users;
  }
}

/**
 * A worker belongs to one project at a time (enforced in the database by cf_one_worker_project,
 * which counts any other project, finished or not). Marks workers already on another project
 * so the picker shows "On <project>" and stops them being selected.
 */
export async function withWorkerAvailability<T extends { id: string | null }>(
  users: T[],
  currentProjectId?: string | null,
): Promise<(T & { unavailable_reason?: string })[]> {
  if (!users.length) return users;
  try {
    const profileIds = users.map(user => String(user.id));
    // site_workers.worker_id holds either the worker record id or the profile id.
    const { data: workerRows } = await supabase.from('workers').select('id,user_id').in('user_id', profileIds);
    const profileOf = new Map<string, string>(profileIds.map(id => [id, id] as [string, string]));
    (Array.isArray(workerRows) ? workerRows : []).forEach(row => { if (row.id && row.user_id) profileOf.set(String(row.id), String(row.user_id)); });
    const { data: rows, error } = await supabase
      .from('site_workers')
      .select('project_id,worker_id')
      .in('worker_id', [...profileOf.keys()]);
    if (error || !Array.isArray(rows)) return users;
    const elsewhere = rows.filter(row => row.project_id && row.project_id !== currentProjectId);
    if (!elsewhere.length) return users;
    const { data: projects } = await supabase.from('projects').select('id,name').in('id', [...new Set(elsewhere.map(row => row.project_id))]);
    const names = new Map<string, string>((Array.isArray(projects) ? projects : []).map(p => [String(p.id), String(p.name || 'another project')] as [string, string]));
    return users.map(user => {
      const busy = elsewhere.find(row => profileOf.get(String(row.worker_id)) === String(user.id));
      return busy ? { ...user, unavailable_reason: `On ${names.get(String(busy.project_id)) || 'another project'} · one project per worker` } : user;
    });
  } catch {
    return users;
  }
}
