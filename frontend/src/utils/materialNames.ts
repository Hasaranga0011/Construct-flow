import { supabase } from '../lib/supabase';

// Adds material_name to purchase orders so screens can show "Cement (OPC) 50 kg"
// instead of the stored "200.0 bag (Material ID: ...)" text. If the lookup is not
// allowed or fails, the rows are returned unchanged and orderItemLabel falls back.
export async function withMaterialNames<T extends { material_id?: string | null }>(rows: T[]): Promise<(T & { material_name?: string })[]> {
  const ids = Array.from(new Set(rows.map(row => row.material_id).filter((id): id is string => !!id)));
  if (!ids.length) return rows;
  try {
    const { data, error } = await supabase.from('materials').select('id, name').in('id', ids);
    if (error || !data) return rows;
    const names = new Map(data.map((item: any) => [item.id, item.name]));
    return rows.map(row => (row.material_id && names.get(row.material_id) ? { ...row, material_name: names.get(row.material_id) } : row));
  } catch {
    return rows;
  }
}
