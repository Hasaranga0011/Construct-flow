// Account status shared by sign-in, the auth context and the admin user screens (no imports on purpose).

export const DEACTIVATED_MESSAGE = 'This account has been deactivated. Please contact your administrator.';

/** Account state as an administrator sees it. */
export type AccountState = 'Pending' | 'Inactive' | 'Active';
export function accountState(u: { is_approved?: boolean | null; is_active?: boolean | null }): AccountState {
  if (u.is_active === false) return 'Inactive';
  if (u.is_approved === false) return 'Pending';
  return 'Active';
}
