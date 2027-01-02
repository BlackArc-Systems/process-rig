# ProcessRig for macOS

Look for the universal DMG under **Assets** on the [latest GitHub release](https://github.com/BlackArc-Systems/process-rig/releases/latest). If the release lists only source archives, use [Run from source](../README.md#run-from-source) while the signed installer is pending.

Open the DMG, drag ProcessRig into Applications, then open it from Applications. The same installer runs on Apple silicon and Intel Macs with macOS 13 or later. The app bundles its local server and Node runtime. Workflows that use Git, Docker, Claude Code, or other external tools still use those tools on your Mac.

ProcessRig checks for updates at launch and every four hours while running. You can also use **ProcessRig → Check for Updates…**. The app downloads updates in the background and applies them when you quit. Runs and settings live outside the app bundle in `~/Library/Application Support/ProcessRig/data`. Optional environment settings can go in `~/Library/Application Support/ProcessRig/.env`. Schedule and webhook processing run while the app is open. For a server that stays available independently of the desktop app, see [Operations](operations.md).

## Publish a release

A push to `main` with an unpublished version runs the [macOS release workflow](../.github/workflows/macos-release.yml). Bump the version before pushing an update. For example, run `npm version patch --no-git-tag-version` and commit both package files with the release changes. The workflow tests the source, builds and verifies the signed and notarized universal app, and publishes the DMG, update ZIP, and update metadata together. GitHub creates the matching `vX.Y.Z` tag. Use **Run workflow** on `main` to retry after configuring signing.

Set these repository Actions secrets before the first release:

| Secret | Value |
| --- | --- |
| `MAC_CSC_LINK` | Base64 of the exported Developer ID Application certificate and its private key in a password-protected `.p12` |
| `MAC_CSC_KEY_PASSWORD` | Password used when exporting the `.p12` |
| `APPLE_API_KEY_BASE64` | Base64 of the App Store Connect team API key file (`.p8`) |
| `APPLE_API_KEY_ID` | App Store Connect API key ID |
| `APPLE_API_ISSUER` | App Store Connect issuer ID |

Use the same Apple Developer Team and app bundle ID for subsequent releases. See [electron-builder’s notarization setup](https://www.electron.build/docs/notarization/).

## Build locally

Run `npm ci`, then `npm run desktop:dev` to launch from source or `npm run desktop:pack` to build the universal app and installer in `dist/mac/`. Use the signed GitHub release to test automatic updates between public versions.
