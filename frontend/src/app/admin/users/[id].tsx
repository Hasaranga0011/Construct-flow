import { getApiUrl } from '../../../lib/apiUrl';
import React, { useState, useEffect } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { TopNav } from '@/components/common/TopNav';
import { supabase } from '@/lib/supabase';
import { notify, confirmAction } from '@/utils/notify';
import { noAutofill } from '@/lib/formAutofill';
import { PhoneInput } from '@/components/common/PhoneInput';
import { AmountInput } from '@/components/common/AmountInput';

import { RoleAvatar } from '@/components/common/RoleAvatar';
import Ionicons from '@expo/vector-icons/Ionicons';
import { roleLabel } from '@/utils/roles';
import { UsernameRecovery } from '@/components/auth/UsernameRecovery';
import { useAuth } from '@/context/AuthContext';
import { setUserActive, reassignNote } from '@/services/userStatus';

const ROLES = [
  { label: 'Admin', value: 'super_admin' },
  { label: 'Project Manager', value: 'pm' },
  { label: 'Site Manager', value: 'site_manager' },
  { label: 'Client', value: 'client' },
  { label: 'Worker', value: 'worker' },
  { label: 'Supplier', value: 'supplier' },
];

const WORKER_TYPES = ['Mason', 'Carpenter', 'Electrician', 'Plumber', 'General Laborer'];

export default function AdminUsersEditPage() {
  const { id } = useLocalSearchParams();
  const userId = Array.isArray(id) ? id[0] : (id || '');
  const router = useRouter();

  const [initialLoading, setInitialLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState('pm');
  const [contactNumber, setContactNumber] = useState('');
  const [isPhoneValid, setIsPhoneValid] = useState(true);
  const [workerType, setWorkerType] = useState('General Laborer');
  const [dailyRate, setDailyRate] = useState<number | null>(null);
  const [isApproved, setIsApproved] = useState<boolean>(true);
  const [approving, setApproving] = useState<boolean>(false);
  const [isActive, setIsActive] = useState<boolean>(true);
  const [deactivatedAt, setDeactivatedAt] = useState<string | null>(null);
  const [deactivationReason, setDeactivationReason] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [statusBusy, setStatusBusy] = useState(false);
  const { user: me } = useAuth();
  const isSelf = me?.id === userId;

  useEffect(() => {
    let isMounted = true;
    // Reset state every time the user ID changes so previous data never carries over
    setInitialLoading(true);
    setFullName('');
    setEmail('');
    setAvatarUrl(null);
    setSelectedRole('');
    setContactNumber('');
    setWorkerType('General Laborer');
    setDailyRate(null);

    const fetchUser = async () => {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', userId)
          .single();

        if (error) throw error;

        if (data && isMounted) {
          setFullName(data.full_name || '');
          setEmail(data.email || '');
          setAvatarUrl(data.avatar_url || null);
          setSelectedRole(data.role || 'pm');
          setContactNumber(data.contact_number || '');
          setIsApproved(data.is_approved !== false);
          setIsActive((data as any).is_active !== false);
          setDeactivatedAt((data as any).deactivated_at || null);
          setDeactivationReason((data as any).deactivation_reason || null);
          if (data.role === 'worker') {
            setWorkerType(data.worker_type || 'General Laborer');
            setDailyRate(data.daily_rate !== null && data.daily_rate !== undefined ? Number(data.daily_rate) : null);
          }
        }
      } catch (err: any) {
        notify('Error', err.message || 'Failed to fetch user profile.');
      } finally {
        if (isMounted) setInitialLoading(false);
      }
    };

    if (!userId) return;
    fetchUser();
    return () => { isMounted = false; };
  }, [userId]);

  const handleApprove = async () => {
    if (!userId) return;
    setApproving(true);
    try {
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      const response = await fetch(`${getApiUrl()}/admin/users/${userId}/approve`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.detail || 'Failed to approve user');
      }
      setIsApproved(true);
      notify('Success', `${fullName || 'User'} has been approved and can now access the portal.`);
    } catch (err: any) {
      notify('Error', err.message || 'Failed to approve user.');
    } finally {
      setApproving(false);
    }
  };

  // Deactivate keeps every record but stops sign-in; reactivate restores the same login.
  const handleStatus = async (activate: boolean) => {
    if (!userId) return;
    const name = fullName || 'this user';
    const confirmed = await confirmAction(
      activate ? 'Reactivate account' : 'Deactivate account',
      activate
        ? `Reactivate ${name}? They will be able to sign in again with their existing login.`
        : `Deactivate ${name}? They will be signed out and cannot sign in. Their reports, attendance, payroll and orders stay in the system.`
    );
    if (!confirmed) return;
    setStatusBusy(true);
    try {
      const result = await setUserActive(userId, activate, activate ? undefined : reason);
      setIsActive(activate);
      setDeactivatedAt(activate ? null : new Date().toISOString());
      setDeactivationReason(activate ? null : (reason.trim() || null));
      setReason('');
      notify(activate ? 'Account reactivated' : 'Account deactivated', `${result.message}${reassignNote(result)}`);
    } catch (err: any) {
      notify('Error', err.message || 'Could not change account status.');
    } finally {
      setStatusBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!userId) return;
    const confirmed = await confirmAction('Delete User', 'Are you sure you want to completely delete this user account? This cannot be undone.');
    if (!confirmed) return;

    setIsDeleting(true);
    try {
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      const response = await fetch(`${getApiUrl()}/admin/users/${userId}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.detail || 'Failed to delete user');
      }

      notify('Success', 'User has been removed successfully.');
      router.back();
    } catch (err: any) {
      notify('Error', err.message || 'Failed to delete user.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleSave = async () => {
    if (!userId) return;
    if (!fullName) {
      notify('Error', 'Name is required.');
      return;
    }

    if (contactNumber && !isPhoneValid) {
      notify('Error', 'Please enter a valid Sri Lankan phone number (e.g. 077 123 4567).');
      return;
    }

    if (selectedRole === 'worker' && dailyRate !== null && !(Number(dailyRate) > 0)) {
      notify('Error', 'Daily rate must be more than Rs. 0. Leave it empty to use the BOQ trade rate.');
      return;
    }

    setSaving(true);
    try {
      const { error: profileError } = await (supabase.rpc as any)('update_user_role', {
        target_user_id: userId,
        new_role: selectedRole,
        new_worker_type: selectedRole === 'worker' ? workerType : null,
        new_daily_rate: selectedRole === 'worker' ? dailyRate : null
      });

      if (profileError) throw profileError;

      // Also update full_name/contact_number using standard update since those columns have permissions
      await supabase
        .from('profiles')
        .update({
          full_name: fullName,
          contact_number: contactNumber || null
        })
        .eq('id', userId);

      notify('Success', 'User profile updated successfully!');
      router.back();

    } catch (err: any) {
      notify('Error', err.message || 'Something went wrong while saving.');
    } finally {
      setSaving(false);
    }
  };

  if (initialLoading) {
    return (
      <View className="flex-1 bg-brand-light items-center justify-center">
        <ActivityIndicator size="large" color="#F97316" />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-brand-light">
      <TopNav title="Manage User" showAction={false} />
      <ScrollView keyboardShouldPersistTaps="handled" className="flex-1 p-6" showsVerticalScrollIndicator={false}>
        <View className="max-w-[600px] w-full mx-auto">

          {/* User Profile Header Card */}
          <View className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-4 flex-row items-center gap-4">
            <RoleAvatar
              avatarUrl={avatarUrl}
              role={selectedRole}
              name={fullName || email}
              size="lg"
              showRoleBadge
            />
            <View className="flex-1 min-w-0">
              <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xl font-bold text-gray-900">{fullName || 'Unnamed User'}</Text>
              <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm text-gray-500 mt-0.5">{email || 'No email'}</Text>
              <View className="mt-2 flex-row items-center gap-2">
                <View className="px-2.5 py-0.5 rounded-full bg-orange-50 border border-orange-200 self-start">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-[11px] font-bold text-brand-orange uppercase">{roleLabel(selectedRole)}</Text>
                </View>
                <View className={`px-2.5 py-0.5 rounded-full self-start border ${!isActive ? 'bg-gray-100 border-gray-300' : isApproved ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-[11px] font-bold uppercase ${!isActive ? 'text-gray-600' : isApproved ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {!isActive ? 'Inactive' : isApproved ? 'Active' : 'Pending Approval'}
                  </Text>
                </View>
              </View>
            </View>
          </View>

          {!isApproved && (
            <View className="bg-amber-50 border border-amber-200 rounded-2xl p-5 mb-4 flex-row flex-wrap items-center justify-between gap-3">
              <View className="flex-1 min-w-[200px]">
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-amber-900">
                  Account Pending Approval
                </Text>
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs text-amber-700 mt-0.5">
                  This user cannot access dashboard features until approved by an administrator.
                </Text>
              </View>
              <View className="flex-row items-center gap-2">
                <Pressable
                  style={{ minHeight: 44 }}
                  onPress={handleApprove}
                  disabled={approving || isDeleting}
                  className="bg-emerald-600 hover:bg-emerald-700 px-5 py-2.5 rounded-xl items-center justify-center"
                >
                  {approving ? (
                    <ActivityIndicator size="small" color="#fff" />
                  ) : (
                    <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-sm">
                      Approve Account
                    </Text>
                  )}
                </Pressable>
                <Pressable
                  style={{ minHeight: 44 }}
                  onPress={handleDelete}
                  disabled={approving || isDeleting}
                  className="bg-red-50 hover:bg-red-100 border border-red-200 px-4 py-2.5 rounded-xl items-center justify-center"
                >
                  {isDeleting ? (
                    <ActivityIndicator size="small" color="#DC2626" />
                  ) : (
                    <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-700 font-bold text-sm">
                      Reject
                    </Text>
                  )}
                </Pressable>
              </View>
            </View>
          )}

          {/* Account status: deactivate instead of deleting, so history stays */}
          {isApproved && !isSelf && (
            <View className={`rounded-2xl border p-5 mb-4 ${isActive ? 'bg-white border-gray-100' : 'bg-gray-50 border-gray-300'}`}>
              <Text maxFontSizeMultiplier={1.3} className="text-lg font-bold text-gray-800">Account status</Text>
              {isActive ? (
                <>
                  <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mt-1 mb-3">
                    Deactivate when someone leaves or should no longer have access. They are signed out and cannot sign in; their reports, attendance, payroll and orders stay. You can reactivate at any time.
                  </Text>
                  <TextInput maxFontSizeMultiplier={1.3}
                    value={reason}
                    onChangeText={setReason}
                    placeholder="Reason (optional), e.g. Left the company"
                    placeholderTextColor="#9CA3AF"
                    maxLength={300}
                    className="border border-gray-200 rounded-lg px-4 py-3 text-sm text-gray-800 mb-3 bg-gray-50"
                    style={{ minHeight: 44 }}
                    {...noAutofill('admin_user_deactivation_reason')}
                  />
                  <Pressable style={{ minHeight: 44 }} onPress={() => handleStatus(false)} disabled={statusBusy || saving || isDeleting}
                    className="bg-white border border-gray-300 hover:bg-gray-50 rounded-xl py-3 items-center flex-row justify-center">
                    {statusBusy ? <ActivityIndicator color="#4B5563" /> : <>
                      <Ionicons name="pause-circle-outline" size={18} color="#4B5563" />
                      <Text maxFontSizeMultiplier={1.3} className="text-gray-700 font-bold text-sm ml-2">Deactivate account</Text>
                    </>}
                  </Pressable>
                </>
              ) : (
                <>
                  <Text maxFontSizeMultiplier={1.3} className="text-sm text-gray-700 mt-1">
                    Deactivated{deactivatedAt ? ` on ${new Date(deactivatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}{deactivationReason ? ` · ${deactivationReason}` : ''}
                  </Text>
                  <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mt-1 mb-3">This person cannot sign in. All their records are kept.</Text>
                  <Pressable style={{ minHeight: 44 }} onPress={() => handleStatus(true)} disabled={statusBusy || saving || isDeleting}
                    className="bg-emerald-600 hover:bg-emerald-700 rounded-xl py-3 items-center flex-row justify-center">
                    {statusBusy ? <ActivityIndicator color="#fff" /> : <>
                      <Ionicons name="play-circle-outline" size={18} color="#fff" />
                      <Text maxFontSizeMultiplier={1.3} className="text-white font-bold text-sm ml-2">Reactivate account</Text>
                    </>}
                  </Pressable>
                </>
              )}
            </View>
          )}

          {/* Basic Info */}
          {!!userId&&<UsernameRecovery userId={userId}/>}
          <View className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-4">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-gray-800 mb-4">Basic Information</Text>

            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs font-semibold text-gray-500 uppercase mb-1">Full Name</Text>
            <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
              className="border border-gray-200 rounded-lg px-4 py-3 text-sm text-gray-800 mb-4 bg-gray-50"
              placeholder="Enter full name"
              value={fullName}
              onChangeText={setFullName}
              {...noAutofill('admin_edit_user_fullname')}
            />

            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs font-semibold text-gray-500 uppercase mb-1">Email</Text>
            <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
              className="border border-gray-200 rounded-lg px-4 py-3 text-sm text-gray-400 mb-4 bg-gray-100"
              value={email || 'No email associated'}
              editable={false}
              {...noAutofill('admin_edit_user_email', 'email')}
            />

            <PhoneInput
              label="Contact Number"
              value={contactNumber}
              onChangePhone={(e164, valid) => {
                setContactNumber(e164);
                setIsPhoneValid(valid);
              }}
              required={false}
              placeholder="077 123 4567"
            />
          </View>

          {/* Role Selection */}
          <View className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-4">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-gray-800 mb-4">Assign Role</Text>
            <View className="flex-row flex-wrap gap-2">
              {ROLES.map(role => (
                <Pressable style={{ minHeight: 44, minWidth: 44 }}
                  key={role.value}
                  onPress={() => setSelectedRole(role.value)}
                  className={`px-4 py-2 rounded-lg border ${
                    selectedRole === role.value
                      ? 'bg-brand-orange border-brand-orange'
                      : 'bg-white border-gray-200'
                  }`}
                >
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-sm font-semibold ${
                    selectedRole === role.value ? 'text-white' : 'text-gray-600'
                  }`}>
                    {role.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          {/* Worker Specific Fields */}
          {selectedRole === 'worker' && (
            <View className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-4">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-lg font-bold text-gray-800 mb-4">Worker Details</Text>

              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs font-semibold text-gray-500 uppercase mb-2">Worker Type</Text>
              <View className="flex-row flex-wrap gap-2 mb-4">
                {WORKER_TYPES.map(type => (
                  <Pressable style={{ minHeight: 44, minWidth: 44 }}
                    key={type}
                    onPress={() => setWorkerType(type)}
                    className={`px-3 py-2 rounded-lg border ${
                      workerType === type
                        ? 'bg-brand-orange border-brand-orange'
                        : 'bg-white border-gray-200'
                    }`}
                  >
                    <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-xs font-semibold ${
                      workerType === type ? 'text-white' : 'text-gray-600'
                    }`}>
                      {type}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <AmountInput
                label="Daily Rate"
                prefix="Rs."
                value={dailyRate}
                onChangeValue={(val) => setDailyRate(val)}
                placeholder="2,500"
                allowDecimals={false}
              />
            </View>
          )}

          {/* Submit */}
          <Pressable style={{ minHeight: 44, minWidth: 44 }}
            onPress={handleSave}
            disabled={saving || isDeleting}
            className="bg-brand-orange rounded-xl py-4 items-center mb-4 shadow-sm"
          >
            {saving
              ? <ActivityIndicator color="white" />
              : <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-base">Save Changes</Text>
            }
          </Pressable>

          {/* Delete */}
          <Pressable style={{ minHeight: 44, minWidth: 44 }}
            onPress={handleDelete}
            disabled={saving || isDeleting}
            className="bg-white border border-red-200 rounded-xl py-4 items-center mb-8 shadow-sm"
          >
            {isDeleting
              ? <ActivityIndicator color="#ef4444" />
              : <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500 font-bold text-base">Delete User</Text>
            }
          </Pressable>

        </View>
      </ScrollView>
    </View>
  );
}
