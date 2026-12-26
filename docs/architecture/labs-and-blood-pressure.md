# Labs and blood pressure

Status: **built, not deployed** (2026-12-25). Asked for by the owner as the first
step of a longevity plan. Scope is lab photo entry, blood pressure logging, and
trends for both. Fitness tests, illness cost, prevention and an overall
longevity page are out of scope.

## What the person gets

- **Blood pressure:** log a sitting in a few seconds, by hand or by voice, and
  see the 7-day average rather than react to one number.
- **Labs:** photograph a report, check what Athena read against the paper, save
  it, and see each marker over the years.

Both are private to the person, like the symptom log: adult-only, own rows only,
never in the family's shared health watch.

## Rules that shape the design

1. **Nothing read from a photo is saved until the person taps Save.** A misread
   decimal in a lab result is worse than no result. This differs from food
   photos, which log straight away.
2. **The photo is never stored**, and neither is an unsaved draft. The draft
   lives in the browser only.
3. **Athena reports; she doesn't diagnose.** No medication advice and no guess
   at a cause. Lab ranges are the ones printed on that report, not "optimal"
   longevity ranges.
4. **One blood pressure reading never gets a category.** Only an average does.
   The exception is the very-high warning below.
5. **Only reminders they set up.** The one notification is "Measure for a week"
   (below), at the times the person picks. Initiative is protected and this
   doesn't touch it.

## Blood pressure

### Logging

**Health → Blood pressure → Log.** Fields: top number, bottom number, pulse
(optional), and time (defaults to now). **Add second reading** adds another row,
because two readings a minute apart are the usual home method. Arm and a note sit
under **More**. Readings saved together form one sitting.

Accepted: systolic 60–260, diastolic 30–160, systolic above diastolic, pulse
25–240. Anything else is refused with the reason, never clamped.

By voice: "log my blood pressure, 118 over 76, pulse 58."

### Measure for a week

Owner, 2026-12-25. Seven days, morning and evening, two readings each time.
`services/pressureWeek.js`, `blood_pressure_week` (0142), `BpWeek.tsx`.

- The table holds only the plan. A session is done when a sitting is logged in
  its half of the day, split midway between the two times, so readings from the
  guide, the form and chat all count.
- It starts today while there's still a morning to measure, otherwise tomorrow,
  and ends on the seventh evening whatever was missed.
- One notification per session, to that person only, none if it's already
  measured. Each books its own wake-up through `reminderWakeups`.
- The guide saves the first reading at once and adds the second to the same
  sitting, so the very-high words appear right after the first.
- A push carries a `url`; since this build the phone opens it
  (`OpenPageActivity`), which health watch checks use too.

### Averages and categories

- Average the readings within a sitting, then average the sittings. A sitting
  with three readings doesn't outweigh one with a single reading.
- The headline is the last 7 days. It needs sittings on at least 3 different
  days; until then the card says "2 of 3 days" and shows the latest sitting.
- The category uses the American Heart Association bands, applied to the average:

| Category | Systolic | | Diastolic |
|---|---|---|---|
| Normal | under 120 | and | under 80 |
| Elevated | 120–129 | and | under 80 |
| Stage 1 range | 130–139 | or | 80–89 |
| Stage 2 range | 140 or more | or | 90 or more |

The wording is "your average is in the stage 1 range", never "you have
hypertension".

### Very high readings

At 180 or more systolic, or 120 or more diastolic, the reading is saved and the
screen immediately shows fixed text, written in code and never by a model:

> That's very high. Rest for a minute and measure again. If it's still this high,
> contact your doctor today. Call 911 now if you have chest pain, shortness of
> breath, back pain, numbness or weakness, a change in vision, or trouble
> speaking.

The chat and voice action returns the same text. Check the bands and this wording
against the current AHA guidance when building.

### Trend page: `/health/blood-pressure`

- 30 days, 90 days or 1 year. Each sitting is a pair of dots, with a 7-day
  average line for each number.
- This period's average beside the previous one, and morning beside evening.
- History with edit, remove and Undo, as on the Symptoms page.

## Labs

### Photo flow

1. **Health → Labs → Add results → Take or choose photos.** Up to 6 pages.
   Screenshots of a patient portal work too. The screen suggests cropping out the
   name and address.
2. Each page goes through the existing `vision` task separately, so one blurry
   page can fail and be retaken alone. The model copies what's printed: test name,
   value, unit, reference range, flag, confidence, plus the collection date, lab
   name and whether it was fasting.
3. Code validates every row and matches it to the marker catalog.
4. **The check sheet.** One row per result: printed name, value, unit and range,
   all editable. Rows that need a look come first, each with its reason. The photo
   stays visible beside the rows (above them on a phone) for comparison.
5. **Save 14 results.** Nothing has been written before this tap.

A row is marked "check this" when:

- the reader wasn't highly confident;
- the value isn't a number, or is outside the catalog's plausible limits;
- the unit is missing, or isn't one the catalog knows for that marker;
- the printed flag disagrees with the printed range;
- two pages give different values for the same marker;
- it's over three times, or under a third of, the person's last value, which is
  how a slipped decimal looks.

A marked row must be corrected, confirmed or unticked before Save works. The
collection date is always required and is never assumed to be today.

**Someone else's report.** The model also reports the patient name so the sheet
can say "This report says *Name*. Is it yours?" when it doesn't match the
profile. The name isn't saved.

**A page may carry no name or lab.** Pages in one upload are treated as one report
when their collection date, or accession number, matches; otherwise the sheet asks.
The accession number is used for that and not saved.

**Tests outside the catalog** are listed but unticked, so an unexpected or
sensitive result is kept only by choice. They keep their printed name.

**Duplicates.** If that date already has the same markers and values, the sheet
says so and leaves those rows unticked.

Typing results in by hand uses the same sheet, starting empty.

### Marker catalog

A code file, `labMarkers.js`: id, name, aliases, group, canonical unit,
conversions and plausible limits. Adding a marker needs no migration.

| Group | Markers |
|---|---|
| Arteries | ApoB, Lp(a), LDL, HDL, non-HDL, total cholesterol, triglycerides, VLDL, cholesterol/HDL ratio, hs-CRP |
| Metabolism | A1c, glucose, insulin, uric acid |
| Kidney | Creatinine, eGFR, cystatin C, BUN, BUN/creatinine ratio, urine albumin/creatinine ratio |
| Liver | ALT, AST, GGT, ALP, bilirubin, albumin, total protein, globulin, albumin/globulin ratio |
| Blood | Hemoglobin, hematocrit, white cells, platelets, MCV, RDW |
| Other | TSH, free T4, vitamin D, B12, ferritin, sodium, potassium, chloride, CO2, calcium, testosterone |

Details that would otherwise corrupt a trend:

- **Lp(a)** in mg/dL and in nmol/L are two separate series. There's no sound
  conversion between them.
- **LDL** calculated and LDL direct are kept apart.
- **Glucose** keeps its fasting status. "Unknown" is never treated as fasting.
- **Fasting can be printed twice and disagree:** a header saying "Not Recorded"
  above a line giving the hours fasted. A stated number of hours wins, and the
  sheet shows it to confirm. Store the hours (`fasting_hours`), not only yes/no.
- **One-sided ranges** ("<201", ">60") fill only `ref_high` or `ref_low`. Some
  tests print a unit and no range; those get no band and no out-of-range label.
- **Ratios have no unit**, whatever the report prints beside them.
- **"<0.3" and ">60"** keep their sign. They're drawn as open dots at the limit
  and left out of change calculations.

### Trend page: `/health/labs`

- Markers grouped as above: latest value, date, printed range, change since the
  previous result, and a sparkline from two results on.
- Tapping one opens its chart. The shaded band is each report's own range, so it
  can step when the lab changes.
- Out of range reads "above this lab's range", in words as well as color.
- The change is stated as a number, without "better" or "worse". Two results
  aren't a trend.
- **Reports** lists each report by date, to edit or remove as a whole.

## Data

Migration `0141_labs_and_blood_pressure` (check the next free number first).
Every table also has `uuid`, `profile_id`, `source` (`manual`, `photo` or
`chat`), timestamps and `deleted_at`.

| Table | Columns |
|---|---|
| `blood_pressure_reading` | `sitting_uuid`, `taken_on`, `taken_time`, `systolic`, `diastolic`, `pulse`, `arm`, `notes` |
| `lab_report` | `collected_on`, `lab_name`, `fasting` and `fasting_hours` (NULL = unknown), `notes` |
| `lab_result` | `report_id`, `marker` (NULL = outside the catalog), `printed_name`, `comparator`, `value`, `unit`, `printed_value`, `printed_unit`, `ref_low`, `ref_high`, `flag` |

`value` and the range are in the canonical unit. The printed value and unit are
kept too, so a wrong conversion can be found and repaired. Dates are the person's
local dates, like `symptom_log`. Values are plain columns, not encrypted ones, to
match the symptom and food logs.

A report and its results save in one transaction.

## Backend

Under `/api/v1/dashboard/health`:

| Route | Purpose |
|---|---|
| `GET, POST /blood-pressure` | History with averages; log a sitting |
| `PATCH, DELETE /blood-pressure/:uuid` | Change or remove a sitting |
| `GET, POST /labs` | Reports and series; save a checked report |
| `POST /labs/scan` | Read one page. Returns a draft, writes nothing. 8 MB limit |
| `PUT, DELETE /labs/:uuid` | Change or remove a report |
| `POST /labs/:uuid/restore` | Undo a removed report |

- Services: `bloodPressure.js`, `labResults.js`, `labScan.js`, `labMarkers.js`.
- Every route uses `requireAdultActor` and the caller's own profile id.
- `/labs/scan` also requires the family's `health_data` consent, because it sends
  the page to a model.
- `POST /labs` validates everything again. The draft that comes back from the
  browser is untrusted.
- No lab value, patient name or model reply goes into a log line.

**Where the photo goes.** `vision` tries a local model when one is available and
otherwise uses the hosted one (Gemini). The scan screen says so in one line
before the first photo.

## Chat and voice

Athena reads both through a `buildContext` like the symptom log's: only when the
message is about them, only for adults, and marked private so she doesn't raise
them in front of others. She gets the 7-day average, the last few sittings, and
the latest and previous value per marker.

The numbers shouldn't also become memories, where a stale "ApoB is 95" would
outlive the next test. Memory extraction gets a rule to skip lab values and blood
pressure readings.

| Action | Does |
|---|---|
| `log_blood_pressure` | Log a sitting |
| `update_blood_pressure`, `remove_blood_pressure` | Fix or remove one |
| `add_lab_result` | Add one result the person says, with its date |
| `update_lab_result`, `remove_lab_result` | Fix or remove one |

All use `jsonParams` and **always ask**; none can be given a standing approval.
"118" and "180" sound alike, so the card is the check. The action layer is
protected, so these need the owner's go-ahead at build time.

The photo flow doesn't go through an action. The person's Save is the write, and
a whole lab panel isn't copied into the action table.

## Companion

- Two cards on the Health page after Symptoms, **Blood pressure** and **Labs**,
  using the existing `hp-panel` style. Nothing new on Home.
- Reuse `Drawer`, `downscale()` (check that small print survives 1600 px), the
  bill scanner's check-sheet pattern, and Symptoms' history and Undo.
- **The Health page's `LineChart` can't be reused as is.** It spaces points evenly
  and rounds its axis to whole numbers, so labs months apart would look regular and
  an A1c moving from 5.2 to 5.5 would look flat. Add a `HealthTrendChart` with a
  true time axis, decimal steps, a range band and up to two series.

## Build order

1. **Blood pressure**, complete: table, page, card, chart, actions.
2. **Labs by hand:** catalog, check sheet, trends, actions.
3. **Lab photos**, filling the same check sheet.

Each phase ships its capability file (`blood-pressure.md`, `labs.md`) and
`LEDGER.md` line. Deploy the migration first, then core_api, then companion. The
phone needs a new APK to show it.

## Tests that matter most

- A scan writes nothing. Save refuses unchecked rows, a missing date and values
  altered into something invalid.
- One profile can't read or change another's rows; a child account gets nothing.
- Unit conversions, both ways, by hand-worked example. Lp(a) units never mix.
- `<` and `>` values survive a save and stay out of change calculations.
- Averages with uneven sittings; the 3-day minimum; every category edge
  (119/79, 120/79, 129/80, 130/79, 139/89, 140/89).
- The very-high text appears at 180 and at 120, on screen and through the action.

Before calling photo entry done, test it on at least five real reports from
different labs, comparing every value by eye. Until then its status is `partial`.

## Left out for now

PDF upload, reading a cuff's display from a photo, Bluetooth cuffs, importing from
a patient portal, reminders to measure or retest, personal targets, and children's
results.
