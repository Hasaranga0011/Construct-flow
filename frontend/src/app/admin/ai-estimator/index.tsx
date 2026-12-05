import React, { useCallback, useState, useEffect } from 'react';
import { getApiUrl } from '../../../lib/apiUrl';
import { View, Text, TextInput, Pressable, ActivityIndicator, Alert, Linking } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { supabase } from '../../../lib/supabase';
import { TopNav } from '@/components/common/TopNav';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useResponsive } from '../../../hooks/useResponsive';
import { AutoFitText } from '@/components/common/AutoFitText';
import { useApi } from '@/hooks/useApi';

import { LocationPicker } from '@/components/estimator/LocationPicker';
import { SRI_LANKA_DISTRICTS } from '@/constants/districts';


const TYPES = ['Residential', 'Commercial', 'Industrial'];
const QUALITIES = ['Standard', 'Premium', 'Luxury'];

const formatCurrency = (amount: number) =>
  `LKR ${Math.round(amount).toLocaleString('en-LK')}`;

const OptionPill = ({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) => (
  <Pressable
    onPress={onPress}
    style={[{
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderRadius: 999,
      borderWidth: 1,
      marginRight: 8,
      marginBottom: 8,
      backgroundColor: selected ? '#F97316' : '#fff',
      borderColor: selected ? '#F97316' : '#D1D5DB',
    }, { minHeight: 44, minWidth: 44 }]}
  >
    <Text maxFontSizeMultiplier={1.3}
      style={[{ flexShrink: 1, minWidth: 0 }, {
        fontWeight: '600',
        fontSize: 14,
        color: selected ? '#fff' : '#4B5563',
      }]}
    >
      {label}
    </Text>
  </Pressable>
);

export default function AdminAiEstimatorPage() {
  const { isMobile } = useResponsive();
  const [squareFootage, setSquareFootage] = useState('');
  const [district, setDistrict] = useState('Colombo');
  const [town, setTown] = useState('');
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [selectedDistrictFilter, setSelectedDistrictFilter] = useState('All');
  const [projectType, setProjectType] = useState('Residential');
  const [qualityTier, setQualityTier] = useState('Standard');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<any>(null);

  const { request: apiRequest } = useApi();
  const [history, setHistory] = useState<any[]>([]);
  const [insights, setInsights] = useState<any>(null);

  const loadData = useCallback(async () => {
    const { data } = await supabase
      .from('estimations')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(20);
    setHistory(data || []);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const insightsData = await apiRequest('/ai/insights', {
        headers: { Authorization: `Bearer ${session?.access_token}` }
      });
      setInsights(insightsData);
    } catch { /* Backend may not be running */ }
  }, [apiRequest]);

  useEffect(() => { void loadData(); }, [loadData]);

  const handleEstimate = async () => {
    if (!squareFootage || isNaN(Number(squareFootage)) || Number(squareFootage) <= 0) {
      Alert.alert('Input Required', 'Please enter a valid square footage.');
      return;
    }
    if (!district) {
      Alert.alert('Input Required', 'Please select a district.');
      return;
    }
    setLoading(true);
    setResult(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;

      const data = await apiRequest('/ai/predict-cost', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          square_footage: Number(squareFootage),
          location: district,
          district,
          town: town || null,
          latitude,
          longitude,
          project_type: projectType,
          quality_tier: qualityTier,
          site_condition: 'Flat',
          structure_type: 'RCC frame',
          finishing_flooring: 'Standard',
          finishing_sanitary: 'Standard',
          finishing_electrical: 'Standard',
          target_timeline: 'Standard',
        }),
      });

      setResult(data);
      setLocationNote(data.location_note || null);

      const locTitle = town ? `${projectType} in ${town}, ${district}` : `${projectType} in ${district}`;
      const projectNamePayload = JSON.stringify({
        title: locTitle,
        district,
        town: town || null,
        latitude,
        longitude,
        inputs: data.features_used,
        contributions: data.feature_contributions,
        estimated_range_display: data.estimated_range_display,
        prediction_range_pct: data.prediction_range_pct,
        physical_quantities: data.physical_quantities,
        physical_breakdown: data.physical_breakdown,
        cost_per_sqft: data.cost_per_sqft,
      });

      await supabase.from('estimations').insert({
        project_name: projectNamePayload,
        estimated_cost: data.estimated_cost,
        confidence_score: data.confidence_score,
        status: 'Generated',
      });

      loadData();
    } catch (err: any) {
      Alert.alert('Error', `Could not get estimate: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#F8FAFC' }}>
      <TopNav title="AI Cost Estimator" showAction={false} />
      <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="px-6 py-3 text-sm text-amber-800 bg-amber-50">Hybrid Estimator: Combines physical BOQ quantities & live material prices with log-scale ML calibration. Honest prediction ranges shown for reliable planning.</Text>

      <ScrollView keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        contentContainerStyle={{ padding: isMobile ? 16 : 32, paddingBottom: 48 }}
      >
        <View style={{ marginBottom: 24 }}>
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-brand-text">Project Estimates</Text>
        </View>
        {/* ML Model Insights Banner */}
        {insights && (
          <View
            style={{
              flexDirection: isMobile ? 'column' : 'row',
              gap: 12,
              marginBottom: 24,
            }}
          >
            {[
              { label: 'Active Model', value: insights.active_model || 'Log-Scale Hybrid Estimator', icon: 'cpu-outline' },
              {
                label: 'Real MAPE',
                value: insights.validation_mape != null
                  ? `${insights.validation_mape}%`
                  : 'Not enough data',
                icon: 'trending-up-outline',
              },
              {
                label: 'Real Projects',
                value: `${insights.real_projects_count ?? 0} benchmarked`,
                icon: 'server-outline',
              },
              {
                label: 'Last Calibrated',
                value: insights.model_info?.cost_model?.trained_at
                  ? new Date(insights.model_info.cost_model.trained_at).toLocaleDateString()
                  : '—',
                icon: 'calendar-outline',
              },
            ].map(item => (
              <View
                key={item.label}
                style={{
                  flex: isMobile ? undefined : 1,
                  backgroundColor: '#fff',
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: '#F3F4F6',
                  padding: 16,
                  flexDirection: 'row',
                  alignItems: 'center',
                  marginBottom: isMobile ? 8 : 0,
                }}
              >
                <View
                  style={{
                    width: 40,
                    height: 40,
                    backgroundColor: '#EFF6FF',
                    borderRadius: 10,
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginRight: 12,
                  }}
                >
                  <Ionicons name={item.icon as any} size={20} color="#3B82F6" />
                </View>
                <View>
                  <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#9CA3AF', fontSize: 11, fontWeight: '600' }]}>{item.label}</Text>
                  <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#1F2937', fontWeight: 'bold', fontSize: 14, marginTop: 2 }]}>{item.value}</Text>
                </View>
              </View>
            ))}
          </View>
        )}

        {/* Main Two-Column Layout */}
        <View style={{ flexDirection: isMobile ? 'column' : 'row', gap: isMobile ? 16 : 24 }}>

          {/* LEFT: Form */}
          <View style={{ flex: isMobile ? undefined : 1.2, width: isMobile ? '100%' : undefined }}>

            {/* Estimation Form Card */}
            <View
              style={{
                backgroundColor: '#fff',
                borderRadius: 16,
                borderWidth: 1,
                borderColor: '#F3F4F6',
                padding: isMobile ? 16 : 28,
                marginBottom: 16,
              }}
            >
              <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontSize: 18, fontWeight: 'bold', color: '#1F2937', marginBottom: 20 }]}>
                New Cost Estimation
              </Text>

              {/* Area Input */}
              <View style={{ marginBottom: 18 }}>
                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontSize: 13, fontWeight: '700', color: '#374151', marginBottom: 8 }]}>
                  Total Area (sq. ft.)
                </Text>
                <TextInput maxFontSizeMultiplier={1.3}
                  value={squareFootage}
                  onChangeText={setSquareFootage}
                  placeholder="e.g. 5000"
                  keyboardType="numeric"
                  style={[{
                    borderWidth: 1,
                    borderColor: '#E5E7EB',
                    borderRadius: 12,
                    padding: 14,
                    backgroundColor: '#F9FAFB',
                    fontSize: 16,
                    fontWeight: '600',
                    color: '#111827',
                  }, { minHeight: 44, minWidth: 44 }]}
                  placeholderTextColor="#9CA3AF"
                />
              </View>

              {/* Location Picker (25 Districts, Town, OSM, Project prefill) */}
              <View style={{ marginBottom: 18 }}>
                <LocationPicker
                  district={district}
                  town={town}
                  latitude={latitude}
                  longitude={longitude}
                  locationNote={locationNote}
                  onLocationChange={({ district: newD, town: newT, latitude: newLat, longitude: newLng }) => {
                    setDistrict(newD);
                    setTown(newT);
                    if (newLat !== undefined) setLatitude(newLat);
                    if (newLng !== undefined) setLongitude(newLng);
                  }}
                />
              </View>

              {/* Project Type */}
              <View style={{ marginBottom: 18 }}>
                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontSize: 13, fontWeight: '700', color: '#374151', marginBottom: 8 }]}>
                  Project Type
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {TYPES.map(t => (
                    <OptionPill key={t} label={t} selected={projectType === t} onPress={() => setProjectType(t)} />
                  ))}
                </View>
              </View>

              {/* Quality Tier */}
              <View style={{ marginBottom: 24 }}>
                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontSize: 13, fontWeight: '700', color: '#374151', marginBottom: 8 }]}>
                  Quality Tier
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                  {QUALITIES.map(q => (
                    <OptionPill key={q} label={q} selected={qualityTier === q} onPress={() => setQualityTier(q)} />
                  ))}
                </View>
              </View>

              {/* Submit Button */}
              <Pressable
                onPress={handleEstimate}
                disabled={loading}
                style={[{
                  backgroundColor: loading ? '#FDBA74' : '#F97316',
                  borderRadius: 12,
                  paddingVertical: 16,
                  alignItems: 'center',
                  flexDirection: 'row',
                  justifyContent: 'center',
                  gap: 8,
                }, { minHeight: 44, minWidth: 44 }]}
              >
                {loading ? (
                  <ActivityIndicator color="white" />
                ) : (
                  <>
                    <Ionicons name="flash" size={18} color="white" />
                    <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#fff', fontWeight: 'bold', fontSize: 15 }]}>Generate Estimate</Text>
                  </>
                )}
              </Pressable>
            </View>

            {/* Result Card */}
            {result && (
              <View
                style={{
                  backgroundColor: '#F97316',
                  borderRadius: 16,
                  padding: isMobile ? 20 : 28,
                }}
              >
                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: 'rgba(255,255,255,0.75)', fontSize: 11, fontWeight: '600', textTransform: 'uppercase', marginBottom: 4 }]}>
                  Estimated Project Cost
                </Text>
                <AutoFitText value={formatCurrency(result.estimated_cost)} maxFontSize={isMobile ? 28 : 36} minFontSize={18} style={{ color: '#fff', fontWeight: 'bold' }} captionStyle={{ color: 'rgba(255,255,255,0.8)' }} containerStyle={{ marginBottom: 4 }} />

                {result.estimated_range_display ? (
                  <View style={{ backgroundColor: 'rgba(255,255,255,0.2)', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, marginBottom: 12 }}>
                    <Text style={{ color: '#fff', fontSize: 13, fontWeight: '700' }}>
                      Prediction Range: {result.estimated_range_display}
                    </Text>
                    <Text style={{ color: 'rgba(255,255,255,0.8)', fontSize: 11, marginTop: 2 }}>
                      Reflects ±{result.prediction_range_pct || 15}% uncertainty margin for realistic budget envelope.
                    </Text>
                  </View>
                ) : null}

                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: 'rgba(255,255,255,0.7)', fontSize: 11, marginBottom: 16 }]}>
                  Calibrated via Sri Lanka material prices & physical quantities. Confirm with QS before contract signing.
                </Text>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                  {[
                    { label: 'Rate / Sq.Ft.', value: result.cost_per_sqft ? `LKR ${Number(result.cost_per_sqft).toLocaleString()}` : '—' },
                    { label: 'Location', value: result.features_used?.location },
                    { label: 'Type', value: result.features_used?.type },
                    { label: 'Quality', value: result.features_used?.quality },
                    { label: 'Model', value: result.model_source || 'Log-Scale Hybrid' },
                    { label: 'Calibrated', value: result.model_trained_on ? new Date(result.model_trained_on).toLocaleDateString() : '—' },
                  ].map(stat => (
                    <View key={stat.label} style={{ minWidth: '40%' }}>
                      <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: 'rgba(255,255,255,0.7)', fontSize: 11 }]}>{stat.label}</Text>
                      <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#fff', fontWeight: 'bold', fontSize: 14, marginTop: 2 }]}>{stat.value}</Text>
                    </View>
                  ))}
                </View>
                {result.price_basis?.sources ? (
                  <View style={{ marginTop: 14, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
                    <Text maxFontSizeMultiplier={1.3} style={{ color: '#fff', fontSize: 11, fontWeight: '700', marginBottom: 2 }}>Bottom-up price basis</Text>
                    {(['cement', 'steel', 'sand', 'aggregate'] as const).filter(k => result.price_basis.sources[k]).map(k => (
                      <Text key={k} maxFontSizeMultiplier={1.3} style={{ flexShrink: 1, minWidth: 0, color: 'rgba(255,255,255,0.85)', fontSize: 11 }}>
                        {k.charAt(0).toUpperCase() + k.slice(1)}: LKR {Number(result.price_basis.unit_prices_lkr?.[k] || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} / {({ cement: 'bag', steel: 'kg', sand: 'cube', aggregate: 'cube' } as Record<string, string>)[k]} · {result.price_basis.sources[k]}
                      </Text>
                    ))}
                    {result.price_basis.sources.escalation ? (
                      <Text maxFontSizeMultiplier={1.3} style={{ flexShrink: 1, minWidth: 0, color: 'rgba(255,255,255,0.85)', fontSize: 11 }}>Price escalation: {result.price_basis.sources.escalation}</Text>
                    ) : null}
                  </View>
                ) : null}

                {/* Physical BOQ Quantities */}
                {result.physical_quantities && (
                  <View style={{ marginTop: 20, paddingTop: 16, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.25)' }}>
                    <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: '700', textTransform: 'uppercase', marginBottom: 10 }]}>
                      Physical Quantities (Bottom-Up BOQ)
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <View style={{ backgroundColor: 'rgba(255,255,255,0.15)', padding: 10, borderRadius: 10, flex: 1, minWidth: '45%' }}>
                        <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11 }}>Cement (50kg bags)</Text>
                        <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 14, marginTop: 2 }}>
                          {Number(result.physical_quantities.cement_bags || 0).toLocaleString()} bags
                        </Text>
                      </View>
                      <View style={{ backgroundColor: 'rgba(255,255,255,0.15)', padding: 10, borderRadius: 10, flex: 1, minWidth: '45%' }}>
                        <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11 }}>Structural Steel</Text>
                        <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 14, marginTop: 2 }}>
                          {Number(result.physical_quantities.steel_kg || 0).toLocaleString()} kg
                        </Text>
                      </View>
                      <View style={{ backgroundColor: 'rgba(255,255,255,0.15)', padding: 10, borderRadius: 10, flex: 1, minWidth: '45%' }}>
                        <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11 }}>Sand & Aggregate</Text>
                        <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 13, marginTop: 2 }}>
                          {result.physical_quantities.sand_cubes || 0}c sand / {result.physical_quantities.aggregate_cubes || 0}c agg
                        </Text>
                      </View>
                      <View style={{ backgroundColor: 'rgba(255,255,255,0.15)', padding: 10, borderRadius: 10, flex: 1, minWidth: '45%' }}>
                        <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 11 }}>Site Labour (@Rs. 3.5k/d)</Text>
                        <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 14, marginTop: 2 }}>
                          {Number(result.physical_quantities.labour_worker_days || 0).toLocaleString()} days
                        </Text>
                      </View>
                    </View>
                  </View>
                )}

                {/* Per-prediction feature contributions */}
                {result.feature_contributions?.length > 0 && (
                  <View style={{ marginTop: 20, paddingTop: 16, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.25)' }}>
                    <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: 'rgba(255,255,255,0.7)', fontSize: 11, fontWeight: '600', textTransform: 'uppercase', marginBottom: 12 }]}>
                      Top Feature Contributions
                    </Text>
                    {result.feature_contributions.slice(0, 4).map((fc: any) => (
                      <View key={fc.name} style={{ marginBottom: 10 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                          <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: 'rgba(255,255,255,0.9)', fontSize: 12 }]}>{fc.name}</Text>
                          <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#fff', fontWeight: 'bold', fontSize: 12 }]}>{fc.value}%</Text>
                        </View>
                        <View style={{ width: '100%', height: 6, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 3, overflow: 'hidden' }}>
                          <View style={{ width: `${fc.value}%`, height: '100%', backgroundColor: 'rgba(255,255,255,0.85)', borderRadius: 3 }} />
                        </View>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            )}
          </View>

          {/* RIGHT: History + Feature Importance */}
          <View style={{ flex: isMobile ? undefined : 0.8, width: isMobile ? '100%' : undefined }}>

            {/* Estimation History */}
            <View
              style={{
                backgroundColor: '#fff',
                borderRadius: 16,
                borderWidth: 1,
                borderColor: '#F3F4F6',
                overflow: 'hidden',
                marginBottom: 16,
              }}
            >
              <View style={{ padding: 18, borderBottomWidth: 1, borderBottomColor: '#F3F4F6' }}>
                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontSize: 16, fontWeight: 'bold', color: '#1F2937', marginBottom: 10 }]}>
                  Recent Estimates
                </Text>
                {/* District Filter Bar */}
                <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false}>
                  <View style={{ flexDirection: 'row', gap: 6 }}>
                    {['All', ...Array.from(new Set(history.map(item => {
                      if (item.district) return item.district;
                      try {
                        const parsed = JSON.parse(item.project_name);
                        return parsed.district || parsed.inputs?.district || parsed.inputs?.location;
                      } catch {
                        for (const d of SRI_LANKA_DISTRICTS) {
                          if ((item.project_name || '').toLowerCase().includes(d.toLowerCase())) return d;
                        }
                      }
                      return null;
                    }).filter(Boolean)))].map(dist => (
                      <Pressable
                        key={dist}
                        onPress={() => setSelectedDistrictFilter(dist)}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 5,
                          borderRadius: 20,
                          backgroundColor: selectedDistrictFilter === dist ? '#F97316' : '#F3F4F6',
                          minHeight: 32,
                          justifyContent: 'center',
                        }}
                      >
                        <Text
                          maxFontSizeMultiplier={1.3}
                          style={{
                            fontSize: 12,
                            fontWeight: '600',
                            color: selectedDistrictFilter === dist ? '#fff' : '#4B5563',
                          }}
                        >
                          {dist}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </ScrollView>
              </View>

              {history.length === 0 ? (
                <View style={{ padding: 32, alignItems: 'center' }}>
                  <Ionicons name="document-outline" size={40} color="#E5E7EB" />
                  <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#9CA3AF', marginTop: 12, fontSize: 14 }]}>No estimations yet.</Text>
                </View>
              ) : (
                history
                  .filter(item => {
                    if (selectedDistrictFilter === 'All') return true;
                    let itemDist = item.district;
                    if (!itemDist) {
                      try {
                        const p = JSON.parse(item.project_name);
                        itemDist = p.district || p.inputs?.district || p.inputs?.location;
                      } catch {
                        for (const d of SRI_LANKA_DISTRICTS) {
                          if ((item.project_name || '').toLowerCase().includes(d.toLowerCase())) {
                            itemDist = d;
                            break;
                          }
                        }
                      }
                    }
                    return (itemDist || '').toLowerCase() === selectedDistrictFilter.toLowerCase();
                  })
                  .map((item, i) => {
                    let parsedTitle = item.project_name;
                    let parsedDistrict = item.district || 'National';
                    let parsedArea: any = null;

                    try {
                      const p = JSON.parse(item.project_name);
                      if (p.title) parsedTitle = p.title;
                      if (p.district) parsedDistrict = p.district;
                      else if (p.inputs?.district) parsedDistrict = p.inputs.district;
                      else if (p.inputs?.location) parsedDistrict = p.inputs.location;
                      if (p.inputs?.sq_ft) parsedArea = p.inputs.sq_ft;
                    } catch {
                      for (const d of SRI_LANKA_DISTRICTS) {
                        if ((item.project_name || '').toLowerCase().includes(d.toLowerCase())) {
                          parsedDistrict = d;
                          break;
                        }
                      }
                    }

                    const handleDownloadPdf = async () => {
                      const apiUrl = getApiUrl();
                      const url = `${apiUrl}/documents/estimation/${item.id}/pdf`;
                      Linking.openURL(url);
                    };

                    return (
                      <View
                        key={item.id}
                        style={{
                          padding: 16,
                          borderBottomWidth: 1,
                          borderBottomColor: '#F9FAFB',
                        }}
                      >
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <View style={{ flex: 1, marginRight: 8 }}>
                            <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontWeight: 'bold', color: '#1F2937', fontSize: 14 }]}>
                              {parsedTitle}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                              <View style={{ backgroundColor: '#FFF7ED', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                <Text maxFontSizeMultiplier={1.3} style={{ fontSize: 11, color: '#C2410C', fontWeight: '600' }}>
                                  📍 {parsedDistrict}
                                </Text>
                              </View>
                              {parsedArea && (
                                <View style={{ backgroundColor: '#F3F4F6', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 }}>
                                  <Text maxFontSizeMultiplier={1.3} style={{ fontSize: 11, color: '#4B5563' }}>
                                    {Number(parsedArea).toLocaleString()} sq.ft
                                  </Text>
                                </View>
                              )}
                            </View>
                          </View>
                          <Pressable
                            onPress={handleDownloadPdf}
                            style={{
                              padding: 6,
                              borderRadius: 8,
                              backgroundColor: '#FFF7ED',
                              alignItems: 'center',
                              justifyContent: 'center',
                              minHeight: 36,
                              minWidth: 36,
                            }}
                            accessibilityLabel="Download estimation PDF"
                          >
                            <Ionicons name="document-text-outline" size={18} color="#EA580C" />
                          </Pressable>
                        </View>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
                          <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#F97316', fontWeight: 'bold', fontSize: 15 }]}>
                            {formatCurrency(item.estimated_cost)}
                          </Text>
                          <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#9CA3AF', fontSize: 11 }]}>
                            {new Date(item.created_at).toLocaleDateString()}
                          </Text>
                        </View>
                      </View>
                    );
                  })
              )}
            </View>

            {/* Feature Importance */}
            {insights?.feature_importance && (
              <View
                style={{
                  backgroundColor: '#fff',
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: '#F3F4F6',
                  padding: 20,
                }}
              >
                <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { fontWeight: 'bold', color: '#1F2937', marginBottom: 16, fontSize: 15 }]}>
                  Feature Importance
                </Text>
                {insights.feature_importance.map((feat: any) => (
                  <View key={feat.name} style={{ marginBottom: 14 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 }}>
                      <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#4B5563', fontSize: 13 }]}>{feat.name}</Text>
                      <Text maxFontSizeMultiplier={1.3} style={[{ flexShrink: 1, minWidth: 0 }, { color: '#1F2937', fontWeight: 'bold', fontSize: 13 }]}>{feat.value}%</Text>
                    </View>
                    <View style={{ width: '100%', height: 8, backgroundColor: '#F3F4F6', borderRadius: 4, overflow: 'hidden' }}>
                      <View style={{ width: `${feat.value}%`, height: '100%', backgroundColor: '#F97316', borderRadius: 4 }} />
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        </View>
      </ScrollView>
    </View>
  );
}
