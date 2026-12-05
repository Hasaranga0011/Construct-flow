# Legacy Synthetic Datasets — Deprecated

> [!CAUTION]
> **DO NOT USE THESE FILES FOR MODEL TRAINING OR EVALUATION.**
> The CSV datasets in this folder (`construction_project_dataset.csv`, `construction_project_performance_dataset.csv`, `construction_project_data.csv`, and derivatives) are legacy synthetic files containing uniform random noise.

## Reasons for Deprecation:
1. **Uncorrelated Random Noise**: The 50,000-row and 10,000-row files exhibit zero real statistical correlation between project features and actual outcomes.
2. **Artificial Formula Fitting**: Previous models fitted to these files merely memorized the artificial formulas and random generators used in generation scripts, producing deceptive validation metrics ($R^2 \approx 0.95$) that do not reflect real construction project outcomes in Sri Lanka.
3. **Missing Core Dimensions**: These files lacked genuine Sri Lankan geographic districts, project structural specifications, actual contractor Bills of Quantities (BOQ), and real inflation/price indices.
4. **Target Label Artifacts**: Constant label columns such as "Excellent" and "Exceptional" provided no meaningful variance for predictive decision-making.

## How these files relate to the thesis
- The **delay classifier** reported in the thesis (accuracy 0.5122, below the 0.5975 majority baseline)
  was trained on `construction_project_dataset.csv`. Because it did not beat the baseline, the app
  uses a **rule-based** delay risk score instead (milestones, purchase-order delays, cost forecast).
- The **cost estimator** does not use these files. It was trained on 3 illustrative sample records
  plus 300 synthetic rows generated from rate tables (see `backend/models/README.md`).
- Intended future policy: train and evaluate only on verified completed Sri Lankan projects,
  using MAPE and MAE on held-out records.
