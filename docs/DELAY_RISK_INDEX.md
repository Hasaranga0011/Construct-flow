# Delay Risk Index: how the score is calculated

The delay risk index is a **rule-based, explainable score from 5 to 98**. It is a risk indicator, **not a calibrated probability of delay**.
Code: `backend/core/delay_risk.py` → `compute_rule_based_delay_risk()` (method `survey_weighted_rules_v2`).

It replaced the trained delay classifier, which reached 0.51 accuracy, below the 0.60 majority baseline.

---

## 1. The formula

```
Risk index = Σ ( component score × effective weight )        each component score is 0–100

effective weight = base weight ÷ (sum of base weights of the components that have data)

final score = clamp(Risk index, 5, 98)
```

| Level | Score |
|---|---|
| **High** | 60 and above |
| **Moderate** | 30 to 59.9 |
| **Low** | below 30 |

If a component has **no data**, it is left out and its weight is shared among the others in proportion. The screen lists it as **"not yet measured"**.

---

## 2. The five components

| Component | Base weight | Score (0–100) |
|---|---|---|
| **Labour**: recorded attendance | **33** | `100 − attendance %` over the last 7 completed days (Mon–Sat), assigned workers × working days |
| **Procurement**: open purchase orders | **25** | average per open order of `max( min(days late ÷ 14, 1), 0.25 if counter-offer )` × 100 |
| **Cost**: forecast overrun | **21** | `forecast = spent ÷ (completion % ÷ 100)` → `overrun % = (forecast − budget) ÷ budget × 100` → score = `overrun % × 3` (capped at 100). Only from **10% completion** (before that, only an actual overspend counts) |
| **Schedule slip** | **10.5** | `(planned % − recorded %) × 2.5`. Planned % comes from the milestone plan (budget-weighted), or a straight line from start to end |
| **Overdue milestones** | **10.5** | for milestones due by today: average of `min(days late ÷ 30, 1) × share of work remaining` × 100 |
| **Total** | **100** | |

**Where the weights come from:** practitioner survey question 16 (votes 8 / 6 / 5 / 5 for labour / procurement / cost / time, out of 24 → 33 / 25 / 21 / 21). The time share is split equally between schedule slip and overdue milestones (10.5 + 10.5). The weights are fixed in the code (`WEIGHTS`) and are **not statistically calibrated**.

### Special rules
- **Planned finish date passed** with work remaining → the project is already late → score = **98**.
- **Before the project start date** → no score, shown as **"Not started"**.
- **No component has data** → **"Insufficient data"**.

---

## 3. Worked example (computed by the code)

A project on 10 Dec 2026: budget Rs 10M, spent Rs 1.5M, completion 11%; one milestone 5 days late (70% done); one purchase order 7 days late; 2 workers, 10 of 12 worker-days present.

| Component | Score | × Weight | = Contribution | Why |
|---|---|---|---|---|
| Labour | 16.7 | 0.33 | **5.50** | attendance 83.3% (10/12) |
| Procurement | 25.0 | 0.25 | **6.25** | 1 of 2 open orders late: (7÷14 + 0) ÷ 2 = 0.25 |
| Cost | 100 | 0.21 | **21.00** | forecast = 1.5M ÷ 0.11 = 13.6M → 36.4% over → 36.4 × 3 = 109 → capped at 100 |
| Schedule slip | 85.4 | 0.105 | **8.97** | planned 45.2% by the milestone plan, recorded 11% → gap 34.2 × 2.5 |
| Overdue milestones | 2.5 | 0.105 | **0.26** | (5÷30 × 0.30 remaining) ÷ 2 milestones due |
| **Total** | | | **42.0 → Moderate** | biggest factor: forecast cost |

### Example with missing data
If cost and labour have no data, the available base weight is 25 + 10.5 + 10.5 = 46, so the effective weights become procurement 25/46 = 54%, schedule 23%, milestones 23%.

---

## 4. Limitations (as stated in the code and the thesis)
- A risk index, not a probability of delay; the weights are not statistically calibrated.
- Attendance uses the current roster and Monday–Saturday; holidays and earlier roster changes are not modelled.
- Weather is not measured.
- The thesis (Section 4.4.3) describes the first points-based version; the app now uses this weighted version (v2).
