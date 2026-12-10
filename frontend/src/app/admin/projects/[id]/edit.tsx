import { PROJECT_STATUS_CHOICES, sameProjectStatus } from '@/utils/projectStatus';
import { withSiteManagerAvailability, withWorkerAvailability } from '@/lib/siteManagerAvailability';
import { cleanMoneyInput, groupMoneyInput } from '@/lib/amount';
import { getApiUrl } from '../../../../lib/apiUrl';
import React, { useEffect, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, ActivityIndicator, Alert, KeyboardAvoidingView, Platform } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { supabase } from '../../../../lib/supabase';
import { TopNav } from '@/components/common/TopNav';
import { ProjectAssignmentDropdown } from '../../../../components/common/ProjectAssignmentDropdown';
import { ProjectImageUploader } from '@/components/common/ProjectImageUploader';

export default function AdminProjectEditPage() {
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [pms, setPms] = useState<any[]>([]);
  const [clients, setClients] = useState<any[]>([]);
  const [siteManagers, setSiteManagers] = useState<any[]>([]);
  const [availableWorkers, setAvailableWorkers] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [admins, setAdmins] = useState<any[]>([]);
  const [images, setImages] = useState<string[]>([]);

  const [formData, setFormData] = useState({
    name: '',
    location: '',
    address: '',
    total_budget: '',
    status: 'Planning',
    pm_id: '',
    client_id: '',
    site_managers: [] as string[],
    workers: [] as string[]
    , suppliers: [] as string[]
    , admins: [] as string[]
  });

  const projectId = Array.isArray(id) ? id[0] : (id || '');

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [projRes, pmData, clientData, smData, workerData, supplierData, adminData, pmProjRes, roleAssignmentsRes] = await Promise.all([
          supabase.from('projects').select('*').eq('id', projectId).single(),
          supabase.from('profiles').select('*').in('role', ['pm', 'Project Manager', 'project_manager']),
          supabase.from('profiles').select('*').in('role', ['client', 'Client']),
          supabase.from('profiles').select('*').in('role', ['site_manager', 'Site Manager', 'site manager']),
          supabase.from('profiles').select('*').in('role', ['worker', 'Worker']),
          supabase.from('profiles').select('*').in('role', ['supplier', 'Supplier']),
          supabase.from('profiles').select('*').in('role', ['admin', 'Admin', 'super_admin', 'Super Admin']),
          supabase.from('pm_projects').select('pm_id').eq('project_id', projectId),
          supabase.from('project_role_assignments').select('user_id, role').eq('project_id', projectId)
        ]);

        if (projRes.error || !projRes.data) throw (projRes.error || new Error('Project not found'));
        const data = projRes.data;
        const initialImages: string[] = Array.isArray(data.images) && data.images.length > 0
          ? data.images.filter((img): img is string => typeof img === 'string')
          : (data.image_url ? [data.image_url] : []);
        setImages(initialImages);

        const assignmentByRole: Record<string, string[]> = { admin: [], site_manager: [], worker: [], supplier: [] };
        for (const assignment of roleAssignmentsRes.data || []) {
          const role = assignment.role;
          if (role && assignment.user_id) {
            if (!assignmentByRole[role]) assignmentByRole[role] = [];
            assignmentByRole[role].push(assignment.user_id);
          }
        }

        if (pmData.data) setPms(pmData.data);
        if (clientData.data) setClients(clientData.data);
        if (smData.data) {
          setSiteManagers(smData.data);
          withSiteManagerAvailability(smData.data, String(id)).then(setSiteManagers);
        }
        if (workerData.data) { setAvailableWorkers(workerData.data); withWorkerAvailability(workerData.data, String(id)).then(setAvailableWorkers); }
        if (supplierData.data) setSuppliers(supplierData.data);
        if (adminData.data) setAdmins(adminData.data);

        setFormData({
          name: data.name || '',
          location: data.location || '',
          address: data.address || '',
          total_budget: data.total_budget ? data.total_budget.toString() : '',
          status: data.status || 'Planning',
          pm_id: pmProjRes.data?.[0]?.pm_id || '',
          client_id: data.client_id || '',
          site_managers: assignmentByRole.site_manager || [],
          workers: assignmentByRole.worker || [],
          suppliers: assignmentByRole.supplier || [],
          admins: assignmentByRole.admin || []
        });
      } catch (err: any) {
        Alert.alert("Error", err.message);
      } finally {
        setLoading(false);
      }
    };

    if (projectId) fetchData();
  }, [projectId]);

  const handleSave = async () => {
    if (!formData.name?.trim()) {
      Alert.alert("Error", "Project name is required");
      return;
    }

    setSaving(true);
    try {
      const budgetNum = formData.total_budget ? parseFloat(formData.total_budget) : null;
      const cleanPmId = formData.pm_id && formData.pm_id.trim() ? formData.pm_id.trim() : null;
      const cleanClientId = formData.client_id && formData.client_id.trim() ? formData.client_id.trim() : null;

      const payload = {
        name: formData.name.trim(),
        location: formData.location?.trim() || '',
        address: formData.address?.trim() || '',
        total_budget: isNaN(budgetNum as number) ? null : budgetNum,
        status: formData.status || 'Planning',
        pm_id: cleanPmId,
        client_id: cleanClientId,
        site_managers: formData.site_managers || [],
        workers: formData.workers || [],
        suppliers: formData.suppliers || [],
        admins: formData.admins || [],
        image_url: images[0] || null,
        images: images
      };

      if (__DEV__) {
        console.log('[DEBUG PATCH /projects Request]:', payload);
      }

      const session = (await supabase.auth.getSession()).data.session;
      const token = session?.access_token;

      const response = await fetch(`${getApiUrl()}/projects/${projectId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        let errorDetail = 'Failed to update project';
        try {
          const errData = await response.json();
          if (__DEV__) {
            console.log('[DEBUG PATCH /projects Error Response]:', response.status, errData);
          }
          if (typeof errData.detail === 'string') {
            errorDetail = errData.detail;
          } else if (Array.isArray(errData.detail)) {
            errorDetail = errData.detail.map((d: any) => d.msg || `${d.loc?.join('.')}: ${d.type}`).join(', ');
          } else if (errData.message) {
            errorDetail = errData.message;
          }
        } catch {
          errorDetail = await response.text();
        }
        throw new Error(errorDetail || `HTTP ${response.status}`);
      }

      const updatedProj = await response.json();
      if (__DEV__) {
        console.log('[DEBUG PATCH /projects Success]:', updatedProj);
      }

      Alert.alert('Success', "Project updated successfully!");
      router.push(`/admin/projects/${projectId}`);
    } catch (err: any) {
      const readable = typeof err === 'object' && err !== null ? (err.message || String(err)) : String(err);
      Alert.alert('Error', readable || 'Failed to update project');
    } finally {
      setSaving(false);
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} className="flex-1 bg-brand-light">
      <TopNav title="Edit Project" showAction={false} />

      <ScrollView keyboardShouldPersistTaps="handled" className="flex-1 p-6">
        {loading ? (
          <ActivityIndicator size="large" color="#F97316" />
        ) : (
          <View className="max-w-2xl mx-auto w-full bg-white rounded-3xl p-8 shadow-sm border border-gray-100">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-gray-800 mb-6">Update Project Details</Text>

            {/* Project Photos & Cover Uploader */}
            <ProjectImageUploader
              images={images}
              onChangeImages={setImages}
              maxImages={5}
              projectName={formData.name || 'Project'}
            />

            <View className="mb-4">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-600 mb-1">Project Name</Text>
              <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-gray-800"
                value={formData.name}
                onChangeText={(t) => setFormData({...formData, name: t})}
                placeholder="Enter project name"
              />
            </View>

            <View className="flex-row space-x-4 mb-4">
              <View className="flex-1">
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-600 mb-1">Location</Text>
                <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                  className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-gray-800"
                  value={formData.location}
                  onChangeText={(t) => setFormData({...formData, location: t})}
                  placeholder="e.g., Colombo"
                />
              </View>
              <View className="flex-1">
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-600 mb-1">Budget (Rs.)</Text>
                <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                  className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-gray-800"
                  value={groupMoneyInput(formData.total_budget)}
                  onChangeText={(t) => setFormData({...formData, total_budget: cleanMoneyInput(t)})}
                  placeholder="e.g., 5000000"
                  keyboardType="numeric"
                />
              </View>
            </View>

            <View className="mb-4">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-600 mb-1">Address</Text>
              <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-gray-800"
                value={formData.address}
                onChangeText={(t) => setFormData({...formData, address: t})}
                placeholder="Full site address"
                multiline
              />
            </View>

            <View className="mb-8">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-600 mb-2">Status</Text>
              <View className="flex-row flex-wrap">
                {[...PROJECT_STATUS_CHOICES, ...(sameProjectStatus(formData.status, 'Archived') ? [{ value: 'Archived', label: 'Archived' }] : [])].map(({ value: status, label }) => {
                  const isSelected = sameProjectStatus(formData.status, status);
                  return (
                    <TouchableOpacity style={{ minHeight: 44, minWidth: 44 }}
                      key={status}
                      onPress={() => setFormData({...formData, status})}
                      className={`px-4 py-2 rounded-full mr-2 mb-2 ${isSelected ? (status === 'Archived' ? 'bg-amber-600' : 'bg-blue-600') : 'bg-gray-100'}`}
                    >
                      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={isSelected ? 'text-white font-bold' : 'text-gray-600'}>{label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>

            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xl font-bold text-gray-800 mb-6 mt-4 border-t border-gray-100 pt-6">Assignments</Text>
            <ProjectAssignmentDropdown label="Assign Administrators" users={admins} multiple selectedIds={formData.admins} onChange={(admins) => setFormData({ ...formData, admins })} />
            <ProjectAssignmentDropdown label="Assign Project Manager" users={pms} selectedIds={formData.pm_id ? [formData.pm_id] : []} onChange={(ids) => setFormData({ ...formData, pm_id: ids[0] || '' })} />
            <ProjectAssignmentDropdown label="Assign Client" users={clients} selectedIds={formData.client_id ? [formData.client_id] : []} onChange={(ids) => setFormData({ ...formData, client_id: ids[0] || '' })} />
            <ProjectAssignmentDropdown label="Assign Site Managers" users={siteManagers} multiple selectedIds={formData.site_managers} onChange={(site_managers) => setFormData({ ...formData, site_managers })} />
            <ProjectAssignmentDropdown label="Assign Workers" users={availableWorkers} multiple selectedIds={formData.workers} onChange={(workers) => setFormData({ ...formData, workers })} />
            <ProjectAssignmentDropdown label="Assign Suppliers" users={suppliers} multiple selectedIds={formData.suppliers} onChange={(suppliers) => setFormData({ ...formData, suppliers })} />

            <View className="flex-row space-x-4 mt-4">
              <TouchableOpacity style={{ minHeight: 44, minWidth: 44 }}
                onPress={() => router.push(`/admin/projects/${projectId}`)}
                className="flex-1 py-4 bg-gray-100 rounded-xl items-center"
              >
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-600 font-bold">Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity style={{ minHeight: 44, minWidth: 44 }}
                onPress={handleSave}
                disabled={saving}
                className="flex-1 py-4 bg-brand-orange rounded-xl items-center flex-row justify-center shadow-sm"
              >
                {saving ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold">Save Changes</Text>}
              </TouchableOpacity>
            </View>

          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
