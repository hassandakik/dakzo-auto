# Product scope

DAKZO Auto serves an owner and technicians first, with later access for other garages. It is a separate product containing iPhone and Android apps and a web dashboard.

## Confirmed direction

| Area | Requirement |
|---|---|
| Languages | English, Arabic and French |
| Design | Clean, modern and readable, with an Arabic layout |
| First release | Diagnostics, reports, verified coding and garage management |
| Garage workflow | Customers, vehicles, appointments, jobs, estimates, USD invoices, payments and parts |
| Offline work | Local diagnostics, reports and garage records with automatic synchronization |
| Vehicle coverage target | Model years 2013–2027 across multiple brands |

## Development sequence

This is the original design and research outline. Implementation is tracked separately in [the delivery roadmap](roadmap.md), which groups these topics into testable delivery phases and is updated after each phase.

1. Product requirements and user journeys.
2. Vehicle coverage and coding feasibility research.
3. Screen structure and multilingual visual prototype.
4. Architecture, data model and offline behavior.
5. Shared foundation and simulated vehicle.
6. Real adapter connection on both mobile platforms.
7. Diagnostic engine validated against reference results.
8. Reports and complete garage operations.
9. Enhanced modules and individually tested coding operations.
10. Offline synchronization and multi-device conflict handling.
11. Real vehicle and technician pilot.
12. Internal launch, followed by commercial garage onboarding.

## Coverage terminology

A planned function, a vendor-documented function, a simulated demonstration and a tested vehicle configuration are different evidence states. The product must preserve those distinctions.

The CX adapter's documented iOS and Android interface is a development starting point. Manufacturer-specific definitions, required access and the real vehicle must establish each later operation.

XTOOL is a separate workshop tool. Its exported reports can become job attachments when that integration is implemented.

## Public repository data

All bundled demonstration records and test fixtures are fictional. The authenticated workshop starts empty and stores records entered by its authorized users in PostgreSQL. Private customer records, vehicle identifiers, credentials and commercial account details belong outside source control.
