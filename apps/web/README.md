# DAKZO Auto web starter

A responsive React and TypeScript workshop prototype with a separate server-backed garage-account area. Workshop records use fictional data and the shared `@dakzo/core` domain functions. Account, garage and membership records use the development API and PostgreSQL. Neither area connects to a real vehicle.

## Run locally

From the repository root after installing the workspace dependencies

```sh
npm run dev --workspace=@dakzo/web
```

Open `http://127.0.0.1:5173` when using the repository's default application-origin configuration. The development server binds to `127.0.0.1`.

The **Garage account** section needs the API running in a separate terminal, with the database configured and migrated according to the repository setup instructions.

```sh
npm run dev:api
```

Vite proxies `/api` to `http://127.0.0.1:4100`, so authentication cookies remain on the same browser origin. Configure the API's allowed application origin to match the URL you open (`http://127.0.0.1:5173` for development, or `http://127.0.0.1:4173` for preview). `localhost` and `127.0.0.1` are different origins; use the configured hostname for account actions. Ports are strict to avoid accidentally moving to an unapproved origin. When the API or database is unavailable, the account page shows a retry state and the workshop demonstration remains usable.

```sh
npm run typecheck --workspace=@dakzo/web
npm run test --workspace=@dakzo/web
npm run build --workspace=@dakzo/web
```

The focused persistence and account-client tests use Node's built-in test runner. Financial calculations, inventory event validation and the simulation adapter are tested in `packages/core`.

## Garage accounts

- Sign in, restore a session after reload and sign out after server confirmation.
- Create an account and first garage when public registration is enabled for the development environment.
- Register directly into an invited garage using the invited email, garage ID and token. This does not create an unrelated garage, and an authorized invitation can be used when public registration is closed.
- Switch between garages, create another garage, and rename a garage as its owner.
- Review team members and change their roles or remove garage access as an owner. The interface protects the last owner and asks before removing a member; the server enforces these rules independently.
- Create an invitation and copy its details. The token is displayed once and held only in page memory. No email is sent.
- Accept an invitation while signed in to the invited email account.

Roles are owner, manager, technician and viewer. The interface displays their intended access, while the API performs authorization. Existing workshop demonstration screens are not connected to these garages and must not be used to verify production role permissions.

Authentication uses the API's HttpOnly session cookie. The client holds only the session-bound CSRF value in memory and sends it on mutations. It never writes passwords, session tokens or invitation tokens to browser storage. Responses are structurally validated before rendering, and raw server error messages are not shown. Account actions require a connection; the **Offline demo** control applies only to the workshop prototype.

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

Demo state is saved in browser `localStorage` under `dakzo-auto-workshop-demo-v1`. Language preference is also local to the browser. No workshop customer record is sent to a server. If storage is blocked, the application reports that changes are held in memory. Invalid stored records are replaced with the initial fictional dataset and a recovery notice. The separate account area sends only account, garage, invitation and membership operations to the API.

The **Offline demo** control changes the prototype's displayed mode. Workshop cloud synchronization, service-worker caching, offline installation, a tax engine, payment processing and hardware integration remain future work. Authentication and garage isolation are implemented for account APIs; workshop demonstration records remain local and are not attached to a signed-in garage. Stored browser data can be removed by the browser or by resetting the demo.

The invoice view is a demonstration of line totals and recorded payments, with USD as its only currency. It is not configured as a legal tax invoice. The diagnostic findings and live-value displays are fictional interface fixtures and do not assess a real vehicle's condition.

## File map

| File | Responsibility |
| --- | --- |
| `src/App.tsx` | Navigation, workshop forms and local demo interactions |
| `src/data.ts` | Demo records, local persistence validation and USD input parsing |
| `src/i18n.ts` | English, French and Arabic interface dictionaries |
| `src/styles.css` | Responsive layout, RTL details and invoice print styling |
| `src/AccountPage.tsx` | Account, garage, team and invitation workflows |
| `src/account-client.ts` | Same-origin requests, CSRF handling and response validation |
| `src/account-i18n.ts` | English, French and Arabic account copy and stable error-code messages |
| `src/accounts.css` | Responsive and RTL account layouts |
| `test/account-client.test.ts` | Session consistency, CSRF, invited registration and failure handling |
| `test/data.test.ts` | Regression checks for saved-data recovery and unavailable storage |

This source is prepared for local review and CI. It has not been deployed by this implementation.
