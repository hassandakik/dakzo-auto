# DAKZO Auto web app

The default application is a signed-in workshop connected to the API and PostgreSQL. Customers, vehicles, appointments, jobs, estimates, invoices, recorded payments and stock movements belong to the selected garage. A new garage starts with empty records.

**Explore demonstration** opens the separate fictional prototype. Its sample records and simulated vehicle readings are not mixed with a signed-in garage. Neither mode connects to real diagnostic hardware yet.

## Run locally

Install the repository's workspace dependencies, configure and migrate PostgreSQL using the root setup instructions, then run the API and web app in separate terminals:

```sh
npm run dev:api
npm run dev --workspace=@dakzo/web
```

Open `http://127.0.0.1:5173` with the repository's default application-origin configuration. The development server binds to `127.0.0.1`. Vite proxies `/api` to `http://127.0.0.1:4100`, keeping authentication cookies on the same browser origin.

The API's allowed application origin must match the URL opened in the browser. Use `http://127.0.0.1:5173` for development or `http://127.0.0.1:4173` for preview. `localhost` and `127.0.0.1` are different origins. The configured ports are strict so development cannot silently move to another origin.

```sh
npm run typecheck --workspace=@dakzo/web
npm run test --workspace=@dakzo/web
npm run build --workspace=@dakzo/web
```

## Workshop workflows

| Area | Included behavior |
| --- | --- |
| Customers | Create and edit names, email addresses, phone numbers and notes; archive or restore records while preserving their history. |
| Vehicles | Link a vehicle to a customer; edit make, model, year, optional VIN, registration plate and notes; archive or restore inactive records. |
| Appointments | Book a time range and requested service; optionally link an existing job; edit or cancel booked appointments; check in to create or use a job. Checked-in and cancelled appointments remain historical records. |
| Jobs | Record concerns and notes, assign an eligible team member, and move through inspection, work and ready states. Managers and owners can close, cancel or reopen a job under the server's lifecycle rules. |
| Parts and stock | Create parts with SKU, USD unit price and minimum stock; receive stock; issue a positive whole quantity to an active job; reverse a movement with a reason. Every movement is retained. |
| Estimates | Edit draft lines, record sent/accepted/declined/void states and convert an accepted estimate into a draft invoice once. |
| Invoices | Create or edit draft lines, issue a document with saved customer and vehicle details, record partial or full payments, reverse a complete payment with a reason, and void an invoice after reversing its payments. |
| Activity history | Read the actor, time and action; expand changed fields to compare before and after values, named relationships and document line/total changes; load older activity or view one record's history. |

The ordinary starting sequence is customer → vehicle → appointment or job → estimate → invoice → payment. Parts can be received and issued independently as the work progresses.

Invoice lines do **not** issue physical stock. Use **Issue to job** in Parts & stock or on an active job to record parts leaving the shelf. Quantity corrections use a reversal followed by a correct replacement movement. Original stock and payment entries remain visible after reversal.

An issued invoice freezes its customer, vehicle and line details. Editing the current customer or vehicle does not rewrite an issued invoice. **Print invoice** uses the rendered invoice and browser print dialog; draft and void documents are clearly labelled. USD is the only currency. Payments are recorded bookkeeping entries; the app does not charge a card or transfer money. Tax calculation and jurisdiction-specific invoice configuration are not included.

A job must be ready and have all its non-void invoices issued and fully paid before it can be closed, with at least one issued invoice. Reopen a closed job to ready before making financial or stock corrections. Cancelled jobs can be reopened to inspection. Cancellation requires a reason, void financial documents and zero net stock issued to that job; the API validates these conditions.

## Access and garage isolation

| Role | Workshop access |
| --- | --- |
| Owner | Read and change operational and financial records; manage the garage and its team. |
| Manager | Read and change operational and financial records. |
| Technician | Read operational records and update job concerns, notes, assignment and active work status. Financial documents and payments are absent. |
| Viewer | Read operational records. Financial documents and payments are absent. |

The API independently authorizes every request. The interface uses the current workshop snapshot's role and permissions. Switching garage, changing account or observing a membership change invalidates previous workshop data; delayed responses cannot replace the new scope's records. History pagination is also cancelled when its garage, scope, permissions or snapshot changes.

Workshop records are retrieved from `/api/v1/garages/:garageId/workshop`. Responses are structurally validated, including garage identity, record relationships, currency, document totals, payments and the absence of finance for roles that cannot read it. The initial implementation retrieves the garage's complete current record set; history is paginated. Larger garages will need server-side search and record pagination.

## Accounts and team

The Garage account area supports sign-in, session restoration, confirmed sign-out, creating an account and first garage when public registration is enabled, additional garages, and owner-controlled garage renaming.

Owners can review members, change roles, remove access and create invitations. The last owner is protected. Invitation tokens are displayed once and kept in page memory; no email is sent. An invited person can register directly into the specified garage using the invited email and token, including when public registration is closed. Existing accounts can accept invitations after signing in.

Authentication uses the API's HttpOnly session cookie. The client holds the session-bound CSRF value only in memory. Passwords, session tokens, invitation tokens and real workshop records are never written to browser storage. Superseded session reads cannot restore old users, permissions or CSRF values after a newer authentication change. Raw internal server error messages are not rendered.

## Saving, conflicts and connection failures

Real workshop changes require a connection. An unavailable API or database shows an explicit retry state and never substitutes demonstration records. Offline diagnostics, record synchronization, background queues and service-worker caching are future work.

Each write receives an operation ID before it is sent. The prepared request is copied and frozen in memory. If a connection is lost, the server returns an uncertain failure, or a successful response cannot be read, **Retry save** sends the same request and ID. Other writes are blocked until the outcome is resolved. A confirmed save followed by a failed refresh is reported as saved with records temporarily unavailable; it is not sent again as a new write.

If an already-uncertain save loses authorization, the app retains the request and opens account recovery. The original user must sign in and regain access to the original garage before **Retry original save** is available. A different signed-in user cannot see or execute the retained request. Lost access leaves the earlier result explicitly unresolved.

Pending requests are kept only in the open page's memory. Closing or reloading the page loses that recovery state. If this happens after an uncertain payment or stock write, inspect the garage's saved records and history before entering a replacement.

Version conflicts refresh the server record while preserving the entered form. The dialog shows the latest values and offers an explicit choice to use them or apply the preserved edits against the latest version. A changed payload is a new request with a new operation ID. Issued documents and posted payment/stock entries use the correction workflows rather than destructive editing.

## Language and layout

The application supports English, French and Arabic, including right-to-left navigation, forms and documents. Person-entered names and notes retain their original text. Appointment times use the device's local time zone, and a form hint makes that explicit. Language preference is the only normal workshop setting stored in `localStorage`.

Tables scroll within their panels on narrow screens. Forms, account recovery, history and invoice details remain usable on mobile widths. The desktop dashboard retains the navy and teal visual style used in the prototype.

## Separate demonstration

The demonstration preserves the earlier fictional dashboard, appointments, jobs, vehicles, inventory, invoicing and simulated scan workflow. Coding entries remain planned and unverified, with no ECU execution command. Its Offline demo control applies only to that prototype.

Demo state uses `dakzo-auto-workshop-demo-v1` in browser `localStorage`. Invalid saved demo records are replaced with the fictional initial dataset and a recovery notice. Blocked storage is reported as temporary in-memory demo state. Returning to the real workshop restores the authenticated API session and reads actual garage records.

## Implementation map

| File | Responsibility |
| --- | --- |
| `src/App.tsx` | Explicit choice between the real workshop and separate demonstration. |
| `src/WorkshopApp.tsx` | Authentication integration, scoped snapshots, navigation, request retries and account recovery. |
| `src/WorkshopContent.tsx` | Persistent dashboard and operational/financial record views. |
| `src/WorkshopDialogs.tsx` | Record forms, conflicts, lifecycle confirmations, stock, payments and printable invoice details. |
| `src/WorkshopHistory.tsx` | Scoped activity, safe pagination and readable field changes. |
| `src/workshop-client.ts` | Runtime validation, scope identity, exact USD parsing and immutable write requests. |
| `src/workshop-ui.tsx` | Shared labels, relationship display and accessible modal behavior. |
| `src/workshop-i18n.ts` | English, French and Arabic workshop copy and stable error messages. |
| `src/workshop.css` | Responsive workshop layout, RTL details and invoice print styling. |
| `src/AccountPage.tsx` | Account, garage, team and invitation workflows. |
| `src/account-client.ts` | Same-origin requests, CSRF handling, authentication epochs and account response validation. |
| `src/account-i18n.ts` / `src/accounts.css` | Account translations and responsive styling. |
| `src/DemoApp.tsx` / `src/data.ts` | Separate fictional workflows and validated local demo persistence. |
| `src/i18n.ts` / `src/styles.css` | Demonstration copy and shared visual foundations. |
| `test/workshop-client.test.ts` | Garage/role boundaries, financial validation, scope invalidation, uncertain retries and exact amounts. |
| `test/account-client.test.ts` | Session validation, CSRF, invitations, failure handling and delayed-session regressions. |
| `test/data.test.ts` | Demonstration persistence and recovery regressions. |

Client tests use Node's built-in runner. API authorization, transaction, idempotency and database isolation tests live in `apps/api`; the root verification workflow covers the repository's build and integration gates.
