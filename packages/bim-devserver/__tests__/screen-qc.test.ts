// SPDX-License-Identifier: Apache-2.0
import { disposableDemo, screenReceipt } from "../src/screen-qc";

const enabled = { BIM_DEV_DISPOSABLE_QC: "1", BIM_DEV_MODEL: "showcase" };
const sheet = { kind: "sheet", number: "C-104", id: "s104", name: "never returned" };
const demo = { modelId: "showcase-demo", revision: 27, elements: { s104: sheet } };

test("only a fresh, opted-in local Showcase may be observed", () => {
  expect(disposableDemo(enabled)).toBe(true);
  for (const change of [{ BIM_DEV_DISPOSABLE_QC: "0" }, { BIM_DEV_MODEL: "blank" }, { BIM_DEV_EDITOR: "off" },
    { BIM_DEV_BIND_HOST: "0.0.0.0" }, { BIM_DEV_AUTHORITY_URL: "remote" }, { BIM_DEV_NATIVE_SIGNIN: "1" }, { BIM_DEV_SIGNIN_URL: "oidc" }]) {
    expect(disposableDemo({ ...enabled, ...change })).toBe(false);
  }
});

test("the unedited main reports only the run, local authority, peer count and exact sheet id", () => {
  expect(screenReceipt("run", 27, demo, 1, "C-104")).toEqual({ run: "run", authority: "in-process", model: "showcase-demo", connections: 1, sheetId: "s104" });
  expect(screenReceipt("run", 27, demo, 0, null)?.sheetId).toBeNull();
  expect(screenReceipt("run", 26, demo, 1, "C-104")).toBeNull();
  expect(screenReceipt("run", 27, demo, 2, "C-104")).toBeNull();
  expect(screenReceipt("run", 27, { ...demo, modelId: "other" }, 1, null)).toBeNull();
  expect(screenReceipt("run", 27, demo, 1, "A-101")).toBeNull();
  expect(screenReceipt("run", 27, { ...demo, elements: { s104: { ...sheet, deleted: true } } }, 1, "C-104")).toBeNull();
});
