# Exact survey control attachment

The script kit can review one benchmark from a separately retained CSV
attachment. It reads the exact bytes before interpreting the coordinate
table. An application or engineer must retain the attachment outside the
model and supply its independent pin. The native benchmark stores source
hash, byte count, source line and declared frame digest, not a local path or
the whole file.

    node tools/survey-control-file.mjs pin synthetic-control.csv > control-bundle.json
    node tools/survey-control-file.mjs verify synthetic-control.csv control-bundle.json

Keep the bundle private with the source files. Keep the file object as
the separate expected pin. Verification rejects a changed file even if it
only changed a BOM or line endings. The tool doesn't upload or modify the
selected file.

1. Open a saved model that already has the source CRS and both datums.
   The supported CSV header is id,easting,northing,elevation, with
   explicit metres, international feet or US survey feet.
2. Call building.surveyControlFileReceipt with the bundle, expected file
   pin, declared source metadata and exact selected point. Review the
   coordinates, line, byte digest and comparison against native controls.
3. Use the reviewed receipt to stage one benchmark through a new script.
   Apply through normal approval. This does not move the project or replace
   an existing benchmark.
4. Reopen or reload the saved model and call building.verifySurveyBenchmarkFile
   with the retained attachment. The report compares that saved benchmark
   against the exact row and contains no raw bytes.

This is same-datum control evidence. It does not fit a survey transform,
register a scan, manage a hosted file store or authenticate a surveyor.
