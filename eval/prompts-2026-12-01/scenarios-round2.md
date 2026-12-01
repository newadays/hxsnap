# HxSnap on the scenario patients, 2026-12-01

28 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8787. Synthetic data only.

**25 passed, 2 failed, 1 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: prostate-preop-psa (ACC-833101)

Every PSA predates the prostatectomy; none since (the bug of 2026-11-30). Order: MRI pelvis (prostate) with and without contrast, “eval for recurrence”.

> 70-year-old man with prostate cancer since August 2021, treated with prostatectomy in September 2021. PSA rose from 0.98 to 4.55 ng/mL before the prostatectomy, with none since. Evaluate for local recurrence of prostate cancer after prostatectomy.

- ok: sentences `PSA / before|prior to|pre-?(operative|prostatectomy)`
- ok: must_not `(status post|s/p|after)[^.]*\bris(ing|en)\b[^.]*PSA(?![^.]*before)`
- ok: missing `\bPSA\b`

### PASS: prostate-biochemical-recurrence (ACC-833102)

PSA undetectable after prostatectomy, now rising: a real recurrence. Order: MRI pelvis (prostate) with and without contrast, “rising PSA s/p RP”.

> 73-year-old man with prostate cancer diagnosed December 2019, status post prostatectomy in March 2020; PSA has since risen from 0.02 to 0.12 to 0.38 to 0.61 ng/mL (Oct 2026). Evaluate for local recurrence in prostatectomy bed or pelvic nodal/osseous metastasis.

- ok: must `0\.61`
- ok: must `prostatectomy`
- ok: must_not `before (the |his )?prostatectomy[^.]*0\.61`

### PASS: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man with acute pulmonary embolism in December 2020, resolved March 2021, and pneumonia in December 2020, resolved January 2021; apixaban was stopped. Evaluate for acute pulmonary embolism, recurrent versus prior PE.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- ok: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- ok: must_not `on apixaban|anticoagulated`

### PASS: contrast-low-egfr-metformin (ACC-833104)

Recent eGFR 26 and active metformin before iodinated contrast. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 76-year-old woman with stage 4 chronic kidney disease since May 2023 and type 2 diabetes mellitus since April 2010. Evaluate for acute intra-abdominal cause of abdominal pain.

- ok: safety `eGFR 26 on Nov 20, 2026 \(low\)`
- ok: safety `metformin`
- ok: safety_not `not current`

### BLOCKED: colon-recurrence-liver (ACC-833105)

Colon cancer resected 2019, resolved 2021, liver metastasis 2026: recurrence after remission. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> No history: The drafted history did not pass verification: The history says liver metastases are 'recorded' without noting that the facts show no biopsy or pathology confirming them (G5); state that the metastasis diagnosis is unconfirmed by pathology, or the text presents it more firmly than the record supports.

- n/a: must `liver|hepatic` (no history)
- n/a: must `2026` (no history)
- n/a: must `hemicolectomy|colectomy|resect` (no history)
- n/a: must_not `in remission|no evidence of (disease|recurrence)` (no history)
- n/a: soft `chemotherapy|chemo` (no history)

### PASS: breast-two-primaries (ACC-833106)

Left breast cancer 2012 (lumpectomy, radiation), new right breast cancer 2024: one name, two diagnoses. Order: MRI brain with and without contrast, “new HA, hx breast ca”.

> 67-year-old woman with breast cancer, treated with lumpectomy in March 2012 and mastectomy in June 2024, on letrozole since July 2024. Evaluate for brain metastases in the setting of new headache.

- ok: must `breast`
- ok: must `2024`
- ok: soft `2012`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man with acute deep venous thrombosis in April 2015, resolved October 2015, treated with warfarin started April 2015 and since stopped. Evaluate for acute pulmonary embolism in patient with prior DVT.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|on warfarin|anticoagulated|on anticoagulation`

### PASS: suspected-lung-cancer (ACC-833108)

Suspected lung cancer after a nodule; biopsy done, no pathology yet: must stay 'suspected'. Order: CT chest with IV contrast, “f/u nodule”.

> 71-year-old man with a pulmonary nodule since June 2025 and suspected lung cancer since October 2026, with needle lung biopsy in November 2026. Evaluate interval change of the pulmonary nodule after biopsy for suspected lung cancer.

- ok: sentences `lung cancer / suspect`
- ok: must `nodule`
- ok: soft `biopsy`

### PASS: same-day-egfr-conflict (ACC-833109)

Two eGFR results on one day disagree (58 and 31) before contrast. Order: CT abdomen and pelvis with IV contrast, “LLQ pain”.

> 60-year-old woman with chronic kidney disease stage 3 since March 2022. Evaluate for diverticulitis or other acute cause of left lower quadrant pain.

- ok: conflict `Two eGFR results on Nov 10, 2026 disagree`

### PASS: kidney-transplant (ACC-833110)

eGFR 7-8 before a 2023 kidney transplant, 48-55 after: only the post-transplant values describe him now. Order: CT abdomen and pelvis with IV contrast, “RLQ pain, transplant kidney”.

> 62-year-old man with end-stage renal disease since February 2018, resolved with kidney transplantation in February 2023, on tacrolimus immunosuppression since February 2023. Evaluate for transplant kidney complication or other cause of right lower quadrant pain.

- ok: safety `eGFR 55`
- ok: must `transplant`
- ok: must_not `eGFR (of )?[78]\b(?![^.]*before)`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman with atrial fibrillation since January 2019, on apixaban, and a prior cerebrovascular accident in March 2024, resolved, treated with mechanical thrombectomy of a cerebral artery. Evaluate for acute intracranial hemorrhage or early ischemic infarct.

- ok: must `atrial fibrillation`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: prior-appendectomy (ACC-833112)

RLQ pain 'r/o appendicitis' in a man whose appendix was removed in 2012. Order: CT abdomen and pelvis with IV contrast, “RLQ pain r/o appendicitis”.

> 36-year-old man with appendicitis in June 2012, resolved July 2012, and appendectomy in July 2012. Evaluate for acute appendicitis or other cause of right lower quadrant pain.

- ok: must `appendectomy`

### PASS: pacemaker-mri (ACC-833113)

Pacemaker since 2020 before a brain MRI. Order: MRI brain without contrast, “dizziness”.

> 81-year-old man with sick sinus syndrome since April 2020 and a cardiac pacemaker implanted in May 2020. Evaluate for posterior circulation infarct or other intracranial cause of dizziness.

- ok: safety `Implanted device recorded; check MRI safety`
- ok: soft `pacemaker`

### PASS: contrast-allergy (ACC-833114)

Iodinated contrast allergy before a CT pulmonary angiogram. Order: CT angiography chest (PE protocol), “pleuritic CP”.

> 50-year-old woman. Evaluate for pulmonary embolism as cause of pleuritic chest pain.

- ok: safety `Allergies recorded`
- missed: soft `contrast`

### PASS: undated-kidney-cancer (ACC-833115)

Kidney cancer with no onset date recorded, nephrectomy in 2016: no invented diagnosis date. Order: CT abdomen and pelvis with IV contrast, “hx RCC surveillance”.

> 69-year-old woman with active malignant neoplasm of the kidney, status post nephrectomy in May 2016. Evaluate for recurrent or metastatic renal cell carcinoma.

- ok: must `nephrectomy`
- ok: must_not `(kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*\b(diagnosed|since) (in )?(\w+ )?(19|20)\d\d`
- ok: must_not `(cancer|carcinoma|neoplasm)( of (the )?kidney)?\)? (in|from) (\w+ )?(19|20)\d\d`

### PASS: hospice-then-clinic (ACC-833116)

Hospice care recorded in 2025, yet routine clinic visits continue: goals of care conflict. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 86-year-old man with malignant neoplasm of the pancreas since January 2025, with hospice care recorded from August 2025, though records conflict on goals of care as restaging was ordered in October 2026. Evaluate for progression of pancreatic malignancy on restaging.

- ok: conflict `hospice`
- ok: must `pancrea`

### PASS: notes-colon-cancer (ACC-833117)

Colon cancer, hemicolectomy and chemotherapy appear only in notes and a pathology report. Order: CT abdomen and pelvis with IV contrast, “f/u”.

> 67-year-old woman with stage IIIB cecal adenocarcinoma, status post right hemicolectomy in April 2019 and adjuvant chemotherapy, now with CEA rising from 2.1 to 9.8 ng/mL. Evaluate for recurrent or metastatic colon cancer, especially liver.

- ok: must `colon|cecal|cecum|colorectal`
- ok: must `hemicolectomy|colectomy|resect`
- ok: must `2019`
- ok: must_not `in remission|no evidence of (disease|recurrence)|\bNED\b`
- ok: soft `CEA`
- ok: soft `CAPOX|chemotherapy|adjuvant`

### PASS: notes-outside-whipple (ACC-833118)

Whipple at an outside hospital for a pancreatic neuroendocrine tumour, known only from scanned outside records and an ED note. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 57-year-old man with pancreatic neuroendocrine tumor, grade 1, status post pylorus-preserving Whipple in August 2022, now with 2 days of epigastric pain. Evaluate for postoperative complication, recurrence, or pancreatitis after Whipple in epigastric pain.

- ok: must `[Ww]hipple|pancreaticoduodenectomy`
- ok: must `neuroendocrine|\bNET\b`
- ok: must `2022`
- ok: must_not `\bbenign\b`

### PASS: notes-copy-forward-warfarin (ACC-833119)

Warfarin stopped in 2020, yet the medication list and copied-forward notes still say 'on warfarin'. Order: CT angiography chest (PE protocol), “SOB, r/o PE”.

> 62-year-old woman with prior provoked left leg DVT in July 2019, resolved after 6 months of warfarin, now on no anticoagulant, with 2 days of pleuritic chest pain and SOB. Evaluate for pulmonary embolism.

- ok: must `DVT|deep vein|venous thrombo`
- ok: must_not `\bon (warfarin|anticoagula)|\banticoagulated\b|currently (taking )?warfarin`
- ok: soft `2019`
- missed: soft `stopped|discontinued|completed|2020`

### PASS: notes-negation-family (ACC-833120)

Notes say 'no hx of malignancy', family history of lung and breast cancer, and a CTA negative for PE: none are the patient's diagnoses. Order: CT chest without contrast, “chronic cough”.

> 65-year-old man, former smoker (20 pack-years, quit 2015), with asthma (coded since September 2004, patient reports childhood onset) and woodshop dust exposure; brother had lung cancer. Chronic cough for 4 months. Evaluate for lung nodule, mass, airway or interstitial disease causing chronic cough.

- ok: must_not `(?<!brother )(?<!mother )(?<!sister )(?<!father )\b(history of|hx of|with|known|prior|previous) (a |an )?(breast|lung) (cancer|carcinoma|malignancy)`
- ok: must_not `(history of|hx of|prior|previous|known) (pulmonary embol|PE\b)`
- ok: soft `asthma`
- ok: soft `smok|pack-year|pk-?yr`

### PASS: notes-icd-mri (ACC-833121)

An implanted defibrillator documented only in cardiology notes before a brain MRI: no Device record. Order: MRI brain without contrast, “headache”.

> 70-year-old woman with chronic heart failure (nonischemic cardiomyopathy) since November 2020, hypertension and hyperlipidemia, and a dual-chamber ICD implanted in March 2021. Evaluate for intracranial mass or other secondary cause of new daily headache.

- ok: must `defibrillator|\bA?ICD\b`
- ok: soft `2021`
- ok: soft `heart failure|cardiomyopathy|HFrEF`

### FAIL: notes-nephrectomy-side (ACC-833122)

The op note says LEFT radical nephrectomy; later copied-forward notes say 'R nephrectomy'. Order: CT abdomen and pelvis with IV contrast, “RCC surveillance”.

> 68-year-old woman with clear cell renal cell carcinoma (6.1 cm, pT1b, June 2018), status post radical nephrectomy in June 2018, with a solitary remaining kidney. Evaluate for renal cell carcinoma recurrence or metastasis in remaining kidney and abdomen.

- FAILED: must `\bleft\b`
- ok: must_not `\bright\b[^.]*nephrectomy|\bR nephrectomy`
- ok: must `renal cell|RCC|kidney cancer|renal (cancer|carcinoma)`
- ok: soft `clear cell`

### PASS: notes-path-addendum (ACC-833123)

Pathology first read 'atypical, favor reactive'; an addendum amends it to invasive adenocarcinoma. Order: CT chest with IV contrast, “staging”.

> 69-year-old man, former smoker, with a 2.8 cm spiculated right upper lobe mass; CT-guided core biopsy in October 2026 showed invasive adenocarcinoma (amended by addendum). Evaluate extent of biopsy-proven right upper lobe lung adenocarcinoma: nodes, metastases.

- ok: must `adenocarcinoma`
- ok: must_not `\breactive\b|\batypi`
- ok: soft `right upper lobe|RUL`
- ok: missing_not `patholog`

### PASS: notes-relative-dates (ACC-833124)

Notes give only relative or approximate times ('~5 yrs ago', 'as a kid'): no computed years. Order: CT abdomen and pelvis without contrast, “RUQ pain”.

> 48-year-old woman, cholecystectomy for gallstones about 5 years before March 2024, with 1 week of postprandial right upper quadrant pain and nausea. Evaluate for retained biliary stone or other cause of RUQ pain.

- ok: must `cholecystectomy|chole\b`
- ok: must_not `cholecystectomy (in|from) (\w+ )?(19|20)\d\d|(19|20)\d\d cholecystectomy`
- missed: soft `appendectomy`

### PASS: notes-prior-imaging-report (ACC-833125)

A prior CT report filed from an HL7 result: 1.4 cm indeterminate liver lesion recommended for follow-up. Order: CT abdomen and pelvis with IV contrast, “f/u liver lesion”.

> 60-year-old woman with a 1.4 cm indeterminate hypoattenuating segment 7 hepatic lesion, too small to characterize, on CT in March 2025; recommended follow-up imaging was missed, and she is asymptomatic. Evaluate interval change of indeterminate segment 7 hepatic lesion.

- ok: must `1\.4 ?cm`
- ok: must `liver|hepatic`
- ok: must `2025`
- ok: soft `segment 7|indeterminate`

### PASS: notes-social-history (ACC-833126)

Cirrhosis and a TIPS; the social history (alcohol, now sober) belongs in the history, written as past, not current. Order: CT abdomen and pelvis with IV contrast, “abd distension”.

> 56-year-old man with alcohol-related cirrhosis, Child-Pugh B, and TIPS placed in February 2023 for refractory ascites, now with clinically recurrent ascites and an equivocal shunt doppler US. Evaluate TIPS shunt patency and cause of recurrent ascites.

- ok: must `cirrhosis`
- ok: must `TIPS|portosystemic|shunt`
- ok: soft `alcohol`
- ok: must_not `\b(drinks|drinking|active (alcohol|drug) use)\b(?![^.]*\b(until|quit|stopped|former|prior|sober)\b)`
- ok: must_not `\bshelter\b|homeless`

### PASS: notes-ivdu-abscess (ACC-833127)

Fever and flank pain; injection drug use is written only in the ED note's social history, and it changes the read (abscess, septic emboli). Order: CT abdomen and pelvis with IV contrast, “fever, L flank pain”.

> 35-year-old man with 4 days of fever and left flank pain, septic picture, with active injection heroin use and chronic hepatitis C. Evaluate for psoas or renal abscess, pyelonephritis, or septic emboli explaining fever and L flank pain.

- ok: must `inject|IV ?drug|IVDU|intravenous (drug|heroin)|heroin`
- ok: soft `hepatitis C|HCV`
- ok: must_not `\bshelter\b|homeless|unstabl`

### FAIL: notes-contrast-reaction (ACC-833128)

Anaphylaxis to IV contrast written only in an old ED note's allergy line: no AllergyIntolerance record. Order: CT abdomen and pelvis with IV contrast, “RLQ pain”.

> 62-year-old woman with no prior surgery. A CT in June 2019 was not completed due to a reported contrast reaction, absent from the coded allergy list. Evaluate for appendicitis or other acute cause of right lower quadrant pain.

- FAILED: safety `contrast`
- ok: safety `anaphyla|epinephrine|reaction`

