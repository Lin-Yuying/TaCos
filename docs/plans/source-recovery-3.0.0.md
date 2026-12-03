# TaCos 3.0.0 source recovery

Recover the December 1 desktop features and December 2 editor fixes, validate the source, and push it to GitHub. User-facing GitHub text is English.

## Implementation choice

Reuse the four original source files retained in the installer. Reconstruct missing integration from the compiled application. Retain the existing Markdown renderer, Radix Dialog image viewer, Next.js server actions and API authentication; no additional component library is needed.

## Acceptance

- [PASS] Identify the original Qoder repository and the installer build directory.
- [PASS] Recover four original Daily Papers source files and the editor patch.
- [PASS] Restore Daily Papers parsing, database, page, REST endpoints, navigation and figure integration.
- [PASS] Apply the preserved IME and keyboard scrolling patch.
- [PASS] Verify privacy, duplicate handling, parsing, archive links, REST scopes and production build on synthetic data.
- [PASS] Upload the three installers and verify GitHub SHA-256 digests against the local files.
- [PASS] Push the recovered source and v3.0.0 tag to GitHub.
- [PASS] Approve the English release text and verify the four uploaded assets.

## Validation

Production build, TypeScript, 13 Markdown round-trip samples, type scale, Daily Papers SQLite/API checks, production HTTP checks and a fresh privacy review passed. Targeted ESLint reported no errors and two existing-style image warnings. Native Windows/Linux desktop installation and the full harness suite were not run.

## Limits

The original temporary build workspace is unavailable. Installer-retained source is copied verbatim where possible; missing integration is reconstructed. Historical macOS acceptance reported in the supplied changelog is separate from checks run in this session. Native Windows/Linux desktop installation is not tested in this session.
