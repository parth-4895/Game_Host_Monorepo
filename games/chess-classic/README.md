# Chess

Two-player chess on the game platform (`sync_state`, turn based). Same layout as Flappy Duel (`apps/flappy-duel`).

```
apps/chess/
├── backend/1.0.0/            the game's server side, run by the game-server worker
│   ├── manifest.json         2 players, 180 s turn clock (a timeout is a forfeit)
│   └── server/
│       ├── index.js          the plugin: action { from, to, promotion? } or { resign: true }, views, results
│       └── engine.js         the rules: moves, check, castling, en passant, promotion, draws (pure)
├── client/                   the page the shell loads in its iframe (ConsoleSDK only): board, legal-move hints, move list
├── test/backend.test.mjs     perft counts for the rules + the plugin in a RoomRuntime
└── vite.config.js            client dev server on :4202 (the shell's VITE_CHESS_URL)

apps/game-server/games/chess -> ../../chess/backend     (symlink: registers the game)
```

- **The server decides.** A client sends `{ from: "e2", to: "e4" }`; the plugin checks it against the rules. Each player's view has the board (64 chars, white upper case), whose turn it is, the legal moves and the last 12 moves. The plugin's state keeps the whole move list.
- **Ends:** checkmate, stalemate, insufficient material, fifty-move rule, threefold repetition, resignation, leaving / timeout (forfeit). The first player in the room is white.
- **Saved:** a finished game is written to the `chess` schema in Postgres by `apps/chess-store` (`docs/SETUP.md` section 17).
- **Tests:** `pnpm --filter chess test` (rules, plugin); `node test/chess-e2e.mjs` (two browsers, the whole flow).
