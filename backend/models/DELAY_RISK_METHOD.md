# Delay Risk Index — Method (rules v2, December 2026)

Code: `backend/core/delay_risk.py` (`compute_rule_based_delay_risk`), tests in
`backend/tests/test_delay_risk.py`. The index is an explainable 5–98 score, not a calibrated
probability. The trained delay classifier is kept offline (accuracy below baseline).

## Components and weights (unchanged, from practitioner survey Q16)

| Component | Weight | Score (0–100) |
|---|---|---|
| Schedule slip | 10.5 | (planned % − recorded %) × 2.5 |
| Overdue milestones | 10.5 | mean over milestones due by today of min(days late ÷ 30, 1) × share of work remaining |
| Procurement | 25 | mean over open orders of max(min(days late ÷ 14, 1), 0.25 if counter-offer pending) |
| Forecast cost | 21 | forecast overrun % × 3, forecast = spend ÷ recorded completion |
| Recorded attendance | 33 | 100 − present worker-days ÷ (roster × Mon–Sat days in last 7 completed days) |

Missing components have no score and their weight is shared among the others.
Level: High ≥ 60, Moderate ≥ 30, otherwise Low.

## What changed from v1 and why

1. **Planned progress follows the milestone plan.** v1 assumed progress grows in a straight line from
   start to end. Real projects follow their milestone schedule. v2 plans each milestone from the previous
   milestone's due date (or the project start) to its own due date, weighted by its BOQ stage budget,
   which is the same weighting the database uses for recorded completion (earned value). Without a
   complete milestone plan the straight line is still used.
2. **Overdue milestones are measured against milestones due by today.** v1 divided by every milestone,
   so one late milestone looked small while future milestones were still pending
   (1 late of 7 = 14%). v2 divides by the milestones that should already be finished, and scales each
   late one by the work still remaining (a 90%-done milestone counts less than an untouched one).
   If no milestone is due yet the score is 0.
3. **A project past its planned finish date is already delayed.** v1 could show "Low" for a project
   30 days past its end date because other components diluted it. v2 sets the index to 98 (High) when
   the planned finish has passed and work remains, and says so in the recommendation.
4. **Cost forecast starts at 10% completion.** Materials are often bought ahead of the work, so
   spend ÷ completion at 1–2% completion gave false overrun alarms. Before 10% only an actual
   overspend (spend above budget) is scored.

## Worked example (test `test_survey_example_uses_all_five_components`)

Start 60 days ago, end in 40 days, 40% recorded; five milestones due 45 and 15 days ago (unfinished)
and in 1, 2, 3 days; three orders (one 7 days late); budget 100, spent 44; 24 of 30 worker-days present.

- Planned 58.75% (two milestones due + 15/16 of the third) → slip 18.75 points → 46.9
- Overdue: (1 + 0.5) ÷ 2 milestones due → 75
- Procurement 16.7, cost 30, attendance 20
- Index = 29.9 (Low; v1 gave 25.5)

## Limitations

- Weights are rounded survey votes, not statistically calibrated.
- Progress within a milestone window is assumed even; recorded completion is entered by the site team.
- Attendance uses the current roster and Monday–Saturday; holidays are not modelled.
- Weather is not measured.
