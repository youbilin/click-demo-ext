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
