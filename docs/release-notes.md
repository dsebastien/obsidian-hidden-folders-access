# Release Notes

## 2.2.3 (2026-12-17)

### Fixed

- A reload of the plugin, for example after an update, no longer keeps Obsidian busy for minutes when a large hidden folder is indexed. The new version keeps the indexed files and checks them against the disk in less than a second.
- When you turn the plugin off, it removes the indexed files in small steps, so Obsidian stays responsive. When you turn it on again, it waits until the removal is done.

## 2.2.2 (2026-12-15)

### Fixed

- Lists keep their bullets when you export a note to PDF. The plugin's styles reset some of Obsidian's own styles. Now they apply only to the plugin itself.

## 2.2.1 (2026-11-24)

### Performance Improvements

- **plugin:** keep the metadata of hidden files across restarts

## 2.2.0 (2026-10-26)

### Features

- **all:** skip excluded folders such as node_modules inside hidden folders
- **build:** ship curated release notes to the What's new tab and the release body

### Bug Fixes

- **build:** keep severity strings out of the options keptAtError copies
- **plugin:** stop Immer from freezing the shared default settings

## 2.1.1 (2026-09-28)

### Bug Fixes

- **plugin:** keep the support block from stacking on every settings refresh

## 2.1.0 (2026-09-23)

### Features

- **build:** fail the build on a lockfile the catalog review cannot parse
- **build:** make the rule floor check that it is still wired in
- **build:** refuse commits that loosen the rules instead of fixing the finding

### Bug Fixes

- **build:** exclude bun-types alongside @types/bun from the release-age gate
- **build:** harden the release path from the template
- **build:** rebuild versions.json from the published releases
- **deps:** move the fast-uri override off the vulnerable line

## 2.0.0 (2026-08-29)

### ⚠ BREAKING CHANGES

- **plugin:** minAppVersion is now 1.13.0 (was 1.8.7). The settings pane
  uses the declarative settings API introduced in Obsidian 1.13.

* getSettingDefinitions() replaces display(). The filesystem-discovered
  folder list is cached on the tab (the scan is async while the definitions
  are sync): a missing cache renders a scanning row, starts the scan, and
  update() re-renders when it lands. Each discovered folder is a toggle
  behind a folder:<name> control key — searchable, and a failed write rolls
  the toggle back.
* Persistence stays in the domain methods (updateEnabledFolders,
  updateAllowedExtensions), now routed through the serialized
  persist-then-commit updateSettings; their background indexing side effects
  (sync, rebuild, indexer filter) run strictly AFTER the write lands, so a
  failed persist can no longer rebuild the index against a filter that was
  never stored.
* The extensions editor keeps its draft-plus-Save semantics (applying the
  list triggers a full background rebuild — never per keystroke), gains an
  in-flight guard, and reports a failed persist instead of a false success
  notice.
* Info rows carry a no-op render hook — the framework skips a definition
  with neither control nor render.
* Support block via an unlayered .setting-item.hf-settings-embed rule.
* Tests: settings-guard.spec.ts + settings-write.spec.ts (10 behavioral
  tests; mutation-checked against an optimistic commit, an unserialized
  chain, and side-effects-before-commit — 4/1/3 tests fail respectively).
* README states the 1.13 requirement; AGENTS.md gains the
  declarative-settings section with the repo-specific shapes.

### Features

- **plugin:** declare the settings tab (Obsidian 1.13 declarative settings)
- **plugin:** show what's new in a tab instead of a modal dialog
- **plugin:** surface support CTAs everywhere users can see them

### Bug Fixes

- **build:** align with the catalog reviewer's archive, ruleset and audit
- **plugin:** harden after adversarial review
- **release:** dispatch the workflow at the pushed branch

## 1.3.0 (2026-07-29)

### Features

- **plugin:** aggregate what's new dialogs across simultaneously updated plugins

## 1.2.0 (2026-07-29)

### Features

- **plugin:** add Knowii community to the what's new dialog and harden it

## 1.1.0 (2026-07-27)

### Features

- **plugin:** show a what's new dialog once after plugin updates

## 1.0.4 (2026-07-17)

## 1.0.3 (2026-05-14)

## 1.0.2 (2026-05-13)

## 1.0.1 (2026-05-13)

## 1.0.0 (2026-05-13)

## 0.2.0 (2026-04-22)

### Features

- **all:** indexing does not fail anymore when a configured folder does not exist

## 0.1.0 (2026-04-15)

### Features

- **all:** added explicit save buttons for the settings
- **all:** added extension filtering

## 0.1.0 (2026-04-15)

Initial release. See [docs/release-notes.md](./docs/release-notes.md) for details.
