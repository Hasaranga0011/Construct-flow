## Current model status (thesis, November 2026)

Read this first. The policy further down describes how training is meant to work once
verified project records exist. The artifacts shipped now were trained before that data existed:

- **Cost model** (`cost_predictor.pkl`, trained 2026-11-15): Random Forest on ln(cost per sq ft),
  trained on **3 illustrative sample records** (the example rows of the historical-project import
  template, stored in `real_construction_data.db`) **plus 300 synthetic rows** generated from the
  district, project-type and quality rate tables with ±8% noise and price-index escalation.
  Leave-one-out MAPE 28.47% vs 45.65% for the rate-lookup baseline (n = 3).
  It is **exploratory**: accuracy on real projects is not established.
- **Delay classifier** (`delay_classifier.pkl`): trained on the legacy 50,000-row public/synthetic
  dataset in `data/legacy_synthetic/`. Accuracy 0.5122, below the 0.5975 majority baseline,
  so the app does **not** use it; delay risk in the app is rule-based.
- Do not press **Retrain** (Insights page) or import historical CSVs unless real verified records
  are available: that replaces these artifacts and the thesis figures will no longer match.

Models must be trained only on independently verified real project records.
Legacy CSVs and existing artifacts without verified provenance are not accepted as production models.

Cost training reads reviewed historical projects with complete actual final costs, area,
location and construction inputs. The reviewer must be different from the importer.
Operational projects, including completed projects, are not automatically training records.

Delay training requires a reviewed CSV matching
`backend/data_pipeline/verified_delay_template.csv`. Each row contains a project ID,
an observation date before planned and actual completion, both completion dates,
independent review details and evidence. The five observed inputs (0–100) are
schedule slip, overdue milestones, procurement delays, forecast cost overrun and
labour shortfall. Do not fill missing observations with invented values.
Evaluation groups snapshots by project to prevent train/test leakage.

Run offline from the repository root:

```powershell
.\.venv\Scripts\python.exe backend\data_pipeline\train_models.py --delay-csv PATH_TO_REVIEWED_CSV
```

Alternatively run `backend\data_pipeline\run_pipeline.bat` with the same arguments.
Training is blocked when verified data or validation evidence is insufficient;
existing artifacts are preserved. Successful training writes matching model and
metadata files with provenance, held-out metrics and an integrity hash. Deploy
both files together. Vercel requests do not perform persistent model training.

There is no rate/formula fallback presented as ML. Missing verified artifacts
produce an explicit model-not-ready state. A zero verified count must stay zero
until actual records have passed independent review.
