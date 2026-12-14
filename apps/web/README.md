# DAKZO Auto web starter

A responsive React and TypeScript workshop prototype. The application uses fictional records and the shared `@dakzo/core` domain functions. It does not connect to a vehicle or a production backend.

## Run locally

From the repository root after installing the workspace dependencies

```sh
npm run dev --workspace=@dakzo/web
```

Open the local URL printed by Vite. The development server binds to `127.0.0.1`.

```sh
npm run typecheck --workspace=@dakzo/web
npm run test --workspace=@dakzo/web
npm run build --workspace=@dakzo/web
```

The focused persistence tests use Node's built-in test runner. Financial calculations, inventory event validation and the simulation adapter are tested in `packages/core`.

## Included workflows

- Browse the dashboard, appointments, jobs, vehicles, diagnostics, coding catalog, inventory and invoices.
- Create a job for an existing fictional vehicle or add a customer and vehicle with it.
- Record job notes, add an assessment, and issue each sample part once per job. A part issue updates the job and inventory together.
- Generate an invoice from a job's current lines. An issued invoice freezes the job's billable lines. Payments support partial amounts and full settlement, with integer cents and balance checks from the shared core.
- Book, reschedule, cancel and check in appointments. Rescheduling an appointment linked to a job preserves its vehicle.
- Connect the virtual adapter and save a simulated scan against a job. The result is marked as simulation throughout the interface.
- Preview proposed coding workflows. Every feature remains planned and unverified, with no ECU execution command.
- Switch all interface labels between English, French and Arabic. Arabic changes document direction to RTL. Names and notes entered by a person retain their original text.
- Print a demonstration invoice using the browser print dialog.

## Persistence and boundaries

Demo state is saved in browser `localStorage` under `dakzo-auto-workshop-demo-v1`. Language preference is also local to the browser. No customer record is sent to a server. If storage is blocked, the application reports that changes are held in memory. Invalid stored records are replaced with the initial fictional dataset and a recovery notice.

The **Offline demo** control changes the prototype's displayed mode. There is no cloud synchronization, service worker, offline installation, login, garage isolation, tax engine, payment processing, hardware connection or production data guarantee in this starter. Stored browser data can be removed by the browser or by resetting the demo.

The invoice view is a demonstration of line totals and recorded payments, with USD as its only currency. It is not configured as a legal tax invoice. The diagnostic findings and live-value displays are fictional interface fixtures and do not assess a real vehicle's condition.

## File map

| File | Responsibility |
| --- | --- |
| `src/App.tsx` | Navigation, workshop forms and local demo interactions |
| `src/data.ts` | Demo records, local persistence validation and USD input parsing |
| `src/i18n.ts` | English, French and Arabic interface dictionaries |
| `src/styles.css` | Responsive layout, RTL details and invoice print styling |
| `test/data.test.ts` | Regression checks for saved-data recovery and unavailable storage |

This source is prepared for local review and CI. It has not been deployed by this implementation.
