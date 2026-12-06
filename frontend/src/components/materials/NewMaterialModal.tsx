import { DateField } from '../common/DateField';
import { projectOptionsResult } from '@/services/dashboardData';
import { ModalViewport } from '../common/ModalViewport';
import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator, Modal } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { supabase } from '../../lib/supabase';
import { useOrderSubmission } from '@/hooks/useOrderSubmission';
import { validatePurchaseOrder } from '@/utils/procurement';
import { BoqItemSelect } from '@/components/projects/BoqItemSelect';
import Ionicons from '@expo/vector-icons/Ionicons';
import { toast } from '../../lib/toast';
import { useAuth } from '@/context/AuthContext';

type NewMaterialModalProps = {
  visible: boolean;
  onClose: () => void;
  onSuccess: () => void;
};

export const NewMaterialModal = ({ visible, onClose, onSuccess }: NewMaterialModalProps) => {
  const submitOrder = useOrderSubmission();
  const submitting = useRef(false);
  const [boqItemId, setBoqItemId] = useState('');
  const { user, role } = useAuth();
  const isPM = role === 'pm';
  const [supplierName, setSupplierName] = useState('');
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [materialId, setMaterialId] = useState<string | null>(null);
  const [materialName, setMaterialName] = useState('');
  const [projectId, setProjectId] = useState<string | null>(null);
  useEffect(() => { setBoqItemId(''); }, [projectId]);
  const [quantity, setQuantity] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [unit, setUnit] = useState('Bags');

  const [projects, setProjects] = useState<any[]>([]);
  const [materials, setMaterials] = useState<any[]>([]);
  const [dbSuppliers, setDbSuppliers] = useState<any[]>([]);

  const [loading, setLoading] = useState(false);
  const [fetchingData, setFetchingData] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  // Fetch active projects and materials
  useEffect(() => {
    if (!visible) return;

    let isMounted = true;
    const fetchData = async () => {
      setFetchingData(true);
      try {
        // Live projects only (not archived, cancelled, completed or test)
        const projQuery = projectOptionsResult({ pmId: isPM && user?.id ? user.id : undefined });

        const [projectsReq, materialsReq] = await Promise.all([
          projQuery,
          supabase.from('materials').select('id, name')
        ]);

        if (projectsReq.error) throw projectsReq.error;
        if (materialsReq.error) throw materialsReq.error;

        if (isMounted) {
          setProjects(projectsReq.data || []);
          setMaterials(materialsReq.data || []);
        }
      } catch (err) {
        console.warn('Could not load lookup data for order modal', err);
      } finally {
        if (isMounted) setFetchingData(false);
      }
    };
    fetchData();
    return () => { isMounted = false; };
  }, [visible, isPM, user?.id]);

  useEffect(() => {
    let isMounted = true;
    const fetchSuppliers = async () => {
      if (!projectId) {
        setDbSuppliers([]);
        return;
      }
      try {
        const { data, error } = await supabase
          .from('project_role_assignments')
          .select('user_id, profiles!inner(full_name, is_approved)')
          .eq('project_id', projectId)
          .eq('role', 'supplier')
          .eq('profiles.is_approved', true);

        if (error) throw error;
        if (isMounted) {
          // Flatten the response
          const suppliers = data.map((d: any) => ({
            id: d.user_id,
            full_name: d.profiles.full_name
          }));
          setDbSuppliers(suppliers);
        }
      } catch (err) {
        console.warn('Could not load suppliers for project', err);
      }
    };
    fetchSuppliers();
    return () => { isMounted = false; };
  }, [projectId]);



  const handleCreate = async () => {
    if (submitting.current) return;
    const validation = validatePurchaseOrder({ projectId, supplierId, material: materialId || materialName, quantity, unitPrice: '0', expectedDate, unit });
    if (validation) {
      setErrorMsg(validation);
      return;
    }
    submitting.current = true;
    setLoading(true);
    setErrorMsg('');

    try {
      await submitOrder({
        boq_item_id: boqItemId || undefined,
        supplier_id: supplierId,
        supplier_name: supplierName,
        material_id: materialId || materialName, // fallback to typed name
        project_id: projectId,
        quantity_ordered: Number(quantity),
        unit_price: 0,
        expected_date: expectedDate,
        total_price: 0,
        unit: unit
      });

      // Reset form
      setSupplierId(null);
      setSupplierName('');
      setMaterialId(null);
      setMaterialName('');
      setProjectId(null);
      setQuantity('');
      setExpectedDate('');

      toast.success('Order created!');
      onSuccess();
    } catch (e: any) {
      setErrorMsg(e.message || 'Failed to create purchase order');
    } finally {
      submitting.current = false;
      setLoading(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <ModalViewport>
        <View className="bg-white max-h-full w-full max-w-lg rounded-2xl shadow-xl overflow-hidden">

          {/* Header */}
          <View className="flex-row justify-between items-center p-6 border-b border-gray-100 bg-brand-light">
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xl font-bold text-brand-text">New Purchase Order</Text>
            <Pressable style={{ minHeight: 44, minWidth: 44 }} onPress={onClose} className="p-2 rounded-full hover:bg-gray-200 transition-colors">
              <Ionicons name="close" size={24} color="#6B7280" />
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 24 }} style={{ flexShrink: 1 }}>
            <BoqItemSelect projectId={projectId || undefined} value={boqItemId} onChange={setBoqItemId} materialOnly />
            {errorMsg ? (
              <View className="bg-red-50 p-3 rounded-lg border border-red-200 mb-6">
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-600 text-sm text-center">{errorMsg}</Text>
              </View>
            ) : null}

            {fetchingData ? (
              <View className="py-10 items-center justify-center">
                <ActivityIndicator color="#F97316" />
              </View>
            ) : (
              <>
                <View className="mb-4">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Assign to Project (Select First)</Text>
                  <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} className="flex-row gap-2">
                    {projects.map(p => (
                      <Pressable style={{ minHeight: 44, minWidth: 44 }}
                        key={p.id}
                        onPress={() => {
                          setProjectId(p.id);
                          setSupplierId(null);
                          setSupplierName('');
                        }}
                        className={`px-4 py-2 rounded-full border ${projectId === p.id ? 'bg-brand-orange border-brand-orange' : 'bg-gray-50 border-gray-200'}`}
                      >
                        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-sm font-semibold ${projectId === p.id ? 'text-white' : 'text-gray-600'}`}>
                          {p.name}
                        </Text>
                      </Pressable>
                    ))}
                    {projects.length === 0 && (
                       <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-sm italic">No active projects found.</Text>
                    )}
                  </ScrollView>
                </View>

                <View className="mb-4">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Supplier</Text>
                  <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} className="flex-row gap-2 mb-2">
                    {dbSuppliers.map(sup => (
                      <Pressable style={{ minHeight: 44, minWidth: 44 }}
                        key={sup.id}
                        onPress={() => { setSupplierId(sup.id); setSupplierName(sup.full_name); }}
                        className={`px-4 py-2 rounded-full border ${supplierId === sup.id ? 'bg-brand-orange border-brand-orange' : 'bg-gray-50 border-gray-200'}`}
                      >
                        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-sm font-semibold ${supplierId === sup.id ? 'text-white' : 'text-gray-600'}`}>
                          {sup.full_name}
                        </Text>
                      </Pressable>
                    ))}
                    {dbSuppliers.length === 0 && (
                       <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-sm italic">{projectId ? 'No suppliers assigned to this project.' : 'Select a project first.'}</Text>
                    )}
                  </ScrollView>
                  <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                    className="w-full border border-gray-300 rounded-xl p-4 text-brand-text bg-gray-50 focus:border-brand-orange focus:bg-white transition-colors"
                    placeholder="Or type a custom supplier name..."
                    value={supplierName}
                    onChangeText={(val) => { setSupplierName(val); setSupplierId(null); }}
                  />
                </View>

                <View className="mb-4">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Material</Text>
                  <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} className="flex-row gap-2 mb-2">
                    {materials.map(m => (
                      <Pressable style={{ minHeight: 44, minWidth: 44 }}
                        key={m.id}
                        onPress={() => { setMaterialId(m.id); setMaterialName(m.name); }}
                        className={`px-4 py-2 rounded-full border ${materialId === m.id ? 'bg-brand-orange border-brand-orange' : 'bg-gray-50 border-gray-200'}`}
                      >
                        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-sm font-semibold ${materialId === m.id ? 'text-white' : 'text-gray-600'}`}>
                          {m.name}
                        </Text>
                      </Pressable>
                    ))}
                    {materials.length === 0 && (
                       <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-400 text-sm italic">No materials found.</Text>
                    )}
                  </ScrollView>
                  <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                    className="w-full border border-gray-300 rounded-xl p-4 text-brand-text bg-gray-50 focus:border-brand-orange focus:bg-white transition-colors"
                    placeholder="Or type a custom material name..."
                    value={materialName}
                    onChangeText={(val) => { setMaterialName(val); setMaterialId(null); }}
                  />
                </View>

                <View className="mb-4">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Quantity</Text>
                  <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                    className="w-full border border-gray-300 rounded-xl p-4 text-brand-text bg-gray-50 focus:border-brand-orange focus:bg-white transition-colors"
                    placeholder="0"
                    keyboardType="numeric"
                    value={quantity}
                    onChangeText={setQuantity}
                  />
                </View>

                <View className="mb-4">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Unit Type</Text>
                  <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} className="flex-row gap-2 mb-2">
                    {['Cubes', 'Packets', 'Liters', 'Bags', 'Tons', 'Meters', 'Pieces'].map(u => (
                      <Pressable style={{ minHeight: 44, minWidth: 44 }}
                        key={u}
                        onPress={() => setUnit(u)}
                        className={`px-4 py-2 rounded-full border ${unit === u ? 'bg-brand-orange border-brand-orange' : 'bg-gray-50 border-gray-200'}`}
                      >
                        <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`text-sm font-semibold ${unit === u ? 'text-white' : 'text-gray-600'}`}>
                          {u}
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
                    className="w-full border border-gray-300 rounded-xl p-4 text-brand-text bg-gray-50 focus:border-brand-orange focus:bg-white transition-colors"
                    placeholder="Or type a custom unit..."
                    value={unit}
                    onChangeText={setUnit}
                  />
                </View>

                <View className="mb-4">
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-700 mb-2">Expected Delivery Date</Text>
                  <DateField label="Expected delivery date" mode="date" value={expectedDate} onChange={setExpectedDate} />
                </View>


              </>
            )}

            {/* Footer Buttons */}
            <View className="flex-row gap-4 pt-4 border-t border-gray-100 pb-2">
              <Pressable style={{ minHeight: 44, minWidth: 44 }}
                onPress={onClose}
                disabled={loading}
                className="flex-1 bg-gray-100 py-4 rounded-xl items-center justify-center hover:bg-gray-200 transition-colors"
              >
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-600 font-bold text-base">Cancel</Text>
              </Pressable>
              <Pressable style={{ minHeight: 44, minWidth: 44 }}
                onPress={handleCreate}
                disabled={loading || fetchingData}
                className={`flex-1 bg-brand-orange py-4 rounded-xl items-center justify-center shadow-sm hover:bg-orange-600 transition-colors ${loading || fetchingData ? 'opacity-70' : ''}`}
              >
                {loading ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-base">Create Order</Text>
                )}
              </Pressable>
            </View>
          </ScrollView>

        </View>
      </ModalViewport>
    </Modal>
  );
};
