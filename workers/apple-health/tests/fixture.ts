// A made-up Apple Health export with one of everything the worker maps, and the traps of real
// ones: a broken DTD, a repeated attribute, Correlations and workout-nested Records that repeat
// top-level ones, sleep spread through the file, and types and units the layer does not take.
export const WATCH_NAME = "Test Watch";
export const PHONE_NAME = "Test Phone";

const watch =
  "&lt;&lt;HKDevice: 0x282a45810&gt;, name:Apple Watch, manufacturer:Apple Inc., model:Watch, hardware:Watch6,2, software:7.2&gt;";
const phone =
  // check-public: allow-next-line a made-up HKDevice string in Apple's format, no machine
  "&lt;&lt;HKDevice: 0x281d99900&gt;, name:iPhone, manufacturer:Apple Inc., model:iPhone, hardware:iPhone12,1, software:14.2, creation date:2020-11-01 10:00:00 -0600&gt;";

const zone = (name: string) =>
  `<MetadataEntry key="HKTimeZone" value="${name}"/>`;

const record = (
  type: string,
  unit: string | undefined,
  value: string,
  start: string,
  end = start,
  options: { source?: string; device?: string; children?: string } = {}
) => {
  const source = options.source ?? WATCH_NAME;
  const device = options.device ?? (source === WATCH_NAME ? watch : undefined);
  const attributes = [
    `type="${type}"`,
    `sourceName="${source}"`,
    `sourceVersion="10.1"`,
    device === undefined ? "" : `device="${device}"`,
    unit === undefined ? "" : `unit="${unit}"`,
    `creationDate="${end}"`,
    `startDate="${start}"`,
    `endDate="${end}"`,
    `value="${value}"`,
  ]
    .filter((part) => part !== "")
    .join(" ");
  return options.children === undefined
    ? `<Record ${attributes}/>`
    : `<Record ${attributes}>${options.children}</Record>`;
};

const q = (name: string) => `HKQuantityTypeIdentifier${name}`;
const SLEEP = "HKCategoryTypeIdentifierSleepAnalysis";
const stage = (name: string) => `HKCategoryValueSleepAnalysis${name}`;
const AT = "2024-03-10 08:00:00 -0600";
const UNTIL = "2024-03-10 08:10:00 -0600";

const sleep = (
  value: string,
  start: string,
  end: string,
  source = WATCH_NAME
) =>
  record(SLEEP, undefined, stage(value), start, end, {
    children: zone("America/Chicago"),
    source,
  });

export const exportXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 17 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord|Audiogram|VisionPrescription)*)>
<!ATTLIST HealthData
  locale CDATA #REQUIRED
>
<!ATTLIST WorkoutStatistics
  startDate CDATA #REQUIRED
  startDate CDATA #REQUIRED
>
<!ELEMENT Broken (#PCDATA|
]>
<HealthData locale="en_US">
 <ExportDate value="2026-12-01 10:00:00 -0600"/>
 <Me HKCharacteristicTypeIdentifierDateOfBirth="1990-01-01" HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet" HKCharacteristicTypeIdentifierBloodType="HKBloodTypeNotSet" HKCharacteristicTypeIdentifierFitzpatrickSkinType="HKFitzpatrickSkinTypeNotSet" HKCharacteristicTypeIdentifierCardioFitnessMedicationsUse="None"/>
 ${record(q("StepCount"), "count", "120", AT, UNTIL, { children: zone("America/Chicago") })}
 ${record(q("StepCount"), "count", "130", AT, UNTIL, { device: phone, source: PHONE_NAME })}
 ${record(q("BodyMass"), "kg", "72.5", AT, AT, { source: "Scale" })}
 ${record(q("BodyMass"), "lb", "160", "2024-03-11 08:00:00 -0600", undefined, { source: "Scale" })}
 ${record(q("BodyMass"), "oz", "2560", "2024-03-12 08:00:00 -0600", undefined, { source: "Scale" })}
 ${record(q("DistanceWalkingRunning"), "km", "1.2", AT, UNTIL)}
 ${record(q("DistanceWalkingRunning"), "mi", "0.75", AT, UNTIL, { device: phone, source: PHONE_NAME })}
 ${record(q("FlightsClimbed"), "count", "3", AT, UNTIL)}
 ${record(q("ActiveEnergyBurned"), "kJ", "418.4", AT, UNTIL)}
 ${record(q("ActiveEnergyBurned"), "kcal", "50", AT, UNTIL, { device: phone, source: PHONE_NAME })}
 ${record(q("BasalEnergyBurned"), "Cal", "1500", AT, UNTIL)}
 ${sleep("InBed", "2024-03-12 22:50:00 -0600", "2024-03-13 06:00:00 -0600")}
 ${sleep("AsleepCore", "2024-03-10 23:00:00 -0600", "2024-03-11 01:00:00 -0600")}
 ${sleep("AsleepDeep", "2024-03-11 01:00:00 -0600", "2024-03-11 02:00:00 -0600")}
 ${record(q("AppleExerciseTime"), "min", "30", AT, UNTIL)}
 ${record(q("HeartRate"), "count/min", "72", AT, AT, { children: '<MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="0"/>' })}
 ${record(q("RestingHeartRate"), "count/min", "55", AT)}
 ${record(q("WalkingHeartRateAverage"), "count/min", "95", AT)}
 ${record(q("HeartRateVariabilitySDNN"), "ms", "45", AT, UNTIL, { children: '<HeartRateVariabilityMetadataList><InstantaneousBeatsPerMinute bpm="70" time="8:00:01.00 AM"/></HeartRateVariabilityMetadataList>' })}
 ${record(q("OxygenSaturation"), "%", "0.96", AT)}
 ${record(q("RespiratoryRate"), "count/min", "14", AT)}
 ${record(q("BodyFatPercentage"), "%", "0.21", AT, AT, { source: "Scale" })}
 ${record(q("LeanBodyMass"), "kg", "57", AT, AT, { source: "Scale" })}
 ${record(q("Height"), "cm", "180", AT, AT, { device: phone, source: PHONE_NAME })}
 ${record(q("BodyTemperature"), "degC", "36.8", AT, AT, { source: "Thermometer" })}
 ${record(q("AppleSleepingWristTemperature"), "degF", "96.5", AT, UNTIL)}
 ${record(q("VO2Max"), "mL/min·kg", "45.2", AT)}
 ${record(q("BloodPressureSystolic"), "mmHg", "120", AT, AT, { source: "Cuff" })}
 ${record(q("BloodPressureDiastolic"), "mmHg", "80", AT, AT, { source: "Cuff" })}
 ${record(q("BloodGlucose"), "mg/dL", "95", AT, AT, { source: "Meter" })}
 ${record("HKCategoryTypeIdentifierMindfulSession", undefined, "HKCategoryValueNotApplicable", AT, UNTIL)}
 ${record(q("DietaryWater"), "mL", "250", AT, AT, { source: "Water" })}
 <Correlation type="HKCorrelationTypeIdentifierBloodPressure" sourceName="Cuff" sourceVersion="1" creationDate="${AT}" startDate="${AT}" endDate="${AT}">
  ${record(q("BloodPressureSystolic"), "mmHg", "120", AT, AT, { source: "Cuff" })}
  ${record(q("BloodPressureDiastolic"), "mmHg", "80", AT, AT, { source: "Cuff" })}
 </Correlation>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="5.19412346680959" durationUnit="min" totalDistance="0.4971749504535062" totalDistanceUnit="mi" totalEnergyBurned="48.74499999999999" totalEnergyBurnedUnit="kcal" sourceName="${WATCH_NAME}" sourceVersion="3.1" device="${watch}" creationDate="2016-11-14 07:33:49 -0700" startDate="2016-11-14 07:25:41 -0700" endDate="2016-11-14 07:30:52 -0700">
  ${zone("America/Los_Angeles")}
  <WorkoutEvent type="HKWorkoutEventTypePause" date="2016-11-14 07:27:00 -0700"/>
  ${record(q("HeartRate"), "count/min", "150", "2016-11-14 07:26:00 -0700")}
 </Workout>
 <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="31.6" durationUnit="min" sourceName="${WATCH_NAME}" sourceVersion="11.1" device="${watch}" creationDate="2025-05-26 15:26:00 +1100" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100">
  ${zone("Australia/Sydney")}
  <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="2025-05-26 14:53:59 +1100" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100" average="148.665" minimum="112" maximum="171" unit="count/min"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100" sum="1313.89" unit="kJ"/>
  <WorkoutStatistics type="HKQuantityTypeIdentifierDistanceWalkingRunning" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100" sum="2.5" unit="km"/>
  <WorkoutActivity uuid="A1" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100" duration="31.6" durationUnit="min">
   <WorkoutEvent type="HKWorkoutEventTypeSegment" date="2025-05-26 15:00:00 +1100" duration="5" durationUnit="min"/>
   <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="2025-05-26 14:53:59 +1100" endDate="2025-05-26 15:25:36 +1100" average="150" minimum="110" maximum="170" unit="count/min"/>
  </WorkoutActivity>
 </Workout>
 <ActivitySummary dateComponents="2016-11-15" activeEnergyBurned="590.252" activeEnergyBurnedGoal="630" activeEnergyBurnedUnit="kcal" appleExerciseTime="68" appleExerciseTimeGoal="30" appleStandHours="13" appleStandHoursGoal="12"/>
 <ClinicalRecord type="HKClinicalTypeIdentifierLabResultRecord" identifier="x" sourceName="Clinic" sourceURL="clinical-records/x.json" fhirVersion="4.0.1" receivedDate="${AT}" resourceFilePath="/clinical-records/x.json"/>
 <Audiogram type="HKDataTypeIdentifierAudiogram" sourceName="Hearing Test" sourceVersion="1" creationDate="${AT}" startDate="${AT}" endDate="${AT}">
  <SensitivityPoint frequencyValue="500" frequencyUnit="Hz" leftEarValue="15" leftEarUnit="dBHL" leftEarMasked="false" rightEarValue="20" rightEarUnit="dBHL" rightEarMasked="false"/>
  <SensitivityPoint frequencyValue="1000" frequencyUnit="Hz" leftEarValue="10" leftEarUnit="dBHL" rightEarValue="25" rightEarUnit="dBHL"/>
 </Audiogram>
 <VisionPrescription type="HKVisionPrescriptionTypeGlasses" dateIssued="2024-01-05 10:00:00 -0600" expirationDate="2026-01-05 10:00:00 -0600">
  <RightEye sphere="-1.25" sphereUnit="D" cylinder="-0.5" cylinderUnit="D" axis="90" axisUnit="deg"/>
  <LeftEye sphere="-1.5" sphereUnit="D"/>
 </VisionPrescription>
 ${sleep("AsleepREM", "2024-03-11 02:00:00 -0600", "2024-03-11 03:00:00 -0600")}
 ${sleep("Awake", "2024-03-11 03:00:00 -0600", "2024-03-11 03:10:00 -0600")}
 ${sleep("AsleepCore", "2024-03-11 03:10:00 -0600", "2024-03-11 06:30:00 -0600")}
 ${sleep("AsleepUnspecified", "2024-03-12 23:00:00 -0600", "2024-03-13 05:50:00 -0600")}
 ${sleep("Asleep", "2024-03-10 23:30:00 -0600", "2024-03-11 06:00:00 -0600", PHONE_NAME)}
 ${sleep("InBed", "2024-03-10 22:50:00 -0600", "2024-03-11 06:35:00 -0600")}
</HealthData>
`;

/** Top-level Records, Workouts and ActivitySummaries in the export. */
export const TOP_LEVEL = 41;
