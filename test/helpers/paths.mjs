// import helpers for the tests: the repo's packages are workspace packages of apps/*, so test
// files (outside the workspace) import them by path. the modules then resolve their own deps.
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const GS = path.join(ROOT, "apps/game-server");
export const FIXTURES = path.join(ROOT, "test/fixtures");

export const imp = (relative) => import(pathToFileURL(path.join(ROOT, relative)).href);
