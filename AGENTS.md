# Gravity

A browser arcade shooter: TypeScript, three.js, Vite.

- Read `ARCHITECTURE.md` before changing code in `src/`. It covers how positions on a world work, the game state to check new features against, and what the short names mean. Update it when a change makes it wrong.
- `npm run dev` runs the game. `npm run build` type-checks and builds; run it before committing.
- `npm run replay -- main` checks whether a change alters how the game plays, by comparing seeded games frame by frame. Run it after changing anything in `src/` that affects play. A refactor should match exactly. Needs Playwright (see `tools/replay/replay.mjs`).
- Pushing to `main` deploys the live game.
