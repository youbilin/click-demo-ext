# Southwest China: rivers only

Natural Earth 5.1.2, 1:10m rivers and lake centerlines, public domain.
`pack.json` records the exact source URL, license, and SHA-256 of the input and output.
Download the source separately; rebuild offline from the repository root with
`node scripts/geo/build-geo-pack.mjs <downloaded.geojson>`.

Clipped to the regional bounding box without further simplification. This is a
generalized modern reference layer, not historical survey data. The source has
no separately named Chishui feature. Do not infer it from nearby streams.
