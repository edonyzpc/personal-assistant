# Chat model catalog public input

This directory contains the reviewed, normalized first-party input used by
`scripts/generate-chat-model-catalog.mjs`. PA periodically reviews new models
and specification changes and ships one catalog with the plugin. PA matches
entries to the active connection's service endpoint (including region), exact
model ID, and thinking mode. Downloaded pages and any models.dev export stay
in the maintainer's working directory.

- `official-records-v1.json`: 122 reviewed route × exact model ID records.
  SHA-256:
  `95add95e6093ea3c59ef611eeab3a6e7c28c5657f5c7770c5dbd9fa59ba5ccb0`.
- `downloads-v1.json`: the actual public URL and archived-page digest manifest.
- `fetch-public-pages.py` and `extract-official-records.py`: standard-library
  Python maintenance tools driven by the manifest, with no model list in code.

Regenerate the bundled catalog offline:

```sh
node scripts/generate-chat-model-catalog.mjs \
  --official catalog-inputs/chat-model-catalog/official-records-v1.json \
  --expected-source-sha256 95add95e6093ea3c59ef611eeab3a6e7c28c5657f5c7770c5dbd9fa59ba5ccb0 \
  --catalog-version 2026-12-05.2
```

The expected digest is an audit option, not a hard-coded generator pin. A
deliberate later revision replaces the versioned JSON and updates the command's
optional digest.

Refresh the public pages into a new working directory, review the extracted
records, then pass that reviewed JSON to the generator:

```sh
WORK_DIR=<your-new-review-directory>
python3 catalog-inputs/chat-model-catalog/fetch-public-pages.py --work-dir "$WORK_DIR"
python3 catalog-inputs/chat-model-catalog/extract-official-records.py \
  --manifest "$WORK_DIR/downloads.json" \
  --raw-dir "$WORK_DIR/raw" \
  --output "$WORK_DIR/official-records.json" \
  --observed-date 2026-12-05
node scripts/generate-chat-model-catalog.mjs --official "$WORK_DIR/official-records.json"
```

For routine updates, use the reviewed public specifications. The generator's
`--community-input` option accepts models.dev data to identify changes worth
checking against the provider's official sources.

If a DashScope region reports a capacity that differs from the public
specification and the catalog needs that value, review the generated diff to
keep the region's verified value. A later import for another region can
restore the public value. To query the relevant region, use `--fetch-native`
with `--native-endpoint dashscope-cn` or `--native-endpoint dashscope-intl`
and supply the API key through the configured environment variable. The fetch
uses the selected region's stock HTTPS model-list endpoint. Routine catalog
updates can proceed from public specifications alone.
