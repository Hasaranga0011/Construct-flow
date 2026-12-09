import React from 'react';
import { View, Text, Pressable } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatCurrencyExact as formatMoney } from '@/utils/format';
import { currentBoqChecks, boqContingency, boqProjectBudget } from '@/utils/boqChecks';

export { boqNeedsConfirmation } from '@/utils/boqChecks';

type Props = {
  /** The BOQ being reviewed; its lines are checked again after every edit. */
  boq?: any;
  confirmed: boolean;
  onConfirmedChange: (value: boolean) => void;
};

/**
 * Upload check for a BOQ file, like a quantity surveyor's arithmetic check: every line's
 * quantity x rate against its amount, lines without an amount, and the file's own grand total
 * against the sum of its lines. The reviewer ticks that the BOQ matches the signed copy.
 */
export function BoqChecksPanel({ boq, confirmed, onConfirmedChange }: Props) {
  const checks = currentBoqChecks(boq);
  if (!checks) return null;
  const issues = checks.arithmetic_issues || [];
  const issueCount = checks.arithmetic_issue_count ?? issues.length;
  const missing = checks.zero_amount_items || [];
  const missingCount = checks.zero_amount_count ?? missing.length;
  const hasDeclared = checks.declared_total != null;
  const rows: { ok: boolean; text: string; details: string[] }[] = [
    {
      ok: issueCount === 0,
      text: issueCount === 0 ? 'Every line: quantity × rate = amount' : `${issueCount} line(s) where quantity × rate does not match the amount`,
      details: issues.slice(0, 5).map(issue => `${issue.item}: ${issue.quantity} × ${formatMoney(issue.rate)} = ${formatMoney(issue.expected_amount)}, file shows ${formatMoney(issue.amount)}`),
    },
    {
      ok: missingCount === 0,
      text: missingCount === 0 ? 'Every line has an amount' : `${missingCount} line(s) have no amount or rate`,
      details: missing.slice(0, 5).map(item => `${item}: no amount`),
    },
    {
      ok: checks.total_matches !== false,
      text: !hasDeclared
        ? `No grand total row in the file; lines add up to ${formatMoney(Number(checks.computed_total || 0))}`
        : checks.total_matches
          ? `Lines add up to the file's grand total (${formatMoney(Number(checks.declared_total))})`
          : `Lines add up to ${formatMoney(Number(checks.computed_total || 0))}, but the file's grand total is ${formatMoney(Number(checks.declared_total))}`,
      details: [],
    },
  ];
  const contingency = boqContingency(boq);
  const projectBudget = boqProjectBudget(boq);
  rows.push({
    ok: checks.budget_matches !== false,
    text: contingency.percent > 0
      ? `Contingency ${contingency.percent}% = ${formatMoney(contingency.amount)}, kept as a reserve (not given to milestones). Project budget ${formatMoney(projectBudget)}`
      : `No contingency in the BOQ; project budget = measured works ${formatMoney(projectBudget)}`,
    details: checks.declared_budget == null ? [] : [checks.budget_matches
      ? `Matches the file's project budget line (${formatMoney(Number(checks.declared_budget))})`
      : `The file's project budget line says ${formatMoney(Number(checks.declared_budget))}`],
  });

  return (
    <View className={`mt-3 rounded-xl border p-3 ${checks.passed ? 'bg-emerald-50 border-emerald-200' : 'bg-amber-50 border-amber-200'}`}>
      <Text maxFontSizeMultiplier={1.3} className={`text-xs font-bold ${checks.passed ? 'text-emerald-800' : 'text-amber-800'}`}>
        BOQ check {checks.passed ? '— no problems found' : '— please review'}
      </Text>
      {rows.map(row => (
        <View key={row.text} className="mt-1.5">
          <View className="flex-row items-start">
            <Ionicons name={row.ok ? 'checkmark-circle' : 'alert-circle'} size={14} color={row.ok ? '#059669' : '#D97706'} style={{ marginTop: 1 }} />
            <Text maxFontSizeMultiplier={1.3} style={{ flexShrink: 1 }} className="text-[11px] text-gray-700 ml-1.5">{row.text}</Text>
          </View>
          {row.details.map((detail, index) => (
            <Text key={`${detail}-${index}`} maxFontSizeMultiplier={1.3} className={`text-[10px] mt-1 ml-5 ${row.ok ? 'text-gray-600' : 'text-amber-800'}`}>• {detail}</Text>
          ))}
        </View>
      ))}
      {!checks.passed && (
        <Text maxFontSizeMultiplier={1.3} className="text-[10px] text-gray-600 mt-2">
          Correct the lines in the editor or in the file and upload again. Saved amounts are taken from the lines shown.
        </Text>
      )}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: confirmed }}
        onPress={() => onConfirmedChange(!confirmed)}
        style={{ minHeight: 44 }}
        className="flex-row items-center mt-2"
      >
        <Ionicons name={confirmed ? 'checkbox' : 'square-outline'} size={20} color={confirmed ? '#EA580C' : '#6B7280'} />
        <Text maxFontSizeMultiplier={1.3} style={{ flexShrink: 1 }} className="text-xs font-semibold text-gray-800 ml-2">
          I have checked this BOQ against the signed contract copy
        </Text>
      </Pressable>
    </View>
  );
}
