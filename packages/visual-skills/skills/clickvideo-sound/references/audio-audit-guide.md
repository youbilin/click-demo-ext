# Interpreting Audio Audit & Spectrogram Reports

Call `audit_project_audio` before final export and inspect:
1. **`nanSamples === 0` & `clippedSamples === 0` & `truePeakDbtp <= -0.5`**: Any failure is a hard `ERROR`.
2. **`integratedLufs` in `[-16, -12]`**: Standard web/YouTube broadcast loudness (`-14 LUFS` target).
3. **`voiceToBgmSnrDb >= 7.0`**: If `< 7 dB`, reduce `score.baseVolume` (e.g. `0.24 → 0.17`) or deepen `score.duckingDb` (e.g. `-14 → -17`).
4. **Section Dynamics (`lead` vs `deep-dive`)**: Ensure `deep-dive` scenes sit 3–6 dB quieter than `lead` scenes so narration breathes during technical walkthroughs.
5. **Spectrogram Image**: Look for clean vertical separation at scene cuts, clear vocal formants in `300 Hz – 3.5 kHz`, and absence of broad vertical white-noise smears (whoosh spam).
