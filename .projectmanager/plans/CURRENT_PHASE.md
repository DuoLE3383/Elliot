# Current Phase: Core Experience

## Objectives
- [x] Establish and document the project foundation.
- [x] Add the Command Brief to improve dashboard readability.
- [x] Verify the enhancement with focused tests and workspace validation.

## Active Enhancement
The Command Brief will aggregate existing `/api/engine` and
`/api/autotrade?part=open` data on the `/auto` page. It will not send commands,
open positions, alter live settings, or change trading logic.

## Notes
- Existing engine and capital data are already authoritative sources.
- A concise status summary is preferable to adding new market signals.
- Live and dry-run modes must remain visually and behaviorally distinct.
- Recent tests indicate that the Command Brief is functioning as intended.

## Blockers
- None for the read-only Command Brief.

---