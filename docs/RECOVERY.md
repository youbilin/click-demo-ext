# Recording recovery

Browser captures commit the screenshot and its step in one IndexedDB transaction. A pending capture is kept in browser session storage until the transaction is acknowledged. If storage fails, the toolbar and recorder show a failure and offer **Retry save**. Later clicks wait for that retry. A worker restart cannot duplicate an acknowledged step. Browser restarts retain completed steps and mark unfinished recordings as interrupted; the pending browser-session image does not survive closing Chrome.

Desktop captures flush a local `.capture-pending.json` journal before writing the image and `session.json`. The app reports a captured step only after both writes succeed. A failed save pauses recording and the HUD offers **Retry save**. Stopping attempts that save once more and reports any remaining failure. When the app launches, it replays valid journals, retains completed OCR pixels, resumes pending OCR, and marks unfinished recordings as interrupted. Recovery requires that the journal itself could be written; a full or inaccessible disk can prevent that too.

Each desktop metadata save retains `session.previous.json`. A damaged `session.json` is restored from a valid previous copy on launch. Unrecoverable files stay in place and the workbench shows a warning. Keep portable project backups on another disk for protection against disk failure.

Storage cleanup removes image files that no active project, checkpoint, previous metadata backup, or pending desktop journal references. It preserves damaged projects for manual recovery. Deleting a project also deletes its version history and local recovery files.

Agent tools write project files through a flushed temporary file and atomic rename. Folder images are saved before project metadata, and changes detected since the agent opened the project reject the save.
