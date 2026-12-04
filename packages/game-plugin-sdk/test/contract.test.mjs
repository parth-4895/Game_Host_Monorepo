import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GamePluginContract } from "../GamePluginContract.js";

describe("GamePluginContract", () => {
  it("getLegalActions defaults to null (indicating hook not implemented)", () => {
    const plugin = new GamePluginContract();
    assert.equal(plugin.getLegalActions({}, "p1"), null);
  });
});
