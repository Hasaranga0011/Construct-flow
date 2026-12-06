import { api } from '@/lib/api';

export { DEACTIVATED_MESSAGE, accountState, type AccountState } from '@/utils/accountStatus';

export type StatusResult = { message: string; is_active: boolean; still_assigned: string[]; sign_in_blocked: boolean | null };

/** Deactivate (keeps all records, stops sign-in) or reactivate a user. Admin only. */
export async function setUserActive(userId: string, active: boolean, reason?: string): Promise<StatusResult> {
  return api.patch(`/admin/users/${userId}/status`, { active, reason: reason?.trim() || null });
}

/** Follow-up note after deactivating someone who still runs live projects. */
export function reassignNote(result: StatusResult): string {
  if (!result.still_assigned?.length) return '';
  return ` Still assigned to ${result.still_assigned.join(', ')}: reassign these projects to another manager.`;
}
