# Media check fixture

`input.json` is a self-authored collection: the names of the media files, the
front template and style sheet of its note type, and its notes. `anki.json` is
what the media check of Anki 26.11 said about it on Windows.

`media check --all` must not call a file unused that Anki would keep. It keeps
more than Anki does: files that only a template or style sheet shows, that are
named in plain text, or whose URL-encoded name Anki does not decode.
