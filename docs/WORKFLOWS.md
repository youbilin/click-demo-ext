# Recording workflows

The welcome screen and **Getting started** button offer three built-in workflows:

- **Product demo**: a 16:9 stage, a light framed window and calm motion.
- **Guided tutorial**: original proportions, readable callouts and slower default pacing.
- **Article guide**: clean screenshots, a focused article crop and Markdown-oriented exports.

Choosing a workflow changes the default for future recordings. In Getting started, **Apply style to this demo** applies it to the current project. This preserves every step's text, annotations, redactions, audio, geometry and explicit timing. Undo restores the previous presentation. Custom brand presets remain available in Export.

The guide can be dismissed and reopened from the toolbar. It includes recording, editing and sharing instructions plus actions to start a recording or try the sample. Preferences are local to each browser or desktop workspace.

On Windows, choose a window, a region or a display. In the extension, start on the page to record with the toolbar icon or Alt+Shift+R. The extension keeps its existing activeTab permission model.

Brand presets include the audio-export choice, so a deliberately silent export stays silent when its preset is reapplied.

## Screenshot repair

The inspector shows the number of screenshots needing attention. Open **Screenshot review** to jump to missing, unreadable or unfinished screenshots. **Replace frame** accepts PNG, JPEG or WebP and resizes the replacement to a maximum edge of 1920 pixels.

Replacement commits the image and metadata together, clears the missing-frame state and preserves captions, annotations, audio and step timing. Existing privacy regions are applied to the replacement. Review those regions against the new image before sharing it.

The prior project is saved as a version. Undo restores the previous screenshot bytes, including on Windows; redo restores the replacement. A failed or conflicting save keeps the prior project intact. Windows replacements use fresh image filenames, so interrupted writes cannot overwrite the last committed screenshot.

## Continued recording and partial retakes

**Continue recording** appends new steps to the current project. Its original steps, screenshot pixels and editing data remain intact. Windows recording Undo stops at the original step count. Stopping without new steps preserves the project.

**Retake this step** starts an independent source recording. After recording, choose a reviewed screenshot to replace the selected original step. Captions, annotations, audio and timing stay intact. The original project is checkpointed first; the source remains saved separately. **Keep as a separate recording** removes the retake link instead of changing the original project.

The extension queues a request from Studio. Return to the target page and use Alt+Shift+R or **Start recording** in the toolbar popup to grant access to that page. A failed permission check leaves the request queued and the original project intact. The request survives an extension-worker restart and can be cancelled in Studio or the popup. Windows uses its capture selector; cancelling it clears the request.

These actions validate the exact saved project version, block unfinished screenshot review, and enforce the forty-step cap before starting. If the target changed while a retake was recording, Studio keeps the source and asks you to reopen the target. Recording actions are hidden in the standalone web workbench.

## Project library and backups

Search the library by project title or website. **Projects** and **Archived** separate current work from projects you want to retain. **Archive** moves the current project to Archived; **Restore to projects** brings it back. Archiving keeps screenshot files, editing data and saved versions, and survives an application restart.

Choose **Select**, tick projects or **Select visible**, and use **Back up ZIP**. The archive contains an independent `.clickdemo.json` file per project and `backup-index.json`. Unzip it and import the project files individually. Backups retain portable revisions and apply the same destructive pixel redaction and metadata sanitization as other exports. Repair missing images and finish screenshot review before backing up.

Each backup is limited to 128 MiB to bound memory use. Select fewer projects for separate ZIPs when a library is larger. A cancelled download leaves the projects in place.

**Clean storage** removes unused screenshot files while preserving active projects, archived projects, saved versions and native metadata backups. Library mutations wait until recording ends and failed saves are retried. Archive writes validate the exact stored revision, so another editor cannot silently overwrite a project.
