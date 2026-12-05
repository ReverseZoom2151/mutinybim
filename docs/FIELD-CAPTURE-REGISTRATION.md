# Register a photo or point scan as field evidence

Keep the original capture separate from the model. Start with a current, complete, reviewed field observation in an accepted federation frame. The observation identifies its target and the exact capture digest. Put the measured controls and camera or scan details in a registration plan. The preview checks them without opening the capture or editing any geometry.

- **Photo** uses the original PNG or JPEG dimensions, the camera pose and intrinsics from a named calibration record, and four or more measured landmarks. Controls use the raw image pixel coordinates, not a crop, redrawn image or EXIF-rotated display. Review the projected error in pixels. The pinhole projection does not estimate lens distortion or infer depth from one photo.
- **Scan** uses the declared source length unit and four or more named XYZ or point-only ASCII PLY vertices. The first three non-collinear pairs establish a rigid, right-handed transform. At least one separate control outside their plane is required. Review the measured deviation instead of inferring a survey accuracy or applying a hidden scale correction.

Prepare the read-only review first:

```bash
mutiny coordinate capture milestone.json --registration plan.json --json
```

If the controls agree, review the candidate digest, then reopen the original bytes and write a new local receipt:

```bash
mutiny coordinate capture milestone.json --registration plan.json \
  --confirm <candidate-sha256> --artifact capture.ply \
  --review reviewed-control-set-1 --out capture-receipt.json
```

The host checks that the original file matches the field observation's digest. It independently reads the photo dimensions or the exact indexed scan vertices cited by the controls. The receipt includes the model, capture and reviewed controls but not the raw file or its local filename. It does not update as-built geometry, change observed construction status, publish an image, or grant access. A changed capture, model source, observation or registration needs a fresh review.

`checks.fieldCaptureRegistration` previews the candidate from supplied metadata without a file reader or an approval shortcut. Run `npm run example -- field-capture-registration` for the worked photo example and its moved-landmark control.
