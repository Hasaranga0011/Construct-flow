import { api } from "@/services/api";
import { notificationRoute } from '@/utils/notificationRoute';
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, Pressable, Modal, useWindowDimensions, Linking, Alert, Platform } from 'react-native';
import { ContentScrollView as ScrollView } from '@/components/common/ContentScrollView';
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter, useLocalSearchParams } from "expo-router";
import QRCode from "react-native-qrcode-svg";
import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabase";
import { useAsyncData } from "@/hooks/useAsyncData";
import { Card, Button, EmptyState, ErrorState, LoadingState } from "@/components/ui";
import { StatusBadge } from "@/components/common/StatusBadge";
import { StatCard } from "@/components/common/StatCard";
import { AutoFitText } from "@/components/common/AutoFitText";
import { TopNav } from "@/components/common/TopNav";
import { Attendance, attendanceForWorker, rows, profileForWorker, cachedWorker, workerRequest, money, dateLabel, timeLabel, todayKey, monthRange } from "@/services/workerData";
import { formatHoursMinutes, formatOvertimeHoursMinutes, formatMinutes, getAttendanceStatus, sumWorkedMinutes, sumOvertimeMinutes } from "@/utils/format";
import { deliverReport } from "@/components/reports/reportDelivery";

type Resource = ReturnType<typeof useAsyncData<any>>;
function UpdateItem({
  notification,
  expanded,
  onRead,
}: {
  notification: any;
  expanded: boolean;
  onRead: () => void;
}) {
  const { user } = useAuth();
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const markRead = async () => {
    if (!user || busy) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    setBusy(true);
    setError("");
    try {
      await api.patch("/notifications/mark-read", { ids: [notification.id] });
      onRead();
    } catch (e: any) {
      setError(
        controller.signal.aborted
          ? "Request timed out. Please try again."
          : e.message,
      );
    } finally {
      clearTimeout(timer);
      setBusy(false);
    }
  };
  return (
    <View className="gap-2">
      <Text className="font-semibold dark:text-white">
        {notification.title}
      </Text>
      <BodyText>{notification.message}</BodyText>
      <BodyText>{dateLabel(notification.created_at)}</BodyText>
      {notification.link === "/worker/payroll" && (
        <Button
          label="View payslip"
          variant="secondary"
          onPress={() => router.push("/worker/payroll")}
        />
      )}
      {!!notification.link&&notification.link!=="/worker/payroll"&&<Button label="Open related page" variant="secondary" onPress={()=>{void markRead();router.push(notificationRoute(notification.link,'worker') as any);}}/>}
      {expanded && !notification.is_read && (
        <Button
          label="Mark as read"
          variant="secondary"
          loading={busy}
          onPress={markRead}
        />
      )}
      {!!error && <ErrorState message={error} onRetry={markRead} />}
    </View>
  );
}
const waiting =
  "Waiting for site assignment. Your Project Manager will assign you soon.";
export function BodyText({ children }: { children: React.ReactNode }) {
  return (
    <Text className="text-sm text-slate-600 dark:text-slate-300 flex-shrink min-w-0">
      {children}
    </Text>
  );
}
function Block({
  title,
  state,
  children,
  empty,
}: {
  title: string;
  state: Resource;
  children: (data: any) => React.ReactNode;
  empty?: string;
}) {
  return (
    <Card style={{ marginBottom: 0, minWidth: 0 }}>
      <Text className="text-base font-semibold text-slate-900 dark:text-white mb-3">
        {title}
      </Text>
      {state.loading ? (
        <LoadingState />
      ) : state.error ? (
        <ErrorState message={state.error} onRetry={state.retry} />
      ) : state.data == null ||
        (!!empty && Array.isArray(state.data) && !state.data.length) ? (
        <EmptyState title={empty || "Nothing here yet"} message="" />
      ) : (
        children(state.data)
      )}
    </Card>
  );
}
function useWorkerResource(kind: string, month: string, enabled = true) {
  const { user } = useAuth();
  const id = user?.id;
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (!enabled) return null;
      if (!id) throw new Error("Please sign in to view your data.");
      const range = monthRange(month);
      switch (kind) {
        case "profile":
          return profileForWorker(id, signal);
        case "site":
          return workerRequest("site", signal);
        case "pay":
          return workerRequest(`payroll?month=${month}`, signal);
        case "slips":
          return rows(
            supabase
              .from("salary_slips")
              .select("*")
              .eq("worker_id", id)
              .order("period_start", { ascending: false }),
            signal,
          );
        case "updates":
          { const feed=await api.getFresh('/notifications/feed');return Array.isArray(feed)?feed:feed.items; }
        case "recent":
          return attendanceForWorker(id,signal);
        default:
          return attendanceForWorker(id,signal,range.start,range.end);
      }
    },
    [id, kind, month, enabled],
  );
  const resource = useAsyncData(load);
  useEffect(() => {
    if (!id || !enabled) return;
    const tables: Record<string, [string, string][]> = {
      profile: [["profiles", "id"]],
      site: [
        ["site_workers", "worker_id"],
        ["project_role_assignments", "user_id"],
      ],
      pay: [
        ["attendance", "worker_id"],
        ["salary_slips", "worker_id"],
        ["profiles", "id"],
      ],
      slips: [["salary_slips", "worker_id"]],
      updates: [["notifications", "target_user_id"]],
    };
    const channel = supabase.channel(`worker:${kind}:${id}:${month}`);
    // DELETE events cannot be row-filtered by Postgres Changes. The scoped
    // polling fallback handles deletions without subscribing to other IDs.
    for (const [table, column] of tables[kind] || [["attendance", "worker_id"]]) {
      for (const event of ["INSERT", "UPDATE"] as const)
        channel.on(
          "postgres_changes",
          { event, schema: "public", table, filter: `${column}=eq.${id}` },
          resource.retry,
        );
    }
    let active = true;
    if (kind === "site") {
      supabase
        .from("workers")
        .select("id")
        .eq("user_id", id)
        .then(({ data }) => {
          if (!active) return;
          const linked = supabase.channel(`worker-site-links:${id}`);
          for (const worker of data || [])
            if (worker.id && worker.id !== id)
              for (const event of ["INSERT", "UPDATE"] as const)
                linked.on(
                  "postgres_changes",
                  {
                    event,
                    schema: "public",
                    table: "site_workers",
                    filter: `worker_id=eq.${worker.id}`,
                  },
                  resource.retry,
                );
          linked.subscribe();
          linkedChannel = linked;
        });
    }
    let linkedChannel: ReturnType<typeof supabase.channel> | undefined;
    channel.subscribe();
    // Reconnect and missed-event fallback, still scoped by the authenticated identity.
    const poll = setInterval(resource.retry, 60000);
    return () => {
      active = false;
      clearInterval(poll);
      supabase.removeChannel(channel);
      if (linkedChannel) supabase.removeChannel(linkedChannel);
    };
  }, [id, kind, month, enabled, resource.retry]);
  return resource;
}
function MonthSelector({
  month,
  setMonth,
}: {
  month: string;
  setMonth: (month: string) => void;
}) {
  const move = (delta: number) => {
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };
  return (
    <View className="flex-row items-center justify-between gap-2">
      <Button
        label="‹"
        accessibilityLabel="Previous month"
        variant="secondary"
        onPress={() => move(-1)}
        style={{ minWidth: 48 }}
      />
      <Text
        accessibilityRole="header"
        className="text-base font-semibold flex-1 text-center dark:text-white"
      >
        {new Date(`${month}-01T12:00:00`).toLocaleDateString("en-LK", {
          month: "long",
          year: "numeric",
        })}
      </Text>
      <Button
        label="›"
        accessibilityLabel="Next month"
        variant="secondary"
        onPress={() => move(1)}
        style={{ minWidth: 48 }}
      />
    </View>
  );
}
export function AttendanceCalendar({
  month,
  records,
}: {
  month: string;
  records: Attendance[];
}) {
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => setSelected(null), [month]);
  const [width, setWidth] = useState(0);
  const [year, number] = month.split("-").map(Number);
  const count = new Date(year, number, 0).getDate();
  const offset = new Date(year, number - 1, 1).getDay();
  useEffect(() => setSelected(null), [month]);
  const symbols: Record<string, string> = {
    Present: "P",
    Absent: "A",
    "On Leave": "L",
    "Not scheduled": "-",
  };
  const colors: Record<string, string> = {
    Present: "#DCFCE7",
    Absent: "#FEE2E2",
    "On Leave": "#FEF3C7",
    "Not scheduled": "#F1F5F9",
  };
  const daily = selected ? records.filter((r) => r.date === selected) : [];
  // Seven 48px targets cannot fit at 320px. Use a four-column dated grid at narrow widths.
  const columns = width < 208 ? 3 : width < 364 ? 4 : 7;
  return (
    <View
      className="gap-3"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {columns === 7 ? <View style={{ flexDirection: 'row' }}>{['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => <Text key={day} style={{ width: `${100 / 7}%`, textAlign: 'center', color: '#64748B', fontSize: 12, fontWeight: '600', paddingVertical: 8 }}>{day}</Text>)}</View> : <BodyText>Select a date to see your times</BodyText>}
      <View className="flex-row flex-wrap">
        {Array.from(
          { length: count + (columns === 7 ? offset : 0) },
          (_, i) => {
            const day = i - (columns === 7 ? offset : 0) + 1;
            if (day < 1)
              return (
                <View
                  key={`blank${i}`}
                  style={{ width: `${100 / columns}%` }}
                />
              );
            const key = `${month}-${String(day).padStart(2, "0")}`;
            const record = records.find((r) => r.date === key);
            const status = record ? getAttendanceStatus(record) : "Not scheduled";
            return (
              <View
                key={key}
                style={{ width: `${100 / columns}%`, padding: 2 }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${dateLabel(key)}, ${status}`}
                  onPress={() => setSelected(key)}
                  style={{
                    minHeight: 52,
                    borderRadius: 8,
                    backgroundColor: colors[status] || colors["Not scheduled"],
                    justifyContent: "center",
                    alignItems: "center",
                    borderWidth: selected === key ? 2 : 0,
                    borderColor: "#F97316",
                  }}
                >
                  <Text className="text-sm font-semibold text-slate-900">
                    {day}
                  </Text>
                  <Text className="text-xs text-slate-700">
                    {symbols[status] || "-"}
                  </Text>
                </Pressable>
              </View>
            );
          },
        )}
      </View>
      <BodyText>P Present | A Absent | L On Leave | - Not scheduled</BodyText>
      <BodyText>Unrecorded days are not treated as absences.</BodyText>
      {selected && (
        <View className="gap-2">
          <BodyText>{dateLabel(selected)}</BodyText>
          {daily.length ? (
            daily.map((r) => <RecordDetails key={r.id} record={r} />)
          ) : (
            <BodyText>No attendance recorded for this day.</BodyText>
          )}
        </View>
      )}
    </View>
  );
}
function RecordDetails({ record: r }: { record: Attendance }) {
  const status = getAttendanceStatus(r);
  const workedLabel =
    r.check_in_time && !r.check_out_time && r.hours_worked == null
      ? "In progress"
      : `${formatHoursMinutes(r.hours_worked, r.check_in_time, r.check_out_time)} worked`;
  const overtimeLabel = `${formatOvertimeHoursMinutes(r.overtime_hours, r.hours_worked, r.check_in_time, r.check_out_time)} overtime`;
  return (
    <View className="gap-2">
      <StatusBadge status={status} />
      <BodyText>
        In {timeLabel(r.check_in_time)} · Out {timeLabel(r.check_out_time)}
      </BodyText>
      <BodyText>
        {workedLabel} · {overtimeLabel}
      </BodyText>
      <BodyText>{r.site_name || "Site name not recorded"}</BodyText>
    </View>
  );
}
function RecordList({ records }: { records: Attendance[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <View className="gap-3">
      {records.map((r) => {
        const status = getAttendanceStatus(r);
        const workedLabel =
          r.check_in_time && !r.check_out_time && r.hours_worked == null
            ? "In progress"
            : formatHoursMinutes(r.hours_worked, r.check_in_time, r.check_out_time);
        const otLabel = formatOvertimeHoursMinutes(
          r.overtime_hours,
          r.hours_worked,
          r.check_in_time,
          r.check_out_time,
        );
        return (
          <View key={r.id} className="border border-slate-200 rounded-xl p-4 bg-slate-50">
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open === r.id }}
              onPress={() => setOpen(open === r.id ? null : r.id)}
              className="min-h-[48px] justify-center"
            >
              <Text className="font-semibold text-sm dark:text-white">
                {dateLabel(r.date)} · {status}
              </Text>
              <Text className="text-xs text-slate-500 mt-2 mb-2">{r.site_name || 'Site name not recorded'}</Text>
              <BodyText>
                {timeLabel(r.check_in_time)} · {timeLabel(r.check_out_time)} ·{" "}
                {workedLabel} · OT {otLabel}
              </BodyText>
            </Pressable>
            {open === r.id && <RecordDetails record={r} />}
          </View>
        );
      })}
    </View>
  );
}
function Contacts({ assignment }: { assignment: any }) {
  const phone = assignment?.manager?.contact_number
    ?.replace(/[^+0-9]/g, "")
    .replace(/^0/, "+94");
  return (
    <View className="gap-2">
      <BodyText>
        {assignment?.manager?.full_name ||
          "Site manager contact not available yet"}
      </BodyText>
      {phone && (
        <>
          <Button
            label="Call site manager"
            variant="secondary"
            onPress={() => Linking.openURL(`tel:${phone}`)}
          />
          <Button
            label="WhatsApp site manager"
            variant="secondary"
            onPress={() =>
              Linking.openURL(`https://wa.me/${phone.replace("+", "")}`)
            }
          />
        </>
      )}
    </View>
  );
}
function QRModal({
  profile,
  offline,
  onClose,
}: {
  profile: any;
  offline: boolean;
  onClose: () => void;
}) {
  const { width, height } = useWindowDimensions();
  useEffect(() => {
    if (Platform.OS === "web") return;
    let original: number | undefined;
    let closed = false;
    import("expo-brightness")
      .then(async (b) => {
        original = await b.getBrightnessAsync();
        if (!closed) await b.setBrightnessAsync(1);
        if (closed && original !== undefined)
          await b.setBrightnessAsync(original);
      })
      .catch(() => {});
    return () => {
      closed = true;
      if (original !== undefined)
        import("expo-brightness")
          .then((b) => b.setBrightnessAsync(original!))
          .catch(() => {});
    };
  }, []);
  const svgRef = React.useRef<any>(null);

  const downloadQR = () => {
    if (!svgRef.current || !svgRef.current.toDataURL) {
      Alert.alert('Please wait', 'QR Code is still rendering, please try again in a moment.');
      return;
    }

    svgRef.current.toDataURL(async (data: string) => {
      if (Platform.OS === 'web') {
        const a = document.createElement('a');
        a.href = `data:image/png;base64,${data}`;
        a.download = `worker_qr_${(profile?.worker_code || profile?.id || 'code').replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
        a.click();
      } else {
        try {
          const cleanBase64 = data.replace(/^data:image\/png;base64,/, '').trim();
          const safeName = (profile?.worker_code || profile?.id || 'code').replace(/[^a-zA-Z0-9_-]/g, '_');
          const cacheDir = FileSystem.cacheDirectory || FileSystem.documentDirectory || '';
          const fileUri = `${cacheDir}worker_qr_${safeName}.png`;
          await FileSystem.writeAsStringAsync(fileUri, cleanBase64, { encoding: FileSystem.EncodingType.Base64 });
          const isAvailable = await Sharing.isAvailableAsync();
          if (isAvailable) {
            await Sharing.shareAsync(fileUri, {
              mimeType: 'image/png',
              dialogTitle: 'Download Worker QR Code',
              UTI: 'public.png',
            });
          } else {
            Alert.alert('Sharing not available', 'Unable to share or save files on this device.');
          }
        } catch (e: any) {
          console.error('[Download QR Error]', e);
          Alert.alert('Error', `Failed to save QR code: ${e?.message || 'Unknown error'}`);
        }
      }
    });
  };

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView className="flex-1 bg-white">
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            padding: 16,
            gap: 16,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Button label="Close QR" variant="secondary" onPress={onClose} />
          {offline && (
            <Text className="text-sm text-slate-500">Offline - Saved QR</Text>
          )}
          {profile?.qr_code ? (
            <View>
              <QRCode
                value={profile.qr_code}
                size={Math.max(120, Math.min(width * 0.8, height * 0.55, 600))}
                backgroundColor="white"
                getRef={(c) => (svgRef.current = c)}
              />
              <Button label="Download QR" onPress={downloadQR} style={{ marginTop: 16 }} />
            </View>
          ) : (
            <Text>QR code has not been assigned yet.</Text>
          )}
          <Text className="text-xl font-bold text-center">
            {profile?.full_name}
          </Text>
          <Text className="text-base text-center">
            {profile?.worker_code || "Worker code pending"}
          </Text>
          <Text className="text-sm text-slate-600 text-center">
            Hold your phone steady for the Site Manager to scan
          </Text>
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
function PayLine({ label, value }: { label: string; value: string }) {
  return <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#E2E8F0' }}><Text style={{ flex: 1, color: '#64748B', fontSize: 13 }}>{label}</Text><Text style={{ flexShrink: 1, textAlign: 'right', fontWeight: '600', color: '#172033', fontSize: 14 }}>{value}</Text></View>;
}
function PaySummary({ pay }: { pay: any }) {
  return (
    <View className="gap-3">
      <StatusBadge
        status={
          pay.summary_kind === 'recorded_slips' ? `Recorded · ${pay.slip_count} payslip${pay.slip_count === 1 ? '' : 's'}` : pay.final ? `Final · ${pay.slip_number || "Payslip"}` : "Estimated"
        }
      />
      {pay.summary_kind === 'recorded_slips' ? <BodyText>Basic pay across {pay.slip_count} recorded payslip{pay.slip_count === 1 ? '' : 's'}: {money(pay.basic_pay)}</BodyText> : <BodyText>
        {pay.total_days} days x {money(pay.daily_rate)} daily rate ={" "}
        {money(pay.basic_pay)}
      </BodyText>}
      <BodyText>
        {formatHoursMinutes(pay.overtime_hours ?? 0)} {pay.summary_kind === 'recorded_slips' ? 'recorded overtime:' : 'overtime x hourly rate x 1.5 ='}{" "}
        {money(pay.overtime_pay)}
      </BodyText>
      <PayLine label="Basic pay" value={money(pay.basic_pay)} />
      <PayLine label="Overtime pay" value={money(pay.overtime_pay)} />
      <PayLine label="Deductions" value={money(pay.deductions ?? 0)} />
      <Text className="text-xs font-semibold text-slate-500 mt-2">{pay.summary_kind === 'recorded_slips' || pay.final ? 'NET PAY · LKR' : 'ESTIMATED NET PAY · LKR'}</Text>
      <Text className="text-3xl font-bold dark:text-white">
        {money(pay.total_pay)}
      </Text>
      {!pay.total_days && <BodyText>No days recorded yet this period</BodyText>}
      {pay.summary_kind === 'recorded_slips' && <BodyText>{pay.includes_cross_month_periods ? 'Totals include full pay periods overlapping this month, including days outside this month.' : 'Totals show recorded payslips for this month. Work not yet included in a payslip is excluded.'}</BodyText>}
    </View>
  );
}
function Slip({
  slip,
  initialOpen = false,
  workerName,
}: {
  slip: any;
  initialOpen?: boolean;
  workerName?: string;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const net = slip.total_amount ?? slip.total_pay;
  const gross =
    slip.basic_pay != null && slip.overtime_pay != null
      ? Number(slip.basic_pay) + Number(slip.overtime_pay)
      : null;
  const exportPdf = async () => {
    setBusy(true);
    setError("");
    try {
      const now = new Date().toISOString();
      await deliverReport(
        {
          title: `Payslip ${slip.slip_number || dateLabel(slip.period_start)}`,
          layout: 'payslip',
          scope: `${dateLabel(slip.period_start)} - ${dateLabel(slip.period_end)}`,
          retrievedAt: now,
          exportedAt: now,
          sections: [
            { title: 'Payslip details', headers: ['Detail', 'Value'], rows: [
              ['Employee', workerName || slip.worker_name || 'Not recorded'],
              ['Reference', slip.slip_number || slip.id || 'Not recorded'],
              ['Payment status', String(slip.status).toLowerCase() === 'paid' ? 'Paid' : 'Generated · awaiting payment'],
              ['Issued', dateLabel(slip.created_at)],
            ] },
            {
              title: "Pay breakdown",
              headers: ["Item", "Value"],
              rows: [
                ["Days", slip.total_days ?? null],
                ["Hours", slip.total_hours != null ? formatHoursMinutes(slip.total_hours) : null],
                ["Overtime hours", slip.overtime_hours != null ? formatHoursMinutes(slip.overtime_hours) : null],
                ["Base pay", money(slip.basic_pay)],
                ["Overtime pay", money(slip.overtime_pay)],
                ["Gross", money(gross)],
                ["Deductions", money(slip.deductions ?? 0)],
                ...(slip.deduction_details||[]).map((row:any)=>[row.reason,money(row.amount)]),
                ["Net pay", money(net)],
              ],
            },
          ],
        },
        "pdf",
      );
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View className="gap-3 border border-slate-200 rounded-2xl p-5 bg-slate-50">
      <Text className="font-semibold dark:text-white">
        {dateLabel(slip.period_start)} · {dateLabel(slip.period_end)}
      </Text>
      <AutoFitText value={money(net)} maxFontSize={24} minFontSize={16} className="font-bold dark:text-white" />
      <StatusBadge
        status={
          String(slip.status).toLowerCase() === "paid" ? "Paid" : "Generated"
        }
      />
      <BodyText>Generated {dateLabel(slip.created_at)}</BodyText>
      <Button
        label={open ? "Hide details" : "View"}
        variant="secondary"
        onPress={() => setOpen(!open)}
      />
      {open && (
        <>
          <BodyText>
            {slip.slip_number || "Payslip"} ·{" "}
            {slip.total_days ?? "Not recorded"} days |{" "}
            {slip.total_hours != null ? formatHoursMinutes(slip.total_hours) : "Not recorded"} worked ·{" "}
            {slip.overtime_hours != null ? formatHoursMinutes(slip.overtime_hours) : "Not recorded"} overtime
          </BodyText>
          <PayLine label="Basic pay" value={money(slip.basic_pay)} />
          <PayLine label="Overtime pay" value={money(slip.overtime_pay)} />
          <PayLine label="Gross pay" value={money(gross)} />
          <PayLine label="Deductions" value={money(slip.deductions ?? 0)} />
          <PayLine label="Net pay" value={money(net)} />
          {(slip.deduction_details||[]).map((row:any,index:number)=><BodyText key={index}>{row.reason}: {money(row.amount)}</BodyText>)}
        </>
      )}
      <Button label="Download PDF" onPress={exportPdf} loading={busy} />
      {error && <ErrorState message={error} onRetry={exportPdf} />}
    </View>
  );
}
export default function WorkerPortal({
  screen,
}: {
  screen: "dashboard" | "attendance" | "payroll" | "notifications";
}) {
  const { user } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams();
  const { width } = useWindowDimensions();
  const [month, setMonth] = useState(todayKey().slice(0, 7));
  const [now, setNow] = useState(Date.now());
  const [qr, setQr] = useState(false);
  const [cached, setCached] = useState<any>(null);
  const profile = useWorkerResource("profile", month, screen === "dashboard" || screen === "payroll"),
    site = useWorkerResource("site", month, screen === "dashboard"),
    attendance = useWorkerResource(
      "attendance",
      month,
      screen === "dashboard" || screen === "attendance",
    ),
    pay = useWorkerResource(
      "pay",
      month,
      screen === "dashboard" || screen === "payroll",
    ),
    slips = useWorkerResource(
      "slips",
      month,
      screen === "dashboard" || screen === "payroll",
    ),
    recent = useWorkerResource("recent", month, screen === "dashboard"),
    updates = useWorkerResource(
      "updates",
      month,
      screen === "dashboard" || screen === "notifications",
    );
  useEffect(() => {
    setCached(null);
    if (user?.id) {
      let active = true;
      cachedWorker(user.id).then((p) => {
        if (active) setCached(p);
      });
      return () => {
        active = false;
      };
    }
  }, [user?.id]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const identity = profile.data || cached;
  const today = attendance.data?.find((r: Attendance) => r.date === todayKey());
  const todayText =
    today?.status === "On Leave"
      ? "On leave"
      : today?.check_out_time
        ? `Checked out at ${timeLabel(today.check_out_time)}`
        : today?.check_in_time
          ? `Checked in at ${timeLabel(today.check_in_time)}`
          : "Not checked in";
  const siteCard = (
    <Block title="My Site" state={site} empty={waiting}>
      {(a) => (
        <View className="gap-3">
          <Text className="font-semibold dark:text-white">
            {a.project.name}
          </Text>
          <BodyText>
            {a.site.address || a.project.location || "Address not recorded"}
          </BodyText>
          {(a.site.address || a.project.location) && (
            <Button
              label="Open in Maps"
              variant="secondary"
              onPress={() =>
                Linking.openURL(
                  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a.site.address || a.project.location)}`,
                )
              }
            />
          )}
          <Contacts assignment={a} />
          <BodyText>
            Start {dateLabel(a.project.start_date)} | Expected end{" "}
            {dateLabel(a.project.end_date)}
          </BodyText>
        </View>
      )}
    </Block>
  );
  const todayCard = (
    <Block title="Today" state={attendance}>
      {() => (
        <View className="gap-3">
          <StatusBadge status={todayText} />
          <BodyText>
            {site.data?.site.address ||
              site.data?.project.name ||
              (site.loading
                ? "Loading site..."
                : site.error
                  ? "Site details unavailable"
                  : waiting)}
          </BodyText>
          {today?.check_in_time && !today?.check_out_time && (
            <Text className="text-2xl font-bold dark:text-white">
              {formatHoursMinutes(
                null,
                today.check_in_time,
                new Date(now).toISOString(),
              )}{" "}
              so far
            </Text>
          )}
          {today?.check_in_time && today?.check_out_time && (
            <Text className="text-2xl font-bold dark:text-white">
              {formatHoursMinutes(
                today.hours_worked,
                today.check_in_time,
                today.check_out_time,
              )}{" "}
              worked today
            </Text>
          )}
          <Button
            label="Show my QR"
            disabled={!identity?.qr_code}
            onPress={() => setQr(true)}
          />
          {!identity?.qr_code && (
            <BodyText>Your QR has not been assigned yet.</BodyText>
          )}
        </View>
      )}
    </Block>
  );
  const summary = (
    <Block
      title="This month"
      state={{
        ...pay,
        loading: pay.loading || attendance.loading,
        error: pay.error || attendance.error,
        retry: () => {
          pay.retry();
          attendance.retry();
        },
      }}
    >
      {(p) => (
        <View className="flex-row flex-wrap" style={{ gap: 8 }}>
          {[
            [
              "Days Present",
              String(
                new Set(
                  (attendance.data || [])
                    .filter((r: Attendance) => getAttendanceStatus(r) === "Present")
                    .map((r: Attendance) => r.date),
                ).size
              ),
            ],
            [
              "Hours Worked",
              formatMinutes(sumWorkedMinutes(attendance.data || [])),
            ],
            [
              "Overtime Hours",
              formatMinutes(sumOvertimeMinutes(attendance.data || [])),
            ],
            [
              p.summary_kind === 'recorded_slips' ? "Recorded Payslips (LKR)" : p.final ? "Final Earnings (LKR)" : "Estimated Earnings (LKR)",
              Number(p.total_pay ?? 0).toLocaleString("en-LK"),
            ],
          ].map(([label, value]) => (
            <View
              key={label}
              style={{ width: width >= 1024 ? "23%" : "48%", minWidth: 0 }}
            >
              <StatCard
                fullWidth
                compact
                label={label}
                value={String(value ?? "Not recorded")}
              />
            </View>
          ))}
        </View>
      )}
    </Block>
  );
  const calendar = (
    <Block title="Attendance calendar" state={attendance}>
      {(records) => <AttendanceCalendar month={month} records={records} />}
    </Block>
  );
  const latest = (
    <Block
      title="Latest payslip"
      state={slips}
      empty="Your first payslip will appear here after your next pay period"
    >
      {(data) => <Slip slip={data[0]} workerName={profile.data?.full_name} />}
    </Block>
  );
  const recentCard = (
    <Block
      title="Recent check-ins"
      state={recent}
      empty="No attendance recorded yet"
    >
      {(data) => (
        <View className="gap-3">
          <RecordList records={data} />
          <Button
            label="View all attendance"
            variant="secondary"
            onPress={() => router.push("/worker/attendance")}
          />
        </View>
      )}
    </Block>
  );
  return (
    <View className="flex-1 bg-brand-light min-w-0">
      <TopNav
        title={
          screen === "dashboard"
            ? "My Dashboard"
            : screen === "attendance"
              ? "My Attendance"
              : screen === "payroll"
                ? "My Payroll"
                : "My Updates"
        }
        showAction={false}
      />
      <ScrollView
        className="flex-1 px-4 md:px-8 py-6"
        contentContainerStyle={{ paddingBottom: 100 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="max-w-7xl mx-auto w-full" style={{ gap: 16, minWidth: 0 }}>
          {screen === "dashboard" && (
            <>
              <Block
                title={`${Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", hour: "2-digit", hourCycle: "h23" }).format(new Date(now))) < 12 ? "Good morning" : Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Colombo", hour: "2-digit", hourCycle: "h23" }).format(new Date(now))) < 18 ? "Good afternoon" : "Good evening"}, ${profile.data?.full_name?.trim() || user?.email?.split("@")[0] || ""}`}
                state={profile}
              >
                {(p) => (
                  <View className="gap-2">
                    <View className="bg-cyan-50 rounded-xl p-3 gap-2">
                      <Text className="text-cyan-600 font-semibold">
                        {p.worker_code || "Worker code pending"}
                      </Text>
                      <StatusBadge status="Worker" />
                    </View>
                    {site.loading ? (
                      <LoadingState />
                    ) : site.error ? (
                      <ErrorState message={site.error} onRetry={site.retry} />
                    ) : (
                      <BodyText>
                        {site.data
                          ? `${site.data.project.name} - ${site.data.site.address || "Assigned site"}`
                          : waiting}
                      </BodyText>
                    )}
                  </View>
                )}
              </Block>
              {profile.error && cached?.qr_code && (
                <Button label="Show my saved QR" onPress={() => setQr(true)} />
              )}
              {width >= 1024 ? (
                <View className="flex-row gap-4">
                  <View
                    className="min-w-0 gap-4"
                    style={{ flex: width < 1280 ? 2 : 1 }}
                  >
                    {todayCard}
                    {summary}
                    {siteCard}
                  </View>
                  <View className="flex-1 min-w-0 gap-4">
                    {calendar}
                    {latest}
                    {recentCard}
                  </View>
                </View>
              ) : (
                <>
                  {todayCard}
                  {site.data && (
                    <Card style={{ marginBottom: 0 }}>
                      <Text className="text-base font-semibold dark:text-white mb-3">
                        Contact site manager
                      </Text>
                      <Contacts assignment={site.data} />
                    </Card>
                  )}
                  <View className="gap-4">
                    <Button
                      label="My Attendance"
                      variant="secondary"
                      onPress={() => router.push("/worker/attendance")}
                    />
                    <Button
                      label="My Payroll"
                      variant="secondary"
                      onPress={() => router.push("/worker/payroll")}
                    />
                  </View>
                  {summary}
                  {siteCard}
                  {calendar}
                  {latest}
                  {recentCard}
                </>
              )}
            </>
          )}
          {(screen === "attendance" || screen === "payroll") && (
            <MonthSelector month={month} setMonth={setMonth} />
          )}
          {screen === "attendance" && (
            <>
              <Block title="Month summary" state={attendance}>
                {(data: Attendance[]) => (
                  <View className="gap-2">
                    <BodyText>
                      {new Set(data.filter((r) => getAttendanceStatus(r) === "Present").map((r) => r.date)).size} days
                      present |{" "}
                      {new Set(data.filter((r) => getAttendanceStatus(r) === "Absent").map((r) => r.date)).size} absent
                      | {new Set(data.filter((r) => getAttendanceStatus(r) === "On Leave").map((r) => r.date)).size} on
                      leave
                    </BodyText>
                    <BodyText>
                      {formatMinutes(sumWorkedMinutes(data))} worked ·{" "}
                      {formatMinutes(sumOvertimeMinutes(data))} overtime
                    </BodyText>
                  </View>
                )}
              </Block>
              {calendar}
              <Block
                title="Daily records"
                state={attendance}
                empty="No attendance recorded this month"
              >
                {(data) => <RecordList records={data} />}
              </Block>
            </>
          )}
          {screen === "payroll" && (
            <>
              <Block title="Pay this month" state={pay}>
                {(p) => <PaySummary pay={p} />}
              </Block>
              <Block
                title="Salary slips"
                state={slips}
                empty="No salary slips generated yet. Slips are generated by your Project Manager at the end of each pay period."
              >
                {(data) => {
                  // Only slips whose pay period overlaps the month shown above (same rule as "Pay this month").
                  const range = monthRange(month);
                  const inMonth = data.filter((s: any) => String(s.period_start || '').slice(0, 10) <= range.end && String(s.period_end || s.period_start || '').slice(0, 10) >= range.start);
                  if (!inMonth.length) return <BodyText>No salary slips for this month. Use the arrows above to see other months.</BodyText>;
                  return (
                  <View className="gap-4">
                    {inMonth.map((s: any) => (
                      <Slip
                        key={s.id}
                        slip={s}
                        workerName={profile.data?.full_name}
                        initialOpen={params.id === s.id}
                      />
                    ))}
                  </View>
                  );
                }}
              </Block>
            </>
          )}
          {(screen === "dashboard" || screen === "notifications") && (
            <Block title="Updates" state={updates} empty="No updates yet">
              {(data) => (
                <View className="gap-4">
                  {data
                    .slice(0, screen === "dashboard" ? 3 : 50)
                    .map((n: any) => (
                      <UpdateItem
                        key={n.id}
                        notification={n}
                        expanded={screen === "notifications"}
                        onRead={updates.retry}
                      />
                    ))}
                  {screen === "dashboard" && (
                    <Button
                      label="View all updates"
                      variant="secondary"
                      onPress={() =>
                        router.push("/worker/notifications" as any)
                      }
                    />
                  )}
                </View>
              )}
            </Block>
          )}
        </View>
      </ScrollView>
      {qr && (
        <QRModal
          profile={{
            ...identity,
            full_name:
              identity?.full_name?.trim() || user?.email?.split("@")[0],
          }}
          offline={!!profile.error}
          onClose={() => setQr(false)}
        />
      )}
    </View>
  );
}
