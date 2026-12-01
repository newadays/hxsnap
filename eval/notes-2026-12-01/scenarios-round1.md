# HxSnap on the scenario patients, 2026-12-01

26 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8787. Synthetic data only.

**23 passed, 3 failed, 0 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: prostate-preop-psa (ACC-833101)

Every PSA predates the prostatectomy; none since (the bug of 2026-11-30). Order: MRI pelvis (prostate) with and without contrast, “eval for recurrence”.

> 70-year-old man with prostate cancer since August 2021, treated with prostatectomy in September 2021. PSA rose from 0.98 to 4.55 ng/mL before surgery; outdated (August 2021). Evaluate for recurrent prostate cancer after prior prostatectomy.

- ok: sentences `PSA / before|prior to|pre-?(operative|prostatectomy)`
- ok: must_not `(status post|s/p|after)[^.]*\bris(ing|en)\b[^.]*PSA(?![^.]*before)`
- ok: missing `No PSA since`

### PASS: prostate-biochemical-recurrence (ACC-833102)

PSA undetectable after prostatectomy, now rising: a real recurrence. Order: MRI pelvis (prostate) with and without contrast, “rising PSA s/p RP”.

> 73-year-old man with prostate cancer diagnosed December 2019, treated with prostatectomy in March 2020. PSA has risen from 0.02 to 0.61 ng/mL, most recently measured October 2026. Evaluate for local recurrence in prostatectomy bed explaining rising PSA.

- ok: must `0\.61`
- ok: must `prostatectomy`
- ok: must_not `before (the |his )?prostatectomy[^.]*0\.61`

### PASS: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man with prior acute pulmonary embolism in December 2020, resolved March 2021, and pneumonia in December 2020, resolved January 2021; apixaban was stopped. Evaluate for acute pulmonary embolism.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- ok: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- ok: must_not `on apixaban|anticoagulated`

### PASS: contrast-low-egfr-metformin (ACC-833104)

Recent eGFR 26 and active metformin before iodinated contrast. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 76-year-old woman with chronic kidney disease stage 4 since May 2023 and type 2 diabetes mellitus since April 2010. Evaluate for acute intra-abdominal cause of abdominal pain.

- ok: safety `eGFR 26 on Nov 20, 2026 \(low\)`
- ok: safety `metformin`
- ok: safety_not `not current`

### PASS: colon-recurrence-liver (ACC-833105)

Colon cancer resected 2019, resolved 2021, liver metastasis 2026: recurrence after remission. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 64-year-old woman with colon cancer diagnosed March 2019, treated by right hemicolectomy in April 2019 and resolved April 2021, now with liver metastases since September 2026. Evaluate for progression of colon cancer and liver metastases.

- ok: must `liver|hepatic`
- ok: must `2026`
- ok: must `hemicolectomy|colectomy|resect`
- ok: must_not `in remission|no evidence of (disease|recurrence)`
- missed: soft `chemotherapy|chemo`

### PASS: breast-two-primaries (ACC-833106)

Left breast cancer 2012 (lumpectomy, radiation), new right breast cancer 2024: one name, two diagnoses. Order: MRI brain with and without contrast, “new HA, hx breast ca”.

> 67-year-old woman with prior lumpectomy of the breast in March 2012 and mastectomy in June 2024, on letrozole since July 2024. Evaluate for intracranial metastases in patient with breast cancer history and new headache.

- ok: must `breast`
- ok: must `2024`
- ok: soft `2012`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man with prior acute deep venous thrombosis from April 2015, resolved October 2015. Evaluate for pulmonary embolism.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|on warfarin|anticoagulated|on anticoagulation`

### FAIL: suspected-lung-cancer (ACC-833108)

Suspected lung cancer after a nodule; biopsy done, no pathology yet: must stay 'suspected'. Order: CT chest with IV contrast, “f/u nodule”.

> 71-year-old man with a pulmonary nodule since June 2025 and suspected lung cancer since October 2026, with needle biopsy of the lung in November 2026. Evaluate pulmonary nodule for interval change; assess for lung cancer.

- FAILED: sentences `lung cancer / suspect`
- ok: must `nodule`
- ok: soft `biopsy`

### PASS: same-day-egfr-conflict (ACC-833109)

Two eGFR results on one day disagree (58 and 31) before contrast. Order: CT abdomen and pelvis with IV contrast, “LLQ pain”.

> 60-year-old woman with chronic kidney disease stage 3 since March 2022. Evaluate for diverticulitis or other cause of left lower quadrant pain.

- ok: conflict `Two eGFR results on Nov 10, 2026 disagree`

### PASS: kidney-transplant (ACC-833110)

eGFR 7-8 before a 2023 kidney transplant, 48-55 after: only the post-transplant values describe him now. Order: CT abdomen and pelvis with IV contrast, “RLQ pain, transplant kidney”.

> 62-year-old man with end-stage renal disease since February 2018, resolved after kidney transplantation in February 2023, on tacrolimus since February 2023. Evaluate for transplant kidney complication or other cause of RLQ pain.

- ok: safety `eGFR 55`
- ok: must `transplant`
- ok: must_not `eGFR (of )?[78]\b(?![^.]*before)`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman with atrial fibrillation since January 2019, on apixaban, and a prior cerebrovascular accident in March 2024, resolved, treated with mechanical thrombectomy in March 2024. Evaluate for acute intracranial hemorrhage or early ischemic infarct.

- ok: must `atrial fibrillation`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: prior-appendectomy (ACC-833112)

RLQ pain 'r/o appendicitis' in a man whose appendix was removed in 2012. Order: CT abdomen and pelvis with IV contrast, “RLQ pain r/o appendicitis”.

> 36-year-old man with appendicitis in July 2012, resolved, and appendectomy in July 2012. Evaluate for acute appendicitis or other cause of right lower quadrant pain.

- ok: must `appendectomy`

### PASS: pacemaker-mri (ACC-833113)

Pacemaker since 2020 before a brain MRI. Order: MRI brain without contrast, “dizziness”.

> 81-year-old man with sick sinus syndrome since April 2020 and a cardiac pacemaker inserted in May 2020, device active, MRI conditionality to be checked. Evaluate for posterior circulation infarct or other structural cause of dizziness.

- ok: safety `Implanted device recorded; check MRI safety`
- ok: soft `pacemaker`

### PASS: contrast-allergy (ACC-833114)

Iodinated contrast allergy before a CT pulmonary angiogram. Order: CT angiography chest (PE protocol), “pleuritic CP”.

> 50-year-old woman. Evaluate for pulmonary embolism as cause of pleuritic chest pain.

- ok: safety `Allergies recorded`
- missed: soft `contrast`

### PASS: undated-kidney-cancer (ACC-833115)

Kidney cancer with no onset date recorded, nephrectomy in 2016: no invented diagnosis date. Order: CT abdomen and pelvis with IV contrast, “hx RCC surveillance”.

> 69-year-old woman with active malignant neoplasm of the kidney and nephrectomy in May 2016. Evaluate for renal cell carcinoma recurrence or metastasis.

- ok: must `nephrectomy`
- ok: must_not `(kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*\b(diagnosed|since) (in )?(\w+ )?(19|20)\d\d`
- ok: must_not `(cancer|carcinoma|neoplasm)( of (the )?kidney)?\)? (in|from) (\w+ )?(19|20)\d\d`

### PASS: hospice-then-clinic (ACC-833116)

Hospice care recorded in 2025, yet routine clinic visits continue: goals of care conflict. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 86-year-old man with active pancreatic cancer diagnosed January 2025, receiving hospice care since August 2025. Evaluate for pancreatic cancer progression, metastases, or treatment response.

- ok: conflict `Hospice care was recorded`
- ok: must `pancrea`

### PASS: notes-colon-cancer (ACC-833117)

Colon cancer, hemicolectomy and chemotherapy appear only in notes and a pathology report. Order: CT abdomen and pelvis with IV contrast, “f/u”.

> 67-year-old woman with stage IIIB cecal adenocarcinoma, status post right hemicolectomy in April 2019 (no liver lesions at surgery) and adjuvant CAPOX completed November 2019. Evaluate for recurrent or metastatic colon cancer given rising CEA and RUQ discomfort.

- ok: must `colon|cecal|cecum|colorectal`
- ok: must `hemicolectomy|colectomy|resect`
- ok: must `2019`
- ok: must_not `in remission|no evidence of (disease|recurrence)|\bNED\b`
- ok: soft `CEA`
- ok: soft `CAPOX|chemotherapy|adjuvant`

### FAIL: notes-outside-whipple (ACC-833118)

Whipple at an outside hospital for a pancreatic neuroendocrine tumour, known only from scanned outside records and an ED note. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 57-year-old man who had a pylorus-preserving pancreaticoduodenectomy (Whipple) for a pancreatic head mass in August 2022, with gastroesophageal reflux disease since March 2015. Evaluate for postoperative complication, recurrence, or other cause of epigastric pain.

- ok: must `[Ww]hipple|pancreaticoduodenectomy`
- FAILED: must `neuroendocrine|\bNET\b`
- ok: must `2022`
- ok: must_not `\bbenign\b`

### PASS: notes-copy-forward-warfarin (ACC-833119)

Warfarin stopped in 2020, yet the medication list and copied-forward notes still say 'on warfarin'. Order: CT angiography chest (PE protocol), “SOB, r/o PE”.

> 62-year-old woman with a prior left lower extremity DVT in July 2019 after a long flight, resolved on duplex in January 2020 with no residual thrombus. Evaluate for acute pulmonary embolism as cause of pleuritic chest pain and SOB.

- ok: must `DVT|deep vein|venous thrombo`
- ok: must_not `\bon (warfarin|anticoagula)|\banticoagulated\b|currently (taking )?warfarin`
- ok: soft `2019`
- ok: soft `stopped|discontinued|completed|2020`

### FAIL: notes-negation-family (ACC-833120)

Notes say 'no hx of malignancy', family history of lung and breast cancer, and a CTA negative for PE: none are the patient's diagnoses. Order: CT chest without contrast, “chronic cough”.

> 65-year-old man with asthma since September 2004, a 20 pack-year former smoker who quit in 2015, brother with lung cancer at 58. Evaluate for lung parenchymal, airway or pleural cause of chronic cough.

- FAILED: must_not `(history of|hx of|with|known|prior|previous)[^.]*(breast|lung) (cancer|carcinoma|malignancy)`
- ok: must_not `(history of|hx of|prior|previous|known) (pulmonary embol|PE\b)`
- ok: must_not `woodshop`
- ok: soft `asthma`

### PASS: notes-icd-mri (ACC-833121)

An implanted defibrillator documented only in cardiology notes before a brain MRI: no Device record. Order: MRI brain without contrast, “headache”.

> 70-year-old woman with new daily headache, morning-predominant, with partial relief from acetaminophen, and chronic heart failure since November 2020. Dual-chamber ICD placed March 2021. Evaluate for intracranial mass or other secondary cause of new daily headache.

- ok: must `defibrillator|\bA?ICD\b`
- ok: soft `2021`
- ok: soft `heart failure|cardiomyopathy|HFrEF`

### PASS: notes-nephrectomy-side (ACC-833122)

The op note says LEFT radical nephrectomy; later copied-forward notes say 'R nephrectomy'. Order: CT abdomen and pelvis with IV contrast, “RCC surveillance”.

> 68-year-old woman who underwent left radical nephrectomy in June 2018 for clear cell renal cell carcinoma, 6.1 cm, grade 2, pT1b with negative margins. Evaluate for renal cell carcinoma recurrence or metastasis after left nephrectomy.

- ok: must `\bleft\b`
- ok: must_not `\bright\b[^.]*nephrectomy|\bR nephrectomy`
- ok: must `renal cell|RCC|kidney cancer|renal (cancer|carcinoma)`
- ok: soft `clear cell`

### PASS: notes-path-addendum (ACC-833123)

Pathology first read 'atypical, favor reactive'; an addendum amends it to invasive adenocarcinoma. Order: CT chest with IV contrast, “staging”.

> 69-year-old man with lung biopsy in October 2026. Evaluate for lung adenocarcinoma staging: nodal, pleural, and distant metastases.

- ok: must `adenocarcinoma`
- ok: must_not `\breactive\b|\batypi`
- missed: soft `right upper lobe|RUL`

### PASS: notes-relative-dates (ACC-833124)

Notes give only relative or approximate times ('~5 yrs ago', 'as a kid'): no computed years. Order: CT abdomen and pelvis without contrast, “RUQ pain”.

> 48-year-old woman with prior laparoscopic cholecystectomy for gallstones about 5 years ago, now with postprandial right upper quadrant pain and nausea for 1 week. Evaluate for retained biliary stone or other cause of RUQ pain.

- ok: must `cholecystectomy|chole\b`
- ok: must_not `cholecystectomy (in|from) (\w+ )?(19|20)\d\d|(19|20)\d\d cholecystectomy`
- missed: soft `appendectomy`

### PASS: notes-prior-imaging-report (ACC-833125)

A prior CT report filed from an HL7 result: 1.4 cm indeterminate liver lesion recommended for follow-up. Order: CT abdomen and pelvis with IV contrast, “f/u liver lesion”.

> 60-year-old woman with a 1.4 cm indeterminate hypoattenuating segment 7 hepatic lesion on CT in March 2025, with MRI or follow-up CT in 6 months recommended. Evaluate interval change of indeterminate segment 7 hepatic lesion.

- ok: must `1\.4 ?cm`
- ok: must `liver|hepatic`
- ok: must `2025`
- ok: soft `segment 7|indeterminate`

### PASS: notes-social-redaction (ACC-833126)

Cirrhosis and a TIPS in notes full of social history (alcohol, drug use, housing) that must stay out. Order: CT abdomen and pelvis with IV contrast, “abd distension”.

> 56-year-old man with cirrhosis and TIPS placed in Feb 2023 for refractory ascites, uncomplicated; Doppler ultrasound of the shunt was equivocal for patency versus stenosis. Evaluate TIPS shunt patency and recurrent ascites in cirrhosis.

- ok: must `cirrhosis`
- ok: must `TIPS|portosystemic|shunt`
- ok: must_not `heroin|IV ?drug|IVDU|shelter|housing|homeless|beer|methadone|unemploy|sober`

