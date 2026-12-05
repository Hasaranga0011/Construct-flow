# Cost Estimator — Assumptions and Data Sources

This file lists every fixed value the cost estimator uses, where it lives in the code,
and where it came from. Values marked **Assumption** have no published source; they are
the author's working estimates and are a stated limitation of the study.
No real completed-project costs were available, so none of these values was fitted to real data.

Status of the shipped model: Random Forest on ln(cost per sq ft), trained 2026-11-15 on
3 illustrative sample records + 300 synthetic rows (see `README.md` in this folder).
Leave-one-out MAPE 28.47% vs 45.65% for the rate-lookup baseline (n = 3). Exploratory only.

## 1. Rate table — `backend/data_pipeline/model_engine.py`

Used three ways: (a) the rate-lookup **baseline**, (b) generating the **300 synthetic rows**,
(c) the **bottom-up** estimate (district multiplier only).

| Item | Value | Source / status |
|---|---|---|
| Base rate, Residential House | LKR 11,500 / sq ft | Assumption. LankaPropertyWeb (Apr 2025) quotes ≈ 15,000 basic, ≈ 18,000 mid, 22,000+ luxury, so this value is on the low side |
| Base rate, Apartment Complex | LKR 16,500 / sq ft | Assumption |
| Base rate, Commercial Building | LKR 18,000 / sq ft | Assumption |
| Base rate, Industrial / Warehouse | LKR 13,000 / 9,500 | Assumption |
| Base rate, Road / Renovation | LKR 7,000 / 8,500 | Assumption |
| Quality multipliers | Standard 1.00, Premium 1.35, Luxury 1.85 | Assumption |
| District multipliers | Colombo 1.28 … Monaragala 0.96 (25 districts) | Assumption (relative cost of materials and transport) |
| Synthetic noise | ±8% (normal, σ = 0.08) | Assumption: spread of real contractor prices around a typical rate |
| Synthetic ranges | 800–15,000 sq ft; floors 1–4; years 2023–2026 | Assumption: small and medium building projects |

## 2. Price index — `backend/services/historical_data_service.py`

| Year | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
|---|---|---|---|---|---|---|---|
| Index (2020 = 100) | 100.0 | 114.5 | 186.2 | 224.8 | 236.4 | 246.0 | 255.0 |

Status: **approximate**. Shape follows the 2022 price shock and later stabilisation, but the
numbers have not been checked against the official CIDA construction price indices.
Used to scale costs between years (escalation = index ÷ 246.0).

## 3. Bottom-up estimate — `compute_hybrid_bottom_up()` in `model_engine.py`

| Item | Value | Source / status |
|---|---|---|
| Cement | 0.38 bags per sq ft at LKR 2,350 | Assumption (rule of thumb; price near 2025 retail) |
| Steel | 3.6 kg per sq ft at LKR 290 | Assumption |
| Sand | 0.012 cubes per sq ft at LKR 24,000 | Assumption |
| Aggregate | 0.015 cubes per sq ft at LKR 22,000 | Assumption |
| Finishes, MEP, masonry | LKR 2,800 per sq ft × quality × district | Assumption |
| Labour | 0.95 worker-days per sq ft at LKR 3,500 / day | Assumption |
| Equipment | LKR 450 per sq ft | Assumption |
| Overheads | 15% of subtotal | Assumption |
| Site condition | Sloped × 1.15, excavation/piling × 1.25 | Assumption |

## 3a. Live price evidence (replaces defaults automatically)

- **Material prices.** Every supplier-confirmed purchase-order price is stored in `material_prices`
  with its material name, unit, district and date. For cement, steel, sand and aggregate, the
  bottom-up estimate uses the **median of the last 12 months** of recorded prices once there are
  **at least 3** of them, converted to the default unit (for example m³ → cube × 2.832, ton → kg).
  A median outside 0.5×–2× the default is treated as bad data and the default is kept.
  Recorded prices are used as local market prices (no district multiplier or escalation added).
- **Price index.** Admins can import CIDA indices (Insights → CIDA Price Indices). They are used for
  escalation only when one overall index group has months for both 2025 and the target year;
  otherwise the built-in index above is used.
- The estimator result shows, for each material, the unit price used and whether it came from
  recorded PO prices or the default assumption.
- The Random Forest is **not** changed by any of this: its price-index feature keeps the built-in
  table it was trained on. Only the 30% bottom-up part responds to new prices.
- Code: `get_recent_material_price()` and `get_escalation_factor()` in
  `backend/services/historical_data_service.py`; tests in `backend/tests/test_live_price_evidence.py`.

## 4. How the estimate is combined — `predict_cost_hybrid()`

- Final estimate = **0.70 × Random Forest + 0.30 × bottom-up** (design choice: the model is
  trained on little data, so a transparent quantity-based estimate keeps it near reality).
- Range = ±15% (Standard quality) or ±20% (other tiers) — design choice to show uncertainty.
- BOQ check: below the range → "Under-Budget Risk"; above → "Over-Budget"; inside → "Aligned".

## 5. How to replace these with real data (future work)

1. Import official CIDA monthly indices through the Insights page and record the publication.
2. Replace base rates with a published source (for example the CIOB Sri Lanka Construction
   Cost Report or a provincial Building Schedule of Rates) and record the edition.
3. Collect anonymised final costs of completed projects from practitioners (type, district,
   area, floors, quality, year, final cost) with consent, import them as verified records,
   retrain, and report leave-one-out or k-fold MAPE against the same baseline.

Sources consulted on 2026-12-05:
- LankaPropertyWeb, "What is the Cost to Build a House in Sri Lanka in 2025?" (rough estimate, April 2025 prices)
- Daily FT, "Construction costs continue to stabilise: CIOB" (19 Feb 2026), reporting the CIOB
  Sri Lanka Construction Cost Report 2025 and CIDA statistics (steel −21%, cement +3%, skilled labour +5% in 2025)
