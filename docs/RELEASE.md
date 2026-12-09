# Installers and software updates

The current software upgrade is 1.1.0. Changes and validation are recorded in [1.1.0 notes](RELEASE_NOTES_1.1.0.md).

The Windows distribution is a per-user NSIS installer. It installs ClickVideo and downloads the WebView2 runtime if necessary. No administrator account is required for the normal installation.

Run `npm ci --prefix tooling` to install the pinned Tauri CLI. Generate icons with `node scripts/make-icons.mjs`, then build with `node scripts/desktop.mjs bundle -- --locked`. The installer is written to `apps/desktop/src-tauri/target/production/release/bundle/nsis/`. This separate target directory permits building while an existing production app is running.

Package the extension with `node scripts/package.mjs`, then run `node scripts/prepare-release.mjs`. Versioned installers, the extension ZIP, update signatures, SHA256 checksums and a signed-update manifest are collected in `dist/releases/<version>/`. These generated binaries remain outside Git.

## Update signatures

The configured updater public key belongs to this project. The private key is stored outside the repository, by default at `%USERPROFILE%\.clickvideo-signing\updater.key`. Back it up securely: losing it prevents existing installations from trusting future updates. `node scripts/setup-signing.mjs` preserves an existing key and refuses an unplanned key replacement. On another workstation, restore that private key or supply `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

Updates require the signature to include the announced application version. The app verifies the installer signature and signed version before installing; an invalid signature or version mismatch rejects the update. The settings screen reports download progress, permits retry after a failure, and prevents installation during recording. Edits are saved before installation.

The GitHub endpoint uses the latest public release's `latest.json`. Publishing a release requires uploading the generated installer, `.sig` and `latest.json` together under the matching `v<version>` tag. Building or pushing source changes does not publish a release. Until an update release is published, an unavailable endpoint is reported as an update-check failure.

## Windows publisher certificate

Updater signatures authenticate future updates; Windows Authenticode identifies the publisher to Windows. To sign the installer and executable with a real publisher certificate, configure `CLICKVIDEO_SIGN_CERTIFICATE` with the PFX path and `CLICKVIDEO_SIGN_PASSWORD`, and install Windows SDK SignTool. `scripts/sign-windows.ps1` timestamps and verifies each signature. A certificate has not been supplied in this workspace, so local installers are **not Authenticode signed** and Windows may display an unknown-publisher warning.

## GitHub builds

The manually dispatched **Build installable software** workflow produces downloadable build artifacts and does not publish releases. Configure `TAURI_SIGNING_PRIVATE_KEY` and its password in GitHub Actions secrets for signed update artifacts. Optional Authenticode secrets are `CLICKVIDEO_SIGN_CERTIFICATE_BASE64` and `CLICKVIDEO_SIGN_PASSWORD`. No private key or certificate belongs in a commit.

Run `gh workflow run release.yml --ref main` after pushing the verified version. Use `gh run list --workflow release.yml` to find its run, then `gh run download <run-id> --name clickvideo-installers --dir dist/github-artifacts` to download the installers and extension package. The Actions page also exposes the artifact after the build completes.
