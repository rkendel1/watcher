# Notes for coding agents

This is a FeltKit application: backend functions and collections in `feltkit/`, the frontend in `src/` (where there is
one), state in FeltDB under `.feltkit/` (never edit it by hand).

FeltKit ships skills for coding agents inside `@feltdb/feltkit`, but they are inactive until installed into this
project. After `npm install`, run:

```bash
npx feltkit skills install
```

That writes them to `.claude/skills/` (`feltkit-build`, `feltkit-data`, `feltkit-services`, `feltkit-agent`,
`feltkit-operations`). Restart the agent session to load them; until then read `.claude/skills/<skill>/SKILL.md`
directly. `npx feltkit skills check` says whether they match the installed FeltKit. The documentation ships too: `npx feltkit docs`.

Run `npm test` before you finish, and `npx feltkit doctor` when something is wrong. The README lists every command.
