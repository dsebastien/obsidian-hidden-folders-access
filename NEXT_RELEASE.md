### Fixed

- A reload of the plugin, for example after an update, no longer keeps Obsidian busy for minutes when a large hidden folder is indexed. The new version keeps the indexed files and checks them against the disk in less than a second.
- When you turn the plugin off, it removes the indexed files in small steps, so Obsidian stays responsive. When you turn it on again, it waits until the removal is done.
