import { mConStr0, serializeData } from "@meshsdk/core";
import { settingsDatumToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import {
  decodeSettings,
  MIN_PROPOSE_TTL_MS,
  PROPOSE_TTL_MS,
  ProtocolSettings,
  protocolSettingsData,
  type SettingsDeployment,
  settingsRefFor,
} from "./settings.js";

// Offline: Settings script derivation and datum encoding are pure.
const DEPLOYMENT: SettingsDeployment = {
  seedUtxo: {
    txHash: "0000000000000000000000000000000000000000000000000000000000000000",
    outputIndex: 0,
  },
  authKeyHash: "00000000000000000000000000000000000000000000000000000000",
  applyDelay: 0,
};

describe("ProtocolSettings off-chain", () => {
  it("derives the settings NFT and address from a deployment", () => {
    const ref = settingsRefFor(DEPLOYMENT, 0);
    expect(ref.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(ref.tokenName).toBe("73657474696e6773"); // "settings"
    expect(ref.address.startsWith("addr_test")).toBe(true);
  });

  it("binds the instance to its seed UTxO", () => {
    const other = { ...DEPLOYMENT, seedUtxo: { ...DEPLOYMENT.seedUtxo, outputIndex: 1 } };
    expect(settingsRefFor(other, 0).policyId).not.toBe(
      settingsRefFor(DEPLOYMENT, 0).policyId,
    );
  });

  it.each([true, false])("round-trips pause_protocol = %s through the datum", (paused) => {
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsData(paused),
        next: protocolSettingsData(!paused),
        nextApply: 1_700_000_000_000,
      }),
      "Mesh",
    );
    expect(decodeSettings(cbor).state).toEqual({
      paused,
      pending: { paused: !paused, applyAfter: 1_700_000_000_000 },
    });
  });

  it("decodes a datum with no pending proposal", () => {
    const cbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsData(false),
        next: null,
        nextApply: null,
      }),
      "Mesh",
    );
    expect(decodeSettings(cbor).state).toEqual({ paused: false, pending: null });
  });

  it("rejects a value that is not a ProtocolSettings record", () => {
    const cbor = serializeData(
      settingsDatumToData({ current: mConStr0([5]), next: null, nextApply: null }),
      "Mesh",
    );
    expect(() => decodeSettings(cbor)).toThrow(/not a ProtocolSettings record/);
  });

  // DEC-CI-OPTIMIZATION-02: only the local devnet test may shorten the propose
  // window, and only within [MIN_PROPOSE_TTL_MS, PROPOSE_TTL_MS].
  describe("propose window", () => {
    // `proposePaused` checks ttlMs before any chain access; this stub's provider
    // fails loudly if it is reached, so "reached the chain" means "accepted".
    const stub = {
      input: { provider: { get: async () => { throw new Error("reached the chain"); } } },
    };
    const propose = (...args: [boolean, number?, number?]) =>
      (ProtocolSettings.prototype.proposePaused as (...a: unknown[]) => Promise<unknown>).apply(stub, args);

    it("keeps 180 s as the default and 30 s as the floor", () => {
      expect(PROPOSE_TTL_MS).toBe(180_000);
      expect(MIN_PROPOSE_TTL_MS).toBe(30_000);
    });

    it("uses the default window when none is given", async () => {
      await expect(propose(true)).rejects.toThrow("reached the chain");
    });

    it.each([MIN_PROPOSE_TTL_MS, 60_000, PROPOSE_TTL_MS])("accepts %i ms", async (ttl) => {
      await expect(propose(true, undefined, ttl)).rejects.toThrow("reached the chain");
    });

    it.each([0, 29_999, 180_001, 1.5, Number.NaN])("refuses %s ms before touching the chain", async (ttl) => {
      await expect(propose(true, undefined, ttl)).rejects.toThrow(/ttlMs must be an integer from 30000 to 180000/);
    });
  });
});
