## What and why

<!-- One or two sentences: the change and the reason for it. Link the issue: Closes #123 -->

## How it was checked

- [ ] `npm run lint && npm run typecheck && npm test` pass
- [ ] Python changes: `npm run reports:check` / `npm run analytics:check` pass
- [ ] UI changes checked in the browser (keyboard, empty/error states, mobile width)
- [ ] New or changed endpoints are in `src/docs/openapi.ts` and `npm run docs:api -w api` was run

## Review checklist

- [ ] Authorization is checked on the server; another organization's data answers 404
- [ ] Input is validated with a schema; errors use the standard error format
- [ ] Multi-step writes are in a transaction; concurrent edits are handled (task `version`)
- [ ] Background jobs stay idempotent and retry-safe
- [ ] Important changes write an audit event
- [ ] Migrations are additive or have a rollback plan
- [ ] No secrets, tokens or personal data in code, logs or fixtures

## AI changes (prompts, tools, agents, models, evaluation data)

- [ ] Prompt/agent version bumped (e.g. `assistant.v3` → `assistant.v4`); the old version stays selectable for rollback
- [ ] `npm run ai:eval -w api` passes; paste the metrics before/after below
- [ ] Representative before/after answers included
- [ ] Security: injection, tenant isolation and tool permissions still covered by tests
- [ ] Cost: token use and rate limits considered

<!-- Before/after examples and eval metrics -->
