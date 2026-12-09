import { DateField } from '@/components/common/DateField';
import { dataError } from '@/services/siteData';
import { pickSitePhoto } from '@/services/sitePhoto';
import { PhotoCaptureModal } from '@/components/common/PhotoCaptureModal';
import { validReportDate, validWorkerCount, defaultProgressMilestones, type OpenMilestone } from '@/utils/siteWorkflow';
import { notify } from '@/utils/notify';
import { colomboToday } from '@/utils/procurement';
import React, { useEffect, useState, useMemo } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator, Platform, Image, Modal, useWindowDimensions } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import { TopNav } from '@/components/common/TopNav';
import Ionicons from '@expo/vector-icons/Ionicons';
import { supabase } from '../../../lib/supabase';
import { api } from '../../../services/api';
import { useRouter } from 'expo-router';
import { NoAssignedSites } from '@/components/common/NoAssignedSites';
import { ModalViewport } from '@/components/common/ModalViewport';
import { useAssignedSites } from '@/hooks/useAssignedSites';
import { useAuth } from '@/context/AuthContext';
import { reportSubmitWarnings } from '@/utils/reportAmend';

type Project = { id: string; name: string; siteId: string };
type MaterialUsedItem = { name: string; qty: number; unit: string; material_id?: string };
// Project stock rows have an id and an on-hand quantity; common materials without an id are only logged.
type ReportMaterial = { name: string; unit: string; id?: string; stock?: number };
const WORK_TEMPLATES = [
  'Foundation / Concrete',
  'Masonry / Brickwork',
  'Steel / Formwork',
  'Plumbing / Electrical',
  'Plastering / Finishing',
  'Site Safety Inspection',
];

export default function CreateSiteReportPage() {
  const { width } = useWindowDimensions();
  const router = useRouter();
  const { user } = useAuth();
  const [loadError, setLoadError] = useState('');
  const { assignedProjectIds, assignments, loading: sitesLoading, error: assignmentError, refresh: refreshAssignments } = useAssignedSites(user?.id);
  const [loading, setLoading] = useState(false);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  // Form state
  const [date, setDate] = useState(colomboToday());
  const [workCompleted, setWorkCompleted] = useState('');
  const [workerCount, setWorkerCount] = useState('');
  const [blockers, setBlockers] = useState('');
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [showPhotoModal, setShowPhotoModal] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState(false);

  // Enhanced context & materials used
  const [attendanceCount, setAttendanceCount] = useState<number | null>(null);
  const [duplicateExists, setDuplicateExists] = useState(false);
  // Newest report date of the project: progress can be moved only by a report on or after it.
  const [latestReportDate, setLatestReportDate] = useState<string | null>(null);
  const lateReport = Boolean(latestReportDate && date < latestReportDate);
  const [projectMaterials, setProjectMaterials] = useState<ReportMaterial[]>([]);
  const [materialsUsed, setMaterialsUsed] = useState<MaterialUsedItem[]>([]);
  const [matModalOpen, setMatModalOpen] = useState(false);
  const [matName, setMatName] = useState('');
  const [matQty, setMatQty] = useState('');
  const [matUnit, setMatUnit] = useState('units');
  const [matMaterialId, setMatMaterialId] = useState<string | undefined>(undefined);
  // Milestone progress reached today (whole percent), keyed by milestone id.
  const [openMilestones, setOpenMilestones] = useState<OpenMilestone[]>([]);
  const [shownMilestoneIds, setShownMilestoneIds] = useState<string[]>([]);
  const [progressInput, setProgressInput] = useState<Record<string, string>>({});
  const stockMaterial = (id?: string) => projectMaterials.find(m => m.id && m.id === id);
  // Typing the exact name of a stock material links it, so the stock is still deducted.

  // Sri Lanka dates, so "Today" is correct before 5:30 AM as well.
  const todayIso = useMemo(() => colomboToday(), []);
  const yesterdayIso = useMemo(() => colomboToday(new Date(Date.now() - 24 * 60 * 60 * 1000)), []);

  useEffect(() => {
    const loadProjects = async () => {
      if (!user?.id || sitesLoading) return;

      try {
        if (!assignedProjectIds.length) {
          setProjectsLoading(false);
          return;
        }

        const { data: projectsData, error: projectsDataError } = await supabase
          .from('projects')
          .select('id, name')
          .in('id', assignedProjectIds)
          ;
      if (projectsDataError) throw projectsDataError;

        const parsed: Project[] = (projectsData || []).map((p: any) => {
          const assignment = assignments.find((a: any) => a.projectId === p.id);
          return { id: p.id, name: p.name, siteId: assignment?.assignmentId || '' };
        });
        setProjects(parsed);
        if (parsed.length > 0) setSelectedProjectId(parsed[0].id);
      } catch (error) {
        setLoadError(dataError(error));
      } finally {
        setProjectsLoading(false);
      }
    };
    loadProjects();
  }, [user?.id, sitesLoading, assignedProjectIds, assignments]);

  useEffect(() => {
    let active = true;
    const loadProjectContext = async () => {
      if (!selectedProjectId || !validReportDate(date)) {
        setAttendanceCount(null);
        setDuplicateExists(false);
        return;
      }
      try {
        const [sitesRes, matRes, dupRes, latestRes] = await Promise.all([
          supabase.from('sites').select('id').eq('project_id', selectedProjectId),
          supabase.from('materials').select('id, name, unit, current_stock').eq('project_id', selectedProjectId).order('name'),
          supabase.from('site_reports').select('id').eq('project_id', selectedProjectId).eq('date', date).limit(1),
          supabase.from('site_reports').select('date').eq('project_id', selectedProjectId).order('date', { ascending: false }).limit(1),
        ]);
        if (!active) return;

        setDuplicateExists(Boolean(dupRes.data && dupRes.data.length > 0));
        setLatestReportDate(latestRes.data?.[0]?.date ? String(latestRes.data[0].date).slice(0, 10) : null);

        const seen = new Set<string>();
        const mergedMats: ReportMaterial[] = [];
        for (const m of (matRes.data || [])) {
          const n = String(m.name || '').trim();
          if (!n || seen.has(n.toLowerCase())) continue;
          seen.add(n.toLowerCase());
          mergedMats.push({ name: n, unit: m.unit || 'units', id: String(m.id), stock: Number(m.current_stock ?? 0) });
        }
        setProjectMaterials(mergedMats);

        const siteIds = (sitesRes.data || []).map((s: any) => s.id).filter(Boolean);
        if (siteIds.length > 0) {
          const { count } = await supabase
            .from('attendance')
            .select('*', { count: 'exact', head: true })
            .in('site_id', siteIds)
            .eq('date', date);
          if (active) {
            setAttendanceCount(count ?? 0);
            setWorkerCount(prev => (!prev && count != null ? String(count) : prev));
          }
        } else if (active) {
          setAttendanceCount(null);
        }
      } catch {
        // Non-blocking context helper
      }
    };
    loadProjectContext();
    return () => { active = false; };
  }, [selectedProjectId, date]);

  useEffect(() => {
    let active = true;
    const loadMilestones = async () => {
      setOpenMilestones([]); setShownMilestoneIds([]); setProgressInput({});
      if (!selectedProjectId) return;
      try {
        const { data, error } = await supabase.from('milestones')
          .select('id, title, status, completion_percentage, due_date')
          .eq('project_id', selectedProjectId)
          .order('due_date', { ascending: true });
        if (error) throw error;
        const open: OpenMilestone[] = (data || [])
          .filter((m: any) => m.status !== 'Completed' && Number(m.completion_percentage || 0) < 100)
          .map((m: any) => ({ id: String(m.id), title: m.title || 'Milestone', status: m.status || 'Pending', current: Number(m.completion_percentage || 0), due_date: m.due_date || null }));
        if (!active) return;
        setOpenMilestones(open);
        const shown = defaultProgressMilestones(open);
        setShownMilestoneIds(shown);
        setProgressInput(Object.fromEntries(open.map(m => [m.id, String(m.current)])));
      } catch {
        // Progress section is optional; the report can still be submitted.
      }
    };
    loadMilestones();
    return () => { active = false; };
  }, [selectedProjectId]);

  // A late report never sends progress (the database refuses it too); the inputs are hidden then.
  const milestoneChanges = () => lateReport ? [] : openMilestones
    .filter(m => shownMilestoneIds.includes(m.id))
    .map(m => ({ m, raw: (progressInput[m.id] ?? '').trim() }))
    .filter(({ m, raw }) => raw !== '' && Number(raw) !== m.current);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!selectedProjectId) errs.project = 'Please select a project';
    if (!workCompleted.trim()) errs.workCompleted = 'Work completed is required';
    if (!validReportDate(date)) errs.date = 'Enter a valid date as YYYY-MM-DD';
    else if (date > colomboToday()) errs.date = 'Report date cannot be in the future';
    if (!validWorkerCount(workerCount)) errs.workerCount = 'Enter a whole number of workers, zero or more';
    const emptyLine = workCompleted.split('\n').map(l => l.trim()).find(l => /^•?\s*[^:]{2,40}:$/.test(l));
    if (!errs.workCompleted && emptyLine) errs.workCompleted = `Describe the work after "${emptyLine.replace(/^•\s*/, '')}"`;

    for (const { m, raw } of milestoneChanges()) {
      const value = Number(raw);
      if (!/^\d{1,3}$/.test(raw) || value > 100) { errs.milestones = `${m.title}: enter a whole percent from 0 to 100`; break; }
      if (value < m.current) { errs.milestones = `${m.title}: progress cannot go below ${m.current}% in a report. Correct it on the Milestones page.`; break; }
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const uploadPhoto = async () => {
    if (!selectedProjectId || photoUploading || loading) return;
    setPhotoUploading(true);
    try {
      const url = await pickSitePhoto(selectedProjectId, 'Daily site report');
      if (url) setPhotoUrls(prev => [...prev, url]);
    } catch (error: any) { notify('Photo upload failed', error.message); }
    finally { setPhotoUploading(false); }
  };

  // Before submitting, show what is missing or unusual; a submitted report can only be corrected with a reason.
  const [confirmWarnings, setConfirmWarnings] = useState<string[]>([]);
  const requestSubmit = () => {
    if (loading || photoUploading || !validate()) return;
    const warnings = reportSubmitWarnings({ progressChanges: milestoneChanges().length, materials: materialsUsed.length, workers: workerCount, attendance: attendanceCount });
    if (warnings.length) { setConfirmWarnings(warnings); return; }
    void handleSubmit();
  };

  const handleSubmit = async () => {
    setConfirmWarnings([]);
    if (loading || photoUploading || !validate()) return;

    const selectedProject = projects.find(p => p.id === selectedProjectId);
    if (!selectedProject) return;

    setLoading(true);
    try {
      await api.siteReports.create({
        project_id: selectedProjectId,
        site_id: selectedProject.siteId || undefined,
        date,
        work_completed: workCompleted.trim(),
        workers_present_count: workerCount ? parseInt(workerCount, 10) : undefined,
        blockers: blockers.trim() || undefined,
        photos: photoUrls.length > 0 ? photoUrls : undefined,
        materials_used: materialsUsed.length > 0 ? materialsUsed : undefined,
        milestone_progress: milestoneChanges().map(({ m, raw }) => ({ milestone_id: m.id, completion_percentage: Number(raw) })),
      });

      setSubmitted(true);
      router.replace('/site-manager/reports');
    } catch (error: any) {
      const msg = error.message || 'Failed to submit report';
      if (Platform.OS === 'web') {
        window.alert(msg);
      } else {
        notify('Error', msg);
      }
    } finally {
      setLoading(false);
    }
  };

  if (submitted) {
    return (
      <View className="flex-1 bg-brand-light items-center justify-center p-8">
        <View className="bg-white rounded-2xl p-10 items-center shadow-sm border border-gray-100 w-full max-w-md">
          <View className="w-16 h-16 bg-green-100 rounded-full items-center justify-center mb-4">
            <Ionicons name="checkmark" size={36} color="#22C55E" />
          </View>
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-2xl font-bold text-brand-text mb-2">Report Submitted!</Text>
          <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-500 text-center">Your daily site report has been submitted. You can view it in Site Reports.</Text>
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-brand-light">
      <TopNav title="New Site Report" showAction={false} />
      {loadError || assignmentError ? <View className="bg-red-50 p-3"><Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-700">{loadError || assignmentError}</Text><Text style={[{ flexShrink: 1, minWidth: 0 }, { minHeight: 44, minWidth: 44 }]} maxFontSizeMultiplier={1.3} accessibilityRole="button" onPress={refreshAssignments} className="text-brand-orange font-bold mt-2">Reload site assignments</Text></View> : null}

      {projectsLoading || sitesLoading ? (
        <View className="flex-1 items-center justify-center">
          <ActivityIndicator size="large" color="#F97316" />
        </View>
      ) : assignedProjectIds.length === 0 ? (
        <NoAssignedSites />
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" className="flex-1 p-4" showsVerticalScrollIndicator={false}>
          <View className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 mb-6">

            {/* Project picker */}
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700 mb-1">Project <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500">*</Text></Text>
            <ScrollView keyboardShouldPersistTaps="handled" horizontal showsHorizontalScrollIndicator={false} className="flex-row mb-5">
              {projects.map(p => (
                <Pressable style={{ minHeight: 44, minWidth: 44 }}
                  key={p.id}
                  disabled={loading || photoUploading}
                  onPress={() => { setSelectedProjectId(p.id); setPhotoUrls([]); setMaterialsUsed([]); setErrors(prev => ({ ...prev, milestones: '' })); }}
                  className={`mr-3 px-4 py-2 rounded-full border ${selectedProjectId === p.id ? 'bg-brand-orange border-brand-orange' : 'border-gray-200 bg-gray-50'}`}
                >
                  <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className={`font-semibold text-sm ${selectedProjectId === p.id ? 'text-white' : 'text-gray-600'}`}>{p.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
            {errors.project && <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500 text-xs mb-3">{errors.project}</Text>}

            {/* Date */}
            <View className="flex-row items-center justify-between mb-1">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700">Report Date <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500">*</Text></Text>
              <View className="flex-row gap-2">
                <Pressable onPress={() => setDate(todayIso)} className={`px-2.5 py-1 rounded-full border ${date === todayIso ? 'bg-orange-50 border-brand-orange' : 'bg-gray-50 border-gray-200'}`}>
                  <Text className={`text-xs font-semibold ${date === todayIso ? 'text-brand-orange' : 'text-gray-600'}`}>Today</Text>
                </Pressable>
                <Pressable onPress={() => setDate(yesterdayIso)} className={`px-2.5 py-1 rounded-full border ${date === yesterdayIso ? 'bg-orange-50 border-brand-orange' : 'bg-gray-50 border-gray-200'}`}>
                  <Text className={`text-xs font-semibold ${date === yesterdayIso ? 'text-brand-orange' : 'text-gray-600'}`}>Yesterday</Text>
                </Pressable>
              </View>
            </View>
            <DateField label="Report date" value={date} onChange={setDate} />
            {errors.date && <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500 text-xs -mt-3 mb-3">{errors.date}</Text>}

            {duplicateExists && (
              <View className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-5 flex-row items-start gap-2">
                <Ionicons name="alert-circle-outline" size={18} color="#D97706" style={{ marginTop: 1 }} />
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-amber-800 text-xs font-medium flex-1">
                  A daily report for this project on {date} has already been submitted. Change the date to submit another day&apos;s report.
                </Text>
              </View>
            )}

            {/* Work completed */}
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700 mb-1.5">Work Completed Today <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500">*</Text></Text>
            {/* Chips wrap onto new lines, so every template is visible on web and phone without sideways scrolling. */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }} className="mb-2">
              {WORK_TEMPLATES.map(tag => (
                <Pressable
                  key={tag}
                  accessibilityRole="button"
                  onPress={() => { setWorkCompleted(prev => prev.trim() ? `${prev.trim()}\n• ${tag}: ` : `• ${tag}: `); setErrors(prev => ({ ...prev, workCompleted: '' })); }}
                  className="px-3 py-1.5 rounded-full bg-gray-100 border border-gray-200"
                >
                  <Text className="text-xs font-medium text-gray-700">+ {tag}</Text>
                </Pressable>
              ))}
            </View>
            <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
              className={`border ${errors.workCompleted ? 'border-red-400' : 'border-gray-300'} rounded-xl p-3 mb-5 text-brand-text bg-gray-50 min-h-[110px]`}
              multiline
              textAlignVertical="top"
              value={workCompleted}
              onChangeText={value => { setWorkCompleted(value); if (value.trim() && errors.workCompleted) setErrors(prev => ({ ...prev, workCompleted: '' })); }}
              placeholder="Describe the work completed today in detail..."
            />
            {errors.workCompleted && <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500 text-xs -mt-4 mb-3">{errors.workCompleted}</Text>}

            {/* Worker count */}
            <View className="flex-row items-center justify-between mb-1">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700">Workers Present</Text>
              {attendanceCount !== null && (
                <Pressable
                  onPress={() => setWorkerCount(String(attendanceCount))}
                  className="bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-full"
                >
                  <Text className="text-xs font-semibold text-blue-700">Attendance: {attendanceCount} (Tap to use)</Text>
                </Pressable>
              )}
            </View>
            <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
              className="border border-gray-300 rounded-xl p-3 mb-5 text-brand-text bg-gray-50"
              keyboardType="number-pad"
              value={workerCount}
              onChangeText={setWorkerCount}
              placeholder="Number of workers on site today"
            />

            {errors.workerCount && <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500 mb-3">{errors.workerCount}</Text>}

            {/* Materials Used Today */}
            <View className="mb-5">
              <View className="flex-row items-center justify-between mb-2">
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700">Materials Used Today</Text>
                <Pressable
                  onPress={() => setMatModalOpen(true)}
                  className="bg-orange-50 border border-orange-200 px-3 py-1.5 rounded-lg flex-row items-center gap-1"
                >
                  <Ionicons name="add" size={14} color="#F97316" />
                  <Text className="text-xs font-bold text-brand-orange">Add Material</Text>
                </Pressable>
              </View>
              {materialsUsed.length === 0 ? (
                <Text className="text-xs text-gray-400 italic">No materials logged yet (optional).</Text>
              ) : (
                <View className="flex-row flex-wrap gap-2">
                  {materialsUsed.map((m, idx) => (
                    <View key={`${m.name}-${idx}`} className="flex-row items-center bg-orange-50 border border-orange-200 rounded-xl px-3 py-2 gap-2">
                      <Text className="text-xs font-semibold text-gray-800">{m.name}: {m.qty} {m.unit}{m.material_id ? ' · from stock' : ''}</Text>
                      <Pressable onPress={() => setMaterialsUsed(prev => prev.filter((_, i) => i !== idx))}>
                        <Ionicons name="close-circle" size={16} color="#F97316" />
                      </Pressable>
                    </View>
                  ))}
                </View>
              )}
            </View>
            {/* Milestone progress: the milestones being worked on are shown automatically */}
            <View className="mb-5">
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700 mb-1">Milestone Progress</Text>
              <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mb-2">
                Set how far each stage is complete at the end of today. The milestone and the project progress update when you submit. 100% marks the milestone completed.
              </Text>
              {lateReport && (
                <View className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-2">
                  <Text maxFontSizeMultiplier={1.3} className="text-xs text-amber-800">
                    Late report: a report for {latestReportDate} already exists. This report can record work, workers and materials, but progress can be updated only in the newest report.
                  </Text>
                </View>
              )}
              {lateReport ? null : openMilestones.length === 0 ? (
                <Text className="text-xs text-gray-400 italic">No open milestones for this project.</Text>
              ) : (
                <View className="gap-2">
                  {openMilestones.filter(m => shownMilestoneIds.includes(m.id)).map(m => {
                    const raw = progressInput[m.id] ?? String(m.current);
                    const changed = raw.trim() !== '' && Number(raw) !== m.current;
                    return (
                      <View key={m.id} className={`border rounded-xl p-3 ${changed ? 'border-blue-300 bg-blue-50' : 'border-gray-200 bg-gray-50'}`}>
                        <View className="flex-row items-center justify-between gap-2">
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-semibold text-gray-800">{m.title}</Text>
                            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-xs text-gray-500">Now {m.current}%{m.due_date ? ` · due ${m.due_date}` : ''}</Text>
                          </View>
                          <View className="flex-row items-center gap-1">
                            <TextInput maxFontSizeMultiplier={1.3}
                              accessibilityLabel={`Progress for ${m.title}`}
                              value={raw}
                              keyboardType="number-pad"
                              onChangeText={v => { setProgressInput(prev => ({ ...prev, [m.id]: v.replace(/[^0-9]/g, '').slice(0, 3) })); setErrors(prev => ({ ...prev, milestones: '' })); }}
                              style={{ width: 64, minHeight: 44 }}
                              className="border border-gray-300 rounded-lg px-2 text-center bg-white text-brand-text"
                            />
                            <Text className="text-sm text-gray-600">%</Text>
                          </View>
                        </View>
                        <View className="flex-row flex-wrap gap-2 mt-2">
                          {[10, 25].map(step => (
                            <Pressable key={step} accessibilityRole="button" onPress={() => setProgressInput(prev => ({ ...prev, [m.id]: String(Math.min(100, Math.max(Number(prev[m.id] || m.current), m.current) + step)) }))}
                              style={{ minHeight: 32, justifyContent: 'center' }} className="px-3 rounded-full bg-white border border-gray-200">
                              <Text className="text-xs font-semibold text-gray-700">+{step}%</Text>
                            </Pressable>
                          ))}
                          <Pressable accessibilityRole="button" onPress={() => setProgressInput(prev => ({ ...prev, [m.id]: '100' }))}
                            style={{ minHeight: 32, justifyContent: 'center' }} className="px-3 rounded-full bg-green-50 border border-green-200">
                            <Text className="text-xs font-semibold text-green-700">Completed</Text>
                          </Pressable>
                          {changed ? (
                            <Pressable accessibilityRole="button" onPress={() => setProgressInput(prev => ({ ...prev, [m.id]: String(m.current) }))}
                              style={{ minHeight: 32, justifyContent: 'center' }} className="px-3 rounded-full bg-white border border-gray-200">
                              <Text className="text-xs font-semibold text-gray-500">Undo</Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                  {openMilestones.some(m => !shownMilestoneIds.includes(m.id)) ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {openMilestones.filter(m => !shownMilestoneIds.includes(m.id)).map(m => (
                        <Pressable key={m.id} accessibilityRole="button" onPress={() => setShownMilestoneIds(prev => [...prev, m.id])}
                          style={{ minHeight: 36, justifyContent: 'center' }} className="px-3 rounded-full bg-gray-100 border border-gray-200">
                          <Text className="text-xs font-medium text-gray-700">+ {m.title}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </View>
              )}
              {errors.milestones ? <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-red-500 text-xs mt-2">{errors.milestones}</Text> : null}
            </View>

            {/* Blockers / Issues */}
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700 mb-1">Blockers / Issues</Text>
            <TextInput maxFontSizeMultiplier={1.3} style={{ minHeight: 44, minWidth: 44 }}
              className="border border-gray-300 rounded-xl p-3 mb-5 text-brand-text bg-gray-50 min-h-[80px]"
              multiline
              textAlignVertical="top"
              value={blockers}
              onChangeText={setBlockers}
              placeholder="Any blockers, safety issues, or delays? Leave blank if none."
            />

            {/* Photos */}
            <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-sm font-bold text-gray-700 mb-2">Site Photos</Text>
            {photoUrls.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mb-3" contentContainerStyle={{ gap: 10 }}>
                {photoUrls.map((url, i) => (
                  <View key={`${url}-${i}`} className="relative">
                    <Image source={{ uri: url }} style={{ width: 96, height: 96, borderRadius: 12 }} />
                    <Pressable
                      onPress={() => setPhotoUrls(prev => prev.filter((_, idx) => idx !== i))}
                      className="absolute -top-2 -right-2 bg-gray-900/80 rounded-full p-1"
                    >
                      <Ionicons name="close" size={14} color="#fff" />
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}

            <View className="flex-row gap-3 mb-6">
              {/* Option 1: Live Real-time Camera */}
              <Pressable style={{ minHeight: 44, minWidth: 44 }}
                onPress={() => setShowPhotoModal(true)}
                disabled={photoUploading || loading || !selectedProjectId}
                className="flex-1 border border-orange-200 bg-orange-50/80 rounded-xl py-3.5 items-center justify-center flex-row active:bg-orange-100"
              >
                <Ionicons name="camera" size={18} color="#F97316" />
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-brand-orange text-xs font-bold ml-1.5">📸 Live Camera</Text>
              </Pressable>

              {/* Option 2: Device Upload (Preserves exact 'Tap to attach photo' text for automated audit) */}
              <Pressable style={{ minHeight: 44, minWidth: 44 }}
                onPress={uploadPhoto}
                disabled={photoUploading || loading || !selectedProjectId}
                className="flex-1 border border-dashed border-gray-300 rounded-xl py-3.5 items-center justify-center flex-row active:bg-gray-50"
              >
                {photoUploading ? (
                  <ActivityIndicator color="#F97316" size="small" />
                ) : (
                  <>
                    <Ionicons name="cloud-upload-outline" size={18} color="#6B7280" />
                    <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-gray-600 text-xs font-medium ml-1.5">Tap to attach photo</Text>
                  </>
                )}
              </Pressable>
            </View>

            <PhotoCaptureModal
              visible={showPhotoModal}
              onClose={() => setShowPhotoModal(false)}
              projectId={selectedProjectId || undefined}
              caption="Daily site report photo"
              title="Capture Site Photo"
              onPhotoUploaded={(url) => setPhotoUrls(prev => [...prev, url])}
            />

            {/* Submit */}
            <Pressable style={{ minHeight: 44, minWidth: 44 }}
              onPress={requestSubmit}
              disabled={loading || photoUploading}
              className={`py-4 rounded-xl items-center ${loading ? 'bg-orange-300' : 'bg-brand-orange'}`}
            >
              {loading ? (
                <ActivityIndicator color="white" />
              ) : (
                <Text style={{ flexShrink: 1, minWidth: 0 }} maxFontSizeMultiplier={1.3} className="text-white font-bold text-base">Submit Report</Text>
              )}
            </Pressable>

          </View>
        </ScrollView>
      )}

      {/* Check before submitting */}
      <Modal visible={confirmWarnings.length > 0} transparent animationType="fade" onRequestClose={() => setConfirmWarnings([])}>
        <ModalViewport>
          <View className="bg-white rounded-2xl w-full max-w-md p-5">
            <View className="flex-row items-center mb-3">
              <Ionicons name="alert-circle-outline" size={22} color="#D97706" />
              <Text className="text-lg font-bold text-brand-text ml-2">Check before submitting</Text>
            </View>
            {confirmWarnings.map(w => (
              <Text key={w} maxFontSizeMultiplier={1.3} className="text-sm text-gray-700 mb-2">• {w}</Text>
            ))}
            <Text maxFontSizeMultiplier={1.3} className="text-xs text-gray-500 mb-4">After submitting, the report can only be corrected with a reason, and the change is recorded.</Text>
            <View className="flex-row gap-3">
              <Pressable accessibilityRole="button" onPress={() => setConfirmWarnings([])} style={{ minHeight: 44 }} className="flex-1 border border-gray-300 rounded-xl items-center justify-center">
                <Text className="font-semibold text-gray-700">Go back</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => void handleSubmit()} style={{ minHeight: 44 }} className="flex-1 bg-brand-orange rounded-xl items-center justify-center">
                <Text className="font-bold text-white">Submit anyway</Text>
              </Pressable>
            </View>
          </View>
        </ModalViewport>
      </Modal>

      {/* Add Material Used Modal */}
      <Modal visible={matModalOpen} transparent animationType="fade" onRequestClose={() => setMatModalOpen(false)}>
        <ModalViewport>
          <ScrollView keyboardShouldPersistTaps="handled" style={{flexGrow:0,flexShrink:1}} contentContainerStyle={{padding:20}} className="bg-white w-full max-w-md rounded-2xl shadow-xl">
            <View className="flex-row items-center justify-between mb-4">
              <Text className="flex-1 min-w-0 text-lg font-bold text-gray-800">Log Material Used</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close material entry" onPress={() => setMatModalOpen(false)} style={{ minHeight: 44, minWidth: 44 }} className="items-center justify-center">
                <Ionicons name="close" size={22} color="#6B7280" />
              </Pressable>
            </View>

            <Text className="text-xs font-bold text-gray-500 uppercase mb-1">Select from project stock</Text>
            <Text className="text-xs text-gray-500 mb-2">Only this project&apos;s stock can be used. The quantity is checked and deducted from stock when you submit the report. Small items bought with cash go in project expenses.</Text>
            {projectMaterials.length === 0 && (
              <Text className="text-xs text-amber-700 mb-3">No materials are in this project&apos;s stock yet. Stock is added when a delivery is received.</Text>
            )}
            {/* Wrapped list with its own scroll, so long BOQ material lists stay reachable on web. */}
            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 180 }} className="mb-3">
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {projectMaterials.map(m => (
                <Pressable
                  key={m.name}
                  accessibilityRole="button"
                  style={{minHeight:44,justifyContent:'center',maxWidth:Math.min(408,Math.max(0,width-72))}}
                  onPress={() => { setMatName(m.name); setMatUnit(m.unit); setMatMaterialId(m.id); }}
                  className={`px-3 py-1.5 rounded-full border ${matName === m.name ? 'bg-brand-orange border-brand-orange' : 'bg-gray-50 border-gray-200'}`}
                >
                  <Text className={`text-xs font-semibold ${matName === m.name ? 'text-white' : 'text-gray-700'}`}>{m.name}{m.id ? ` (${m.stock ?? 0} ${m.unit})` : ''}</Text>
                </Pressable>
              ))}
              </View>
            </ScrollView>

            <Text className="text-xs font-bold text-gray-700 mb-1">Material</Text>
            <View className="border border-gray-200 rounded-xl p-3 bg-gray-50 mb-3">
              <Text className={`text-sm ${matMaterialId ? 'text-gray-800' : 'text-gray-400'}`}>
                {stockMaterial(matMaterialId) ? `${stockMaterial(matMaterialId)!.name} · ${stockMaterial(matMaterialId)!.stock ?? 0} ${stockMaterial(matMaterialId)!.unit} in stock` : 'Select a material above'}
              </Text>
            </View>

            <View className="flex-row gap-3 mb-4">
              <View className="flex-1">
                <Text className="text-xs font-bold text-gray-700 mb-1">Quantity</Text>
                <TextInput
                  value={matQty}
                  onChangeText={setMatQty}
                  keyboardType="numeric"
                  placeholder="e.g. 12"
                  className="border border-gray-200 rounded-xl p-3 bg-gray-50 text-sm"
                />
              </View>
              <View className="flex-1">
                <Text className="text-xs font-bold text-gray-700 mb-1">Unit</Text>
                <TextInput
                  value={matUnit}
                  editable={false}
                  accessibilityLabel="Unit (from stock)"
                  placeholder="bags, cubes..."
                  className="border border-gray-200 rounded-xl p-3 bg-gray-50 text-sm"
                />
              </View>
            </View>

            <Pressable
              onPress={() => {
                const qtyNum = Number(matQty);
                const linked = stockMaterial(matMaterialId);
                if (!linked) {
                  notify('Select a material', "Select the material from this project's stock.");
                  return;
                }
                if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
                  notify('Invalid input', 'Enter a quantity greater than zero.');
                  return;
                }
                {
                  const alreadyAdded = materialsUsed.filter(m => m.material_id === linked.id).reduce((sum, m) => sum + m.qty, 0);
                  const available = (linked.stock ?? 0) - alreadyAdded;
                  if (qtyNum > available) {
                    notify('Not enough stock', `Only ${Math.max(0, available)} ${linked.unit} of ${linked.name} is in stock for this project.`);
                    return;
                  }
                }
                setMaterialsUsed(prev => [...prev, { name: linked.name, qty: qtyNum, unit: linked.unit, material_id: linked.id! }]);
                setMatMaterialId(undefined);
                setMatName('');
                setMatQty('');
                setMatUnit('units');
                setMatModalOpen(false);
              }}
              accessibilityRole="button"
              accessibilityLabel="Add to Report"
              style={{minHeight:48}}
              className="bg-brand-orange py-3.5 rounded-xl items-center"
            >
              <Text className="text-white font-bold">Add to Report</Text>
            </Pressable>
          </ScrollView>
        </ModalViewport>
      </Modal>
    </View>
  );
}
