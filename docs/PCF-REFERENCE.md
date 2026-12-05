# Inspect a local PCF reference

```text
mutiny source pcf inspect author.pcf --key "plans/P01" --revision 02
mutiny source pcf pin author.pcf --key "plans/P01" --revision 02 --accept <receipt-id> --out P01-review.json
mutiny source pcf lines P01-review.json --out P01-centrelines.obj
```

Inspection does not write anything. Pinning records the exact source bytes
and report in a new local artifact. Use the reviewed receipt ID. Another
revision or changed bytes requires a new inspection. A later export checks
the packet's contents again and writes only a new file.

The reader reports straight `PIPE` endpoints and nominal bore from
ASCII/UTF-8 text. Coordinate and bore units are separate. The optional
Wavefront OBJ linework uses millimetres and the source's east/west,
north/south, elevation axes. Open it with a viewer that supports OBJ line
records. The receipt gives exact pipeline keys and source line numbers,
listed omissions, and opaque data that was not read.

The source remains unregistered to any model or site. This is not a
federated model link or an editable import. It does not read material tables
or paths from the PCF, infer fittings, joins, outside diameters or pipe
specifications, or certify engineering clearances. Those need separate
format support and reviewed site controls.

Format notes follow the [Isogen PCF syntax](https://docs.hexagonppm.com/r/en-US/PCF-Reference-Guide/Version-15/242663),
[header units](https://docs.hexagonppm.com/r/en-US/PCF-Reference-Guide/Version-15/242681)
and [straight PIPE endpoint records](https://docs.hexagonppm.com/r/en-US/PCF-Reference-Guide/Version-15/242803).
