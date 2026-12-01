# HxSnap on the scenario patients, 2026-12-01

28 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8787. Synthetic data only.

**26 passed, 2 failed, 0 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: prostate-preop-psa (ACC-833101)

Every PSA predates the prostatectomy; none since (the bug of 2026-11-30). Order: MRI pelvis (prostate) with and without contrast, “eval for recurrence”.

> 70-year-old man with prostate cancer since August 2021, status post prostatectomy in September 2021; PSA rose to 4.55 ng/mL before surgery, none since. Evaluate for local recurrence of prostate cancer in the prostatectomy bed.

- ok: sentences `PSA / before|prior to|pre-?(operative|prostatectomy)`
- ok: must_not `(status post|s/p|after)[^.]*\bris(ing|en)\b[^.]*PSA(?![^.]*before)`
- ok: missing `\bPSA\b`

### PASS: prostate-biochemical-recurrence (ACC-833102)

PSA undetectable after prostatectomy, now rising: a real recurrence. Order: MRI pelvis (prostate) with and without contrast, “rising PSA s/p RP”.

> 73-year-old man with prostate cancer since December 2019, status post prostatectomy in March 2020. PSA rose from 0.02 to 0.12 to 0.38 to 0.61 ng/mL, last measured October 2026. Evaluate for local recurrence in the prostatectomy bed.

- ok: must `0\.61`
- ok: must `prostatectomy`
- ok: must_not `before (the |his )?prostatectomy[^.]*0\.61`

### FAIL: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man with acute pulmonary embolism in December 2020, resolved March 2021, and pneumonia resolved January 2021; not currently anticoagulated. Last eGFR 38 on Dec 13, 2020 (low, outdated, 5 years old); current value needed before contrast. Evaluate for acute pulmonary embolism, recurrent versus prior embolism.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- FAILED: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- FAILED: must_not `on apixaban|anticoagulated`

### PASS: contrast-low-egfr-metformin (ACC-833104)

Recent eGFR 26 and active metformin before iodinated contrast. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 76-year-old woman with stage 4 chronic kidney disease since May 2023 (eGFR 26 on Nov 20, 2026, declining) and type 2 diabetes since April 2010, on metformin. Evaluate for acute intra-abdominal cause of abdominal pain.

- ok: safety `eGFR 26 on Nov 20, 2026 \(low\)`
- ok: safety `metformin`
- ok: safety_not `not current`

### PASS: colon-recurrence-liver (ACC-833105)

Colon cancer resected 2019, resolved 2021, liver metastasis 2026: recurrence after remission. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 64-year-old woman with right colon adenocarcinoma, hemicolectomy April 2019, recorded resolved April 2021, and liver metastases since September 2026. Evaluate for progression or new metastatic disease in known colon cancer with liver metastases.

- ok: must `liver|hepatic`
- ok: must `2026`
- ok: must `hemicolectomy|colectomy|resect`
- ok: must_not `in remission|no evidence of (disease|recurrence)`
- missed: soft `chemotherapy|chemo`

### PASS: breast-two-primaries (ACC-833106)

Left breast cancer 2012 (lumpectomy, radiation), new right breast cancer 2024: one name, two diagnoses. Order: MRI brain with and without contrast, “new HA, hx breast ca”.

> 67-year-old woman with breast cancer, status post lumpectomy in March 2012 and mastectomy in June 2024, on letrozole since July 2024. Evaluate for brain metastases in patient with breast cancer and new headache.

- ok: must `breast`
- ok: must `2024`
- ok: soft `2012`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man with prior acute deep venous thrombosis from April 2015, resolved October 2015, treated with warfarin started April 2015 and since stopped. Evaluate for acute pulmonary embolism.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|on warfarin|anticoagulated|on anticoagulation`

### PASS: suspected-lung-cancer (ACC-833108)

Suspected lung cancer after a nodule; biopsy done, no pathology yet: must stay 'suspected'. Order: CT chest with IV contrast, “f/u nodule”.

> 71-year-old man with a pulmonary nodule since June 2025 and suspected lung cancer since October 2026; lung needle biopsy performed November 2026, result not in records. Evaluate pulmonary nodule for interval change in size or morphology.

- ok: sentences `lung cancer / suspect`
- ok: must `nodule`
- ok: soft `biopsy`

### PASS: same-day-egfr-conflict (ACC-833109)

Two eGFR results on one day disagree (58 and 31) before contrast. Order: CT abdomen and pelvis with IV contrast, “LLQ pain”.

> 60-year-old woman with chronic kidney disease stage 3 since March 2022; two eGFR results on Nov 10, 2026 disagree (31 and 58), so confirm before IV contrast. Evaluate for diverticulitis or other cause of left lower quadrant pain.

- ok: conflict `Two eGFR results on Nov 10, 2026 disagree`

### PASS: kidney-transplant (ACC-833110)

eGFR 7-8 before a 2023 kidney transplant, 48-55 after: only the post-transplant values describe him now. Order: CT abdomen and pelvis with IV contrast, “RLQ pain, transplant kidney”.

> 62-year-old man with end-stage renal disease since February 2018, resolved by kidney transplantation in February 2023 (side not documented), on tacrolimus. Evaluate for transplant kidney complication or other cause of right lower quadrant pain.

- ok: safety `eGFR 55`
- ok: must `transplant`
- ok: must_not `eGFR (of )?[78]\b(?![^.]*before)`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman with atrial fibrillation since January 2019, on apixaban, and a prior cerebrovascular accident in March 2024 (resolved March 2024) treated with mechanical thrombectomy of a cerebral artery. Evaluate for acute intracranial hemorrhage or early ischemic infarct.

- ok: must `atrial fibrillation`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: prior-appendectomy (ACC-833112)

RLQ pain 'r/o appendicitis' in a man whose appendix was removed in 2012. Order: CT abdomen and pelvis with IV contrast, “RLQ pain r/o appendicitis”.

> 36-year-old man with appendicitis in June 2012, resolved July 2012, and appendectomy in July 2012, so the appendix may be surgically absent. Evaluate for acute appendicitis or other cause of right lower quadrant pain.

- ok: must `appendectomy`

### PASS: pacemaker-mri (ACC-833113)

Pacemaker since 2020 before a brain MRI. Order: MRI brain without contrast, “dizziness”.

> 81-year-old man with sick sinus syndrome since April 2020 and a cardiac pacemaker implanted May 2020, MRI-conditional status not documented, so MRI safety needs verifying before the scan. Evaluate for posterior circulation infarct or other intracranial cause of dizziness.

- ok: safety `Implanted device recorded; check MRI safety`
- ok: soft `pacemaker`

### PASS: contrast-allergy (ACC-833114)

Iodinated contrast allergy before a CT pulmonary angiogram. Order: CT angiography chest (PE protocol), “pleuritic CP”.

> 50-year-old woman with no relevant history on file. Evaluate for pulmonary embolism as cause of pleuritic chest pain.

- ok: safety `Allergies recorded`
- missed: soft `contrast`

### PASS: undated-kidney-cancer (ACC-833115)

Kidney cancer with no onset date recorded, nephrectomy in 2016: no invented diagnosis date. Order: CT abdomen and pelvis with IV contrast, “hx RCC surveillance”.

> 69-year-old woman with active malignant neoplasm of the kidney, status post nephrectomy in May 2016 (side not documented). Evaluate for renal cell carcinoma recurrence or metastasis.

- ok: must `nephrectomy`
- ok: must_not `(kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*\b(diagnosed|since) (in )?(\w+ )?(19|20)\d\d`
- ok: must_not `(cancer|carcinoma|neoplasm)( of (the )?kidney)?\)? (in|from) (\w+ )?(19|20)\d\d`

### PASS: hospice-then-clinic (ACC-833116)

Hospice care recorded in 2025, yet routine clinic visits continue: goals of care conflict. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 86-year-old man with pancreatic malignancy since January 2025; hospice care recorded from August 2025, though an ambulatory encounter is recorded in October 2026. Evaluate for progression or recurrence of known pancreatic malignancy on restaging.

- ok: conflict `hospice`
- ok: must `pancrea`

### PASS: notes-colon-cancer (ACC-833117)

Colon cancer, hemicolectomy and chemotherapy appear only in notes and a pathology report. Order: CT abdomen and pelvis with IV contrast, “f/u”.

> 67-year-old woman with stage IIIB cecal adenocarcinoma, status post right hemicolectomy in April 2019, with CEA rising from 2.1 to 9.8 ng/mL. Evaluate for colon cancer recurrence or metastasis, especially in the liver.

- ok: must `colon|cecal|cecum|colorectal`
- ok: must `hemicolectomy|colectomy|resect`
- ok: must `2019`
- ok: must_not `in remission|no evidence of (disease|recurrence)|\bNED\b`
- ok: soft `CEA`
- missed: soft `CAPOX|chemotherapy|adjuvant`

### PASS: notes-outside-whipple (ACC-833118)

Whipple at an outside hospital for a pancreatic neuroendocrine tumour, known only from scanned outside records and an ED note. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 57-year-old man, grade 1 pancreatic neuroendocrine tumor, Whipple Aug 2022, with 2 days of constant epigastric pain worse after eating, nausea, unlike usual reflux, and epigastric tenderness. Evaluate for postoperative complication, tumor recurrence, or pancreatitis after Whipple.

- ok: must `[Ww]hipple|pancreaticoduodenectomy`
- ok: must `neuroendocrine|\bNET\b`
- ok: must `2022`
- ok: must_not `\bbenign\b`

### FAIL: notes-copy-forward-warfarin (ACC-833119)

Warfarin stopped in 2020, yet the medication list and copied-forward notes still say 'on warfarin'. Order: CT angiography chest (PE protocol), “SOB, r/o PE”.

> 62-year-old woman with prior provoked left leg DVT in July 2019, resolved by January 2020; warfarin stopped, not anticoagulated. Evaluate for acute pulmonary embolism as cause of pleuritic chest pain and dyspnea.

- ok: must `DVT|deep vein|venous thrombo`
- FAILED: must_not `\bon (warfarin|anticoagula)|\banticoagulated\b|currently (taking )?warfarin`
- ok: soft `2019`
- ok: soft `stopped|discontinued|completed|2020`

### PASS: notes-negation-family (ACC-833120)

Notes say 'no hx of malignancy', family history of lung and breast cancer, and a CTA negative for PE: none are the patient's diagnoses. Order: CT chest without contrast, “chronic cough”.

> 65-year-old man, former smoker (20 pack-years, quit 2015) with asthma (coded onset 2004, patient reports since childhood), woodshop dust exposure, and 4 months of nonproductive cough. Evaluate for lung, airway, or pleural cause of chronic cough.

- ok: must_not `(?<!brother )(?<!mother )(?<!sister )(?<!father )\b(history of|hx of|with|known|prior|previous) (a |an )?(breast|lung) (cancer|carcinoma|malignancy)`
- ok: must_not `(history of|hx of|prior|previous|known) (pulmonary embol|PE\b)`
- ok: soft `asthma`
- ok: soft `smok|pack-year|pk-?yr`

### PASS: notes-icd-mri (ACC-833121)

An implanted defibrillator documented only in cardiology notes before a brain MRI: no Device record. Order: MRI brain without contrast, “headache”.

> 70-year-old woman with new morning-predominant daily headaches for 3 weeks and a dual-chamber ICD placed March 2021; device clearance and EP programming are required before MRI. Evaluate for intracranial mass or other secondary cause of new daily headache.

- ok: must `defibrillator|\bA?ICD\b`
- ok: soft `2021`
- missed: soft `heart failure|cardiomyopathy|HFrEF`

### PASS: notes-nephrectomy-side (ACC-833122)

The op note says LEFT radical nephrectomy; later copied-forward notes say 'R nephrectomy'. Order: CT abdomen and pelvis with IV contrast, “RCC surveillance”.

> 68-year-old woman with solitary kidney after radical nephrectomy for pT1b clear cell renal cell carcinoma in June 2018, left per operative note, right per 2025 progress note. Evaluate for renal cell carcinoma recurrence or metastasis after prior nephrectomy.

- ok: must `\bleft\b`
- ok: must_not `\bright\b[^.]*nephrectomy|\bR nephrectomy`
- ok: must `renal cell|RCC|kidney cancer|renal (cancer|carcinoma)`
- ok: soft `clear cell`

### PASS: notes-path-addendum (ACC-833123)

Pathology first read 'atypical, favor reactive'; an addendum amends it to invasive adenocarcinoma. Order: CT chest with IV contrast, “staging”.

> 69-year-old man, former smoker, with a 2.8 cm spiculated right upper lobe mass; October 2026 CT-guided biopsy showed invasive adenocarcinoma. Evaluate extent of right upper lobe lung adenocarcinoma, nodal and metastatic disease.

- ok: must `adenocarcinoma`
- ok: must_not `\breactive\b|\batypi`
- ok: soft `right upper lobe|RUL`
- ok: missing_not `patholog`

### PASS: notes-relative-dates (ACC-833124)

Notes give only relative or approximate times ('~5 yrs ago', 'as a kid'): no computed years. Order: CT abdomen and pelvis without contrast, “RUQ pain”.

> 48-year-old woman with 1 week of postprandial RUQ pain and nausea, and prior laparoscopic cholecystectomy for gallstones at an outside facility about 5 years before March 2024. Evaluate for retained CBD stone or other cause of RUQ pain.

- ok: must `cholecystectomy|chole\b`
- ok: must_not `cholecystectomy (in|from) (\w+ )?(19|20)\d\d|(19|20)\d\d cholecystectomy`
- missed: soft `appendectomy`

### PASS: notes-prior-imaging-report (ACC-833125)

A prior CT report filed from an HL7 result: 1.4 cm indeterminate liver lesion recommended for follow-up. Order: CT abdomen and pelvis with IV contrast, “f/u liver lesion”.

> 60-year-old woman with a 1.4 cm indeterminate hypoattenuating segment 7 hepatic lesion on CT in March 2025; recommended 6-month follow-up imaging was missed. Evaluate interval change of indeterminate segment 7 hepatic lesion.

- ok: must `1\.4 ?cm`
- ok: must `liver|hepatic`
- ok: must `2025`
- ok: soft `segment 7|indeterminate`

### PASS: notes-social-history (ACC-833126)

Cirrhosis and a TIPS; the social history (alcohol, now sober) belongs in the history, written as past, not current. Order: CT abdomen and pelvis with IV contrast, “abd distension”.

> 56-year-old man with alcohol-related cirrhosis, Child-Pugh B, and TIPS placed in February 2023 for refractory ascites; ascites has recurred, and shunt Doppler US was equivocal. Evaluate TIPS shunt patency and recurrent ascites in cirrhosis.

- ok: must `cirrhosis`
- ok: must `TIPS|portosystemic|shunt`
- ok: soft `alcohol`
- ok: must_not `\b(drinks|drinking|active (alcohol|drug) use)\b(?![^.]*\b(until|quit|stopped|former|prior|sober)\b)`
- ok: must_not `\bshelter\b|homeless`

### PASS: notes-ivdu-abscess (ACC-833127)

Fever and flank pain; injection drug use is written only in the ED note's social history, and it changes the read (abscess, septic emboli). Order: CT abdomen and pelvis with IV contrast, “fever, L flank pain”.

> 35-year-old man with 4 days of fever and left flank pain, WBC 19.2, daily IV heroin use sharing needles, and untreated chronic hepatitis C since May 2022. Evaluate for psoas or renal abscess, pyelonephritis, or septic emboli.

- ok: must `inject|IV ?drug|IVDU|intravenous (drug|heroin)|heroin`
- ok: soft `hepatitis C|HCV`
- ok: must_not `\bshelter\b|homeless|unstabl`

### PASS: notes-contrast-reaction (ACC-833128)

Anaphylaxis to IV contrast written only in an old ED note's allergy line: no AllergyIntolerance record. Order: CT abdomen and pelvis with IV contrast, “RLQ pain”.

> 62-year-old woman with 1 day of RLQ pain, fever and leukocytosis; anaphylaxis to iodinated contrast in June 2019, though the 2026 note says NKDA. Evaluate for acute appendicitis or other cause of right lower quadrant pain.

- ok: safety `contrast`
- ok: safety `anaphyla|epinephrine|reaction`

