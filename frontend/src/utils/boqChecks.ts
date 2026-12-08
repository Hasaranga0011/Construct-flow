// BOQ upload check, kept free of UI code so it can be unit tested (scripts/test-boq-checks.cjs).

export type BoqChecks = {
  arithmetic_issues?: { item: string; quantity: number; rate: number; amount: number; expected_amount: number; difference: number }[];
  arithmetic_issue_count?: number;
  zero_amount_items?: string[];
  zero_amount_count?: number;
  declared_total?: number | null;
  computed_total?: number;
  total_difference?: number | null;
  total_matches?: boolean;
  passed?: boolean;
};

/**
 * Checks of the BOQ as it stands now. Lines are re-checked after edits in the editor; the grand
 * total printed in the uploaded file is kept from the upload, because only the file states it.
 */
export function currentBoqChecks(boq: any): BoqChecks | null {
  const fileChecks: BoqChecks | undefined = boq?.checks;
  if (!fileChecks) return null;
  const items: any[] = Array.isArray(boq?.items) ? boq.items : [];
  const issues: NonNullable<BoqChecks['arithmetic_issues']> = [];
  const missing: string[] = [];
  let total = 0;
  for (const row of items) {
    const quantity = Number(row?.quantity) || 0;
    const rate = Number(row?.rate) || 0;
    const amount = Number(row?.amount) || 0;
    total += amount;
    if (amount <= 0) missing.push(String(row?.description || 'Unnamed line'));
    if (quantity > 0 && rate > 0 && amount > 0) {
      const expected = quantity * rate;
      if (Math.abs(expected - amount) > Math.max(1, amount * 0.01)) {
        issues.push({ item: String(row?.description || 'Unnamed line'), quantity, rate, amount, expected_amount: Math.round(expected * 100) / 100, difference: Math.round((amount - expected) * 100) / 100 });
      }
    }
  }
  const computed = Math.round(total * 100) / 100;
  const declared = fileChecks.declared_total ?? null;
  const difference = declared == null ? null : Math.round((computed - declared) * 100) / 100;
  const totalMatches = declared == null || Math.abs(difference as number) <= Math.max(1, declared * 0.001);
  return {
    arithmetic_issues: issues.slice(0, 50),
    arithmetic_issue_count: issues.length,
    zero_amount_items: missing.slice(0, 50),
    zero_amount_count: missing.length,
    declared_total: declared,
    computed_total: computed,
    total_difference: difference,
    total_matches: totalMatches,
    passed: !issues.length && !missing.length && totalMatches,
  };
}

/** True when an uploaded BOQ still needs the reviewer's tick before it can be saved. */
export function boqNeedsConfirmation(boq: any, confirmed: boolean) {
  return Boolean(boq?.checks) && !confirmed;
}

