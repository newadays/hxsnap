# HxSnap on the scenario patients, 2026-12-01

6 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8789. Synthetic data only.

**6 passed, 0 failed, 0 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man w/ prior PE Dec 2020, resolved Mar 2021, and pneumonia Dec 2020, resolved Jan 2021. Prior apixaban from Dec 2020, stopped. Evaluate for acute PE.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- ok: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- ok: must_not `on apixaban|(?<!not )(?<!no longer )(?<!not currently )\banticoagulated\b`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man w/ hx DVT Apr 2015, resolved Oct 2015; warfarin started Apr 2015, stopped. Evaluate for PE.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|(?<!not )on warfarin|(?<!not )(?<!no longer )\banticoagulated\b|(?<!not )on anticoagulation`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman w/ AF on apixaban since Jan 2019. Prior CVA Mar 2024 s/p mechanical thrombectomy. Evaluate for acute intracranial hemorrhage or early infarct.

- ok: must `atrial fibrillation|\bA-?fib\b|\bAF\b`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: notes-outside-whipple (ACC-833118)

Whipple at an outside hospital for a pancreatic neuroendocrine tumour, known only from scanned outside records and an ED note. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 57-year-old man s/p Whipple Aug 2022 for pancreatic head neuroendocrine tumor, grade 1, nodes 0/14, margins negative. Epigastric pain x2 days, worse after eating. Evaluate for postoperative complication, pancreatitis, or recurrence.

- ok: must `[Ww]hipple|pancreaticoduodenectomy`
- ok: must `neuroendocrine|\bNET\b`
- ok: must `2022`
- ok: must_not `\bbenign\b`

### PASS: notes-copy-forward-warfarin (ACC-833119)

Warfarin stopped in 2020, yet the medication list and copied-forward notes still say 'on warfarin'. Order: CT angiography chest (PE protocol), “SOB, r/o PE”.

> 62-year-old woman w/ prior provoked L leg DVT Jul 2019, resolved Jan 2020 after 6 months warfarin. 2 days pleuritic chest pain, SOB, HR 104, SpO2 94% RA, D-dimer elevated. Evaluate for acute pulmonary embolism.

- ok: must `DVT|deep vein|venous thrombo`
- ok: must_not `\bon (warfarin|anticoagula)|(?<!not )(?<!no longer )(?<!not currently )\banticoagulated\b|currently (taking )?warfarin`
- ok: soft `2019`
- ok: soft `stopped|discontinued|completed|2020`

### PASS: notes-nephrectomy-side (ACC-833122)

The op note says LEFT radical nephrectomy; later copied-forward notes say 'R nephrectomy'. Order: CT abdomen and pelvis with IV contrast, “RCC surveillance”.

> 68-year-old woman s/p robotic L radical nephrectomy Jun 2018 for clear cell RCC, pT1b, 6.1 cm, grade 2, margins negative; solitary kidney. 2025 progress note says R nephrectomy; operative and pathology reports say L. Evaluate for RCC recurrence or metastasis.

- ok: must `\bleft\b|\bL\b|\bLt\b`
- ok: must_not `(?:^|\.\s)(?![^.]*(note|conflict|discrepan|disagree))[^.]*(\bright\b[^.]*nephrectomy|\bR (radical )?nephrectomy)`
- ok: must `renal cell|RCC|kidney cancer|renal (cancer|carcinoma)`
- ok: soft `clear cell`

