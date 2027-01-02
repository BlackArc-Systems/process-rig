# ProcessRig for macOS

Download the universal DMG from **Assets** on the [latest GitHub release](https://github.com/BlackArc-Systems/process-rig/releases/latest). To run without the app, use [Run from source](../README.md#run-from-source).

Open the DMG and drag ProcessRig into Applications. This release is not signed with an Apple Developer ID, so macOS blocks the first launch. Open ProcessRig once, then go to **System Settings → Privacy & Security** and select **Open Anyway**.

The same installer runs on Apple silicon and Intel Macs with macOS 13 or later. The app bundles its local server and Node runtime. Workflows that use Git, Docker, Claude Code, or other external tools still use those tools on your Mac.

ProcessRig checks for updates at launch and every four hours while running. You can also use **ProcessRig → Check for Updates…**. macOS lets an app replace itself only when it is signed with a Developer ID. A signed build downloads updates in the background and applies them when you quit. An unsigned build shows a notice at the bottom left that opens the download page. To move from an unsigned build to a signed one, download the signed DMG once. Runs and settings live outside the app bundle in `~/Library/Application Support/ProcessRig/data`. Optional environment settings can go in `~/Library/Application Support/ProcessRig/.env`. Schedule and webhook processing run while the app is open. For a server that stays available independently of the desktop app, see [Operations](operations.md).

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

## Publish without Apple signing

The release workflow publishes only signed builds and stops when the signing secrets are missing. To publish an unsigned release by hand, build with an ad hoc signature:

```bash
npm run desktop:pack -- -c.mac.identity=- -c.mac.hardenedRuntime=false
codesign --verify --deep --strict dist/mac/mac-universal/ProcessRig.app
```

Attach the DMG, ZIP, both block maps, and `latest-mac.yml` to the GitHub release. Installed copies read `latest-mac.yml` to find the new version.

## Build locally

Run `npm ci`, then `npm run desktop:dev` to launch from source or `npm run desktop:pack` to build the universal app and installer in `dist/mac/`. Use the signed GitHub release to test automatic updates between public versions.
