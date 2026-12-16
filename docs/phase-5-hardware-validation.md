# Phase 5 physical adapter acceptance

**Status: not run.** The owner confirmed that the planned OBDLink CX has not yet been purchased. Native emulator/simulator builds and injected protocol tests cannot fill in this record.

## Equipment and setup

- OBDLink CX with its actual firmware and hardware revision recorded below.
- A physical iPhone and a physical Android phone running the DAKZO native development build from the same recorded commit.
- The initial test vehicle: the owner's 2019 Mercedes-Benz A220 4MATIC. Record only the vehicle details needed for the test; do not commit its VIN, customer data, Bluetooth addresses or credentials to the public repository.
- A working DAKZO garage account with `diagnostics:run` permission, initially connected to its configured HTTPS service. A viewer account provides the access-denial check.

Use the native development instructions in [the mobile README](../apps/mobile/README.md). Expo Go does not contain the app's SQLCipher and Bluetooth native dependencies. A physical phone needs a reachable HTTPS API; its own localhost is not the development computer.

Park the vehicle before running this connection-only acceptance. Follow the adapter's installation instructions. Close other applications using the adapter. OBDLink documents a new-bonding window of five minutes after power-on; if pairing is unavailable, follow the manufacturer's power-cycle/pairing guidance and retry explicitly. A pairing dialog may request the manufacturer's legacy PIN `123456`.

## Record the real setup

| Field | iPhone result | Android result |
|---|---|---|
| Date and tester | Pending | Pending |
| Application commit | Pending | Pending |
| Phone model / OS version | Pending | Pending |
| Adapter model / hardware revision | Pending | Pending |
| STN firmware / Bluetooth firmware | Pending | Pending |
| Vehicle model / year / market | Pending | Pending |
| New or existing Bluetooth bond | Pending | Pending |

## Acceptance sequence

| Check | Required observation | iPhone | Android |
|---|---|---|---|
| Permission request | Opening the app/tab alone does not request Bluetooth permission. **Find adapters** starts the permission flow. | Pending | Pending |
| Denial | Denied access produces a readable recovery instruction and no scan. Granting access in OS settings permits an explicitly requested new attempt. | Pending | Pending |
| Bluetooth off | With Bluetooth off, the app reports that state. Turning it on alone starts no scan or connection. | Pending | Pending |
| Discovery | Find the CX, avoid duplicate rows, stop the search manually, and confirm the timed search stops. An empty search remains a truthful empty result. | Pending | Pending |
| First pairing | Select the CX during its pairing window, complete the OS pairing dialog and reach **Adapter ready**. | Pending | Pending |
| Identity | Displayed model, STN chip, hardware revision and firmware agree with the actual CX. An ELM compatibility banner is not treated as model identity. | Pending | Pending |
| Repeated connections | Disconnect and reconnect explicitly five times. Every attempt performs a fresh handshake; no old ready state remains between attempts. | Pending | Pending |
| Removal | Disconnect adapter power during identification and again while ready. The app loses readiness and allows explicit recovery after power returns. | Pending | Pending |
| Radio interruption | Turn Bluetooth off during an active connection. Old identity/readiness clears; turning Bluetooth on does not reconnect automatically. | Pending | Pending |
| Background | Put the app in the background while connected. Return to an interrupted/disconnected state; reconnect explicitly. Temporary pairing dialogs must not cancel their own attempt. | Pending | Pending |
| Cancellation | Cancel a connection/identification attempt. A delayed callback must not restore readiness or attach an old connection. | Pending | Pending |
| Account and garage | Switch garage or sign out while connected. The connection closes and the prior device selection clears. A viewer cannot initiate a connection. | Pending | Pending |
| Offline account | After a valid online sign-in, disable internet while leaving Bluetooth on. Local adapter connection works within the known session lease. No garage drafts upload as a side effect. | Pending | Pending |
| Expiry | Confirm that session expiry removes adapter access and readiness. Reauthentication requires a new explicit connection. | Pending | Pending |
| Competing application | If another app holds the CX, DAKZO reports a bounded failure. After the other app releases it, an explicit attempt can succeed. | Pending | Pending |
| Languages | Read the idle, connecting, failure and ready screens in English, French and Arabic. Technical identifiers remain readable in Arabic. | Pending | Pending |

## Evidence and completion

Retain screenshots or a short recording of discovery, identity, interrupted connection and recovery together with the setup table. Keep personal data outside the public repository. A pass requires real observations on both platforms; do not replace them with the fictional native CI fixture or a protocol fake.

Record any firmware-specific ATZ reset or pairing behavior. If initialization resets the BLE link, fails to return its prompt, or reports different identification formats, retain the observed behavior and correct the supported profile before claiming a pass. A documented profile alone does not resolve these physical uncertainties.

When all required checks pass, update the current implementation status with the verified configuration, then mark Phase 5 complete and regenerate the progress bar. Actual vehicle diagnostic requests, readings, fault clearing and coding are outside this connection-only checklist.

Source: [OBDLink CX developer notes](https://support.obdlink.com/support/solutions/articles/43000746707-obdlink-cx-adapter-notes).
