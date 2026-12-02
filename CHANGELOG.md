# Changelog

All notable changes to Molbourne are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- The assistant can make structures see-through, from 0 (opaque) to 1 (invisible) as in PyMOL. It can limit this to part of the structure and to one representation, so a request like "make residues 10–20 of the surface 60% transparent" changes only that patch of the molecular surface and leaves the cartoon underneath solid. Setting 0 makes them opaque again.

### Security

- Updated `ws` to 8.23.1 and `cookie` to 0.18.3 to close two Dependabot alerts. Neither affected the app: `ws` isn't part of the app bundle, and Tauri doesn't build `cookie`'s encrypted-cookie code.

[Unreleased]: https://github.com/ragunyrasta/molbourne/compare/v0.1.0-alpha...HEAD
