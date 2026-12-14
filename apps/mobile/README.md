# DAKZO Auto mobile starter

The Expo application provides a reviewable mobile shell for the first DAKZO Auto design. All customers, jobs, values and diagnostic results in this starter are fictional demonstration data.

## Included

- Home, Vehicles, Diagnose and Jobs screens.
- English, Arabic and French interface text.
- Immediate Arabic text direction and mirrored row/navigation layouts.
- A simulated scan through the shared `@dakzo/core` adapter interface.
- Sample job-stage changes and localized USD presentation.
- Visible disclosure that no vehicle is connected or modified.

The sample state lasts for the current application session. Authentication, production storage and automatic record synchronization are still to be implemented.

## Run from the repository root

Install the workspace dependencies once from the repository root. Then run the mobile workspace.

```sh
npm install
npm run start --workspace @dakzo/mobile
```

The starter can be opened on a compatible Expo development environment. A native iOS simulator requires macOS and Xcode. Physical iPhone and Android testing is needed to verify layout, accessibility and actual device behavior.

## Dependency baseline

The initial dependency versions follow the official `expo-template-blank-typescript` version `58.0.39`, retrieved on 14 December 2026. The template specifies Expo `~58.1.3`, React `19.3.0`, React Native `0.88.2` and Expo Status Bar `~58.0.6`. The root workspace lockfile records the resolved versions.

See the [Expo monorepo documentation](https://docs.expo.dev/guides/monorepos/) for the workspace layout and the [Expo project setup documentation](https://docs.expo.dev/more/create-expo/) for the template workflow.

## Native Bluetooth work that remains

The mobile starter requests no Bluetooth permissions and implements no Bluetooth connection. The simulated adapter returns fictional data in memory.

The next adapter implementation needs platform permissions, device discovery, pairing, transport framing, timeouts, disconnect handling and real hardware tests. Its protocol must follow the manufacturer's documented interface. Integration with a native Bluetooth library will require an appropriate development build and confirmation that the library supports the chosen Expo and React Native versions.

OBDLink publishes [CX integration notes for iOS and Android](https://support.obdlink.com/support/solutions/articles/43000746707-obdlink-cx-adapter-notes). That documentation describes an interface. It does not establish DAKZO Auto's vehicle-specific diagnostic or coding coverage.

No ECU writing or coding operation is implemented in this starter. Every future operation needs its own compatibility information and verification.

## Validation scope

The initial mobile starter passed TypeScript checking and Android and iOS Metro/Hermes exports on 14 December 2026. Android bundled 603 modules and iOS bundled 605 modules in the development workspace.

These checks cover types and JavaScript bundling. Native application builds, simulator execution, accessibility behavior and physical-device testing remain outstanding. Record those results after testing on the owner's Mac and physical phones.
