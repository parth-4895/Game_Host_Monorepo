// the games this shell can host. gameId = the game-server catalog id (the game's manifest.json),
// url = where the game's client is served; the shell loads it in an iframe with ConsoleSDK.
import { HostedGameSchema } from "@parthgoyal123/console-sdk-shared";

const env = import.meta.env ?? {};

export const HOSTED_GAMES = [
  {
    gameId: "359e912b-0dbd-4481-8a4e-bbd18df20b78",
    name: "Flappy Duel",
    description: "Two birds, one course. Flap longer than your rival.",
    url: env.VITE_FLAPPY_URL ?? "http://localhost:4201/",
    minPlayers: 2,
    maxPlayers: 2,
  },
  {
    gameId: "39c5c0ad-5c98-4626-9270-4fb44c0eec33",
    name: "Chess",
    description: "Two players, one board. Checkmate the other king.",
    url: env.VITE_CHESS_URL ?? "http://localhost:4202/",
    minPlayers: 2,
    maxPlayers: 2,
  },
].map((g) => ({ ...HostedGameSchema.parse(g), description: g.description }));
