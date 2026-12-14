// SPDX-License-Identifier: Apache-2.0
import { variants } from "./study.mts";

if (!process.argv[2]) throw new Error("Specify a new local directory for the two saved study snapshots.");
const { results } = await variants(process.argv[2]);
console.log(JSON.stringify({ results, limits: "Axes and authored holes only. No adopted slope or sizing basis, flow rates, clearance, firestop or cut approval supplied." }, null, 2));
