# Studio design decisions

The v2 UI specification is the source of truth. Four neutral surfaces (`#0B0C0F`, `#121418`, `#191C22`, `#22262F`) keep recorded content prominent. Blue, violet, cyan, amber, emerald and coral distinguish capture, code, video, camera movement, webcam and voice. These colours encode editable media; they are not page decoration.

Use the native Segoe UI Variable / SF Pro / Microsoft YaHei UI stack, tabular timecodes, 30–34px desktop controls, a 44px title bar, 264px script rail, flexible central stage and 248px inspector. The timeline resizes from 160 to 340px. Light mode uses the same hierarchy. Narrow layouts expose side panels as drawers and keep the timeline horizontally scrollable within its own region.

The Hub has three concrete actions and real recent projects. Empty states invite recording, importing or creating a script-first project. The editor's identifying feature is its mixed V1 track and joined amber camera blocks. All thumbnails and waveforms come from the user's project. No invented activity, sample projects or decorative metrics appear in production.

The local design search returned marketing-page layouts, which do not fit an editing workstation. The explicit v2 information architecture takes precedence. Motion only explains opened panels and view changes; one shared spring (380 / 32) and reduced-motion support keep interactions consistent. Keyboard and button alternatives accompany drag operations.
