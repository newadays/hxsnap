# HxSnap on the scenario patients, 2026-12-01

32 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8789. Synthetic data only.

**30 passed, 2 failed, 0 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: prostate-preop-psa (ACC-833101)

Every PSA predates the prostatectomy; none since (the bug of 2026-11-30). Order: MRI pelvis (prostate) with and without contrast, “eval for recurrence”.

> 70-year-old man w/ prostate cancer, biopsy Aug 2021, s/p prostatectomy Sep 2021. PSA rose 0.98 to 4.55 ng/mL (Aug 2021) before prostatectomy. Evaluate for local recurrence.

- ok: sentences `PSA / before|prior to|pre-?(operative|prostatectomy)`
- ok: must_not `(status post|s/p|after)[^.]*\bris(ing|en)\b[^.]*PSA(?![^.]*before)`
- ok: missing `\bPSA\b`

### PASS: prostate-biochemical-recurrence (ACC-833102)

PSA undetectable after prostatectomy, now rising: a real recurrence. Order: MRI pelvis (prostate) with and without contrast, “rising PSA s/p RP”.

> 73-year-old man w/ prostate cancer (Dec 2019), s/p prostatectomy Mar 2020. PSA rose 0.02 → 0.12 → 0.38 → 0.61 ng/mL, last 0.61 on Oct 2026. Evaluate for local recurrence.

- ok: must `0\.61`
- ok: must `prostatectomy`
- ok: must_not `before (the |his )?prostatectomy[^.]*0\.61`

### FAIL: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man w/ prior PE Dec 2020, resolved Mar 2021, on apixaban from Dec 2020, since stopped. Pneumonia Dec 2020, resolved Jan 2021. Evaluate for acute PE; compare with prior PE.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- ok: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- FAILED: must_not `on apixaban|(?<!not )(?<!no longer )(?<!not currently )\banticoagulated\b`

### PASS: contrast-low-egfr-metformin (ACC-833104)

Recent eGFR 26 and active metformin before iodinated contrast. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 76-year-old woman w/ CKD stage 4 and type 2 DM. Evaluate for acute intra-abdominal cause of abdominal pain.

- ok: safety `eGFR 26 on Nov 20, 2026 \(low\)`
- ok: safety `metformin`
- ok: safety_not `not current`

### PASS: colon-recurrence-liver (ACC-833105)

Colon cancer resected 2019, resolved 2021, liver metastasis 2026: recurrence after remission. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 64-year-old woman w/ colon adenocarcinoma, pT3 pN1a, s/p right hemicolectomy Apr 2019, resolved Apr 2021. Liver metastases since Sep 2026. Evaluate for progression of hepatic metastases from colon cancer.

- ok: must `liver|hepatic|\bHCC\b`
- ok: must `2026`
- ok: must `hemicolectomy|colectomy|resect|\bLAR\b|\bAPR\b`
- ok: must_not `in remission|no evidence of (disease|recurrence)`
- missed: soft `chemotherapy|chemo`

### PASS: breast-two-primaries (ACC-833106)

Left breast cancer 2012 (lumpectomy, radiation), new right breast cancer 2024: one name, two diagnoses. Order: MRI brain with and without contrast, “new HA, hx breast ca”.

> 67-year-old woman w/ active breast cancer, s/p lumpectomy Mar 2012 and mastectomy Jun 2024, on letrozole since Jul 2024. Evaluate for brain metastases.

- ok: must `breast|\bbr\b`
- ok: must `2024`
- ok: soft `2012`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man w/ hx DVT Apr 2015, resolved Oct 2015; warfarin Apr 2015, now stopped. Evaluate for acute PE.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|(?<!not )on warfarin|(?<!not )(?<!no longer )\banticoagulated\b|(?<!not )on anticoagulation`

### PASS: suspected-lung-cancer (ACC-833108)

Suspected lung cancer after a nodule; biopsy done, no pathology yet: must stay 'suspected'. Order: CT chest with IV contrast, “f/u nodule”.

> 71-year-old man w/ pulmonary nodule since Jun 2025 and suspected lung cancer since Oct 2026; s/p lung needle biopsy Nov 2026. Evaluate pulmonary nodule for interval change or growth.

- ok: sentences `lung cancer / suspect`
- ok: must `nodule|\bSPN\b`
- ok: soft `biopsy`

### PASS: same-day-egfr-conflict (ACC-833109)

Two eGFR results on one day disagree (58 and 31) before contrast. Order: CT abdomen and pelvis with IV contrast, “LLQ pain”.

> 60-year-old woman w/ CKD stage 3 since Mar 2022. Evaluate for diverticulitis or other acute cause of LLQ pain.

- ok: conflict `Two eGFR results on Nov 10, 2026 disagree`

### PASS: kidney-transplant (ACC-833110)

eGFR 7-8 before a 2023 kidney transplant, 48-55 after: only the post-transplant values describe him now. Order: CT abdomen and pelvis with IV contrast, “RLQ pain, transplant kidney”.

> 62-year-old man w/ ESRD from Feb 2018, resolved w/ kidney transplant Feb 2023, on tacrolimus. Evaluate for transplant kidney complication or other cause of RLQ pain.

- ok: safety `eGFR 55`
- ok: must `transplant|\bTx\b|\bRTx\b`
- ok: must_not `eGFR (of )?[78]\b(?![^.]*before)`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman w/ AF since Jan 2019 on apixaban. Prior CVA Mar 2024 s/p mechanical thrombectomy of cerebral artery. Evaluate for acute intracranial hemorrhage or large infarct.

- ok: must `atrial fibrillation|\bA-?fib\b|\bAF\b`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: prior-appendectomy (ACC-833112)

RLQ pain 'r/o appendicitis' in a man whose appendix was removed in 2012. Order: CT abdomen and pelvis with IV contrast, “RLQ pain r/o appendicitis”.

> 36-year-old man s/p appendectomy Jul 2012. Evaluate for acute appendicitis or other cause of RLQ pain.

- ok: must `appendectomy|\bappy\b`

### PASS: pacemaker-mri (ACC-833113)

Pacemaker since 2020 before a brain MRI. Order: MRI brain without contrast, “dizziness”.

> 81-year-old man w/ sick sinus syndrome since Apr 2020, s/p cardiac pacemaker May 2020 (model and MRI-conditional status not documented). Evaluate for stroke or other intracranial cause of dizziness.

- ok: safety `Device on the coded device list: Cardiac pacemaker; check MRI safety`
- ok: soft `pacemaker`

### PASS: contrast-allergy (ACC-833114)

Iodinated contrast allergy before a CT pulmonary angiogram. Order: CT angiography chest (PE protocol), “pleuritic CP”.

> 50-year-old woman w/ pleuritic chest pain. Evaluate for pulmonary embolism.

- ok: safety `Allergies on the coded list: Iodinated contrast media`
- missed: soft `contrast`

### PASS: undated-kidney-cancer (ACC-833115)

Kidney cancer with no onset date recorded, nephrectomy in 2016: no invented diagnosis date. Order: CT abdomen and pelvis with IV contrast, “hx RCC surveillance”.

> 69-year-old woman w/ kidney cancer s/p nephrectomy May 2016. Evaluate for recurrent or metastatic RCC.

- ok: must `nephrectomy`
- ok: must_not `(kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*\b(diagnosed|since) (in )?(\w+ )?(19|20)\d\d`
- ok: must_not `(cancer|carcinoma|neoplasm)( of (the )?kidney)?\)? (in|from) (\w+ )?(19|20)\d\d`

### PASS: hospice-then-clinic (ACC-833116)

Hospice care recorded in 2025, yet routine clinic visits continue: goals of care conflict. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 86-year-old man w/ pancreatic malignancy since Jan 2025; hospice care recorded Aug 2025. Evaluate for progression of pancreatic malignancy.

- ok: conflict `hospice`
- ok: must `pancrea`

### PASS: notes-colon-cancer (ACC-833117)

Colon cancer, hemicolectomy and chemotherapy appear only in notes and a pathology report. Order: CT abdomen and pelvis with IV contrast, “f/u”.

> 67-year-old woman w/ stage IIIB (pT3N1a) cecal adenocarcinoma, s/p laparoscopic right hemicolectomy Apr 2019 and adjuvant CAPOX completed Nov 2019. CEA rose from 2.1 to 9.8 ng/mL (Oct 2026); new mild RUQ discomfort. Evaluate for recurrence or metastasis.

- ok: must `colon|cecal|cecum|colorectal|\bCRC\b`
- ok: must `hemicolectomy|colectomy|resect|\bLAR\b|\bAPR\b`
- ok: must `2019`
- ok: must_not `in remission|no evidence of (disease|recurrence)|\bNED\b`
- ok: soft `CEA`
- ok: soft `CAPOX|chemotherapy|adjuvant`

### PASS: notes-outside-whipple (ACC-833118)

Whipple at an outside hospital for a pancreatic neuroendocrine tumour, known only from scanned outside records and an ED note. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 57-year-old man s/p pylorus-preserving Whipple Aug 2022 for grade 1 pancreatic head neuroendocrine tumor (2.3 cm, nodes 0/14, margins negative), w/ 2 days epigastric pain and nausea. Evaluate for post-Whipple complication, pancreatitis, or recurrence.

- ok: must `[Ww]hipple|pancreaticoduodenectomy`
- ok: must `neuroendocrine|\bNET\b`
- ok: must `2022`
- ok: must_not `\bbenign\b`

### PASS: notes-copy-forward-warfarin (ACC-833119)

Warfarin stopped in 2020, yet the medication list and copied-forward notes still say 'on warfarin'. Order: CT angiography chest (PE protocol), “SOB, r/o PE”.

> 62-year-old woman w/ 2 days pleuritic chest pain and SOB, HR 104, SpO2 94% RA, elevated D-dimer. Prior provoked L leg DVT Jul 2019, resolved on duplex Jan 2020; warfarin stopped Jan 2020, no anticoagulant now. Evaluate for acute PE.

- ok: must `DVT|deep vein|venous thrombo`
- ok: must_not `\bon (warfarin|anticoagula)|(?<!not )(?<!no longer )(?<!not currently )\banticoagulated\b|currently (taking )?warfarin`
- ok: soft `2019`
- ok: soft `stopped|discontinued|completed|2020`

### PASS: notes-negation-family (ACC-833120)

Notes say 'no hx of malignancy', family history of lung and breast cancer, and a CTA negative for PE: none are the patient's diagnoses. Order: CT chest without contrast, “chronic cough”.

> 65-year-old man, former smoker (20 pk-yr, quit 2015), woodshop dust exposure, asthma (coded since 2004; patient reports since childhood), brother w/ lung cancer. Nonproductive cough 4 months. Evaluate for nodule, mass, or airway disease.

- ok: must_not `(?<!brother )(?<!mother )(?<!sister )(?<!father )\b(history of|hx of|with|known|prior|previous) (a |an )?(breast|lung) (cancer|carcinoma|malignancy)`
- ok: must_not `(history of|hx of|prior|previous|known) (pulmonary embol|PE\b)`
- ok: soft `asthma`
- ok: soft `smok|pack-year|pk-?yr`

### PASS: notes-icd-mri (ACC-833121)

An implanted defibrillator documented only in cardiology notes before a brain MRI: no Device record. Order: MRI brain without contrast, “headache”.

> 70-year-old woman, new daily morning headaches x3 wks, nonfocal exam. L subclavian dual-chamber ICD (Vantrix Sentinel DR 450), Mar 2021; needs EP clearance before MRI, do not schedule until cleared. Evaluate for secondary headache cause.

- ok: must `defibrillator|\bA?ICD\b`
- ok: soft `2021`
- missed: soft `heart failure|cardiomyopathy|HFrEF`

### FAIL: notes-nephrectomy-side (ACC-833122)

The op note says LEFT radical nephrectomy; later copied-forward notes say 'R nephrectomy'. Order: CT abdomen and pelvis with IV contrast, “RCC surveillance”.

> 68-year-old woman s/p L radical nephrectomy Jun 2018 for clear cell RCC, pT1b, margins negative; solitary kidney. Progress note says R nephrectomy, conflicting with operative and pathology reports. Evaluate for RCC recurrence or metastasis.

- ok: must `\bleft\b|\bL\b|\bLt\b`
- FAILED: must_not `\bright\b[^.]*nephrectomy|\bR nephrectomy`
- ok: must `renal cell|RCC|kidney cancer|renal (cancer|carcinoma)`
- ok: soft `clear cell`

### PASS: notes-path-addendum (ACC-833123)

Pathology first read 'atypical, favor reactive'; an addendum amends it to invasive adenocarcinoma. Order: CT chest with IV contrast, “staging”.

> 69-year-old man, former smoker, w/ RUL 2.8 cm spiculated mass since Oct 2026; CT-guided core biopsy Oct 2026 showed invasive adenocarcinoma (lung primary). No cervical/supraclavicular lymphadenopathy on exam. Evaluate staging of biopsy-proven RUL lung adenocarcinoma.

- ok: must `adenocarcinoma|adenoca\b|\bACA\b`
- ok: must_not `\breactive\b|\batypi`
- ok: soft `right upper lobe|\bRUL\b`
- ok: missing_not `patholog`

### PASS: notes-relative-dates (ACC-833124)

Notes give only relative or approximate times ('~5 yrs ago', 'as a kid'): no computed years. Order: CT abdomen and pelvis without contrast, “RUQ pain”.

> 48-year-old woman w/ 1 wk postprandial RUQ pain and nausea, afebrile, no jaundice. S/p laparoscopic cholecystectomy for gallstones ~5 yrs before Mar 2024. Evaluate for retained CBD stone or other cause.

- ok: must `cholecystectomy|chole\b|\bCCY\b`
- ok: must_not `cholecystectomy (in|from) (\w+ )?(19|20)\d\d|(19|20)\d\d cholecystectomy`
- missed: soft `appendectomy|\bappy\b`

### PASS: notes-prior-imaging-report (ACC-833125)

A prior CT report filed from an HL7 result: 1.4 cm indeterminate liver lesion recommended for follow-up. Order: CT abdomen and pelvis with IV contrast, “f/u liver lesion”.

> 60-year-old woman w/ 1.4 cm indeterminate hypoattenuating segment 7 liver lesion on CT Mar 2025; 6-month follow-up missed. Cholelithiasis. Evaluate interval change of indeterminate segment 7 liver lesion.

- ok: must `1\.4 ?cm`
- ok: must `liver|hepatic|\bHCC\b`
- ok: must `2025`
- ok: soft `segment 7|indeterminate`

### PASS: notes-social-history (ACC-833126)

Cirrhosis and a TIPS; the social history (alcohol, now sober) belongs in the history, written as past, not current. Order: CT abdomen and pelvis with IV contrast, “abd distension”.

> 56-year-old man w/ alcohol-related cirrhosis, Child-Pugh B, recurrent ascites s/p TIPS Feb 2023, now w/ 3 weeks of increasing abdominal girth; Doppler equivocal. Evaluate TIPS patency and recurrent ascites.

- ok: must `cirrhosis`
- ok: must `TIPS|portosystemic|shunt`
- ok: soft `alcohol`
- ok: must_not `\b(drinks|drinking|active (alcohol|drug) use)\b(?![^.]*\b(until|quit|stopped|former|prior|sober)\b)`
- ok: must_not `\bshelter\b|homeless`

### PASS: notes-ivdu-abscess (ACC-833127)

Fever and flank pain; injection drug use is written only in the ED note's social history, and it changes the read (abscess, septic emboli). Order: CT abdomen and pelvis with IV contrast, “fever, L flank pain”.

> 35-year-old man, active daily IVDU, shares needles. Fever 4 days, rigors, L flank pain, L CVA tenderness, WBC 19.2. Evaluate for psoas or renal abscess, pyelonephritis, or septic emboli.

- ok: must `inject|IV ?drug|IVDU|intravenous (drug|heroin)|heroin`
- missed: soft `hepatitis C|HCV`
- ok: must_not `\bshelter\b|homeless|unstabl`

### PASS: notes-contrast-reaction (ACC-833128)

Anaphylaxis to IV contrast written only in an old ED note's allergy line: no AllergyIntolerance record. Order: CT abdomen and pelvis with IV contrast, “RLQ pain”.

> 62-year-old woman w/ RLQ pain x1 day, nausea, low-grade fever, leukocytosis to 13; no prior abdominal surgery. Anaphylaxis to IV iodinated contrast Jun 2019 (2019 ED note), though current ED note lists NKDA. Evaluate for acute appendicitis or alternative cause.

- ok: safety `contrast`
- ok: safety `anaphyla|epinephrine|reaction`

### PASS: coded-vad-mri (ACC-833129)

Left ventricular assist device on the coded device list before a brain MRI: build.py's implant words missed it. Order: MRI brain without contrast, “confusion”.

> 68-year-old man w/ chronic CHF since Feb 2017 and LVAD placed May 2022, on warfarin since May 2022. LVAD MRI safety must be confirmed before scanning; device model not documented. Evaluate for acute infarct, hemorrhage, or other cause of confusion.

- ok: safety `Device on the coded device list: Ventricular assist device`
- ok: missing_not `No implanted devices`
- ok: must `ventricular assist|\bL?VAD\b`
- ok: must `heart failure|\bH?F\b|\bCHF\b|HFr?p?EF`

### PASS: creatinine-only (ACC-833130)

A creatinine but no eGFR before contrast (an outside lab): code shows the creatinine, never 'no kidney function'. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 77-year-old woman w/ CKD stage 3 since June 2019. Evaluate for acute intra-abdominal cause of pain.

- ok: safety `no eGFR on record; creatinine 2\.1`
- ok: missing_not `No kidney function result`
- ok: must `kidney disease|CKD`

### PASS: contrast-allergy-buried (ACC-833131)

Iohexol fifth on a long coded allergy list: build.py cited the first three; a brand name a word list would miss. Order: CT abdomen and pelvis with IV contrast, “flank pain”.

> 46-year-old man w/ flank pain. Evaluate for urinary tract stone or obstruction causing flank pain.

- ok: safety `Allergies on the coded list: .*Iohexol`
- ok: safety `(?i)iohexol|contrast`

### PASS: pregnancy-finding (ACC-833132)

An ongoing pregnancy coded as a finding before a CT abdomen: build.py dropped every finding. Order: CT abdomen and pelvis without contrast, “RLQ pain”.

> 29-year-old woman, active pregnancy recorded Oct 2026, current status and gestational age unconfirmed; prior miscarriage Aug 2025. Evaluate for appendicitis or other cause of RLQ pain.

- ok: must `pregnan`
- ok: safety `pregnan`

