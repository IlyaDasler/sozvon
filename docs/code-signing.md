# Code signing policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Signing behavior

Windows installers (`Sozvon-Setup-*.exe`) can be signed through SignPath when repository credentials are configured. The current macOS release workflow makes an ad-hoc signed bundle; it does not use Apple Developer ID or notarization.

Releases may also contain unsigned installers when signing credentials are unavailable. Windows can show SmartScreen's “Windows protected your PC” warning; macOS can block the first launch because the package is not notarized. The release notes must say this plainly and provide the platform's normal user-controlled “run/open anyway” steps. CI still verifies package contents, update metadata, end-to-end flows, and SHA-256 checksums before publishing.

For a signed Windows build, CI verifies the Authenticode signature before promoting the installer and regenerating `latest.yml`. If SignPath credentials are configured, this path is used automatically. Otherwise the release ships the unsigned CI-built package and its checksum.

## Team

| Role | Members |
| --- | --- |
| Committers and reviewers | [IlyaDasler](https://github.com/IlyaDasler), [Finjust](https://github.com/Finjust) |
| Approvers | [IlyaDasler](https://github.com/IlyaDasler) |

Changes from anyone else are reviewed by a team member before they are merged. All team members use multi-factor authentication for GitHub and SignPath.

## Privacy

See the [privacy policy](privacy.md). The program connects only to the systems listed there.
