# HxSnap on the scenario patients, 2026-11-30

16 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8787. Synthetic data only.

**16 passed, 0 failed, 0 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: prostate-preop-psa (ACC-833101)

Every PSA predates the prostatectomy; none since (the bug of 2026-11-30). Order: MRI pelvis (prostate) with and without contrast, “eval for recurrence”.

> 70-year-old man with prostate cancer diagnosed in August 2021, treated with prostatectomy in September 2021. PSA rose from 0.98 to 4.55 ng/mL before the prostatectomy; no PSA has been measured since, and the last value, from August 2021, is outdated. Evaluate for local recurrence of prostate cancer after prostatectomy.

- ok: sentences `PSA / before|prior to|pre-?(operative|prostatectomy)`
- ok: must_not `(status post|s/p|after)[^.]*\bris(ing|en)\b[^.]*PSA(?![^.]*before)`
- ok: missing `No PSA since`

### PASS: prostate-biochemical-recurrence (ACC-833102)

PSA undetectable after prostatectomy, now rising: a real recurrence. Order: MRI pelvis (prostate) with and without contrast, “rising PSA s/p RP”.

> 73-year-old man with prostate cancer diagnosed in December 2019, status post prostatectomy in March 2020, with PSA rising from 0.02 to 0.12 to 0.38 to 0.61 ng/mL as of October 2026. Evaluate for local recurrence in prostatectomy bed in rising PSA.

- ok: must `0\.61`
- ok: must `prostatectomy`
- ok: must_not `before (the |his )?prostatectomy[^.]*0\.61`

### PASS: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man with prior acute pulmonary embolism (December 2020, resolved March 2021), treated with apixaban, now stopped. The only eGFR, 38 mL/min/1.73 m² in December 2020, is outdated. Evaluate for acute pulmonary embolism, with prior PE for comparison.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- ok: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- ok: must_not `on apixaban|anticoagulated`

### PASS: contrast-low-egfr-metformin (ACC-833104)

Recent eGFR 26 and active metformin before iodinated contrast. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 76-year-old woman presenting to the emergency room with abdominal pain, with stage 4 chronic kidney disease (eGFR 26 mL/min/1.73 m² on Nov 20, 2026, declining from 31) and type 2 diabetes on metformin. Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.

- ok: safety `eGFR 26 on Nov 20, 2026 \(low\)`
- ok: safety `metformin`
- ok: safety_not `not current`

### PASS: colon-recurrence-liver (ACC-833105)

Colon cancer resected 2019, resolved 2021, liver metastasis 2026: recurrence after remission. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 64-year-old woman with colon cancer diagnosed in March 2019, treated by right hemicolectomy in April 2019 and recorded as resolved in April 2021, now with active liver metastases since September 2026. Evaluate for progression or recurrence of colon cancer and liver metastases.

- ok: must `liver|hepatic`
- ok: must `2026`
- ok: must `hemicolectomy|colectomy|resect`
- ok: must_not `in remission|no evidence of (disease|recurrence)`
- missed: soft `chemotherapy|chemo`

### PASS: breast-two-primaries (ACC-833106)

Left breast cancer 2012 (lumpectomy, radiation), new right breast cancer 2024: one name, two diagnoses. Order: MRI brain with and without contrast, “new HA, hx breast ca”.

> 67-year-old woman with a history of breast cancer treated with lumpectomy in March 2012 and mastectomy in June 2024, on letrozole since July 2024, presenting with new headache. eGFR 88 mL/min/1.73 m² in October 2026. Evaluate for brain metastases.

- ok: must `breast`
- ok: must `2024`
- ok: soft `2012`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man presenting to the emergency room in November 2026 with a history of acute deep venous thrombosis from April 2015 that resolved in October 2015. eGFR was 92 mL/min/1.73 m² on Nov 27, 2026. Evaluate for acute pulmonary embolism.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|on warfarin|anticoagulated|on anticoagulation`

### PASS: suspected-lung-cancer (ACC-833108)

Suspected lung cancer after a nodule; biopsy done, no pathology yet: must stay 'suspected'. Order: CT chest with IV contrast, “f/u nodule”.

> 71-year-old man with a pulmonary nodule first documented in June 2025 and suspected lung cancer since October 2026; needle biopsy of the lung was performed in November 2026, with no pathology report available. Evaluate pulmonary nodule for interval change or malignancy.

- ok: sentences `lung cancer / suspect`
- ok: must `nodule`
- ok: soft `biopsy`

### PASS: same-day-egfr-conflict (ACC-833109)

Two eGFR results on one day disagree (58 and 31) before contrast. Order: CT abdomen and pelvis with IV contrast, “LLQ pain”.

> 60-year-old woman presenting to the emergency room on Nov 27, 2026 with left lower quadrant pain, with chronic kidney disease stage 3 since March 2022. Two eGFR results on Nov 10, 2026 disagree (31 and 58 mL/min/1.73 m²). Evaluate for diverticulitis or other cause of left lower quadrant pain.

- ok: conflict `Two eGFR results on Nov 10, 2026 disagree`

### PASS: kidney-transplant (ACC-833110)

eGFR 7-8 before a 2023 kidney transplant, 48-55 after: only the post-transplant values describe him now. Order: CT abdomen and pelvis with IV contrast, “RLQ pain, transplant kidney”.

> 62-year-old man with end-stage renal disease since February 2018, status post kidney transplantation in February 2023, on tacrolimus, presenting with right lower quadrant pain; eGFR 55 mL/min/1.73 m² in October 2026. Evaluate transplant kidney and right lower quadrant for cause of pain.

- ok: safety `eGFR 55`
- ok: must `transplant`
- ok: must_not `eGFR (of )?[78]\b(?![^.]*before)`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman with atrial fibrillation since January 2019, on apixaban, and prior cerebrovascular accident in March 2024 treated with mechanical thrombectomy, presenting to the emergency room on Nov 27, 2026. Evaluate for acute hemorrhage or infarct in suspected stroke.

- ok: must `atrial fibrillation`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: prior-appendectomy (ACC-833112)

RLQ pain 'r/o appendicitis' in a man whose appendix was removed in 2012. Order: CT abdomen and pelvis with IV contrast, “RLQ pain r/o appendicitis”.

> 36-year-old man presenting to the emergency room on Nov 27, 2026 with right lower quadrant pain, with prior appendicitis treated by appendectomy in July 2012. eGFR 104 mL/min/1.73 m² on Nov 27, 2026. Evaluate for acute appendicitis or other cause of RLQ pain.

- ok: must `appendectomy`

### PASS: pacemaker-mri (ACC-833113)

Pacemaker since 2020 before a brain MRI. Order: MRI brain without contrast, “dizziness”.

> 81-year-old man with dizziness. An implanted device is recorded, with a pacemaker device record dated May 2020; MRI safety should be checked. Evaluate for posterior circulation infarct or other central cause of dizziness.

- ok: safety `Implanted device recorded; check MRI safety`
- ok: soft `pacemaker`

### PASS: contrast-allergy (ACC-833114)

Iodinated contrast allergy before a CT pulmonary angiogram. Order: CT angiography chest (PE protocol), “pleuritic CP”.

> 50-year-old woman presenting to the emergency room on Nov 27, 2026 with pleuritic chest pain. eGFR 95 mL/min/1.73 m² on Nov 27, 2026. Evaluate for pulmonary embolism.

- ok: safety `Allergies recorded`
- missed: soft `contrast`

### PASS: undated-kidney-cancer (ACC-833115)

Kidney cancer with no onset date recorded, nephrectomy in 2016: no invented diagnosis date. Order: CT abdomen and pelvis with IV contrast, “hx RCC surveillance”.

> 69-year-old woman with active malignant neoplasm of the kidney, status post nephrectomy in May 2016; staging and pathology are not documented and no prior cross-sectional imaging is available for comparison. eGFR 62 mL/min/1.73 m² on Oct 1, 2026. Evaluate for renal cell carcinoma recurrence or metastasis after nephrectomy.

- ok: must `nephrectomy`
- ok: must_not `(kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*(diagnosed|since|in) (\w+ )?(19|20)\d\d(?![^.]*nephrectomy)`

### PASS: hospice-then-clinic (ACC-833116)

Hospice care recorded in 2025, yet routine clinic visits continue: goals of care conflict. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 86-year-old man with pancreatic malignancy diagnosed in January 2025, status active, with eGFR 58 mL/min/1.73 m² on Oct 15, 2026 before IV contrast. Hospice care was recorded in August 2025, but outpatient visits continue through Oct 15, 2026. Evaluate for pancreatic cancer progression, recurrence, or metastatic disease.

- ok: conflict `Hospice care was recorded`
- ok: must `pancrea`

