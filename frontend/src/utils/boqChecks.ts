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
  declared_budget?: number | null;
  budget_difference?: number | null;
  budget_matches?: boolean;
  passed?: boolean;
};

export type BoqContingency = { percent: number; amount: number; source?: 'file' | 'none' | 'manual' };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Measured works: the sum of the BOQ lines (the BOQ baseline). */
export function boqWorksTotal(boq: any): number {
  const items: any[] = Array.isArray(boq?.items) ? boq.items : [];
  return items.length ? round2(items.reduce((sum, row) => sum + (Number(row?.amount) || 0), 0)) : round2(Number(boq?.total_budget) || 0);
}

/**
 * Contingency is a reserve on top of the measured works, kept as a percentage of the works,
 * so it follows the lines when they are edited. It is not spread over the milestones.
 */
export function boqContingency(boq: any, works = boqWorksTotal(boq)): BoqContingency {
  const percent = Number(boq?.contingency?.percent);
  if (!Number.isFinite(percent) || percent <= 0) return { percent: 0, amount: 0, source: boq?.contingency?.source || 'none' };
  return { percent: round2(percent), amount: round2(works * percent / 100), source: boq?.contingency?.source || 'file' };
}

/** Project budget = measured works + contingency (the contract-sum rule). */
export function boqProjectBudget(boq: any): number {
  const works = boqWorksTotal(boq);
  return round2(works + boqContingency(boq, works).amount);
}

/** Returns the BOQ with a new contingency percentage (0 to 50). */
export function withContingencyPercent(boq: any, percent: number): any {
  const value = Number.isFinite(percent) ? Math.min(50, Math.max(0, percent)) : 0;
  const works = boqWorksTotal(boq);
  return { ...boq, contingency: { percent: value, amount: round2(works * value / 100), source: 'manual' }, project_budget: round2(works * (1 + value / 100)) };
}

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
  const declaredBudget = fileChecks.declared_budget ?? null;
  const projectBudget = round2(computed + boqContingency(boq, computed).amount);
  const budgetDifference = declaredBudget == null ? null : round2(projectBudget - declaredBudget);
  const budgetMatches = declaredBudget == null || Math.abs(budgetDifference as number) <= Math.max(1, declaredBudget * 0.001);
  return {
    arithmetic_issues: issues.slice(0, 50),
    arithmetic_issue_count: issues.length,
    zero_amount_items: missing.slice(0, 50),
    zero_amount_count: missing.length,
    declared_total: declared,
    computed_total: computed,
    total_difference: difference,
    total_matches: totalMatches,
    declared_budget: declaredBudget,
    budget_difference: budgetDifference,
    budget_matches: budgetMatches,
    passed: !issues.length && !missing.length && totalMatches && budgetMatches,
  };
}

/** True when an uploaded BOQ still needs the reviewer's tick before it can be saved. */
export function boqNeedsConfirmation(boq: any, confirmed: boolean) {
  return Boolean(boq?.checks) && !confirmed;
}

