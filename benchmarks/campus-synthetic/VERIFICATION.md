# Synthetic campus output verification

Run the read-only matrix from a checkout with its dependencies installed.

```sh
node --import tsx benchmarks/campus-synthetic/verify.mts
```

The command exits nonzero on a failed assertion. It prints one JSON report with measured timings and digests. It stages the anchored section in memory on a second copy of the same seed, compares the source hashes and checks that both snapshots stay unchanged. No export is published or issued.

## Scope of the checks

| Output | Studio | Data Hall |
|---|---|---|
| Route graph | Supply air from `sa-main-s3`, 13 connected segments | Tray from `show-hall-tray-s1`, 2 connected segments |
| Envelope and load assumptions | Restroom and design studio | West and east pods |
| GLB and IFC | Main L1 slab and one duct segment | Data Hall L1 slab and one tray segment |
| Plan SVG | Restroom present, Data Hall labels absent | West Pod present, Restroom label absent |
| Sections | Levels 1 and 2, no hall slab cut | Grids D1–D6 and measured 254 mm slab cut |
| Drawing PDFs | A-101 and A-201 | S-151 and staged A-153 |

The route walk follows native neighbours, checks each system and the segment endpoints, and verifies that the two connected components share no node. The total is a sum of endpoint chord lengths. The thermal check filters the envelope rows and space assumptions by explicit space ids. The compiler still reads the campus. No EnergyPlus solver runs.

The GLB proof decodes vertex positions and exact mesh ids. The IFC proof reopens the emitted STEP bytes, checks body references, storey and product classes, and compares native GlobalIds with a full-model export. The file retains site context, L1, supporting type and property records, ports and the Studio duct insulation covering. It excludes other native products, even on L1. A level, empty list, missing id or mixed unsupported selection fails without falling back to a model export. This selection contract supports explicit slab and run segment ids only. Repeated groups are refused.

In Showcase, see S-151 and inspect `campus-ifc` with `npm run example -- campus-ifc --showcase`. The default reports the two selections. In a file-enabled script host, set `write_files` to true to export two samples of the saved revision.

PDF page counts come from reopening the bytes. A-151 is a negative control because its single page includes the campus overview. The [anchored section check](ANCHORED-SECTION.md) compares the decoded page streams in the combined package with the individual PDFs. Label checks do not establish isolation of every drawing primitive. The samples do not establish building ownership or access control.
