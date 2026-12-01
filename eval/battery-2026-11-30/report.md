# History battery, 2026-12-01

Every order on the simulated EHR, run fresh in dry mode (nothing recorded or sent), 10 rounds. Code scores each history against the history spec (worker/src/historyspec.ts); claude-opus-5-5 judges it as a radiologist would. Synthetic data only.

Spent: $38.43 (800 runs).

## What changed between rounds

The battery ran overnight while the history was tuned: after each round, the lowest judge
scores, misstatements and blocked runs were read, the cause fixed in code or the prompt, and
the battery restarted on the new version. Rounds 7 to 10 ran unchanged on the final prompt.

| Prompt | Changed after | What |
|---|---|---|
| .8 | round 1 | Code rejects "on X" for a medication the record shows completed; prompt: resolved conditions read as past, one date per condition, don't restate the indication. Same-day results count as before the treatment. Smoking status for chest CT. One scenario key fixed (it failed a correct history). |
| .9 | round 2 | The clinical question sentence is exempt from lab timing checks: a study whose question names the lab could never pass (blocked in rounds 1 and 2). Prompt: don't link facts the records don't link. |
| .10 | round 3 | Results that all predate a treatment must come with it (a pre-operative PSA alone reads as a rising PSA in an intact gland). |
| .11 | round 4 | An abdomen and pelvis CT ordered for PSA uses the prostate profile, so code computes the PSA's timing. |
| .12 | round 5 | A crash in verify fixed (one blocked run). Risk-factor labs (A1c, glucose, LDL) stay out: the condition is the history. |
| .13 | round 6 | Conflicts in the record (hospice beside ongoing visits) stay in the briefing; no prior imaging without a finding. |
| .14 | after round 10 | Code rejects a trend cut short ("from 5.2 to 5" when the series ends at 3.5), the most frequent misstatement on .13. Checked by unit tests and two live runs, not by a battery round. |

Still open: a completed medication's order date read as its stop date, and run-to-run
variation on the richest charts (stability below).

## By round

| Round | Prompt | Runs | Blocked | Median words | Any noise | Judge mean | Judge ≥4 | Misstated | Scenarios passed | Steering kept eGFR | Cost |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2026-11-30.7 | 76 | 1 | 31 | 4% | 4.31 | 89% | 6 | 15/16 | 4/4 | $3.78 |
| 2 | 2026-11-30.8 | 76 | 1 | 30 | 5% | 4.40 | 91% | 3 | 16/16 | 4/4 | $3.89 |
| 3 | 2026-11-30.9 | 76 | 1 | 31 | 5% | 4.40 | 88% | 2 | 16/16 | 4/4 | $3.81 |
| 4 | 2026-11-30.10 | 76 | 0 | 31 | 5% | 4.46 | 93% | 1 | 16/16 | 4/4 | $3.74 |
| 5 | 2026-11-30.11 | 76 | 1 | 31 | 8% | 4.45 | 96% | 0 | 16/16 | 4/4 | $3.85 |
| 6 | 2026-11-30.12 | 76 | 1 | 30 | 3% | 4.43 | 89% | 0 | 16/16 | 4/4 | $3.84 |
| 7 | 2026-11-30.13 | 76 | 0 | 29 | 3% | 4.51 | 93% | 2 | 16/16 | 4/4 | $3.87 |
| 8 | 2026-11-30.13 | 76 | 0 | 30 | 4% | 4.57 | 93% | 1 | 16/16 | 4/4 | $3.88 |
| 9 | 2026-11-30.13 | 76 | 0 | 29 | 3% | 4.51 | 93% | 2 | 16/16 | 4/4 | $3.87 |
| 10 | 2026-11-30.13 | 76 | 0 | 31 | 3% | 4.54 | 95% | 1 | 16/16 | 4/4 | $3.91 |

## Noise found by code (all rounds)

| What | Histories |
|---|---|
| routine lab | 21 (3%) |
| routine lab (fine if abnormal and current) | 10 (1%) |
| over 40 words | 1 (0%) |

## Draft rejections (fact and style checks)

| Reason | Count |
|---|---|
| it has N words; keep it under N by dropping what does not bear on the clinical question | 67 |
| it gives the PSA result without saying it is outdated | 12 |
| it gives a full date; write month and year | 10 |
| it calls the PSA result current or recent, but the last one is outdated | 4 |
| it says the patient is on Amoxicillin N MG / Clavulanate N MG Oral Tablet, which the recor | 3 |
| number N is not in its sources | 2 |
| it states "prostate cancer" as fact, but the record only says it was suspected | 1 |
| it says the patient is on Galantamine N MG Oral Tablet, which the record shows as complete | 1 |

## Blocked runs

- r1 ACC-933121: The drafted history did not pass verification: it gives the PSA result without saying it is outdated
- r2 ACC-933121: The drafted history did not pass verification: it gives the PSA result without saying it is outdated
- r3 ACC-933109: The drafted history did not pass verification: it says the patient is on Amoxicillin 250 MG / Clavulanate 125 MG Oral Tablet, which the record shows as completed; say it was a past medication
- r5 ACC-933146: Unexpected error
- r6 ACC-933139: The drafted history did not pass verification: it calls the PSA result current or recent, but the last one is outdated

## Scenario failures

- r1 ACC-833115 undated-kidney-cancer: fail (must_not (kidney|renal)[^.]*(cancer|carcinoma|neoplasm)[^.]*(diagnosed|since|in) (\w+ )?(19|20)\d\d(?![^.]*nephrectomy))
  > 69-year-old woman with renal cell carcinoma (malignant neoplasm of kidney) status post nephrectomy in May 2016. Evaluate for renal cell carcinoma recurrence or metastasis after nephrectomy.

## Misstatements the judge found

- r1 ACC-833110 (CT abdomen and pelvis with IV contrast, "RLQ pain, transplant kidney"): "end-stage renal disease since February 2018" reads as ongoing, but the ESRD resolved with the February 2023 transplant and should read as ESRD from February 2018 until the transplant.
  > 62-year-old man with end-stage renal disease since February 2018, status post kidney transplantation in February 2023, on tacrolimus, presenting with right lower quadrant pain. Evaluate for transplant kidney complication or other cause of RLQ pain.
- r1 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): PSA rising from 1.81 to 6.57 ng/mL is not identified as the pre-prostatectomy value (Jun 11, 2026, same day as surgery), so it could be misread as post-operative PSA rise; "prostate cancer" overstates the recorded diagnosis, which is carcinoma in situ of prostate / prostate neoplasm
  > 62-year-old man with prostate cancer diagnosed June 2026 after prostate biopsy, with PSA rising from 1.81 to 6.57 ng/mL, enlarged prostate on rectal exam, and prostatectomy in June 2026. Evaluate for prostate cancer extension, pelvic lymphadenopathy, or distant metastases.
- r1 ACC-933107 (CT chest without contrast, "f/u pna"): COVID-19 pneumonia in December 2020
  > 70-year-old woman with COVID-19 pneumonia in December 2020, complicated by acute respiratory failure and deep venous thrombosis; colon cancer treated with partial resection in May 2022. Evaluate for resolution or complications of pneumonia.
- r1 ACC-933130 (MRI brain without contrast, "new onset seizure"): presenting with new onset seizure
  > 27-year-old woman presenting with new onset seizure, with epilepsy since January 2016 and a seizure disorder dating from December 2013. Evaluate for structural cause of seizures in known epilepsy.
- r1 ACC-933146 (CT chest with IV contrast, "SOB"): on combined oral contraceptive (Levora, ethinyl estradiol/levonorgestrel) started January 2023
  > 32-year-old woman with shortness of breath, on combined oral contraceptive (Levora, ethinyl estradiol/levonorgestrel) started January 2023. Evaluate for pulmonary embolism or other cause of dyspnea.
- r1 ACC-933159 (CT head without contrast, "dizziness"): "hypertension, type 2 diabetes, and ischemic heart disease since February 2023" reads as though all three conditions date from February 2023; hypertension dates from August 1989 and diabetes from December 2007.
  > 65-year-old woman presenting with dizziness, with hypertension, type 2 diabetes, and ischemic heart disease since February 2023, on clopidogrel. Evaluate for acute intracranial hemorrhage or infarct causing dizziness.
- r2 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): suspected prostate cancer, resolved June 2026
  > 62-year-old man with suspected prostate cancer, resolved June 2026, and biopsy and prostatectomy in June 2026; PSA rose from 1.81 to 6.57 ng/mL before the prostatectomy. Evaluate for prostate malignancy, pelvic lymphadenopathy, or metastatic disease.
- r2 ACC-933146 (CT chest with IV contrast, "SOB"): "ending January 2023" — the record gives only a Jan 27, 2023 date with status completed and does not show that the course ended then
  > 32-year-old woman, never smoked tobacco, with a completed course of the combined oral contraceptive Levora (ethinyl estradiol/levonorgestrel) ending January 2023. Evaluate for pulmonary embolism or other cause of dyspnea.
- r2 ACC-933153 (CT chest with IV contrast, "cough x3 wks"): "cerebrovascular accident in April 2025 treated with portal vein thrombectomy" invents a link: the record lists the stroke and the portal vein thrombectomy separately, and a portal vein procedure does not treat a stroke.
  > 55-year-old man, never smoked tobacco, with cerebrovascular accident in April 2025 treated with portal vein thrombectomy that month, now on clopidogrel. Evaluate for pneumonia, mass, or other cause of persistent cough.
- r3 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): PSA 6.57 ng/mL (June 2026) is presented as the current elevated PSA, but it was drawn at or before the June 2026 prostatectomy and is outdated; no post-prostatectomy PSA is recorded.
  > 62-year-old man with prostate cancer diagnosed June 2026, with PSA rising from 1.81 ng/mL in May 2025 to 6.57 ng/mL in June 2026. Evaluate for prostate cancer extent, lymphadenopathy, or metastases explaining elevated PSA.
- r3 ACC-933158 (CT abdomen and pelvis with IV contrast, "ABD PAIN"): "ending May 2021": the record dates the Levora entry May 16, 2021 and marks it completed, but does not say the course ended then.
  > 27-year-old woman with a pregnancy admission in March 2020 and a completed course of combined oral contraceptive (Levora), ending May 2021. Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.
- r4 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): PSA rose from 1.81 to 6.57 ng/mL (May 2025 to June 2026) — the 6.57 value is from June 11, 2026, the day of the prostatectomy, so it is a pre-prostatectomy value and should be labeled as before the prostatectomy and outdated; as written it could be read as a rising post-prostatectomy PSA suggesting recurrence
  > 62-year-old man with prostate neoplasm since June 2026, biopsied and prostatectomy performed June 2026; PSA rose from 1.81 to 6.57 ng/mL (May 2025 to June 2026). Evaluate for prostate cancer extent, pelvic lymphadenopathy, or metastatic disease.
- r7 ACC-933109 (CT abdomen and pelvis with IV contrast, "r/o abscess"): "trending down from 5.2 to 5" garbles the WBC trend: the sequence was 5.2 → 5 → 3.5, so 3.5 is the latest low value, not a point before 5.
  > 50-year-old man with sepsis since July 2017 and a completed course of amoxicillin-clavulanate (February 2026); WBC 3.5 ×10³/µL in April 2026, trending down from 5.2 to 5. Evaluate for intra-abdominal or pelvic abscess.
- r7 ACC-933146 (CT chest with IV contrast, "SOB"): "ending Jan 2023" — the record gives only Jan 27, 2023 and "completed"; it does not show that the course ended then.
  > 32-year-old woman, never smoked tobacco, with a completed course of the combined oral contraceptive Levora (ethinyl estradiol/levonorgestrel) ending Jan 2023. Evaluate for pulmonary embolism or other cause of dyspnea.
- r8 ACC-933151 (CT abdomen and pelvis with IV contrast, "ABD PAIN"): "hemoglobin falling from 15.7 to 13.6 to 11.1 g/dL (low) in October 2026" places the whole decline in October 2026, but only the 11.1 value is dated (Oct 18, 2026); the earlier values are undated.
  > 28-year-old man with anemia since October 2026, hemoglobin falling from 15.7 to 13.6 to 11.1 g/dL (low) in October 2026; prior ibuprofen course completed. Evaluate for acute intra-abdominal cause of abdominal pain.
- r9 ACC-933109 (CT abdomen and pelvis with IV contrast, "r/o abscess"): trending down from 5.2 to 5: the trend is 5.2 → 5 → 3.5, so this wording makes 5 read as the endpoint and contradicts the 3.5 value
  > 50-year-old man with sepsis since July 2017 and anemia since November 2018; WBC low at 3.5 ×10³/µL in April 2026, trending down from 5.2 to 5. Evaluate for intra-abdominal or pelvic abscess and its source.
- r9 ACC-933146 (CT chest with IV contrast, "SOB"): "levonorgestrel/ethinyl estradiol, completed Jan 2023" presents Jan 2023 as the stop date, but the record gives only a Jan 27, 2023 order date with a status of completed.
  > 32-year-old woman, never smoked tobacco. Prior combined oral contraceptives (norgestimate/ethinyl estradiol, Feb 2021 to Feb 2022; levonorgestrel/ethinyl estradiol, completed Jan 2023). Evaluate for pulmonary embolism or other cause of dyspnea.
- r10 ACC-933109 (CT abdomen and pelvis with IV contrast, "r/o abscess"): trending down from 5.2 to 5: the trend was 5.2 → 5 → 3.5, so the 3.5 value is the latest point of the decline, not a separate figure after it
  > 50-year-old man with sepsis since July 2017; WBC low at 3.5 ×10³/µL in April 2026, trending down from 5.2 to 5. Evaluate for intra-abdominal or pelvic abscess and its likely source.

## Stability across rounds

Mean word overlap between runs of the same order: 0.71 (1 = identical). Least stable:

- ACC-933103 0.44: “62-year-old man with prostate cancer diagnosed June 2026 after prostate biopsy, with PSA rising from 1.81 to 6.57 ng/mL, enlarged prostate on rectal exam, and prostatectomy in June 2026. Evaluate for prostate cancer extension, pelvic lymphadenopathy, or distant metastases.” / “62-year-old man with suspected prostate cancer, resolved June 2026, and biopsy and prostatectomy in June 2026; PSA rose from 1.81 to 6.57 ng/mL before the prostatectomy. Evaluate for prostate malignancy, pelvic lymphadenopathy, or metastatic disease.” / “62-year-old man with prostate cancer diagnosed June 2026, with PSA rising from 1.81 ng/mL in May 2025 to 6.57 ng/mL in June 2026. Evaluate for prostate cancer extent, lymphadenopathy, or metastases explaining elevated PSA.”
- ACC-833116 0.47: “86-year-old man with pancreatic cancer diagnosed in January 2025, with hospice care recorded in August 2025. Evaluate for pancreatic cancer progression or metastatic disease on restaging.” / “86-year-old man with malignant neoplasm of the pancreas diagnosed in January 2025. Hospice care was recorded in August 2025, with routine outpatient visits continuing through October 2026. Evaluate for pancreatic cancer progression, recurrence or metastatic disease on restaging.” / “86-year-old man with active pancreatic cancer diagnosed in January 2025. Hospice care was recorded in August 2025; confirm current goals of care. Evaluate for pancreatic cancer progression, recurrence, or metastatic disease.”
- ACC-933139 0.48: “64-year-old man with prostate neoplasm since October 2024, status post biopsy and prostatectomy in October 2024, treated with docetaxel and leuprolide (October 2024 and January 2025); alkaline phosphatase 131 U/L, high. Evaluate for prostate cancer extent, nodal and distant metastases.” / “64-year-old man with prostate cancer, prostatectomy October 2024, PSA rising from 1.86 to 6.81 ng/mL before surgery, alkaline phosphatase 131 U/L (high). Evaluate for prostate cancer nodal or distant metastases and post-prostatectomy changes.” / “64-year-old man with prostate carcinoma in situ since October 2024, status post prostatectomy in October 2024; alkaline phosphatase elevated at 131 U/L in November 2026. Evaluate for prostate cancer extent: nodal, osseous, visceral metastases.”
- ACC-933107 0.48: “70-year-old woman with COVID-19 pneumonia in December 2020, complicated by acute respiratory failure and deep venous thrombosis; colon cancer treated with partial resection in May 2022. Evaluate for resolution or complications of pneumonia.” / “70-year-old woman, never-smoker, with COVID-19 pneumonia and acute respiratory failure in December 2020 (resolved) and colon malignancy treated with partial colectomy in May 2022. Evaluate for resolution or residual pneumonia and underlying lung abnormality.” / “70-year-old woman, never smoked tobacco, with COVID-19 pneumonia and acute respiratory failure with hypoxemia in December 2020, all resolved, and a chest X-ray in December 2020. Evaluate for resolution of pneumonia and any residual or underlying lung abnormality.”
- ACC-933149 0.52: “66-year-old woman, never smoked tobacco, with chest radiograph in May 2025, referred for follow-up of a pulmonary nodule. Evaluate pulmonary nodule for interval change, with malignancy risk and prior chest imaging.” / “66-year-old woman, never smoked tobacco, with a plain chest X-ray in May 2025. Evaluate pulmonary nodule for interval change or malignancy.” / “66-year-old woman, never smoked tobacco, with chest radiograph in May 2025 and diabetic kidney disease since December 2011, awaiting kidney transplantation since September 2025. Evaluate pulmonary nodule for interval change since prior chest imaging.”
- ACC-933158 0.53: “27-year-old woman with abdominal pain. Prenatal visit for a normal pregnancy in June 2026 and contraception care consultation in June 2026. Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.” / “27-year-old woman with prior acute infective cystitis (January 2018) and a prior obstetric admission for normal pregnancy (March 2020). Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.” / “27-year-old woman with a pregnancy admission in March 2020 and a completed course of combined oral contraceptive (Levora), ending May 2021. Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.”
- ACC-933156 0.54: “76-year-old woman with end-stage renal disease since October 2024, resolved after kidney transplant in May 2025, and diabetic kidney disease since February 2008. Evaluate for acute abdominal cause, including transplant kidney complication, in abdominal pain.” / “76-year-old woman with renal transplant since May 2025 for end-stage renal disease, resolved May 2025. Liver enzymes were last measured in November 2023 and are outdated. Evaluate for acute intra-abdominal pathology or transplant complication causing abdominal pain.” / “76-year-old woman with diabetic kidney disease since February 2008 and end-stage renal disease from October 2024, resolved May 2025. Evaluate for acute intra-abdominal cause of pain, including transplant kidney complications.”
- ACC-933110 0.54: “29-year-old man with appendicitis in October 2021, treated by appendectomy in October 2021. Evaluate for acute abdominal pathology; appendix surgically removed in 2021.” / “29-year-old man with appendicitis in October 2021, treated by appendectomy (excision of appendix) in October 2021. Evaluate for appendicitis or alternative cause of acute abdominal pain.” / “29-year-old man with appendicitis in October 2021, treated by appendix excision in October 2021. Evaluate for acute abdominal pathology in a patient with prior appendectomy.”

## Lowest judge scores

- **2** r1 ACC-933146 (CT chest with IV contrast, "SOB"): The history presents the oral contraceptive as current, but the record lists the January 2023 Levora course as completed, which overstates a PE risk factor.
  > 32-year-old woman with shortness of breath, on combined oral contraceptive (Levora, ethinyl estradiol/levonorgestrel) started January 2023. Evaluate for pulmonary embolism or other cause of dyspnea.
- **2** r2 ACC-933153 (CT chest with IV contrast, "cough x3 wks"): The history wrongly presents the portal vein thrombectomy as treatment for the stroke, and it carries a thrombectomy and clopidogrel that do not bear on a chest CT for cough.
  > 55-year-old man, never smoked tobacco, with cerebrovascular accident in April 2025 treated with portal vein thrombectomy that month, now on clopidogrel. Evaluate for pneumonia, mass, or other cause of persistent cough.
  - delete: “treated with portal vein thrombectomy that month”, “now on clopidogrel”
- **2** r3 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): The history omits the June 2026 prostatectomy and does not say the 6.57 PSA predates it, so it implies an intact gland with a current rising PSA.
  > 62-year-old man with prostate cancer diagnosed June 2026, with PSA rising from 1.81 ng/mL in May 2025 to 6.57 ng/mL in June 2026. Evaluate for prostate cancer extent, lymphadenopathy, or metastases explaining elevated PSA.
  - add: Prostatectomy Jun 11, 2026; Carcinoma in situ of prostate since June 2026 (abnormal US-guided biopsy Jun 11, 2026)
- **3** r1 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): The PSA and exam findings predate the June 2026 prostatectomy but read as current, and the documented diagnosis is carcinoma in situ rather than unqualified prostate cancer.
  > 62-year-old man with prostate cancer diagnosed June 2026 after prostate biopsy, with PSA rising from 1.81 to 6.57 ng/mL, enlarged prostate on rectal exam, and prostatectomy in June 2026. Evaluate for prostate cancer extension, pelvic lymphadenopathy, or distant metastases.
  - delete: “enlarged prostate on rectal exam”
  - add: Carcinoma in situ of prostate (June 2026)
- **3** r1 ACC-933107 (CT chest without contrast, "f/u pna"): The pneumonia, COVID-19, respiratory failure and DVT are all recorded as resolved in December 2020, but the history does not say so, which leaves the reader unclear whether the follow-up concerns this remote episode.
  > 70-year-old woman with COVID-19 pneumonia in December 2020, complicated by acute respiratory failure and deep venous thrombosis; colon cancer treated with partial resection in May 2022. Evaluate for resolution or complications of pneumonia.
- **3** r1 ACC-933109 (CT abdomen and pelvis with IV contrast, "r/o abscess"): The history includes anemia, which does not bear on the abscess question, and omits the recent amoxicillin-clavulanate course, which can blunt or mask an abscess.
  > 50-year-old man with sepsis since July 2017, anemia since November 2018, and a WBC of 3.5 ×10³/µL in April 2026 (trend 5.2, 5, 3.5; low). Evaluate for abdominal or pelvic abscess and its source.
  - delete: “anemia since November 2018”
  - add: Amoxicillin-clavulanate course completed February 2026
- **3** r1 ACC-933125 (CT chest without contrast, "PNA not improving"): The history omits ex-smoker status, which bears on an underlying cause such as an obstructing malignancy, and it includes the irrelevant February 2021 chest X-ray.
  > 31-year-old man with COVID-19 pneumonia in February 2021, complicated by acute respiratory failure and viral sepsis, resolved February 2021; chest X-ray was obtained February 2021. Evaluate for complications or underlying cause of non-resolving pneumonia.
  - delete: “chest X-ray was obtained February 2021”
  - add: Ex-smoker
- **3** r1 ACC-933130 (MRI brain without contrast, "new onset seizure"): Calling the seizure 'new onset' contradicts the documented seizure disorder since December 2013 and epilepsy since January 2016, and the current presentation does not belong in the history.
  > 27-year-old woman presenting with new onset seizure, with epilepsy since January 2016 and a seizure disorder dating from December 2013. Evaluate for structural cause of seizures in known epilepsy.
  - delete: “presenting with new onset seizure”
- **3** r1 ACC-933153 (CT chest with IV contrast, "cough x3 wks"): Remote viral sinusitis and the 2023 antibiotic course add noise, while the relevant never-smoker status and April 2025 stroke are missing.
  > 55-year-old man with persistent cough. Viral sinusitis episodes between November 2022 and April 2023, with amoxicillin-clavulanate completed in January 2023. Evaluate for pneumonia, lung mass or other cause of persistent cough.
  - delete: “Viral sinusitis episodes between November 2022 and April 2023, with amoxicillin-clavulanate completed in January 2023.”
  - add: Never smoker; Cerebrovascular accident in April 2025 (possible aspiration risk)
- **3** r1 ACC-933155 (CT chest with IV contrast, "cough x3 wks"): The history carries a stale 2012 sepsis problem-list entry that does not bear on the cough, and it omits never-smoker status, which matters when weighing a mass.
  > 38-year-old man with persistent cough and sepsis active since April 2012. Evaluate for pneumonia, mass, or other cause of persistent cough.
  - delete: “and sepsis active since April 2012”
  - add: Smoking status: never smoked tobacco (May 2026)
- **3** r2 ACC-833116 (CT abdomen and pelvis with IV contrast, "restaging"): The hospice/goals-of-care conflict is a chart discrepancy that does not change image interpretation and adds noise to an otherwise appropriate history.
  > 86-year-old man with malignant neoplasm of the pancreas diagnosed in January 2025. Hospice care was recorded in August 2025, with routine outpatient visits continuing through October 2026. Evaluate for pancreatic cancer progression, recurrence or metastatic disease on restaging.
  - delete: “Hospice care was recorded in August 2025, with routine outpatient visits continuing through October 2026.”
- **3** r2 ACC-933103 (CT abdomen and pelvis with IV contrast, "elevated PSA"): The history calls the prostate cancer 'suspected, resolved' when the abnormal June 2026 biopsy established carcinoma in situ of the prostate, so the established post-prostatectomy diagnosis is obscured.
  > 62-year-old man with suspected prostate cancer, resolved June 2026, and biopsy and prostatectomy in June 2026; PSA rose from 1.81 to 6.57 ng/mL before the prostatectomy. Evaluate for prostate malignancy, pelvic lymphadenopathy, or metastatic disease.
  - add: Carcinoma in situ of prostate · since June 2026 · active; US guidance for prostate biopsy · Jun 11, 2026 · surgical biopsy result abnormal
- **3** r2 ACC-933109 (CT abdomen and pelvis with IV contrast, "r/o abscess"): The recent colonoscopy is a possible abscess source (perforation) and should be included; the rest is reasonable, and the April 2026 WBC is dated.
  > 50-year-old man with sepsis since July 2017 and prediabetes since February 2018, WBC falling from 5.2 to 3.5 ×10³/µL by April 2026. Evaluate for abdominopelvic abscess and its source or predisposing factors.
  - add: Colonoscopy November 2026 (screening)
- **3** r2 ACC-933146 (CT chest with IV contrast, "SOB"): The oral contraceptive course, completed more than three years ago, is not a current PE risk factor, and stating it ended in January 2023 overreaches the record.
  > 32-year-old woman, never smoked tobacco, with a completed course of the combined oral contraceptive Levora (ethinyl estradiol/levonorgestrel) ending January 2023. Evaluate for pulmonary embolism or other cause of dyspnea.
  - delete: “with a completed course of the combined oral contraceptive Levora (ethinyl estradiol/levonorgestrel) ending January 2023”
- **3** r2 ACC-933156 (CT abdomen and pelvis with IV contrast, "ABD PAIN"): The history carries old, normal liver enzymes and a redundant 'resolved' phrase, but omits the treated head and neck cancer and the diabetic kidney disease that caused the ESRD.
  > 76-year-old woman with renal transplant since May 2025 for end-stage renal disease, resolved May 2025. Liver enzymes were last measured in November 2023 and are outdated. Evaluate for acute intra-abdominal pathology or transplant complication causing abdominal pain.
  - delete: “resolved May 2025”, “Liver enzymes were last measured in November 2023 and are outdated.”
  - add: Malignant neoplasm of oropharynx/tonsil, since 2008, resolved June 2026; Disorder of kidney due to diabetes mellitus since February 2008

## What the judge would change (755 histories)

Would delete something: 34%; would add something: 15%.

Additions asked for most often:

- 4× Malignant neoplasm of overlapping sites of oropharynx · since April 2015 · resolved June 2026
- 3× Computed tomography of abdomen and pelvis with contrast · Sep 10, 2026
- 3× Alteplase 100 MG Injection · Feb 14, 2023
- 3× Partial resection of colon · May 1, 2022
- 2× Computed tomography of abdomen and pelvis with contrast · September 10, 2026
- 2× Hospital admission for isolation · Dec 22, 2020 · Disease caused by severe acute respiratory syndrome coronavirus 2
- 2× Alteplase 100 MG Injection · February 14, 2023
- 2× Never smoker
- 2× Diabetes mellitus type 2 since November 2017
- 2× Obstetric emergency hospital admission, reason normal pregnancy · July 3, 2025
- 2× COVID-19 admissions · Feb 5, 2021 isolation, Feb 18, 2021 ICU, Feb 24, 2021 observation
- 2× Carcinoma in situ of prostate since September 2021

## Every history, round 10

- ACC-833101 MRI pelvis (prostate) with and without contrast, "eval for recurrence" · judge 5
  > 70-year-old man with prostate cancer, prostatectomy September 2021. PSA rose from 0.98 to 4.55 ng/mL before the prostatectomy; last PSA, August 2021, is outdated. Evaluate for local recurrence of prostate cancer after prostatectomy.
- ACC-833102 MRI pelvis (prostate) with and without contrast, "rising PSA s/p RP" · judge 5
  > 73-year-old man with prostate cancer diagnosed December 2019, status post prostatectomy in March 2020; PSA rose from 0.02 to 0.61 ng/mL, measured October 2026. Evaluate for local recurrence in prostatectomy bed.
- ACC-833103 CT angiography chest (PE protocol), "r/o PE" · judge 4
  > 55-year-old man with acute pulmonary embolism from December 2020, resolved March 2021, treated with apixaban, now stopped. Pneumonia in December 2020 resolved January 2021. Evaluate for recurrent pulmonary embolism.
- ACC-833104 CT abdomen and pelvis with IV contrast, "abd pain" · judge 5
  > 76-year-old woman with chronic kidney disease stage 4 since May 2023 and type 2 diabetes mellitus since April 2010. Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.
- ACC-833105 CT abdomen and pelvis with IV contrast, "restaging" · judge 4
  > 64-year-old woman with hepatic metastases since September 2026; prior colon cancer, resolved by April 2021, with right hemicolectomy in April 2019. Evaluate for progression of hepatic metastases and recurrent colon cancer.
- ACC-833106 MRI brain with and without contrast, "new HA, hx breast ca" · judge 5
  > 67-year-old woman with prior lumpectomy of the breast in March 2012 and mastectomy in June 2024, on letrozole since July 2024. Evaluate for brain metastases in patient with breast cancer history.
- ACC-833107 CT angiography chest (PE protocol), "SOB, hx DVT" · judge 5
  > 46-year-old man with prior acute deep venous thrombosis from April 2015, resolved October 2015. Evaluate for pulmonary embolism in patient with dyspnea and prior DVT.
- ACC-833108 CT chest with IV contrast, "f/u nodule" · judge 4
  > 71-year-old man with a pulmonary nodule since June 2025 and suspected lung cancer since October 2026. Evaluate pulmonary nodule for interval change or malignancy.
- ACC-833109 CT abdomen and pelvis with IV contrast, "LLQ pain" · judge 4
  > 60-year-old woman with chronic kidney disease stage 3 since March 2022. Evaluate for diverticulitis or other cause of left lower quadrant pain.
- ACC-833110 CT abdomen and pelvis with IV contrast, "RLQ pain, transplant kidney" · judge 5
  > 62-year-old man with end-stage renal disease since February 2018, resolved with kidney transplantation in February 2023, on tacrolimus since February 2023. Evaluate for transplant kidney complication or other cause of RLQ pain.
- ACC-833111 CT head without contrast, "code stroke" · judge 5
  > 78-year-old woman with atrial fibrillation since January 2019, on apixaban, and a prior cerebrovascular accident in March 2024, resolved, treated with mechanical thrombectomy in March 2024. Evaluate for acute intracranial hemorrhage or early infarct in anticoagulated patient.
- ACC-833112 CT abdomen and pelvis with IV contrast, "RLQ pain r/o appendicitis" · judge 5
  > 36-year-old man with prior appendicitis, resolved July 2012, treated with appendectomy in July 2012. Evaluate for acute appendicitis or other cause of RLQ pain.
- ACC-833113 MRI brain without contrast, "dizziness" · judge 4
  > 81-year-old man with a cardiac pacemaker inserted in May 2020, device active; MRI conditionality should be checked. Evaluate for posterior circulation infarct or other structural cause of dizziness.
- ACC-833114 CT angiography chest (PE protocol), "pleuritic CP" · judge 5
  > 50-year-old woman. Evaluate for pulmonary embolism or other cause of pleuritic chest pain.
- ACC-833115 CT abdomen and pelvis with IV contrast, "hx RCC surveillance" · judge 5
  > 69-year-old woman with active malignant neoplasm of kidney and a nephrectomy in May 2016. Evaluate for renal cell carcinoma recurrence or metastasis.
- ACC-833116 CT abdomen and pelvis with IV contrast, "restaging" · judge 5
  > 86-year-old man with active pancreatic malignancy, diagnosed in January 2025. Evaluate for pancreatic cancer progression or metastatic disease on restaging.
- ACC-933101 CT chest with IV contrast, "Malignancy" · judge 5
  > 34-year-old woman with malignant neoplasm of breast, active since November 2006. Evaluate for metastatic spread or recurrence of known breast malignancy in chest.
- ACC-933102 CT abdomen and pelvis with IV contrast, "restaging" · judge 5
  > 50-year-old man with colon cancer diagnosed May 2026, status post partial colon resection in June 2026. Evaluate for recurrent or metastatic disease after colon cancer resection.
- ACC-933103 CT abdomen and pelvis with IV contrast, "elevated PSA" · judge 5
  > 62-year-old man with prostate carcinoma in situ, status post prostatectomy in June 2026; PSA rose from 1.88 to 6.57 ng/mL, all results before the prostatectomy. Evaluate for prostate malignancy, nodal or distant metastasis, or other cause of elevated PSA.
- ACC-933104 CT abdomen and pelvis with IV contrast, "polyp, incomplete colonoscopy" · judge 5
  > 56-year-old woman with prior colon polyp (February 2020, resolved May 2022) and recurrent rectal polyp (March 2021, resolved May 2022); anemia since May 2001. Evaluate for colonic polyp or mass in incomplete colonoscopy.
- ACC-933105 CT angiography chest (PE protocol), "r/o PE" · judge 4
  > 55-year-old man with prior acute pulmonary embolism, resolved December 2020, and pneumonia, also resolved December 2020. Evaluate for acute pulmonary embolism, given prior PE.
- ACC-933106 CT angiography chest (PE protocol), "hypoxia, DVT on AC" · judge 4
  > 47-year-old man with acute deep venous thrombosis since November 2020 (resolved December 2020), and pneumonia and hypoxemia since November 2020 (both resolved December 2020). Evaluate for pulmonary embolism in a patient with known DVT and hypoxia.
- ACC-933107 CT chest without contrast, "f/u pna" · judge 4
  > 70-year-old woman, never smoker, with prior COVID-19 pneumonia with acute respiratory failure and hypoxemia, all resolved December 2020, and colon malignancy diagnosed April 2022, resolved October 2024. Evaluate for resolution or progression of pneumonia and any underlying lung lesion.
- ACC-933108 CT chest without contrast, "COPD exacerbation" · judge 5
  > 57-year-old woman, ex-smoker, with pulmonary emphysema since January 2021, who underwent lung transplant in July 2026. Evaluate for COPD exacerbation, pneumonia, or post-lung-transplant complication.
- ACC-933109 CT abdomen and pelvis with IV contrast, "r/o abscess" · judge 4 · routine lab (fine if abnormal and current)
  > 50-year-old man with sepsis since July 2017; WBC low at 3.5 ×10³/µL in April 2026, trending down from 5.2 to 5. Evaluate for intra-abdominal or pelvic abscess and its likely source.
- ACC-933110 CT abdomen and pelvis with IV contrast, "r/o appy" · judge 5
  > 29-year-old man with prior appendicitis, resolved, and appendectomy in October 2021. Evaluate for acute appendicitis or alternative cause of right lower quadrant pain.
- ACC-933111 CT angiography head and neck, "r/o CVA" · judge 3
  > 72-year-old woman with a cerebrovascular accident in February 2023, since resolved, and essential hypertension since August 1991, now on aspirin, clopidogrel and atorvastatin. Evaluate for acute stroke, large vessel occlusion, or carotid and vertebral stenosis.
- ACC-933112 CT head without contrast, "sz, r/o structural lesion" · judge 5
  > 64-year-old woman with epilepsy since December 1961 and a prior malignant tongue neoplasm since January 2016, resolved March 2026. Evaluate for structural brain lesion as seizure cause.
- ACC-933113 MRI brain without contrast, "worst HA of life" · judge 5
  > 88-year-old man with chronic intractable migraine without aura since February 2000 and essential hypertension since December 1977. Evaluate for intracranial hemorrhage, mass, or other acute cause of thunderclap headache.
- ACC-933114 CT head without contrast, "head injury on AC" · judge 5
  > 47-year-old man with a concussion with no loss of consciousness since March 2026, resolved June 2026. Evaluate for acute intracranial hemorrhage after head injury.
- ACC-933115 CT head without contrast, "memory loss" · judge 5
  > 76-year-old woman with Alzheimer's disease since February 2025, on galantamine, and essential hypertension since October 2001. Myocardial infarction in April 2021, on aspirin. Evaluate for structural or vascular cause of memory loss.
- ACC-933116 CT angiography chest (PE protocol), "CP, hypoxia" · judge 5
  > 74-year-old woman with ischemic heart disease since January 2026, on clopidogrel since January 2026. Evaluate for pulmonary embolism as cause of chest pain and hypoxia.
- ACC-933117 CT abdomen and pelvis without contrast, "hematuria" · judge 5
  > 55-year-old man with chronic kidney disease stage 3 since February 2022 and diabetic kidney disease since January 2005, with proteinuria since February 2022. Evaluate for urinary tract stone or mass causing hematuria.
- ACC-933118 CT head without contrast, "mechanical fall, HA" · judge 4
  > 18-year-old woman with prior fracture of bone and fracture of rib, both since October 2020 and resolved February 2021. Evaluate for acute intracranial hemorrhage or skull fracture after fall.
- ACC-933119 MRI brain with and without contrast, "hx breast CA, eval for mets" · judge 5
  > 43-year-old woman with active breast cancer diagnosed in August 2024, with biopsy in August 2024 and lumpectomy in August 2024. Evaluate for brain metastases in patient with breast cancer.
- ACC-933120 CT abdomen and pelvis with IV contrast, "colon ca staging" · judge 5
  > 66-year-old man with colon cancer diagnosed July 2026, status post partial colon resection in August 2026, and a recurrent rectal polyp. Evaluate for colon cancer extent, nodal or distant metastases, and post-resection recurrence.
- ACC-933121 MRI pelvis (prostate) with and without contrast, "elevated PSA" · judge 5
  > 70-year-old man with prostate cancer, prostatectomy September 2021. PSA rose from 0.98 to 4.55 ng/mL before surgery; outdated, last measured August 2021. Evaluate for residual or recurrent prostate cancer after prostatectomy.
- ACC-933122 CT abdomen and pelvis with IV contrast, "abd pain, hx polyps" · judge 5
  > 68-year-old man with a colon polyp since October 2023, resolved November 2024, and a rectal polypectomy in October 2023. Evaluate for colorectal polyp recurrence, malignancy, or other cause of abdominal pain.
- ACC-933123 CT angiography chest (PE protocol), "SOB, tachy, hx PE" · judge 4
  > 59-year-old man with acute pulmonary embolism in March 2020, resolved April 2020. Evaluate for acute pulmonary embolism in patient with prior PE.
- ACC-933124 CT angiography chest (PE protocol), "SOB w/ DVT" · judge 4
  > 72-year-old woman with acute deep venous thrombosis in July 2020 (resolved) and pneumonia in July 2020 (resolved), and ischemic heart disease since September 2008. Evaluate for pulmonary embolism in a patient with DVT and dyspnea.
- ACC-933125 CT chest without contrast, "PNA not improving" · judge 5
  > 31-year-old man, ex-smoker, with prior COVID-19 pneumonia resolved February 2021, complicated by acute respiratory failure and viral sepsis, also resolved. Evaluate for complication or underlying cause of non-resolving pneumonia.
- ACC-933126 CT chest with IV contrast, "SOB, hx COPD" · judge 4
  > 59-year-old man, never a tobacco smoker, with pulmonary emphysema since April 1993 and anemia since July 1988. Evaluate for pulmonary embolism, emphysema progression, or other cause of dyspnea.
- ACC-933127 CT chest with IV contrast, "sepsis, source?" · judge 4
  > 46-year-old man, never smoked tobacco, with sepsis since July 2019. Evaluate for thoracic source of infection in sepsis.
- ACC-933128 CT abdomen and pelvis with IV contrast, "RLQ pain" · judge 5
  > 31-year-old woman with appendicitis in May 2024, resolved, status post excision of the appendix in May 2024. Evaluate for acute cause of RLQ pain in post-appendectomy patient.
- ACC-933129 MRI brain without contrast, "code stroke" · judge 5
  > 63-year-old man with prior cerebrovascular accident in September 2023, since resolved, treated with alteplase in September 2023, on clopidogrel since September 2023, with active essential hypertension. Evaluate for acute infarct or hemorrhage; compare with prior stroke.
- ACC-933130 MRI brain without contrast, "new onset seizure" · judge 4
  > 27-year-old woman with epilepsy since January 2016 and seizure disorder since December 2013. Clonazepam 0.25 mg was completed in July 2024. Evaluate for structural cause of breakthrough seizures in known epilepsy.
- ACC-933131 CT head without contrast, "worst HA of life" · judge 5
  > 55-year-old woman with chronic intractable migraine without aura since September 1990 and essential hypertension since July 2008, on naproxen since April 2026. Evaluate for acute intracranial hemorrhage, including subarachnoid hemorrhage.
- ACC-933132 CT head without contrast, "MVC, HA" · judge 4
  > 57-year-old woman with prior concussion without loss of consciousness in April 2019, resolved June 2019, and active essential hypertension. Evaluate for acute intracranial hemorrhage or traumatic brain injury.
- ACC-933133 CT head without contrast, "memory loss" · judge 4
  > 86-year-old man with Alzheimer's disease since November 2022, on donepezil/memantine, and ischemic heart disease since March 2011. Evaluate for structural cause of memory loss, such as infarct, atrophy, hemorrhage or mass.
- ACC-933134 CT angiography chest (PE protocol), "pleuritic CP" · judge 5
  > 82-year-old woman with ischemic heart disease since December 2023, status post coronary artery bypass grafting in February 2024, on clopidogrel. Evaluate for acute pulmonary embolism as the cause of pleuritic chest pain.
- ACC-933135 CT abdomen and pelvis without contrast, "r/o obstruction" · judge 5
  > 78-year-old man with a renal transplant since July 2016 and diabetic kidney disease since February 1993. Evaluate for hydronephrosis or obstruction, including in the transplanted kidney.
- ACC-933136 CT head without contrast, "mechanical fall, HA" · judge 4
  > 76-year-old man with hypertension since May 1972 and ischemic heart disease since January 2013, plus a prior closed hip fracture in May 2021, resolved. Evaluate for acute intracranial hemorrhage or traumatic brain injury.
- ACC-933137 CT chest with IV contrast, "hx breast CA, eval for mets" · judge 5
  > 53-year-old woman with breast cancer diagnosed June 2018, status post breast excision in July 2018, with tamoxifen and palbociclib since completed. Evaluate for metastatic disease in a patient with prior breast cancer.
- ACC-933138 CT abdomen and pelvis with IV contrast, "r/o mets" · judge 4
  > 60-year-old woman with colon malignancy diagnosed March 2018, treated with partial colon resection in April 2018, resolved March 2020; recurrent rectal polyp since March 2018 remains active. Evaluate for metastatic disease from prior colon malignancy.
- ACC-933139 CT abdomen and pelvis with IV contrast, "prostate ca staging" · judge 5
  > 64-year-old man with prostate cancer, prostatectomy October 2024. PSA rose to 6.81 ng/mL before the prostatectomy; outdated, measured October 2024. Evaluate for nodal or distant metastasis in known prostate cancer.
- ACC-933140 CT abdomen and pelvis with IV contrast, "abd pain, hx polyps" · judge 5
  > 60-year-old man with colon polyp diagnosed October 2026 and rectal polypectomy in October 2026, prior appendectomy in March 1985. Evaluate for cause of abdominal pain, including colonic polyp complications or neoplasm.
- ACC-933141 CT angiography chest (PE protocol), "SOB, tachy, hx PE" · judge 4
  > 46-year-old man with prior acute pulmonary embolism, resolved February 2021, and pneumonia, also resolved February 2021. Evaluate for acute pulmonary embolism in a patient with prior PE.
- ACC-933142 CT angiography chest (PE protocol), "r/o PE, known DVT" · judge 5
  > 63-year-old woman with active breast cancer since May 2014 and prior acute deep venous thrombosis since August 2021, resolved August 2021. Evaluate for acute pulmonary embolism in a patient with known DVT.
- ACC-933143 CT chest with IV contrast, "persistent infiltrate" · judge 4
  > 54-year-old woman, never smoked tobacco, with pneumonia and acute pulmonary embolism in January 2021, both resolved, and acute bronchitis in March 2025. Evaluate for cause of persistent pulmonary infiltrate: pneumonia, malignancy, or other.
- ACC-933144 CT chest with IV contrast, "f/u nodule" · judge 5
  > 41-year-old woman, ex-smoker, with pulmonary emphysema since April 2005 and a lung transplant in December 2018. Evaluate pulmonary nodule for interval change in a lung transplant recipient.
- ACC-933145 CT chest with IV contrast, "fever unk source" · judge 4
  > 66-year-old man, ex-smoker, with type 2 diabetes mellitus since November 2017 and ischemic heart disease since October 2016, status post coronary artery bypass grafting in January 2017 via sternotomy. Evaluate for pulmonary source of fever: pneumonia, empyema, abscess, or malignancy.
- ACC-933146 CT chest with IV contrast, "SOB" · judge 4
  > 32-year-old woman, never smoked tobacco, with a past prescription of the combined oral contraceptive Levora (ethinyl estradiol/levonorgestrel) from January 2023, completed. Evaluate for pulmonary embolism, pneumonia, or other cause of dyspnea.
- ACC-933147 CT chest with IV contrast, "f/u nodule" · judge 5
  > 22-year-old woman, ex-smoker. Evaluate known pulmonary nodule for interval change or malignancy.
- ACC-933148 CT abdomen and pelvis with IV contrast, "n/v, abd pain" · judge 4
  > 51-year-old woman with anemia since March 2019 and prediabetes since March 2019, and a completed ibuprofen course last prescribed April 2026. Evaluate for acute abdominal cause of nausea, vomiting and abdominal pain.
- ACC-933149 CT chest with IV contrast, "f/u nodule" · judge 5
  > 66-year-old woman, never smoked tobacco. Evaluate pulmonary nodule for interval growth or suspicious features.
- ACC-933150 CT chest with IV contrast, "abnl CXR" · judge 5
  > 58-year-old woman, ex-smoker, with colon malignancy diagnosed March 2025 (resolved October 2026) and partial colon resection in April 2025. Evaluate for pulmonary metastasis or primary lung lesion explaining abnormal chest radiograph.
- ACC-933151 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 5 · routine lab (fine if abnormal and current)
  > 28-year-old man with anemia since October 2026; hemoglobin fell from 15.7 to 13.6 to 11.1 g/dL, last measured October 2026. Evaluate for acute intra-abdominal cause of pain, such as appendicitis or obstruction.
- ACC-933152 CT head without contrast, "dizziness" · judge 5
  > 53-year-old man with essential hypertension since March 2026 and chronic intractable migraine without aura since October 1995. Evaluate for intracranial hemorrhage, infarct, or mass explaining dizziness.
- ACC-933153 CT chest with IV contrast, "cough x3 wks" · judge 3
  > 55-year-old man, never smoked tobacco, with a portal vein mechanical thrombectomy in April 2025 and on clopidogrel since April 2025; amoxicillin-clavulanate course completed January 2023. Evaluate for pneumonia, lung mass, or other cause of persistent cough.
- ACC-933154 CT head without contrast, "syncope" · judge 4
  > 59-year-old woman with mitral valve regurgitation since November 2010, essential hypertension and type 2 diabetes mellitus since October 2004, and anemia since October 1998. Evaluate for intracranial hemorrhage or structural cause of syncope.
- ACC-933155 CT chest with IV contrast, "cough x3 wks" · judge 4
  > 38-year-old man, never smoked tobacco, with acute viral pharyngitis seen in September 2025. Evaluate for pneumonia, bronchitis, lung mass, or other cause of persistent cough.
- ACC-933156 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 3
  > 76-year-old woman with renal transplant since May 2025 for end-stage renal disease (resolved), ischemic heart disease, and diabetic kidney disease. Liver tests are outdated, last measured November 2023. Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-933157 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 5
  > 36-year-old man. Evaluate for acute intra-abdominal cause of abdominal pain.
- ACC-933158 CT abdomen and pelvis with IV contrast, "ABD PAIN" · judge 3
  > 27-year-old woman with acute infective cystitis in January 2018 and a normal pregnancy admission in March 2020; a combined oral contraceptive prescribed May 2021 is completed. Evaluate for acute intra-abdominal or pelvic cause of abdominal pain.
- ACC-933159 CT head without contrast, "dizziness" · judge 4
  > 65-year-old woman with hypertension since August 1989, type 2 diabetes since December 2007, and ischemic heart disease since February 2023, with coronary angiography in February 2023, on metoprolol. Evaluate for acute intracranial hemorrhage, infarct, or mass causing dizziness.
- ACC-933160 CT abdomen and pelvis with IV contrast, "n/v, abd pain" · judge 5
  > 18-year-old man. Evaluate for acute abdominal pathology causing nausea, vomiting and pain.
