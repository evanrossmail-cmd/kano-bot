# A2UI briefings in Kanto chat

Ask a Hermes agent to “show a briefing card with the options and next steps.” The registered show_briefing tool takes a title and up to twelve heading/text sections. Sections may also carry up to four factual label/value pairs. The host assigns the IDs and stores two A2UI v0.8 messages in one ordinary transcript card: surfaceUpdate defines the Column, Row and Text components, and beginRendering selects the root. Web and macOS clients resolve that root and its ordered child IDs after receiving the card or reloading the conversation.

This is a read-only subset of the [upstream v0.8 protocol](https://github.com/a2ui-project/a2ui/tree/main/specification/v0_8). It does not load a remote catalog, evaluate markup, dispatch actions or accept arbitrary A2UI streams. Existing Kanto action and approval cards continue to use their own authenticated handlers.
