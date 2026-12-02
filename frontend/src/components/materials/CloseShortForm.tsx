import React, { useState } from 'react';
import { View, Text } from 'react-native';
import { Button, FormField, InlineNotice } from '@/components/ui';
import { api } from '@/services/api';

type Order = { id: string; quantity_ordered?: number | string | null; quantity_received?: number | string | null; unit?: string | null };

/** Accept what was received and close the order; the unreceived balance goes back to the BOQ. */
export function CloseShortForm({ order, onClosed }: { order: Order; onClosed: () => void }) {
  const ordered = Number(order.quantity_ordered || 0);
  const received = Number(order.quantity_received || 0);
  const outstanding = Math.max(0, ordered - received);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!(received > 0 && outstanding > 0)) return null;

  const submit = async () => {
    if (reason.trim().length < 3) { setMessage('Enter the reason, for example "10 bags damaged, supplier will not replace".'); return; }
    setBusy(true); setMessage('');
    try {
      await (api as any).purchaseOrders.closeShort(order.id, reason.trim());
      onClosed();
    } catch (err: any) {
      setMessage(err?.message || 'The order could not be closed.');
    } finally { setBusy(false); }
  };

  return (
    <View className="mt-4 p-4 rounded-xl border border-amber-200 bg-amber-50 dark:bg-gray-800 dark:border-gray-700" style={{ gap: 10 }}>
      <Text className="font-bold text-gray-800 dark:text-white">Close order short</Text>
      <Text className="text-sm text-gray-600 dark:text-gray-300 leading-5">
        {received} of {ordered} {order.unit || ''} received. If the remaining {outstanding} will not be delivered (for example damaged or rejected goods), close the order with the received quantity. The remaining quantity is released back to the BOQ so it can be ordered again.
      </Text>
      <FormField label="Reason" placeholder="e.g. 10 bags damaged, supplier will not replace" value={reason} onChangeText={setReason} maxLength={500} />
      {!!message && <InlineNotice tone="error" message={message} />}
      <View className="self-start"><Button label={`Close with ${received} received`} variant="secondary" loading={busy} disabled={busy} onPress={submit} /></View>
    </View>
  );
}
