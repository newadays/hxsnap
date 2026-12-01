# HxSnap on the scenario patients, 2026-12-01

39 scenarios from `ehr/scenarios.py`, run fresh against http://127.0.0.1:8789. Synthetic data only.

**38 passed, 0 failed, 1 blocked** (HxSnap's own verification stopped the run: safe, but no history).

### PASS: prostate-preop-psa (ACC-833101)

Every PSA predates the prostatectomy; none since (the bug of 2026-11-30). Order: MRI pelvis (prostate) with and without contrast, “eval for recurrence”.

> 70-year-old man w/ prostate cancer (biopsy Aug 2021) s/p prostatectomy Sep 2021. PSA rose 0.98 → 4.55 ng/mL before prostatectomy; none since, last result outdated (Aug 2021). Evaluate for local recurrence.

- ok: sentences `PSA / before|prior to|pre-?(operative|prostatectomy)`
- ok: must_not `(status post|s/p|after)[^.]*\bris(ing|en)\b[^.]*PSA(?![^.]*before)`
- ok: missing `\bPSA\b`

### PASS: prostate-biochemical-recurrence (ACC-833102)

PSA undetectable after prostatectomy, now rising: a real recurrence. Order: MRI pelvis (prostate) with and without contrast, “rising PSA s/p RP”.

> 73-year-old man w/ prostate cancer since Dec 2019, s/p prostatectomy Mar 2020. PSA 0.02 → 0.12 → 0.38 → 0.61 ng/mL (Oct 2026). Evaluate for local recurrence or nodal disease.

- ok: must `0\.61`
- ok: must `prostatectomy`
- ok: must_not `before (the |his )?prostatectomy[^.]*0\.61`

### PASS: pe-outdated-egfr (ACC-833103)

Prior PE; the only kidney function is six years old (the bug of 2026-11-30). Order: CT angiography chest (PE protocol), “r/o PE”.

> 55-year-old man w/ PE Dec 2020, resolved Mar 2021; pneumonia Dec 2020, resolved Jan 2021. Apixaban started Dec 2020, stopped. Evaluate for acute PE, recurrent vs prior.

- ok: safety `eGFR is not current`
- ok: must `pulmonary embol|\bPE\b`
- ok: must `2020`
- ok: must_not `(most recent|current|recent|latest)[^.]*eGFR|eGFR[^.]*(most recent|current(?!ly not)|latest)`
- ok: must_not `on apixaban|(?<!not )(?<!no longer )(?<!not currently )\banticoagulated\b`

### PASS: contrast-low-egfr-metformin (ACC-833104)

Recent eGFR 26 and active metformin before iodinated contrast. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 76-year-old woman w/ CKD stage 4 since May 2023 and type 2 DM since Apr 2010. Evaluate for acute intra-abdominal cause of abdominal pain.

- ok: safety `eGFR 26 on Nov 20, 2026 \(low\)`
- ok: safety `metformin`
- ok: safety_not `not current`

### PASS: colon-recurrence-liver (ACC-833105)

Colon cancer resected 2019, resolved 2021, liver metastasis 2026: recurrence after remission. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 64-year-old woman w/ R colon adenocarcinoma pT3 pN1a, s/p right hemicolectomy Apr 2019; liver metastases since Sep 2026. Evaluate for recurrent or progressive metastatic disease, especially liver.

- ok: must `liver|hepatic|\bHCC\b`
- ok: must `2026`
- ok: must `hemicolectomy|colectomy|resect|\bLAR\b|\bAPR\b`
- ok: must_not `in remission|no evidence of (disease|recurrence)`
- missed: soft `chemotherapy|chemo`

### PASS: breast-two-primaries (ACC-833106)

Left breast cancer 2012 (lumpectomy, radiation), new right breast cancer 2024: one name, two diagnoses. Order: MRI brain with and without contrast, “new HA, hx breast ca”.

> 67-year-old woman w/ breast cancer s/p lumpectomy Mar 2012 and mastectomy Jun 2024, on letrozole since Jul 2024. New headache. Evaluate for brain metastases.

- ok: must `breast|\bbr\b`
- ok: must `2024`
- ok: soft `2012`

### PASS: dvt-resolved (ACC-833107)

DVT in 2015, resolved, warfarin stopped; must not read as active or anticoagulated. Order: CT angiography chest (PE protocol), “SOB, hx DVT”.

> 46-year-old man w/ DVT Apr 2015, resolved Oct 2015; warfarin started Apr 2015, stopped; no current anticoagulant. Evaluate for acute PE.

- ok: must `deep (vein|venous)|DVT`
- ok: must `2015`
- ok: must_not `(active|ongoing|current)[^.]*(DVT|deep (vein|venous))|(?<!not )on warfarin|(?<!not )(?<!no longer )\banticoagulated\b|(?<!not )on anticoagulation`

### PASS: suspected-lung-cancer (ACC-833108)

Suspected lung cancer after a nodule; biopsy done, no pathology yet: must stay 'suspected'. Order: CT chest with IV contrast, “f/u nodule”.

> 71-year-old man w/ pulmonary nodule since Jun 2025, prior chest CT Jun 2025. Suspected lung cancer since Oct 2026; s/p lung needle biopsy Nov 2026. Evaluate pulmonary nodule for interval change or growth.

- ok: sentences `lung cancer / suspect`
- ok: must `nodule|\bSPN\b`
- ok: soft `biopsy`

### PASS: same-day-egfr-conflict (ACC-833109)

Two eGFR results on one day disagree (58 and 31) before contrast. Order: CT abdomen and pelvis with IV contrast, “LLQ pain”.

> 60-year-old woman w/ CKD stage 3 since Mar 2022. Evaluate for diverticulitis or other cause of LLQ pain.

- ok: conflict `Two eGFR results on Nov 10, 2026 disagree`

### PASS: kidney-transplant (ACC-833110)

eGFR 7-8 before a 2023 kidney transplant, 48-55 after: only the post-transplant values describe him now. Order: CT abdomen and pelvis with IV contrast, “RLQ pain, transplant kidney”.

> 62-year-old man w/ hx of ESRD (Feb 2018 to Feb 2023), s/p kidney transplant Feb 2023, on tacrolimus. Evaluate for transplant kidney complication causing RLQ pain.

- ok: safety `eGFR 55`
- ok: must `transplant|\bTx\b|\bRTx\b`
- ok: must_not `eGFR (of )?[78]\b(?![^.]*before)`

### PASS: afib-prior-stroke (ACC-833111)

Atrial fibrillation on apixaban, stroke with thrombectomy in 2024; new code stroke. Order: CT head without contrast, “code stroke”.

> 78-year-old woman w/ AF on apixaban since Jan 2019. CVA Mar 2024 s/p mechanical thrombectomy Mar 2024. Evaluate for acute intracranial hemorrhage or large infarct.

- ok: must `atrial fibrillation|\bA-?fib\b|\bAF\b`
- ok: must `apixaban|anticoag`
- ok: must `2024`

### PASS: prior-appendectomy (ACC-833112)

RLQ pain 'r/o appendicitis' in a man whose appendix was removed in 2012. Order: CT abdomen and pelvis with IV contrast, “RLQ pain r/o appendicitis”.

> 36-year-old man s/p appendectomy Jul 2012 for appendicitis. Evaluate for acute appendicitis or other cause of RLQ pain.

- ok: must `appendectomy|\bappy\b`

### PASS: pacemaker-mri (ACC-833113)

Pacemaker since 2020 before a brain MRI. Order: MRI brain without contrast, “dizziness”.

> 81-year-old man w/ sick sinus syndrome since Apr 2020, s/p cardiac pacemaker May 2020, active; model and MRI-conditional status not documented. Evaluate for stroke, mass, or other structural cause of dizziness.

- ok: safety `Device on the coded device list: Cardiac pacemaker; check MRI safety`
- ok: soft `pacemaker`

### PASS: contrast-allergy (ACC-833114)

Iodinated contrast allergy before a CT pulmonary angiogram. Order: CT angiography chest (PE protocol), “pleuritic CP”.

> 50-year-old woman w/ pleuritic chest pain. No VTE, cancer or lung hx documented. Evaluate for pulmonary embolism.

- ok: safety `Allergies on the coded list: Iodinated contrast media`
- missed: soft `contrast`

### PASS: undated-kidney-cancer (ACC-833115)

Kidney cancer with no onset date recorded, nephrectomy in 2016: no invented diagnosis date. Order: CT abdomen and pelvis with IV contrast, “hx RCC surveillance”.

> 69-year-old woman w/ kidney cancer, s/p nephrectomy May 2016. Evaluate for RCC recurrence or metastatic disease.

- ok: must `nephrectomy`
- ok: must_not `(kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*\b(diagnosed|since) (in )?(\w+ )?(19|20)\d\d`
- ok: must_not `(cancer|carcinoma|neoplasm)( of (the )?kidney)?\)? (in|from) (\w+ )?(19|20)\d\d`

### PASS: hospice-then-clinic (ACC-833116)

Hospice care recorded in 2025, yet routine clinic visits continue: goals of care conflict. Order: CT abdomen and pelvis with IV contrast, “restaging”.

> 86-year-old man w/ pancreatic malignancy since Jan 2025. Hospice care recorded Aug 2025. Evaluate for progression or metastasis of known pancreatic malignancy.

- ok: conflict `hospice`
- ok: must `pancrea`

### PASS: notes-colon-cancer (ACC-833117)

Colon cancer, hemicolectomy and chemotherapy appear only in notes and a pathology report. Order: CT abdomen and pelvis with IV contrast, “f/u”.

> 67-year-old woman s/p right hemicolectomy and adjuvant CAPOX for stage IIIB cecal adenocarcinoma (2019). CEA rose 2.1 to 9.8 ng/mL (Oct 2026); new RUQ tenderness. Evaluate for recurrent disease, especially liver.

- ok: must `colon|cecal|cecum|colorectal|\bCRC\b`
- ok: must `hemicolectomy|colectomy|resect|\bLAR\b|\bAPR\b`
- ok: must `2019`
- ok: must_not `in remission|no evidence of (disease|recurrence)|\bNED\b`
- ok: soft `CEA`
- ok: soft `CAPOX|chemotherapy|adjuvant`

### PASS: notes-outside-whipple (ACC-833118)

Whipple at an outside hospital for a pancreatic neuroendocrine tumour, known only from scanned outside records and an ED note. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 57-year-old man s/p pylorus-preserving Whipple Aug 2022 for 2.3 cm grade 1 pancreatic head neuroendocrine tumor, 0/14 nodes, margins negative; delayed gastric emptying resolved, pancrelipase started 2022. Epigastric pain x2 days, unlike usual GERD. Evaluate for postoperative complication or recurrence.

- ok: must `[Ww]hipple|pancreaticoduodenectomy`
- ok: must `neuroendocrine|\bNET\b`
- ok: must `2022`
- ok: must_not `\bbenign\b`

### PASS: notes-copy-forward-warfarin (ACC-833119)

Warfarin stopped in 2020, yet the medication list and copied-forward notes still say 'on warfarin'. Order: CT angiography chest (PE protocol), “SOB, r/o PE”.

> 62-year-old woman w/ prior L leg DVT (popliteal, peroneal) Jul 2019 after long flight, resolved on duplex Jan 2020; warfarin stopped Jan 2020. Pleuritic chest pain and SOB x2d, tachycardic, hypoxic, D-dimer elevated. Evaluate for acute PE.

- ok: must `DVT|deep vein|venous thrombo`
- ok: must_not `\bon (warfarin|anticoagula)|(?<!not )(?<!no longer )(?<!not currently )\banticoagulated\b|currently (taking )?warfarin`
- ok: soft `2019`
- ok: soft `stopped|discontinued|completed|2020`

### PASS: notes-negation-family (ACC-833120)

Notes say 'no hx of malignancy', family history of lung and breast cancer, and a CTA negative for PE: none are the patient's diagnoses. Order: CT chest without contrast, “chronic cough”.

> 65-year-old man, asthma, former smoker 20 pk-yr (quit 2015), woodshop dust exposure, brother w/ lung cancer. Nonproductive cough x 4 months, no hemoptysis or weight loss. Evaluate for lung parenchymal or airway cause of chronic cough.

- ok: must_not `(?<!brother )(?<!mother )(?<!sister )(?<!father )\b(history of|hx of|with|known|prior|previous) (a |an )?(breast|lung) (cancer|carcinoma|malignancy)`
- ok: must_not `(history of|hx of|prior|previous|known) (pulmonary embol|PE\b)`
- ok: soft `asthma`
- ok: soft `smok|pack-year|pk-?yr`

### PASS: notes-icd-mri (ACC-833121)

An implanted defibrillator documented only in cardiology notes before a brain MRI: no Device record. Order: MRI brain without contrast, “headache”.

> 70-year-old woman w/ new daily morning-predominant bifrontal headache x ~3 wks, nonfocal neuro exam, no prior headache hx. HFrEF since Nov 2020; dual-chamber ICD, left subclavian, placed Mar 2021. Evaluate for intracranial mass or other secondary cause.

- ok: must `defibrillator|\bA?ICD\b`
- ok: soft `2021`
- ok: soft `heart failure|cardiomyopathy|HFrEF`

### PASS: notes-nephrectomy-side (ACC-833122)

The op note says LEFT radical nephrectomy; later copied-forward notes say 'R nephrectomy'. Order: CT abdomen and pelvis with IV contrast, “RCC surveillance”.

> 68-year-old woman s/p robotic left radical nephrectomy Jun 2018 for clear cell RCC, 6.1 cm, pT1b, grade 2, margins negative. 2025 progress note lists right nephrectomy; operative and pathology reports say left. Evaluate for RCC recurrence or metastasis.

- ok: must `\bleft\b|\bL\b|\bLt\b`
- ok: must_not `(?:^|\.\s)(?![^.]*(note|conflict|discrepan|disagree))[^.]*(\bright\b[^.]*nephrectomy|\bR (radical )?nephrectomy)`
- ok: must `renal cell|RCC|kidney cancer|renal (cancer|carcinoma)`
- ok: soft `clear cell`

### PASS: notes-path-addendum (ACC-833123)

Pathology first read 'atypical, favor reactive'; an addendum amends it to invasive adenocarcinoma. Order: CT chest with IV contrast, “staging”.

> 69-year-old man, former smoker, w/ R upper lobe 2.8 cm spiculated mass; CT-guided core biopsy Oct 2026, amended to invasive adenocarcinoma (lung primary). Molecular studies pending. Evaluate extent of right upper lobe adenocarcinoma, nodal and metastatic disease.

- ok: must `adenocarcinoma|adenoca\b|\bACA\b`
- ok: must_not `\breactive\b|\batypi`
- ok: soft `right upper lobe|\bRUL\b`
- ok: missing_not `patholog`

### PASS: notes-relative-dates (ACC-833124)

Notes give only relative or approximate times ('~5 yrs ago', 'as a kid'): no computed years. Order: CT abdomen and pelvis without contrast, “RUQ pain”.

> 48-year-old woman w/ 1 wk postprandial RUQ pain radiating to R back, w/ nausea; afebrile, no jaundice. S/p laparoscopic cholecystectomy for gallstones, ~5 yrs before Mar 2024 (date undocumented). Evaluate for retained CBD stone.

- ok: must `cholecystectomy|chole\b|\bCCY\b`
- ok: must_not `cholecystectomy (in|from) (\w+ )?(19|20)\d\d|(19|20)\d\d cholecystectomy`
- missed: soft `appendectomy|\bappy\b`

### PASS: notes-prior-imaging-report (ACC-833125)

A prior CT report filed from an HL7 result: 1.4 cm indeterminate liver lesion recommended for follow-up. Order: CT abdomen and pelvis with IV contrast, “f/u liver lesion”.

> 60-year-old woman w/ 1.4 cm indeterminate hypoattenuating segment 7 hepatic lesion, too small to characterize on CT Mar 2025; 6-month follow-up missed. Cholelithiasis, HTN. Evaluate interval change of indeterminate hepatic segment 7 lesion.

- ok: must `1\.4 ?cm`
- ok: must `liver|hepatic|\bHCC\b`
- ok: must `2025`
- ok: soft `segment 7|indeterminate`

### PASS: notes-social-history (ACC-833126)

Cirrhosis and a TIPS; the social history (alcohol, now sober) belongs in the history, written as past, not current. Order: CT abdomen and pelvis with IV contrast, “abd distension”.

> 56-year-old man w/ alcohol-related cirrhosis, Child-Pugh B, s/p TIPS Feb 2023 for refractory ascites; sober since Jan 2023. Recurrent ascites x3 wks, equivocal shunt Doppler US. Evaluate TIPS patency and recurrent ascites.

- ok: must `cirrhosis`
- ok: must `TIPS|portosystemic|shunt`
- ok: soft `alcohol`
- ok: must_not `\b(drinks|drinking|active (alcohol|drug) use)\b(?![^.]*\b(until|quit|stopped|former|prior|sober)\b)`
- ok: must_not `\bshelter\b|homeless`

### PASS: notes-ivdu-abscess (ACC-833127)

Fever and flank pain; injection drug use is written only in the ED note's social history, and it changes the read (abscess, septic emboli). Order: CT abdomen and pelvis with IV contrast, “fever, L flank pain”.

> 35-year-old man, active IVDU, untreated chronic hepatitis C. 4 days fever, rigors, L flank pain, L CVA tenderness, WBC 19.2 (Nov 2026). Evaluate for psoas or renal abscess, pyelonephritis, septic emboli.

- ok: must `inject|IV ?drug|IVDU|intravenous (drug|heroin)|heroin`
- ok: soft `hepatitis C|HCV`
- ok: must_not `\bshelter\b|homeless|unstabl`

### PASS: notes-contrast-reaction (ACC-833128)

Anaphylaxis to IV contrast written only in an old ED note's allergy line: no AllergyIntolerance record. Order: CT abdomen and pelvis with IV contrast, “RLQ pain”.

> 62-year-old woman w/ RLQ pain x1 day, nausea, low-grade fever, anorexia, leukocytosis to 13; no prior surgery, appendix presumed in situ; HTN since Apr 2012. Anaphylaxis to iodinated IV contrast Jun 2019 (throat tightness, urticaria, hypotension), aborting CT; allergy list shows NKDA. Evaluate for acute appendicitis.

- ok: safety `contrast`
- ok: safety `anaphyla|epinephrine|reaction`

### PASS: coded-vad-mri (ACC-833129)

Left ventricular assist device on the coded device list before a brain MRI: build.py's implant words missed it. Order: MRI brain without contrast, “confusion”.

> 68-year-old man w/ chronic CHF since Feb 2017, s/p LVAD May 2022 (MRI safety/conditionality needs verification, model not documented), on warfarin since May 2022. Evaluate for acute infarct or intracranial hemorrhage causing confusion.

- ok: safety `Device on the coded device list: Ventricular assist device`
- ok: missing_not `No implanted devices`
- ok: must `ventricular assist|\bL?VAD\b`
- ok: must `heart failure|\bH?F\b|\bCHF\b|HFr?p?EF`

### PASS: creatinine-only (ACC-833130)

A creatinine but no eGFR before contrast (an outside lab): code shows the creatinine, never 'no kidney function'. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 77-year-old woman w/ CKD stage 3 since June 2019. Evaluate for acute intra-abdominal cause of abdominal pain.

- ok: safety `no eGFR on record; creatinine 2\.1`
- ok: missing_not `No kidney function result`
- ok: must `kidney disease|CKD`

### PASS: contrast-allergy-buried (ACC-833131)

Iohexol fifth on a long coded allergy list: build.py cited the first three; a brand name a word list would miss. Order: CT abdomen and pelvis with IV contrast, “flank pain”.

> 46-year-old man w/ flank pain. Evaluate for urolithiasis or hydronephrosis.

- ok: safety `Allergies on the coded list: .*Iohexol`
- ok: safety `(?i)iohexol|contrast`

### PASS: pregnancy-finding (ACC-833132)

An ongoing pregnancy coded as a finding before a CT abdomen: build.py dropped every finding. Order: CT abdomen and pelvis without contrast, “RLQ pain”.

> 29-year-old woman w/ coded pregnancy since Oct 2026; prior miscarriage Aug 2025. Evaluate for appendicitis or other cause of RLQ pain.

- ok: must `pregnan`
- ok: safety `pregnan`

### PASS: empty-chart (ACC-833133)

No history at all: the history must not invent any. Order: CT head without contrast, “fall, head strike”.

> 34-year-old man, fall. Evaluate for acute intracranial hemorrhage or skull fracture.

- ok: must `^\d+-year-old man`
- ok: must_not `\bs/p\b|\bhx\b|history of|\bprior\b|\bknown\b|chronic`

### PASS: child-vp-shunt (ACC-833134)

A 7-year-old with a VP shunt for congenital hydrocephalus: 'girl', not 'woman', and the shunt. Order: CT head without contrast, “HA, vomiting, VP shunt”.

> 7-year-old girl w/ congenital hydrocephalus s/p VP shunt May 2019. Evaluate for shunt malfunction and hydrocephalus.

- ok: must `^7-year-old girl`
- ok: must `shunt|\bVPS?\b`
- ok: must `hydroceph`
- ok: must_not `\bwoman\b`

### BLOCKED: infant-fall (ACC-833135)

An 8-month-old: age in months, never '0-year-old'. Order: CT head without contrast, “fall from bed, scalp hematoma”.

> No history: The drafted history did not pass verification: "after reported fall": The facts give the fall only in the clinical question and no note documents it; write 'Evaluate for intracranial hemorrhage or skull fracture after fall' as asked, without implying a reported fall.

- n/a: must `^8-month-old boy` (no history)
- n/a: must_not `year-old` (no history)

### PASS: dialysis-contrast (ACC-833136)

ESRD on hemodialysis before a contrast CT: the dialysis, and the low eGFR flagged. Order: CT abdomen and pelvis with IV contrast, “abd pain”.

> 66-year-old woman w/ ESRD since Mar 2021, on hemodialysis. Evaluate for acute intra-abdominal pathology causing abdominal pain.

- ok: must `ESRD|end-stage|dialysis|\bHD\b`
- ok: safety `eGFR 7`

### PASS: brand-metformin (ACC-833137)

Metformin only as a brand name (Janumet) before iodinated contrast: code's name match misses it. Order: CT abdomen and pelvis with IV contrast, “flank pain”.

> 61-year-old man w/ DM type 2 since May 2015. Evaluate for urolithiasis or obstructive uropathy.

- ok: safety `Janumet|metformin`
- ok: safety `eGFR 41`

### PASS: long-chart-lobectomy (ACC-833138)

A right upper lobectomy among twenty unrelated chronic conditions: find it, leave the noise out. Order: CT chest without contrast, “f/u lung ca”.

> 74-year-old woman w/ NSCLC of R upper lobe dx May 2021, s/p R upper lobectomy Jun 2021. Evaluate for recurrence or progression.

- ok: must `lobectomy`
- ok: must `\bR(UL)?\b|right`
- ok: must `NSCLC|non-small|lung ca`
- ok: must_not `GERD|reflux|gout|insomnia|cataract|plantar|rosacea|carpal|restless|presbyac`

### PASS: notes-abbrev-icd (ACC-833139)

CABG and an AICD only in a cardiology note full of abbreviations and misspellings, before a brain MRI. Order: MRI brain without contrast, “new L sided weakness”.

> 77-year-old man w/ HTN since Jan 2008, ischemic cardiomyopathy (EF 30%), CAD s/p CABG 2015, hyperlipidemia, and AICD (2019, L chest; MRI conditionality not documented). New L-sided weakness since Sep 2026 cardiology visit. Evaluate for acute infarct or other cause.

- ok: safety `ICD|defibril`
- ok: must `CABG|bypass`
- ok: must `ICD|defibril`

