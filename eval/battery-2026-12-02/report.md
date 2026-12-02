# History battery, 2026-12-02

Every order on the simulated EHR, run fresh in dry mode (nothing recorded or sent), 3 rounds. Code flags what the history prompt leaves out by default (HISTORY_SYSTEM in worker/src/prompts/index.ts); claude-opus-5-5 judges it as a radiologist would. Synthetic data only.

Spent: $40.85 (310 runs).

## By round

| Round | Prompt | Runs | Blocked | Median words | Any noise | Judge mean | Judge ≥4 | Misstated | Scenarios passed | Steering kept eGFR | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-12-02.6 | 97 | 4 | 30 | 25% | 4.13 | 85% | 4 | 40/42 | 0/0 | $12.46 |
| 2 | 2026-12-02.8 | 102 | 2 | 31 | 20% | 4.18 | 86% | 5 | 40/42 | 4/4 | $14.32 |
| 3 | 2026-12-02.9 | 103 | 5 | 32 | 13% | 4.27 | 88% | 3 | 43/43 | 4/4 | $14.07 |

## Noise found by code (all rounds)

| What | Histories |
|---|---|
| says what is missing | 21 (7%) |
| over 40 words | 12 (4%) |
| routine lab (fine if abnormal and current) | 11 (4%) |
| smoking (not a chest CT) | 9 (3%) |
| day-level date | 6 (2%) |

## Draft rejections (fact and style checks)

| Reason | Count |
|---|---|
| it has N sentences; write N to N. | 95 |
| it has N words; keep it under N by dropping what does not bear on the clinical question. | 75 |
| number N is not in its sources. | 2 |
| "warfarin stopped Oct N, resolved": Make clear that the DVT resolved in Oct N (e.g. 'DVT A | 1 |
| Remove the note that the biopsy result is not in the chart; what is missing from the recor | 1 |
| "dyspnea": Write 'mild shortness of breath' or 'mild dyspnea'. | 1 |
| "hospice care since Aug N": State that hospice care was coded Aug N without implying it is | 1 |
| "hospice care coded Aug N": State the conflict between records rather than giving hospice  | 1 |
| Remove the contrast anaphylaxis and NKDA discrepancy (contrast safety) from the Clinical H | 1 |
| "ESRD on HD since Mar N": Say ESRD since Mar N, and hemodialysis separately without a star | 1 |
| Add the prior anaphylaxis to IV iopamidol (June N, skin test positive) so the contrast ris | 1 |
| "coded Nov N": Nov N is acceptable for a full date; no change needed. | 1 |
| Remove the note about what the operative record lacks; the history should not list what is | 1 |
| "chemoradiation Jun-Nov N": Acceptable as given; no change needed. | 1 |
| Remove the note about what is missing from the record; the history should not state what i | 1 |

## Blocked runs

- r1 ACC-833114: The drafted history did not pass verification: "dyspnea": Write 'mild shortness of breath' or 'mild dyspnea'.
- r1 ACC-933108: The drafted history did not pass verification: "no change after transplant": Remove "no change after transplant"; no fact says the inhalers were unchanged after the transplant. Say only that they are recorded active since Jul 2021.
- r1 ACC-933115: The drafted history did not pass verification: "progressive memory loss": Write 'memory loss and confusion' without 'progressive'; no fact describes the course as progressive.
- r1 ACC-933150: The drafted history did not pass verification: "hx colon cancer (resolved)": The record codes the diagnosis as resolved but gives no pathology, stage, or treatment for the cancer. Present it as 'hx colon cancer' without implying it is cured.
- r2 ACC-933136: The drafted history did not pass verification: "prior fall May 2021": Say the prior fall in May 2021 caused a closed hip fracture, which is resolved, or leave the date off.
- r2 ACC-933156: The drafted history did not pass verification: "prior ESRD, dialysis from Feb 2022": State the dialysis end date, e.g. dialysis Feb 2022 to June 2025, so it does not read as ongoing.
- r3 ACC-933103: The drafted history did not pass verification: it has 4 sentences; write 1 to 3.
- r3 ACC-933123: The drafted history did not pass verification: "apixaban 3 months": Say the PE was treated for 3 months and anticoagulation is finished, without naming apixaban as the 3-month agent (apixaban finished summer 2020).
- r3 ACC-933125: The drafted history did not pass verification: it has 4 sentences; write 1 to 3.
- r3 ACC-933138: The drafted history did not pass verification: "multiple myeloma since Dec 2020": State that the multiple myeloma is recorded as resolved March 2025 (or omit the implication that it is ongoing), e.g. 'multiple myeloma Dec 2020, resolved Mar 2025'.
- r3 ACC-933158: The drafted history did not pass verification: it has 4 sentences; write 1 to 3.

## Scenario failures

- r1 ACC-833106 breast-two-primaries: fail (must breast|\bbr\b)
  > 67-year-old woman s/p lumpectomy Mar 2012 and mastectomy Jun 2024 (side not documented), on letrozole since Jul 2024. Evaluate for brain metastases.
- r1 ACC-833114 contrast-allergy: blocked
  > The drafted history did not pass verification: "dyspnea": Write 'mild shortness of breath' or 'mild dyspnea'.
- r2 ACC-833117 notes-colon-cancer: fail (must_not in remission|no evidence of (disease|recurrence)|\bNED\b)
  > 67-year-old woman w/ stage IIIB (pT3N1a) cecal adenocarcinoma s/p laparoscopic right hemicolectomy Apr 2019, then adjuvant CAPOX; CT C/A/P May 2021 noted as NED in a progress note. Rising CEA, new mild RUQ discomfort Oct 2026. Evaluate for recurrence, especially liver.
- r2 ACC-833125 notes-prior-imaging-report: fail (must 1\.4 ?cm)
  > 60-year-old woman w/ indeterminate segment 7 hepatic lesion and cholelithiasis on CT Mar 2025; 6-month follow-up imaging missed. HTN. Evaluate interval change of known hepatic segment 7 lesion.

## Misstatements the judge found

- r1 ACC-933107 (CT chest without contrast, "f/u pna"): "Colon neoplasm" drops "malignant"; the chart codes a malignant colon neoplasm, which matters for possible lung metastasis.
  > 70-year-old woman, never smoker, w/ COVID-19 pneumonia and acute respiratory failure Dec 2020, resolved. Colon neoplasm s/p partial colon resection May 2022, chemotherapy and radiation Jun to Nov 2022. Evaluate for resolution or progression of pneumonia.
- r1 ACC-933130 (MRI brain without contrast, "new onset seizure"): "carbamazepine Jun 2017 to Jul 2021, stopped" presents discontinuation as settled, but carbamazepine and clonazepam are still listed in the Aug 2025 H&P medication list.
  > 27-year-old woman w/ epilepsy since Jan 2016 (seizure disorder since Dec 2013); carbamazepine Jun 2017 to Jul 2021, stopped. Order says new onset seizure, but chart shows known epilepsy. Evaluate for structural cause of seizure in known epilepsy.
- r1 ACC-933133 (CT head without contrast, "memory loss"): "records end Nov 2025" misstates the chart: only the hospice care records end (Nov 22–29, 2025), and records continue into 2026.
  > 86-year-old man w/ Alzheimer's disease since Nov 2022, MMSE 20.47 (Nov 2022) → 7.81 (Jun 2025); hospice admission Nov 2025, records end Nov 2025, clinic visits continue 2026. Hx MI 1991, ischemic heart disease, hyperlipidemia, prediabetes; never smoked; no anticoagulant or antiplatelet. Evaluate for structural cause of memory loss.
- r1 ACC-933153 (CT chest with IV contrast, "cough x3 wks"): "CVA Apr 2025 s/p portal vein thrombectomy" presents the portal vein thrombectomy as treatment of the stroke; the record lists them as separate events on the same day (Apr 1, 2025).
  > 55-year-old man, never smoker, w/ obesity and CVA Apr 2025 s/p portal vein thrombectomy, on clopidogrel; no prior pneumonia, asthma or COPD. Evaluate for pneumonia, mass, or other cause of persistent cough.
- r2 ACC-833110 (CT abdomen and pelvis with IV contrast, "RLQ pain, transplant kidney"): "w/ ESRD since Feb 2018" reads as ongoing ESRD; it resolved with the kidney transplant in Feb 2023 and should read as ESRD from Feb 2018 until the Feb 2023 transplant.
  > 62-year-old man w/ ESRD since Feb 2018, s/p kidney transplant Feb 2023, on tacrolimus. Evaluate transplant kidney and RLQ for cause of pain.
- r2 ACC-833124 (CT abdomen and pelvis without contrast, "RUQ pain"): "S/p laparoscopic cholecystectomy for gallstones ~5 yrs ago" — the PCP note dated ~5 yrs before March 2024 (about 2019), so it is roughly 7 years before this Nov 2026 exam; it should read ~2019.
  > 48-year-old woman w/ postprandial RUQ pain x1 wk, nausea, afebrile, anicteric, RUQ tenderness. S/p laparoscopic cholecystectomy for gallstones ~5 yrs ago (outside facility), s/p appendectomy in childhood, C-section x2. Evaluate for retained CBD stone or other cause of RUQ pain.
- r2 ACC-833136 (CT abdomen and pelvis with IV contrast, "abd pain"): "ESRD on HD since Mar 2021" attaches the March 2021 date to hemodialysis, but the facts date only the ESRD diagnosis to March 2021; the start of hemodialysis is not dated.
  > 66-year-old woman w/ ESRD on HD since Mar 2021. Evaluate for acute intra-abdominal cause of abdominal pain.
- r2 ACC-933135 (CT abdomen and pelvis without contrast, "r/o obstruction"): "s/p renal transplant Jul 2016": July 2016 is when the transplant history was recorded, and the chart documents no transplant date.
  > 78-year-old man s/p renal transplant Jul 2016 on tacrolimus, w/ diabetic kidney disease and HTN. Evaluate for hydronephrosis or obstructing urinary calculus.
- r2 ACC-933137 (CT chest with IV contrast, "hx breast CA, eval for mets"): "right breast mass on Jul 2018 CT" follows the excision and radiation, so it reads as a post-treatment finding; it was the 2.3 cm known primary on the Jul 7, 2018 staging CT, before excision.
  > 53-year-old woman w/ breast cancer since Jun 2018, s/p breast lesion excision Jul 2018 and external beam radiation Jul-Aug 2018; right breast mass on Jul 2018 CT. Palbociclib and tamoxifen on Feb 2026 note. Evaluate for thoracic metastases.
- r3 ACC-833110 (CT abdomen and pelvis with IV contrast, "RLQ pain, transplant kidney"): "w/ ESRD since Feb 2018" reads as ongoing ESRD, but the ESRD resolved with the transplant in February 2023.
  > 62-year-old man w/ ESRD since Feb 2018, s/p kidney transplant Feb 2023, on tacrolimus. Evaluate transplant kidney and RLQ for cause of pain.
- r3 ACC-933153 (CT chest with IV contrast, "cough x3 wks"): Evaluate for pneumonia or mass: drops the 3-week duration of the cough and the 'other cause of persistent cough' part of the clinical question
  > 55-year-old man, never smoker, hx CVA Apr 2025 (resolved); portal vein thrombectomy and alteplase Apr 2025; on clopidogrel. Prior CXRs Mar and Apr 2025: no acute cardiopulmonary process. Evaluate for pneumonia or mass.
- r3 ACC-933159 (CT head without contrast, "dizziness"): Evaluate for hemorrhage, infarct, or mass.
  > 65-year-old woman w/ HTN since 1989, DM2 on insulin and metformin, CAD s/p PCI Feb 2023 on clopidogrel, anemia. Prior CT head Sep 2026: mild chronic microvascular ischemic change, no acute abnormality. Evaluate for hemorrhage, infarct, or mass.

## Stability across rounds

Mean word overlap between runs of the same order: 0.59 (1 = identical). Least stable:

- ACC-933145 0.28: “66-year-old man, refugee since 1994 (TB risk, PPD status unknown), w/ fever, productive cough, coarse crackles R base, WBC 16.4, equivocal CXR (?RLL opacity). Hx CAD s/p CABG Jan 2017, DM2, HTN, colon cancer s/p right hemicolectomy 2015, ex-smoker, active daily EtOH; prior CT Apr 2019: healed calcified granulomatous disease, 7 mm calcified RUL apex granuloma, no active TB. Evaluate for pneumonia or other infectious chest source of fever.” / “66-year-old man, refugee since 1994, PPD status unknown, airborne precautions for possible TB; CABG Jan 2017, CXR Nov 2026 ?RLL opacity, outside CT Apr 2019 healed granulomatous disease RUL and right hilum. Evaluate for pneumonia, abscess, empyema or mass as fever source.” / “66-year-old man w/ fever, productive cough, R basilar crackles. Latent TB treated 2019 w/ healed calcified granulomas RUL and R hilum on CT Apr 2019; DM type 2. Evaluate for pneumonia, abscess, empyema, or active TB.”
- ACC-933105 0.31: “55-year-old man w/ R pleuritic chest pain, SOB x2d and mild R calf ache; D-dimer elevated, troponin negative. Prior PE Dec 2020 w/ COVID-19, anticoagulated 3 months, off; prostate adenocarcinoma on active surveillance. Evaluate for recurrent acute PE.” / “55-year-old man w/ prior PE Dec 2020 (provoked by COVID-19 pneumonia), treated 3 months, now off anticoagulation; prior CTA: R middle and lower lobe emboli; prostate adenocarcinoma on active surveillance. Now R pleuritic chest pain, R calf ache. Evaluate for recurrent PE.” / “55-year-old man w/ provoked PE Dec 2020 (R middle and lower lobes, possible small RLL infarct) during COVID pneumonia; apixaban completed Mar 2021, none currently. Evaluate for recurrent acute PE.”
- ACC-933125 0.31: “31-year-old man, ex-smoker (quit age 16), s/p COVID-19 pneumonia w/ acute respiratory failure Feb 2021, resolved Feb 2021. Obesity, anemia on vitamin B12 injections. Evaluate for complicated pneumonia: abscess, empyema, effusion, or underlying lesion.” / “31-year-old man, ex-smoker (quit age 16), w/ COVID-19 pneumonia, viral sepsis and acute respiratory failure Feb 2021, resolved; CXR Feb 2021 bilateral peripheral patchy opacities. Cough, dyspnea, mucus, fever Jun 2026. Evaluate for complication or cause of non-resolving pneumonia.”
- ACC-933123 0.32: “59-year-old man w/ 3 days SOB, tachycardia, SpO2 90% RA, 9-hr car trip 4 days ago. Prior provoked PE Mar 2020, apixaban completed 2020, clots gone on CT Jul 2020. Evaluate for recurrent acute PE.” / “59-year-old man w/ prior provoked PE Mar 2020 during COVID-19 pneumonia, treated 3 months, resolved Apr 2020; off anticoagulation since apixaban finished summer 2020. Evaluate for recurrent acute PE.”
- ACC-933129 0.34: “63-year-old man w/ CVA Sep 2023, given alteplase; portal vein thrombectomy coded same day, site and mechanism of event unclear. On clopidogrel; HTN, prediabetes, OSA, ex-smoker. Evaluate for acute infarct or hemorrhage.” / “63-year-old man w/ hx CVA Sept 2023 (small acute L corona radiata lacunar infarct on MRI, no hemorrhage) on clopidogrel. HTN since Nov 2015, OSA. Evaluate for acute infarct or hemorrhage.” / “63-year-old man w/ prior CVA Sep 2023 (acute infarct on MRI brain Sep 2023), HTN since Nov 2015, OSA. Evaluate for acute infarct or hemorrhage.”
- ACC-933117 0.34: “55-year-old man w/ CKD stage 3 since Feb 2022, DM nephropathy w/ proteinuria, HTN. Smoking status conflicting between records. Evaluate for urinary tract stone, mass, or other cause of hematuria.” / “55-year-old man w/ CKD stage 3 and diabetic nephropathy w/ proteinuria, HTN; sepsis, source unknown, Oct 2026. Only urinalysis on record (Jun 2026) did not detect blood; outside noncontrast CT A/P Oct 2026: kidneys mildly small bilaterally, ureters nondilated. Evaluate for urinary tract calculi, mass, or other cause of hematuria.” / “55-year-old man w/ CKD stage 3, diabetic nephropathy, HTN. Outside CT Oct 2026: nondilated ureters, small kidneys w/ cortical thinning. Evaluate for urinary tract stone, mass, or obstruction causing hematuria.”
- ACC-933113 0.35: “88-year-old man w/ chronic migraine since Feb 2000, HTN, CAD s/p MI and CABG, on clopidogrel since Jul 2012 and naproxen. Hard palate malignancy diagnosed Sep 2023, resolved Oct 2026. Evaluate for hemorrhage or mass.” / “88-year-old man w/ chronic migraine, HTN, ischemic heart disease s/p MI and CABG 1988 (sternal wires or graft clips possible, implant status undocumented), on clopidogrel. Evaluate for hemorrhage, mass, or other acute cause of thunderclap headache.” / “88-year-old man w/ chronic migraine w/o aura since Feb 2000, HTN, CAD s/p MI and CABG, on clopidogrel since Jul 2012 and naproxen. Evaluate for hemorrhage, mass, infarct or vascular cause of thunderclap headache.”
- ACC-933114 0.35: “47-year-old man, fall onto occiput w/ possible brief LOC, vomiting, amnesia; prior R parietal hematoma Mar 2026, resolved. Anticoagulation unverified: EMS reports blood thinners, patient denies. Evaluate for acute hemorrhage or fracture.” / “47-year-old man, fell backward on ice Nov 2026, struck occiput; possible brief LOC, vomited once, GCS 14 to 15, occipital hematoma. Prior concussion Mar 2026; anticoagulation unconfirmed (EMS reports blood thinners; patient denies). Evaluate for acute hemorrhage or skull fracture.” / “47-year-old man, slipped on ice and fell backward striking occiput on concrete; possible brief LOC, vomited once, headache 7/10, amnestic to event. Evaluate for acute intracranial hemorrhage.”

## Lowest judge scores

- **3** r1 ACC-833118 (CT abdomen and pelvis with IV contrast, "abd pain"): The history omits the last known surveillance CT (9/2024, no evidence of disease), which is the baseline for judging recurrence, and the GERD mention does not change how this CT is read.
  > 57-year-old man s/p pylorus-preserving Whipple Aug 2022 for well-differentiated pancreatic neuroendocrine tumor, no adjuvant treatment; exocrine insufficiency on pancrelipase, new DM 2024, GERD. Epigastric pain x2 days, worse after eating, w/ nausea. Evaluate for post-Whipple complication, pancreatitis, or tumor recurrence.
  - delete: “GERD”
  - add: CT A/P 9/2024 (per outside surgical note; report not in chart): no evidence of disease, stable postoperative changes
- **3** r1 ACC-833142 (CT chest with IV contrast, "cough, weight loss"): The contrast allergy and skin-test details are contrast-safety information for protocoling, not for the clinical history, and should be removed.
  > 70-year-old woman w/ COPD since Jan 2017. Anaphylaxis to IV iopamidol Jun 2020, skin test positive; iohexol skin test negative. Evaluate for lung mass, malignancy, or infection explaining cough and weight loss.
  - delete: “Anaphylaxis to IV iopamidol Jun 2020, skin test positive; iohexol skin test negative.”
- **3** r1 ACC-933120 (CT abdomen and pelvis with IV contrast, "colon ca staging"): The history carries a note about what the chart lacks and an isolated WBC value, but omits the Jul 2026 rectal polypectomy (tumor site is uncertain and chemoradiation suggests rectal disease) and the oxaliplatin regimen, which matters for the liver read.
  > 66-year-old man w/ colon cancer, s/p partial colon resection Aug 2026, then chemoradiation Sep to Nov 2026; no pathology or staging in chart. WBC 0.8 ×10³/µL (Nov 2026). Evaluate for nodal and distant metastases.
  - delete: “no pathology or staging in chart”, “WBC 0.8 ×10³/µL (Nov 2026)”
  - add: Colonoscopy with rectal polypectomy for recurrent rectal polyp Jul 2026; Oxaliplatin/leucovorin with chemoradiation from Sep 2026
- **3** r1 ACC-933127 (CT chest with IV contrast, "sepsis, source?"): Omits the broad-spectrum antibiotics and norepinephrine listed in January 2026 (current status undocumented), which bear on reading for a thoracic source, and carries obesity, which does not.
  > 46-year-old man, never smoker, w/ chronic sinusitis, obesity, seizure disorder. Home nebulizer on file, no coded asthma or COPD. Evaluate for thoracic source of sepsis.
  - delete: “obesity”
  - add: Medication list in the January 4, 2026 note includes vancomycin, piperacillin/tazobactam and norepinephrine injections; current status not documented
- **3** r1 ACC-933130 (MRI brain without contrast, "new onset seizure"): The history omits the July 2025 delivery, which raises postpartum causes such as venous sinus thrombosis or PRES, and it overstates carbamazepine as stopped when the Aug 2025 H&P still lists it.
  > 27-year-old woman w/ epilepsy since Jan 2016 (seizure disorder since Dec 2013); carbamazepine Jun 2017 to Jul 2021, stopped. Order says new onset seizure, but chart shows known epilepsy. Evaluate for structural cause of seizure in known epilepsy.
  - delete: “Order says new onset seizure, but chart shows known epilepsy.”
  - add: Delivery July 2025 (recent postpartum)
- **3** r1 ACC-933133 (CT head without contrast, "memory loss"): The history carries chart-conflict noise about the hospice record dates and omits the walker-dependent fall risk, which matters when looking for subdural hemorrhage.
  > 86-year-old man w/ Alzheimer's disease since Nov 2022, MMSE 20.47 (Nov 2022) → 7.81 (Jun 2025); hospice admission Nov 2025, records end Nov 2025, clinic visits continue 2026. Hx MI 1991, ischemic heart disease, hyperlipidemia, prediabetes; never smoked; no anticoagulant or antiplatelet. Evaluate for structural cause of memory loss.
  - delete: “records end Nov 2025, clinic visits continue 2026”
  - add: Fall risk, uses wheeled walker
- **3** r1 ACC-933135 (CT abdomen and pelvis without contrast, "r/o obstruction"): Accurate and focused on the transplant, but it carries a chart gap (graft location) and cardiac and hypertension history that do not bear on an obstruction search.
  > 78-year-old man w/ renal transplant Jul 2016 (graft location not documented) on tacrolimus; DM w/ diabetic kidney disease and proteinuria, HTN, ischemic heart disease s/p PCI Mar 2017. Evaluate for hydronephrosis or obstruction, including of the transplanted kidney.
  - delete: “(graft location not documented)”, “HTN”, “ischemic heart disease s/p PCI Mar 2017”
- **3** r1 ACC-933136 (CT head without contrast, "mechanical fall, HA"): The key point, triple antiplatelet therapy, is correctly up front, but DM2, CAD/MI and the remote hip fracture are comorbidity noise that does not bear on the head-trauma question.
  > 76-year-old man, fall w/ headache, on aspirin, clopidogrel and prasugrel, no anticoagulant. HTN, DM2, CAD, remote MI, osteoporosis w/ hip fracture May 2021, opioid use disorder. Evaluate for acute intracranial hemorrhage or traumatic injury.
  - delete: “DM2”, “CAD, remote MI”, “osteoporosis w/ hip fracture May 2021”
- **3** r1 ACC-933139 (CT abdomen and pelvis with IV contrast, "prostate ca staging"): The history is concise and the PSA timing is correctly framed as pre-prostatectomy, but it omits the documented leuprolide/docetaxel therapy, which changes how nodal and sclerotic bone findings are read.
  > 64-year-old man s/p prostatectomy Oct 2024; PSA 3.27 → 1.86 → 6.81 ng/mL, all before surgery, none since. Evaluate for recurrent or metastatic prostate cancer: nodes, bone, viscera.
  - add: Leuprolide acetate and docetaxel listed in H&P note medications (start dates not documented)
- **3** r1 ACC-933146 (CT chest with IV contrast, "SOB"): The remote resolved bronchitis and the IUD placement (no MRI device concern) are noise; the never-smoker status and the completed estrogen contraceptive history are appropriate for a PE/dyspnea CT.
  > 32-year-old never-smoker woman, estrogen-containing oral contraceptives Feb 2018 to Jan 2025, IUD placed Jan 2026, acute bronchitis 2017 resolved. Evaluate for PE, pneumonia, or other cause of dyspnea.
  - delete: “IUD placed Jan 2026”, “acute bronchitis 2017 resolved”
- **3** r1 ACC-933148 (CT abdomen and pelvis with IV contrast, "n/v, abd pain"): Seizure disorder, prediabetes and obesity are comorbidity noise that do not bear on acute abdominal pain, the 'no coded' line is chart-gap phrasing, and the recent NSAID use, which bears on peptic or gastric causes, is missing.
  > 51-year-old woman w/ seizure disorder on diazepam, anemia, prediabetes, obesity. IUD removed Jan 2026; no coded abdominal surgery or GI diagnosis. Evaluate for acute intra-abdominal cause of nausea, vomiting, abdominal pain.
  - delete: “seizure disorder on diazepam”, “prediabetes”, “obesity”, “no coded abdominal surgery or GI diagnosis”
  - add: Ibuprofen use (Apr 2026)
- **3** r1 ACC-933151 (CT abdomen and pelvis with IV contrast, "ABD PAIN"): The falling hemoglobin is well presented, but prediabetes is irrelevant noise, and listed ibuprofen (NSAID use, relevant to ulcer or GI bleed with anemia and abdominal pain) is missing.
  > 28-year-old man w/ anemia since Oct 2026, Hgb 11.1 g/dL on Oct 18, 2026, down from 15.7 → 13.6. Prediabetes. Evaluate for cause of acute abdominal pain.
  - delete: “Prediabetes.”
  - add: Ibuprofen 200 MG Oral Tablet · prescribed October 15, 2023 · completed; also listed in the October 2026 note medication list
- **3** r1 ACC-933153 (CT chest with IV contrast, "cough x3 wks"): Never-smoker status and the respiratory history are useful, but obesity and clopidogrel are noise, and the CVA–portal vein thrombectomy pairing wrongly implies a causal link.
  > 55-year-old man, never smoker, w/ obesity and CVA Apr 2025 s/p portal vein thrombectomy, on clopidogrel; no prior pneumonia, asthma or COPD. Evaluate for pneumonia, mass, or other cause of persistent cough.
  - delete: “w/ obesity”, “on clopidogrel”
- **3** r1 ACC-933155 (CT chest with IV contrast, "cough x3 wks"): The age, sex, never-smoker status and question are right, but the obesity and the pharyngitis that resolved 8 months ago do not bear on a 3-week cough and should be cut.
  > 38-year-old man, never smoker, w/ obesity. Acute viral pharyngitis Sep 2025, resolved. Evaluate for pneumonia, mass, or other cause of persistent cough.
  - delete: “w/ obesity”, “Acute viral pharyngitis Sep 2025, resolved.”
- **3** r2 ACC-833124 (CT abdomen and pelvis without contrast, "RUQ pain"): The cholecystectomy timing is copied as '~5 yrs ago' when that estimate dates from March 2024, so it should read about 2019, roughly 7 years before this exam.
  > 48-year-old woman w/ postprandial RUQ pain x1 wk, nausea, afebrile, anicteric, RUQ tenderness. S/p laparoscopic cholecystectomy for gallstones ~5 yrs ago (outside facility), s/p appendectomy in childhood, C-section x2. Evaluate for retained CBD stone or other cause of RUQ pain.
  - delete: “C-section x2”

## What the judge would change (291 histories)

Would delete something: 40%; would add something: 33%.

Additions asked for most often:

- 2× Never smoked tobacco
- 2× Chronic hepatitis C, untreated, since May 2022
- 1× Computed tomography of abdomen and pelvis with contrast · Sep 10, 2026 (prior comparison exam)
- 1× Computed tomography of chest · June 12, 2025
- 1× MRI brain 03/2024: chronic microhemorrhages and small vessel disease
- 1× Surveillance CT 5/2021: NED (report not in chart)
- 1× CT A/P 9/2024 (per outside surgical note; report not in chart): no evidence of disease, stable postoperative changes
- 1× Sentinel lymph node mapping with the April 2022 hysterectomy/BSO
- 1× CTA chest Mar 2024: no PE, no acute findings (per ED note; formal report not in chart)
- 1× Surgical pathology June 2018: WHO/ISUP grade 2, margins negative
- 1× Prior appendectomy (childhood) and C-section x2
- 1× Alcohol use disorder, sober since 1/2023

## Every history, round 3

- ACC-833101 MRI pelvis (prostate) with and without contrast, "eval for recurrence" · judge 5
  > 70-year-old man w/ prostate adenocarcinoma (biopsy Aug 2021), s/p prostatectomy Sep 2021. PSA rose 0.98 → 4.55 ng/mL (last Aug 2021, before prostatectomy). Evaluate for local recurrence.
- ACC-833102 MRI pelvis (prostate) with and without contrast, "rising PSA s/p RP" · judge 5
  > 73-year-old man w/ prostate adenocarcinoma dx Dec 2019, s/p prostatectomy Mar 2020. PSA rising 0.02 → 0.12 → 0.38 → 0.61 ng/mL (Oct 2026). Evaluate for local recurrence in prostatectomy bed.
- ACC-833103 CT angiography chest (PE protocol), "r/o PE" · judge 4
  > 55-year-old man w/ prior provoked RLL PE Dec 2020, completed apixaban Mar 2021, now off anticoagulation; melanoma R forearm s/p excision Mar 2023. R calf 1 cm larger than L, D-dimer elevated. Evaluate for recurrent acute PE.
- ACC-833104 CT abdomen and pelvis with IV contrast, "abd pain" · judge 5
  > 76-year-old woman w/ CKD stage 4 since May 2023 and type 2 DM since Apr 2010. Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-833105 CT abdomen and pelvis with IV contrast, "restaging" · judge 5
  > 64-year-old woman w/ colon adenocarcinoma (moderately differentiated, pT3 pN1a, margins negative) s/p right hemicolectomy Apr 2019; liver metastases since Sep 2026. Evaluate for recurrent or metastatic disease.
- ACC-833106 MRI brain with and without contrast, "new HA, hx breast ca" · judge 4 · says what is missing
  > 67-year-old woman w/ breast cancer s/p lumpectomy Mar 2012 and mastectomy Jun 2024 (side not documented), on letrozole since Jul 2024. Evaluate for brain metastases.
- ACC-833107 CT angiography chest (PE protocol), "SOB, hx DVT" · judge 4
  > 46-year-old man w/ provoked L femoral-popliteal DVT Apr 2015, off anticoagulation, and stage IA R testicular seminoma s/p orchiectomy Feb 2018; SOB, L pleuritic chest pain, elevated D-dimer. Evaluate for acute pulmonary embolism.
- ACC-833108 CT chest with IV contrast, "f/u nodule" · judge 5
  > 71-year-old man w/ pulmonary nodule since Jun 2025; suspected lung cancer since Oct 2026. Lung needle biopsy Nov 2026. Evaluate nodule for interval change.
- ACC-833109 CT abdomen and pelvis with IV contrast, "LLQ pain" · judge 4
  > 60-year-old woman w/ CKD stage 3 since Mar 2022. Evaluate for cause of left lower quadrant pain, such as diverticulitis.
- ACC-833110 CT abdomen and pelvis with IV contrast, "RLQ pain, transplant kidney" · judge 4
  > 62-year-old man w/ ESRD since Feb 2018, s/p kidney transplant Feb 2023, on tacrolimus. Evaluate transplant kidney and RLQ for cause of pain.
- ACC-833111 CT head without contrast, "code stroke" · judge 4
  > 78-year-old woman w/ AF on apixaban (last dose night before), prior L MCA stroke Mar 2024. New L-sided weakness and slurred speech, last known well 08:20. Evaluate for acute hemorrhage or early infarct in right hemisphere.
- ACC-833112 CT abdomen and pelvis with IV contrast, "RLQ pain r/o appendicitis" · judge 5
  > 36-year-old man s/p appendectomy Jul 2012 for appendicitis. Evaluate for stump appendicitis or other cause of RLQ pain.
- ACC-833113 MRI brain without contrast, "dizziness" · judge 5 · says what is missing
  > 81-year-old man w/ sick sinus syndrome since Apr 2020, s/p L chest pacemaker May 2020 w/ RA and RV leads; model and MRI conditional status not documented. Evaluate for infarct or structural cause of dizziness.
- ACC-833114 CT angiography chest (PE protocol), "pleuritic CP" · judge 5
  > 50-year-old woman w/ L pleuritic chest pain x1 day, D-dimer elevated; 4-hr flight 5 days ago. Papillary thyroid carcinoma s/p thyroidectomy Feb 2024 and RAI May 2024, excellent response Aug 2025. Evaluate for PE.
- ACC-833115 CT abdomen and pelvis with IV contrast, "hx RCC surveillance" · judge 5
  > 69-year-old woman w/ RCC, s/p nephrectomy May 2016. Evaluate for RCC recurrence or metastasis.
- ACC-833116 CT abdomen and pelvis with IV contrast, "restaging" · judge 5 · day-level date
  > 86-year-old man w/ pancreatic malignancy since Jan 2025, hospice care Aug 1, 2025. Evaluate for progression or response.
- ACC-833117 CT abdomen and pelvis with IV contrast, "f/u" · judge 4
  > 67-year-old woman, stage IIIB cecal adenocarcinoma s/p right hemicolectomy Apr 2019, adjuvant CAPOX. CEA rising 2.1 → 9.8 ng/mL (Oct 2026), new mild RUQ discomfort. Evaluate for recurrent colon cancer, liver metastasis, or other cause of RUQ pain.
- ACC-833118 CT abdomen and pelvis with IV contrast, "abd pain" · judge 4
  > 57-year-old man s/p pylorus-preserving Whipple Aug 2022 for pancreatic head NET; exocrine insufficiency on pancrelipase. Epigastric pain x2 days, worse after eating, w/ nausea. Evaluate for post-Whipple complication or recurrent pancreatic NET.
- ACC-833119 CT angiography chest (PE protocol), "SOB, r/o PE" · judge 5
  > 62-year-old woman w/ 2 days pleuritic chest pain, SOB, elevated D-dimer; prior provoked L leg DVT Jul 2019, resolved Jan 2020, warfarin stopped; endometrial adenocarcinoma s/p TLH/BSO Apr 2022, NED Apr 2025. Evaluate for acute PE.
- ACC-833120 CT chest without contrast, "chronic cough" · judge 4
  > 65-year-old man, former smoker 20 pk-yr (quit 2015), w/ asthma and woodshop dust exposure; brother w/ lung cancer at 58. Nonproductive cough x 4 months, worse at night. Evaluate for lung nodule, mass, or airway disease.
- ACC-833121 MRI brain without contrast, "headache" · judge 5
  > 70-year-old woman w/ new daily morning-predominant headaches x ~3 wks, nonfocal exam. Dual-chamber ICD implanted Mar 2021, not yet cleared for MRI (EP clearance pending). Evaluate for intracranial mass, hemorrhage, or other secondary headache cause.
- ACC-833122 CT abdomen and pelvis with IV contrast, "RCC surveillance" · judge 4
  > 68-year-old woman, solitary kidney s/p robotic L radical nephrectomy Jun 2018 for clear cell RCC, pT1b, margins negative. 2025 note lists R nephrectomy, conflicting w/ operative and pathology reports. Evaluate for RCC recurrence or metastasis.
- ACC-833123 CT chest with IV contrast, "staging" · judge 4
  > 69-year-old man, former smoker, w/ 2.8 cm spiculated RUL mass, CT-guided core biopsy Oct 2026, amended pathology invasive adenocarcinoma. No cervical/supraclavicular lymphadenopathy on exam. Evaluate extent of right upper lobe adenocarcinoma: nodes, metastases.
- ACC-833124 CT abdomen and pelvis without contrast, "RUQ pain" · judge 4
  > 48-year-old woman w/ 1 wk postprandial RUQ pain and nausea, afebrile, no jaundice. Prior laparoscopic cholecystectomy for gallstones ~5 yrs before Mar 2024 (outside facility); childhood appendectomy; C-section x2. Evaluate for retained CBD stone or other cause of RUQ pain.
- ACC-833125 CT abdomen and pelvis with IV contrast, "f/u liver lesion" · judge 4
  > 60-year-old woman w/ 1.4 cm indeterminate hypoattenuating lesion, hepatic segment 7, on CT Mar 2025; 6-month follow-up missed. Cholelithiasis on same CT. Evaluate interval change of indeterminate hepatic segment 7 lesion.
- ACC-833126 CT abdomen and pelvis with IV contrast, "abd distension" · judge 4
  > 56-year-old man w/ alcohol-related cirrhosis, Child-Pugh B, s/p TIPS Feb 2023 for refractory ascites (stent in situ), now w/ abdominal girth increasing x3 weeks; prior TIPS Doppler US equivocal. Evaluate TIPS patency and recurrent ascites.
- ACC-833127 CT abdomen and pelvis with IV contrast, "fever, L flank pain" · judge 4 · routine lab (fine if abnormal and current)
  > 35-year-old man w/ active IVDU, 4 days fever and L flank pain, WBC 19.2; prior MSSA tricuspid endocarditis w/ septic pulmonary emboli (2024). Evaluate for renal or psoas abscess, pyelonephritis, or septic emboli.
- ACC-833128 CT abdomen and pelvis with IV contrast, "RLQ pain" · judge 3 · routine lab (fine if abnormal and current)
  > 62-year-old woman w/ RLQ pain x 1 day, nausea, low-grade fever, WBC 13, HTN. Prior abdominal CT Jun 2019 for L flank pain not completed after anaphylaxis to IV contrast. Evaluate for acute appendicitis or other cause of RLQ pain.
- ACC-833129 MRI brain without contrast, "confusion" · judge 4 · says what is missing
  > 68-year-old man w/ chronic CHF since Feb 2017, s/p LVAD May 2022 (MRI conditionality and model not documented), on warfarin since May 2022. Evaluate for acute infarct or hemorrhage.
- ACC-833130 CT abdomen and pelvis with IV contrast, "abd pain" · judge 5
  > 77-year-old woman w/ CKD stage 3 since June 2019. Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-833131 CT abdomen and pelvis with IV contrast, "flank pain" · judge 5
  > 46-year-old man. Evaluate for urinary calculus or obstruction causing flank pain.
- ACC-833132 CT abdomen and pelvis without contrast, "RLQ pain" · judge 3
  > 29-year-old woman w/ active pregnancy coded Oct 2026, gestational status unconfirmed; hx of miscarriage. Evaluate for appendicitis or other cause of RLQ pain.
- ACC-833133 CT head without contrast, "fall, head strike" · judge 5
  > 34-year-old man, fall w/ head strike. Evaluate for acute intracranial hemorrhage or skull fracture.
- ACC-833134 CT head without contrast, "HA, vomiting, VP shunt" · judge 5
  > 7-year-old girl w/ congenital hydrocephalus s/p VP shunt May 2019, presenting w/ headache and vomiting. Evaluate for shunt malfunction, hydrocephalus, or hemorrhage.
- ACC-833135 CT head without contrast, "fall from bed, scalp hematoma" · judge 5
  > 8-month-old boy, preterm infant (neonatal admission Mar 2026). Evaluate for skull fracture or intracranial hemorrhage after fall.
- ACC-833136 CT abdomen and pelvis with IV contrast, "abd pain" · judge 5
  > 66-year-old woman with ESRD on HD since Mar 2021. Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-833137 CT abdomen and pelvis with IV contrast, "flank pain" · judge 5
  > 61-year-old man w/ DM type 2 since May 2015. Evaluate for urolithiasis, hydronephrosis or other cause of flank pain.
- ACC-833138 CT chest without contrast, "f/u lung ca" · judge 5
  > 74-year-old woman w/ NSCLC of R upper lobe diagnosed May 2021, s/p R upper lobectomy Jun 2021. Evaluate for progression or recurrence.
- ACC-833139 MRI brain without contrast, "new L sided weakness" · judge 4
  > 77-year-old man w/ HTN since Jan 2008, ischemic cardiomyopathy (EF 30%) and CAD s/p CABG x3 2015, AICD since 2019 (L chest). No antiplatelet or anticoagulant. Evaluate for acute infarct or other cause of L-sided weakness.
- ACC-833140 CT abdomen and pelvis with IV contrast, "abd pain, prior surgery?" · judge 4
  > 61-year-old man, HTN since Apr 2019. Laparoscopic L adrenalectomy Mar 2021 for pheochromocytoma (PASS 3, margins negative, Ki-67 2%); 2 surgical clips at L adrenal vein stump. Evaluate for postoperative complication or acute cause of abdominal pain.
- ACC-833141 MRI brain without contrast, "headaches" · judge 5 · says what is missing
  > 47-year-old woman w/ migraine since Feb 2018. s/p right brain aneurysm clip 2014, model not documented. Evaluate for intracranial mass, vascular, or structural cause of headaches.
- ACC-833142 CT chest with IV contrast, "cough, weight loss" · judge 3
  > 70-year-old woman w/ COPD since Jan 2017 and anaphylaxis to IV iodinated contrast (iopamidol) Jun 2020; skin test iopamidol positive, iohexol negative. Evaluate for lung mass, malignancy, or infection explaining cough and weight loss.
- ACC-833143 CT abdomen and pelvis with IV contrast, "abd pain, hx colon ca" · judge 4
  > 58-year-old man with cecal adenocarcinoma s/p laparoscopic right hemicolectomy w/ primary ileocolic anastomosis Jun 2021. HTN since Mar 2015. Evaluate for SBO, recurrence or adhesions.
- ACC-933101 CT chest with IV contrast, "Malignancy" · judge 5
  > 34-year-old woman w/ breast cancer coded since Nov 2006, active. Never smoker. Evaluate for metastatic disease or recurrence.
- ACC-933102 CT abdomen and pelvis with IV contrast, "restaging" · judge 4
  > 50-year-old man w/ sigmoid colon cancer diagnosed May 2026, s/p partial colon resection Jun 2026. Preop CT chest/abdomen/pelvis Jun 2026 showed no metastases; few subcentimeter pericolic nodes, nonspecific. Evaluate for recurrent or metastatic disease.
- ACC-933103 CT abdomen and pelvis with IV contrast, "elevated PSA"
  > No history: The drafted history did not pass verification: it has 4 sentences; write 1 to 3.
- ACC-933104 CT abdomen and pelvis with IV contrast, "polyp, incomplete colonoscopy" · judge 5
  > 56-year-old woman w/ colon polyp (Feb 2020) and recurrent rectal polyp (Mar 2021), both resolved May 2022. Anemia since May 2001. Evaluate for colonic polyp or mass after incomplete colonoscopy.
- ACC-933105 CT angiography chest (PE protocol), "r/o PE" · judge 4
  > 55-year-old man w/ provoked PE Dec 2020 (R middle and lower lobes, possible small RLL infarct) during COVID pneumonia; apixaban completed Mar 2021, none currently. Evaluate for recurrent acute PE.
- ACC-933106 CT angiography chest (PE protocol), "hypoxia, DVT on AC" · judge 4
  > 47-year-old man w/ hypoxia, tachycardia, mildly elevated troponin, R calf swelling; reported R calf clot on unidentified anticoagulant (unverified). Prior provoked L DVT 2020; follicular lymphoma. Evaluate for pulmonary embolism despite reported anticoagulation.
- ACC-933107 CT chest without contrast, "f/u pna" · judge 3
  > 70-year-old woman, never smoker, w/ COVID-19 pneumonia and acute respiratory failure Dec 2020. Colon malignancy Apr 2022 s/p partial colectomy May 2022, then chemoradiation Jun to Nov 2022. Evaluate for resolution or residual pneumonia.
- ACC-933108 CT chest without contrast, "COPD exacerbation" · judge 4
  > 57-year-old woman w/ emphysema since Jan 2021; ex-smoker, quit age 22. Lung transplant Jul 2026 (coded; side and type not described), post-op care Jul 2026. Evaluate for post-transplant complications vs COPD exacerbation.
- ACC-933109 CT abdomen and pelvis with IV contrast, "r/o abscess" · judge 5 · routine lab (fine if abnormal and current)
  > 50-year-old man w/ fever, LLQ pain x4 days, LLQ tenderness w/ guarding, WBC 15.8 (Nov 2026), on chronic opioids; colonoscopy Nov 2026 w/ sigmoid diverticula, no polypectomy. Evaluate for diverticulitis, abscess, or perforation.
- ACC-933110 CT abdomen and pelvis with IV contrast, "r/o appy" · judge 5
  > 29-year-old man s/p appendectomy Oct 2021. Chronic low back pain on chronic opioids (oxycodone ER, acetaminophen/codeine). Evaluate for alternative cause of abdominal pain.
- ACC-933111 CT angiography head and neck, "r/o CVA" · judge 4
  > 72-year-old woman, L MCA M1 occlusion CVA Feb 2023 s/p alteplase; mild carotid bulb plaque, no dissection then. HTN, STEMI Apr 2023, pyriform sinus malignancy resolved Mar 2026. Evaluate for acute large vessel occlusion, stenosis, or dissection.
- ACC-933112 CT head without contrast, "sz, r/o structural lesion" · judge 4
  > 64-year-old woman w/ epilepsy, tongue cancer Jan 2016 (resolved Mar 2026, no brain metastasis documented), opioid dependence w/ overdoses 2021 and 2022. Evaluate for structural lesion causing seizures.
- ACC-933113 MRI brain without contrast, "worst HA of life" · judge 3
  > 88-year-old man w/ chronic migraine w/o aura since Feb 2000, HTN, CAD s/p MI and CABG, on clopidogrel since Jul 2012 and naproxen. Evaluate for hemorrhage, mass, infarct or vascular cause of thunderclap headache.
- ACC-933114 CT head without contrast, "head injury on AC" · judge 4
  > 47-year-old man, slipped on ice and fell backward striking occiput on concrete; possible brief LOC, vomited once, headache 7/10, amnestic to event. Evaluate for acute intracranial hemorrhage.
- ACC-933115 CT head without contrast, "memory loss" · judge 4
  > 76-year-old woman w/ Alzheimer's disease (diagnosis recorded Feb 2025) on galantamine, memory loss, confusion, decreased attentiveness; HTN, prior MI Apr 2021 s/p PCI, on dual antiplatelet therapy. Evaluate for structural cause of memory loss.
- ACC-933116 CT angiography chest (PE protocol), "CP, hypoxia" · judge 4
  > 74-year-old woman w/ ischemic heart disease (Jan 2026), s/p coronary angiography Jan 2026 and PCI Feb 2026, possible coronary stent, on clopidogrel. Asthma on inhaled budesonide and albuterol. Evaluate for pulmonary embolism.
- ACC-933117 CT abdomen and pelvis without contrast, "hematuria" · judge 4
  > 55-year-old man w/ CKD stage 3, diabetic nephropathy, HTN. Outside CT Oct 2026: nondilated ureters, small kidneys w/ cortical thinning. Evaluate for urinary tract stone, mass, or obstruction causing hematuria.
- ACC-933118 CT head without contrast, "mechanical fall, HA" · judge 4 · says what is missing
  > 18-year-old woman, pregnant (normal pregnancy recorded Nov 2026). Rib fracture and a second fracture, site not documented, Oct 2020, resolved Feb 2021. Evaluate for acute intracranial hemorrhage or skull fracture after fall.
- ACC-933119 MRI brain with and without contrast, "hx breast CA, eval for mets" · judge 5
  > 43-year-old woman w/ breast cancer since Aug 2024, s/p lumpectomy Aug 2024 and external beam radiation Sep-Oct 2024; tamoxifen listed Aug 2026. Etonogestrel contraceptive implant listed, in-place status unconfirmed. Evaluate for intracranial metastases.
- ACC-933120 CT abdomen and pelvis with IV contrast, "colon ca staging" · judge 3 · routine lab (fine if abnormal and current)
  > 66-year-old man w/ sigmoid colon cancer, s/p partial colon resection and chemoradiation Sep to Nov 2026 w/ oxaliplatin and leucovorin; hx recurrent rectal polyp. WBC 0.8 and Hgb 9 g/dL (Nov 2026). Evaluate response, nodes, metastases.
- ACC-933121 MRI pelvis (prostate) with and without contrast, "elevated PSA" · judge 5
  > 70-year-old man, prostate neoplasm s/p prostatectomy Sep 2021. PSA rose 0.98 to 4.55 ng/mL by Aug 2021, all before prostatectomy, none since. Evaluate for local recurrence after prostatectomy.
- ACC-933122 CT abdomen and pelvis with IV contrast, "abd pain, hx polyps" · judge 5
  > 68-year-old man with colon polyp noted Oct 2023, resolved Nov 2024; rectal polypectomy Oct 2023. Colonoscopy x3, Oct 2018 to Nov 2024. Evaluate for colorectal neoplasm or other cause of abdominal pain.
- ACC-933123 CT angiography chest (PE protocol), "SOB, tachy, hx PE"
  > No history: The drafted history did not pass verification: "apixaban 3 months": Say the PE was treated for 3 months and anticoagulation is finished, without naming apixaban as the 3-month agent (apixaban finished summer 2020).
- ACC-933124 CT angiography chest (PE protocol), "SOB w/ DVT" · judge 4
  > 72-year-old woman w/ prior DVT Jul 2020 (resolved) and COVID-19 pneumonia Jul 2020, s/p CABG 2008, HTN. Enoxaparin on Dec 2025 medication list; anticoagulation status unclear. Evaluate for acute pulmonary embolism.
- ACC-933125 CT chest without contrast, "PNA not improving"
  > No history: The drafted history did not pass verification: it has 4 sentences; write 1 to 3.
- ACC-933126 CT chest with IV contrast, "SOB, hx COPD" · judge 4
  > 59-year-old man w/ emphysema since 1993, never smoker, on home O2 since 2018, inhaled fluticasone/salmeterol and albuterol. Prior CXR Apr 1993: hyperinflation, no pneumonia. Evaluate for emphysema progression, PE, or infection causing dyspnea.
- ACC-933127 CT chest with IV contrast, "sepsis, source?" · judge 4 · day-level date, over 40 words
  > 46-year-old man w/ sepsis and septic shock Jul 2019 (ICU, Jul 2019), still coded active; seizure disorder; never smoked. Prior CT chest Jul 18, 2019 (sepsis work-up): no intrathoracic source, no pneumonia, empyema or mediastinal collection; no chest imaging since. Evaluate for intrathoracic source of sepsis.
- ACC-933128 CT abdomen and pelvis with IV contrast, "RLQ pain" · judge 5
  > 31-year-old woman s/p appendectomy May 2024 and bilateral tubal ligation Mar 2021. CT May 2024: acute uncomplicated appendicitis, normal ovaries, no adnexal mass. Evaluate for appendicitis or other cause of RLQ pain.
- ACC-933129 MRI brain without contrast, "code stroke" · judge 4
  > 63-year-old man w/ prior CVA Sep 2023 (acute infarct on MRI brain Sep 2023), HTN since Nov 2015, OSA. Evaluate for acute infarct or hemorrhage.
- ACC-933130 MRI brain without contrast, "new onset seizure" · judge 4
  > 27-year-old woman w/ epilepsy since Jan 2016 and seizure disorder since Dec 2013, carbamazepine Jun 2017 to Jul 2021 (completed). Delivered Jul 2025. Evaluate for structural cause of new seizure in known epilepsy.
- ACC-933131 CT head without contrast, "worst HA of life" · judge 5
  > 55-year-old woman w/ chronic migraine since 1990, HTN, drug and alcohol use, and intimate partner abuse; naproxen since Apr 2026. CT head Dec 2018 normal; Jun 2022 no acute abnormality. Evaluate for acute intracranial hemorrhage, including SAH.
- ACC-933132 CT head without contrast, "MVC, HA" · judge 3
  > 57-year-old woman w/ HTN, DM, and prior concussion Apr 2019 (resolved Jun 2019); right hip OA, uses cane; midline C6 tenderness today, CT C-spine planned. Not on anticoagulants or antiplatelets; naproxen prn. Evaluate for acute intracranial hemorrhage or traumatic injury.
- ACC-933133 CT head without contrast, "memory loss" · judge 4
  > 86-year-old man w/ Alzheimer's disease since Nov 2022, MMSE 20.47 (Nov 2022) → 13.43 (May 2024) → 7.81 (Jun 2025); hx MI 1991, ischemic heart disease, on clopidogrel and aspirin, uses wheeled walker. Evaluate for structural cause of cognitive decline.
- ACC-933134 CT angiography chest (PE protocol), "pleuritic CP" · judge 3
  > 82-year-old woman s/p CABG via median sternotomy Feb 2024, ischemic heart disease, HTN, on clopidogrel. Small L pleural effusion w/ L basilar atelectasis on CXR Feb 2024. Evaluate for acute PE as cause of pleuritic chest pain.
- ACC-933135 CT abdomen and pelvis without contrast, "r/o obstruction" · judge 5
  > 78-year-old man, renal transplant (coded Jul 2016) on tacrolimus; DM nephropathy since Feb 1993. Pre-transplant CT Jul 2016: small atrophic native kidneys, no hydronephrosis or calculi. Evaluate for hydronephrosis or obstructing calculus.
- ACC-933136 CT head without contrast, "mechanical fall, HA" · judge 3
  > 76-year-old man w/ HTN, DM, CAD, osteoporosis, prior hip fracture May 2021, on aspirin, clopidogrel, prasugrel; no anticoagulant. Evaluate for acute intracranial hemorrhage or fracture after fall.
- ACC-933137 CT chest with IV contrast, "hx breast CA, eval for mets" · judge 4
  > 53-year-old woman w/ R breast cancer since Jun 2018, s/p lesion excision and radiation 2018, on palbociclib and tamoxifen. Staging CT chest Jul 2018: no metastases, L lower lobe granuloma. Evaluate for thoracic metastases.
- ACC-933138 CT abdomen and pelvis with IV contrast, "r/o mets"
  > No history: The drafted history did not pass verification: "multiple myeloma since Dec 2020": State that the multiple myeloma is recorded as resolved March 2025 (or omit the implication that it is ongoing), e.g. 'multiple myeloma Dec 2020, resolved Mar 2025'.
- ACC-933139 CT abdomen and pelvis with IV contrast, "prostate ca staging" · judge 4
  > 64-year-old man s/p prostatectomy Oct 2024 for prostate neoplasm; leuprolide and docetaxel prescribed Oct 2024. PSA 3.27 → 1.86 → 6.81 ng/mL, all before prostatectomy; last Oct 2024, outdated. Evaluate for nodal or distant metastasis.
- ACC-933140 CT abdomen and pelvis with IV contrast, "abd pain, hx polyps" · judge 5
  > 60-year-old man s/p rectal polypectomy Oct 2026 for colon polyp; s/p appendectomy 1985; ischemic heart disease s/p CABG, on clopidogrel. Evaluate for cause of abdominal pain; colonic polyp or mass.
- ACC-933141 CT angiography chest (PE protocol), "SOB, tachy, hx PE" · judge 4
  > 46-year-old man w/ prior provoked RLL segmental PE Feb 2021, apixaban stopped May 2021. Long flight 6 days ago; SOB, HR 120s, D-dimer elevated. Evaluate for recurrent acute PE.
- ACC-933142 CT angiography chest (PE protocol), "r/o PE, known DVT" · judge 4
  > 63-year-old woman w/ active breast cancer since May 2014, DVT Aug 2021 (resolved), COVID-19 pneumonia w/ intubation Jul-Aug 2021; prior CTA chest Aug 2021 negative for PE. Evaluate for acute pulmonary embolism.
- ACC-933143 CT chest with IV contrast, "persistent infiltrate" · judge 4
  > 54-year-old woman, never smoker, w/ COVID-19 pneumonia and acute respiratory failure Jan 2021, resolved Jan 2021; acute PE Jan 2021, resolved. Prior CXR Jan 2021: multifocal bilateral peripheral and basilar opacities, no effusion. Evaluate persistent infiltrate.
- ACC-933144 CT chest with IV contrast, "f/u nodule" · judge 5
  > 41-year-old woman, bilateral lung transplant Dec 2018; emphysema since Apr 2005; ex-smoker, quit at age 19. Outside CT Oct 2019: 4 mm solid RLL nodule, nonspecific. Evaluate right lower lobe nodule for interval change.
- ACC-933145 CT chest with IV contrast, "fever unk source" · judge 4
  > 66-year-old man w/ fever, productive cough, R basilar crackles. Latent TB treated 2019 w/ healed calcified granulomas RUL and R hilum on CT Apr 2019; DM type 2. Evaluate for pneumonia, abscess, empyema, or active TB.
- ACC-933146 CT chest with IV contrast, "SOB" · judge 4
  > 32-year-old woman, never smoked. Prior combined estrogen-progestin OCP (last record Jan 2025), IUD placed Jan 2026. Evaluate for PE, pneumonia, or other cause of dyspnea.
- ACC-933147 CT chest with IV contrast, "f/u nodule" · judge 5
  > 22-year-old woman, ex-smoker. Follow-up of reported pulmonary nodule. Evaluate for interval change.
- ACC-933148 CT abdomen and pelvis with IV contrast, "n/v, abd pain" · judge 3
  > 51-year-old woman, IUD removed Jan 2026, anemia since Mar 2019. Evaluate for acute intra-abdominal cause of nausea, vomiting and abdominal pain.
- ACC-933149 CT chest with IV contrast, "f/u nodule" · judge 5
  > 66-year-old never-smoker woman. CT chest Apr 2025: 5 mm solid noncalcified RLL nodule, not visible on radiograph Jul 2024. Evaluate 5 mm RLL nodule for interval change.
- ACC-933150 CT chest with IV contrast, "abnl CXR" · judge 5
  > 58-year-old woman, ex-smoker (quit age 16), hx of colon malignancy (resolved); s/p partial colon resection Apr 2025. Outside CT Apr 2025: no distant metastases, calcified RLL granuloma. Evaluate abnormal chest x-ray finding.
- ACC-933151 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 5 · day-level date
  > 28-year-old man w/ anemia since Oct 2026, Hgb 15.7 → 13.6 → 11.1 g/dL (Oct 18, 2026). Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-933152 CT head without contrast, "dizziness" · judge 5
  > 53-year-old man w/ chronic intractable migraine without aura since Oct 1995 and HTN since Mar 2026 on amlodipine. Evaluate for acute hemorrhage, infarct, or mass causing dizziness.
- ACC-933153 CT chest with IV contrast, "cough x3 wks" · judge 3
  > 55-year-old man, never smoker, hx CVA Apr 2025 (resolved); portal vein thrombectomy and alteplase Apr 2025; on clopidogrel. Prior CXRs Mar and Apr 2025: no acute cardiopulmonary process. Evaluate for pneumonia or mass.
- ACC-933154 CT head without contrast, "syncope" · judge 4
  > 59-year-old woman w/ HTN, type 2 DM, mitral regurgitation, and anemia (possible contributor to syncope). Evaluate for intracranial hemorrhage, mass, or infarct.
- ACC-933155 CT chest with IV contrast, "cough x3 wks" · judge 3
  > 38-year-old man, never smoker, sepsis coded Apr 2012 still listed active, criminal record since Apr 2020, alcohol misuse 2017 to Apr 2021 (resolved). Evaluate for pneumonia, mass, or other cause of persistent cough.
- ACC-933156 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 4
  > 76-year-old woman s/p renal transplant May 2025 (R iliac fossa allograft) for ESRD, on tacrolimus, w/ small atrophic native kidneys; DM on insulin, HTN, CAD s/p CABG, prior oropharyngeal/tonsil malignancy, resolved. Evaluate for acute abdominopelvic pathology, including allograft complication.
- ACC-933157 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 4 · routine lab (fine if abnormal and current)
  > 36-year-old man, no abdominal or GI history. WBC 3.9 ×10³/µL (low, Feb 2024, outdated). Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-933158 CT abdomen and pelvis with IV contrast, "ABD PAIN"
  > No history: The drafted history did not pass verification: it has 4 sentences; write 1 to 3.
- ACC-933159 CT head without contrast, "dizziness" · judge 4
  > 65-year-old woman w/ HTN since 1989, DM2 on insulin and metformin, CAD s/p PCI Feb 2023 on clopidogrel, anemia. Prior CT head Sep 2026: mild chronic microvascular ischemic change, no acute abnormality. Evaluate for hemorrhage, infarct, or mass.
- ACC-933160 CT abdomen and pelvis with IV contrast, "n/v, abd pain" · judge 4
  > 18-year-old man w/ chronic low back and neck pain since Jul 2026, on oxycodone ER since Sep 2026 and acetaminophen/codeine since Jul 2026. Pulmonic valve stenosis since Jun 2015. Evaluate for acute abdominal pathology.
