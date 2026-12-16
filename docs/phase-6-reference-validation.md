# Phase 6 physical and reference-tool validation

**Status: not performed. No vehicle configurations are physically qualified.** The owner has not yet purchased the adapter. Automated fixtures demonstrate software behavior; they do not establish adapter authenticity, radio reliability, vehicle compatibility or agreement with a reference scanner.

This is a manual procedure and evidence template. It does not execute vehicle commands, authorize additional diagnostic services, or change the coverage displayed by the product.

## What a completed case establishes

A case compares DAKZO Auto's bounded, read-only **standard emissions** capture with a separately identified reference scanner on one exact vehicle, adapter, phone and software configuration. It covers only the services and parameters actually observed in that case. It does not qualify an entire manufacturer, a 2013–2027 model-year range, manufacturer-specific modules, radar, ABS, airbags, TPMS, fault clearing, actuator tests or coding.

The implemented software behavior is defined in:

- [Capture scope and completion boundary](phase-6-diagnostics.md).
- [Versioned capture contracts](../packages/core/src/obd-contracts.ts).
- [CAN/ISO-TP decoder](../packages/core/src/obd-codec.ts), [reviewed parameter catalog](../packages/core/src/obd-catalog.ts) and [per-ECU summaries](../packages/core/src/obd-summary.ts).
- [Finite capture engine](../apps/mobile/src/diagnostics/engine.ts) and [foreground capture controller](../apps/mobile/src/diagnostics/controller.ts).
- [Account-scoped retention](../apps/mobile/src/storage/store.ts) and [separate data upload](../apps/mobile/src/mobile-controller.ts).

## Register the exact configuration

Create a case in a qualification/test garage before starting. Keep the original saved capture and reference export together. Store the full VIN and customer information in private workshop records. Use a redacted case identifier in this public repository and in screenshots intended for issue reports.

| Field | Value to record |
| --- | --- |
| Case identifier and date | Unique case ID; timestamps with timezone |
| Vehicle | Make, model, model year, market, engine, fuel type and transmission |
| Identity | VIN verified against the physical vehicle; workshop vehicle record ID |
| Vehicle software | ECU identifiers and software/calibration versions if the reference tool exposes them |
| Vehicle condition | Ignition/engine state, relevant existing warning lamps and fault conditions, temperature and other changing conditions relevant to the readings |
| Adapter | Exact physical model; identifying label/serial reference retained privately; reported manufacturer, firmware, Bluetooth firmware, chip and hardware revision |
| Connection profile | Explicit 11-bit/29-bit and 500/250 kbit/s choice; where the protocol was confirmed |
| Phone | Manufacturer, model, OS version, app permissions and Bluetooth state |
| DAKZO build | Application version, build number, Git commit, capture schema/profile version; production capture source must be `vehicle` |
| Reference tool | Manufacturer/product, adapter, software version, data-package version and selected standard OBD mode |
| Garage context | Test garage ID, actor role, selected vehicle and optional matching job |
| Evidence | DAKZO capture ID, reference export ID, screenshots/log references and comparison worksheet |

Create a new case for another phone platform, adapter firmware, vehicle configuration or protocol. A matching make/model label alone does not make two cases equivalent.

## Prepare a comparable observation

1. Use the normal mobile build with no fixture channel and the normal server with diagnostic fixtures disabled. Record the exact build before any measurements.
2. Verify the selected workshop vehicle against the physical vehicle. Confirm the optional job belongs to that vehicle. Do not overwrite the stored VIN to hide a mismatch.
3. Connect the adapter through the Adapter screen. Record the reported identity and the visible physical hardware. Reported identity by itself is not proof of authenticity or qualification.
4. Confirm the appropriate protocol from vehicle/service information or the reference tool, then select that exact profile. Do not infer protocol support from a missing response.
5. Keep the vehicle stationary, with its condition and ignition/engine state appropriate for the reference procedure. Keep DAKZO in the foreground. Avoid changes to engine state, loads, faults or ignition between the paired observations unless the case explicitly records them.
6. Read the standard emissions data with the reference tool and retain its timestamped export or screenshots. Disconnect it before connecting DAKZO unless the test setup explicitly documents a supported, noninterfering arrangement.
7. Start one DAKZO capture explicitly. Retain its source, protocol, capture outcome, any interruption issue, per-query times, ECU identifiers, selected VIN and reported VINs. Do not substitute a simulator demonstration for this step.
8. If readings change appreciably during sequential tool use, repeat the pair under a stable, documented condition. Do not average away a disagreement in ECU identity, units, service status or fault codes.

## Compare the evidence

Evaluate each ECU separately. If the reference tool combines ECUs or omits their identities, record that limitation; it cannot substantiate a complete per-ECU comparison. Preserve stored, pending and permanent groups as separate observations, including the same code appearing in different groups or ECUs.

| Area | Required comparison | How to record an absence or difference |
| --- | --- | --- |
| Protocol and ECU attribution | Selected profile, responding ECU identifiers and which ECU supplies each value | Unmapped or ambiguous identities remain inconclusive |
| Supported parameters | Service and page, supported PID bitmap/list, observed requests | A PID bitmap is an ECU observation, not a vehicle qualification |
| Current data | PID, decoded value, unit, ECU and sample time | Distinguish unrequested, unsupported, no response, malformed response and valid numeric zero |
| Warning lamp/count | Reported lamp state and ECU-reported stored-code count | Keep the monitor count separate from the code-list result and explain any discrepancy |
| Stored codes | Each code from service `03`, attributed to the ECU | Only a valid positive empty response supports “no codes in this group” |
| Pending codes | Each code from service `07`, attributed to the ECU | Lack of a response is not an empty group |
| Permanent codes | Each code from service `0A`, attributed to the ECU | Record unavailable/unsupported behavior explicitly; do not infer that every vehicle supports the service |
| VIN | Physical/selected VIN and all ECU-reported VINs | Missing, conflicting and mismatched VINs remain visible; no automatic vehicle relinking |
| Freeze frame 0 | Trigger code, ECU, frame number, PID, value and unit | A zero trigger means no stored frame; readings must not be presented as a valid frame in that case |
| Negative response | Service, ECU, negative response code and pending status | Preserve the rejection or pending outcome; do not replace it with zero or an empty fault list |
| Unknown fault meaning | The original code and its service/ECU | An absent catalog definition stays unknown; do not invent a component diagnosis |
| Capture outcome | Complete/partial/interrupted/failed and saved evidence prefix | “Capture completed” describes execution and is not a vehicle-health verdict |

Use exact agreement for stable identifiers, protocol selection, units, known static codes and response classifications. For dynamic numeric values, define the tolerance **before accepting the result**, using the parameter resolution in the decoder and the measured change between sample times. Record the two values, their timestamps, proposed tolerance and explanation. Do not apply a universal percentage to RPM, temperatures, percentages and voltage.

A test vehicle that reports no codes can validate the positive-empty path. It cannot establish that nonempty code decoding or a populated freeze frame agrees with a reference tool. Use an existing appropriate vehicle condition for those cases; do not create faults merely to populate the worksheet. Mark unobserved cases pending and retain software-fixture coverage separately.

## Capture lifecycle and saved evidence

Run the following in the test garage. Begin a new explicit capture for each case; reopening a saved record must never resume one.

| Case | Expected visible and retained behavior |
| --- | --- |
| Normal finite capture | The request sequence finishes; the result retains its adapter/profile/vehicle metadata and per-query times |
| User stops capture | Capture stops; the durable evidence prefix remains; the UI shows the interruption and does not announce zero faults |
| App backgrounds | Commands stop; any retained prefix is marked interrupted; returning to the app requires a new explicit capture |
| Bluetooth/device disconnects | Capture stops with a connection outcome; no reconnect or command replay begins from a saved record |
| Process ends and app restarts | Previously running local captures reopen as interrupted; saved terminal evidence is unchanged |
| No internet, Bluetooth available | Local capture and history remain usable while offline access is valid; upload waits for connection |
| Garage/account/role changes | Old-scope evidence disappears from the current view and commands stop; a viewer can review allowed history but cannot capture or upload |
| Recorded VIN differs | The identity warning remains visible in native and web views; the workshop vehicle record is unchanged |
| Reopen history | Per-ECU groups, timestamps, frame status and provenance match the retained capture; no commands are sent |

The malformed-frame, overflow, forbidden-command and synthetic negative-response cases belong in the isolated software test harness. Do not inject those frames into a customer vehicle to satisfy this checklist.

## Explicit sharing and browser review

1. While a terminal local result is selected, use **Upload saved result**. Confirm that the action shares the existing capture without communicating with the vehicle. Adapter reconnection is not a prerequisite for sharing a saved result.
2. Confirm the garage, vehicle, optional job, captured-by attribution and receipt time in the returned server record. Compare the saved capture before and after upload; the observation must not change.
3. In an isolated test setup, exercise an interrupted HTTP response where the server may have accepted the upload. The UI must show uncertain confirmation. Retrying the same saved upload must confirm a single server record using the same operation identity.
4. Verify the normal server rejects fixture uploads. A record created by an explicitly enabled isolated test server must retain its fixture banner everywhere it is viewed.
5. Sign into the web dashboard with an authorized account and open Diagnostics. Select the vehicle, open the result and compare it with the native view. The browser presents saved results only.
6. Change the garage/account or reduce its permissions while a request is delayed. Confirm the former scope's result is not displayed by the new scope. Check that a viewer can read shared results and that denied reads do not leave old result details visible.
7. Check pagination on the web. Native refresh fetches up to the newest 1,000 shared captures per explicit refresh, retains existing local captures, and points users to web pagination for older shared records. This limit is not a deletion policy or a promise that every historical shared record has been downloaded.
8. Review the selection, errors, history, identity warnings, fault groups, readings and coverage text in English, French and Arabic. Check Arabic layout and the direction of VINs, ECU identifiers, codes, protocols and numerical units.

## Record the decision

Use one row per observed service/ECU or lifecycle case. Keep unsupported observations and unexecuted cases distinct from passed tests.

| Case/ECU/service | DAKZO evidence | Reference evidence | Expected tolerance or classification | Actual difference | Result |
| --- | --- | --- | --- | --- | --- |
| Pending physical execution | — | — | — | — | Not tested |

Allowed results are **pass**, **fail**, **unsupported as observed**, **inconclusive**, and **not tested**. Attach a concise explanation for every non-pass result, without converting “unsupported as observed” into a claim about every vehicle of that model.

The recorded decision must include the tested configuration, Git commit, tested functions, remaining limitations and reviewer/date. A failed or inconclusive comparison keeps the affected capability unqualified. A fixture pass never substitutes for the physical comparison.

At present, the product intentionally reports **physical qualification: not tested** and **0 qualified configurations**. Uploading a result, receiving a supported-PID bitmap or filling out this worksheet does not change those facts automatically. Any future qualification claim requires a deliberate, versioned update tied to the exact evidence and configuration. The Phase 6 physical/reference completion gate remains pending until that evidence exists.
