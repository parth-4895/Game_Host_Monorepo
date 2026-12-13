// the error catalog: every code unique and well formed, clients only ever see the code
import test from "node:test";
import assert from "node:assert/strict";
import { imp } from "../helpers/paths.mjs";

const { Errors, ERRORS_BY_CODE, AppError, toAppError, statusOf } = await imp("packages/errors/index.js");

test("every error has a unique E#### code, an http status and a message", () => {
  const seen = new Set();
  for (const [name, error] of Object.entries(Errors)) {
    assert.match(error.code, /^E\d{4}$/, `${name}: code`);
    assert.ok(!seen.has(error.code), `${name}: duplicate code ${error.code}`);
    seen.add(error.code);
    assert.ok(Number.isInteger(error.status) && error.status >= 400 && error.status < 600, `${name}: status`);
    assert.ok(typeof error.message === "string" && error.message.length > 10, `${name}: message`);
  }
  assert.equal(Object.keys(ERRORS_BY_CODE).length, seen.size);
});

test("codes are grouped by area (E1 connection ... E8 webrtc, E9 unexpected)", () => {
  const areas = new Set(Object.values(Errors).map((e) => e.code[1]));
  for (const area of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) assert.ok(areas.has(area), `no E${area}xxx codes`);
});

test("AppError.toClient() carries only the code, never details", () => {
  const err = new AppError(Errors.ROOM_FULL, { roomId: "ABC", secret: "do-not-leak" });
  assert.deepEqual(err.toClient(), { code: "E2002" });
  assert.equal(statusOf("E2002"), 409);
});

test("unknown errors become the fallback code", () => {
  const err = toAppError(new Error("boom"));
  assert.equal(err.code, Errors.INTERNAL_ERROR.code);
  assert.equal(toAppError(new AppError(Errors.NOT_HOST)).code, "E2005"); // AppErrors pass through
});
