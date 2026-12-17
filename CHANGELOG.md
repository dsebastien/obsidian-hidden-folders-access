# Changelog

All notable changes to this project will be documented in this file.

## [2.2.3](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/2.2.2...2.2.3) (2026-12-17)

### Fixed

- A reload of the plugin, for example after an update, no longer keeps Obsidian busy for minutes when a large hidden folder is indexed. The new version keeps the indexed files and checks them against the disk in less than a second.
- When you turn the plugin off, it removes the indexed files in small steps, so Obsidian stays responsive. When you turn it on again, it waits until the removal is done.

## [2.2.2](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/2.2.1...2.2.2) (2026-12-15)

### Fixed

- Lists keep their bullets when you export a note to PDF. The plugin's styles reset some of Obsidian's own styles. Now they apply only to the plugin itself.

## [2.2.1](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/2.2.0...2.2.1) (2026-11-24)

### Performance Improvements

* **plugin:** keep the metadata of hidden files across restarts ([68ad660](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/68ad6606584e3aa639bbb3b9958b56147216f5de)), closes [#16](https://github.com/dsebastien/obsidian-hidden-folders-access/issues/16)

## [2.2.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/2.1.1...2.2.0) (2026-10-26)

### Features

* **all:** skip excluded folders such as node_modules inside hidden folders ([24c4f9d](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/24c4f9df96a0b684e2889239c6db5ec465f4a969))
* **build:** ship curated release notes to the What's new tab and the release body ([ceff68a](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/ceff68ac96a053903796b3836cbc42f979d201aa))

### Bug Fixes

* **build:** keep severity strings out of the options keptAtError copies ([426ea87](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/426ea878c54b011e9dd5c369328ebe75cd0db0b1))
* **plugin:** stop Immer from freezing the shared default settings ([a31385b](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/a31385b85dba4b05992256f864d52e69e653f40e))

## [2.1.1](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/2.1.0...2.1.1) (2026-09-28)

### Bug Fixes

* **plugin:** keep the support block from stacking on every settings refresh ([220a331](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/220a331f221a6855019bf2021b09d9c497b4f6af))

## [2.1.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/2.0.0...2.1.0) (2026-09-23)

### Features

* **build:** fail the build on a lockfile the catalog review cannot parse ([38d3e5c](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/38d3e5c7e2db828b0d925c5a6992e7d4f9c36f1e))
* **build:** make the rule floor check that it is still wired in ([89d157c](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/89d157cc0802f7e0e2edddca0925f88b0ca19fd4))
* **build:** refuse commits that loosen the rules instead of fixing the finding ([11f2797](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/11f2797740156c6b2927253a4eb8925200630264))

### Bug Fixes

* **build:** exclude bun-types alongside @types/bun from the release-age gate ([00443f9](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/00443f96962314a48723ae78d967f49a27060ba2))
* **build:** harden the release path from the template ([5555712](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/5555712a593a3670a1fe4dfa771fd7b1fdc403e8))
* **build:** rebuild versions.json from the published releases ([c694ab0](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/c694ab045a4b294be9c4a111fb16faaee17e571c))
* **deps:** move the fast-uri override off the vulnerable line ([59c6c8e](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/59c6c8e70d27bf6af26540e307b7f96f4695fd4f))

## [2.0.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.3.0...2.0.0) (2026-08-29)

### ⚠ BREAKING CHANGES

* **plugin:** minAppVersion is now 1.13.0 (was 1.8.7). The settings pane
uses the declarative settings API introduced in Obsidian 1.13.

- getSettingDefinitions() replaces display(). The filesystem-discovered
  folder list is cached on the tab (the scan is async while the definitions
  are sync): a missing cache renders a scanning row, starts the scan, and
  update() re-renders when it lands. Each discovered folder is a toggle
  behind a folder:<name> control key — searchable, and a failed write rolls
  the toggle back.
- Persistence stays in the domain methods (updateEnabledFolders,
  updateAllowedExtensions), now routed through the serialized
  persist-then-commit updateSettings; their background indexing side effects
  (sync, rebuild, indexer filter) run strictly AFTER the write lands, so a
  failed persist can no longer rebuild the index against a filter that was
  never stored.
- The extensions editor keeps its draft-plus-Save semantics (applying the
  list triggers a full background rebuild — never per keystroke), gains an
  in-flight guard, and reports a failed persist instead of a false success
  notice.
- Info rows carry a no-op render hook — the framework skips a definition
  with neither control nor render.
- Support block via an unlayered .setting-item.hf-settings-embed rule.
- Tests: settings-guard.spec.ts + settings-write.spec.ts (10 behavioral
  tests; mutation-checked against an optimistic commit, an unserialized
  chain, and side-effects-before-commit — 4/1/3 tests fail respectively).
- README states the 1.13 requirement; AGENTS.md gains the
  declarative-settings section with the repo-specific shapes.

### Features

* **plugin:** declare the settings tab (Obsidian 1.13 declarative settings) ([90835e3](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/90835e3d5d41569d9b74ae5a663cbf83bbfd6f18))
* **plugin:** show what's new in a tab instead of a modal dialog ([e634d56](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/e634d56ba54e6b4c0893e2b4b653119e691cbf60))
* **plugin:** surface support CTAs everywhere users can see them ([deb2d31](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/deb2d31a1616d2f619c59d726a7db25d144ff82c))

### Bug Fixes

* **build:** align with the catalog reviewer's archive, ruleset and audit ([5b3444b](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/5b3444b41fed9123dd37bf63d8196de7eef7921d))
* **plugin:** harden after adversarial review ([15b46ec](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/15b46ecafd5746f23ccacc17d67bd74677059424))
* **release:** dispatch the workflow at the pushed branch ([6407103](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/6407103ee771252cb98f8d2813bf7b59c6fdbd42))

## [1.3.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.2.0...1.3.0) (2026-07-29)

### Features

* **plugin:** aggregate what's new dialogs across simultaneously updated plugins ([16ed1e3](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/16ed1e3ef1b1dc6d0966f70feba22542374466f3))

## [1.2.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.1.0...1.2.0) (2026-07-29)

### Features

* **plugin:** add Knowii community to the what's new dialog and harden it ([3c3362b](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/3c3362be42dfcc5b07ef80a5d343ffef33d7059c))

## [1.1.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.0.4...1.1.0) (2026-07-27)

### Features

* **plugin:** show a what's new dialog once after plugin updates ([f775b01](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/f775b01f40047cbb51aaf53bc2dbbb3f53d411e0))

## [1.0.4](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.0.3...1.0.4) (2026-07-17)

## [1.0.3](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.0.2...1.0.3) (2026-05-14)

## [1.0.2](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.0.1...1.0.2) (2026-05-13)

## [1.0.1](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/1.0.0...1.0.1) (2026-05-13)

## [1.0.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/0.2.0...1.0.0) (2026-05-13)

## [0.2.0](https://github.com/dsebastien/obsidian-hidden-folders-access/compare/0.1.0...0.2.0) (2026-04-22)

### Features

* **all:** indexing does not fail anymore when a configured folder does not exist ([db78f3f](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/db78f3f2253934c3f46819129e839c9fef83c2ce))

## 0.1.0 (2026-04-15)

### Features

* **all:** added explicit save buttons for the settings ([66ecc56](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/66ecc56fc1ad4693fac93b834651f468eacbbe2e))
* **all:** added extension filtering ([05e1e55](https://github.com/dsebastien/obsidian-hidden-folders-access/commit/05e1e55d3c17fccf7c5aacd16ceb19556e15dac4))

## 0.1.0 (2026-04-15)

Initial release. See [docs/release-notes.md](./docs/release-notes.md) for details.

















