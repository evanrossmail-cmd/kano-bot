# Working with the owner's editor

Prefer finishing in the app they already use: they can then adjust everything you did.

## DaVinci Resolve

- **Hand over an edit:** `tighten.py --edl cuts.edl`, then in Resolve File → Import → Timeline, with the clip already in the media pool. Set the timeline frame rate before the first clip goes in; it cannot be changed afterwards.
- **Captions:** File → Import → Subtitle takes an `.srt`.
- **Pages:** Cut or Edit for the edit, Fairlight for sound, Color for grading, Deliver for export.
- **Colour, in order:** a colour space transform for log footage, exposure and white balance, matching between shots, then the look on its own node or an adjustment clip. Read the scopes: skin sits near the skin-tone line on the vectorscope, and whites below 940 (10-bit).
- **Voice:** in Fairlight, EQ, then compressor, then limiter at −1 dB. Voice Isolation needs Studio, and 40–60% sounds more natural than 100%.
- **Playback stutters:** Playback → Timeline Proxy Resolution → Half, or generate proxies.
- **Free or Studio?** The free version has most tools. Studio adds the AI features, more noise reduction, some codecs, more than UHD and running scripts from outside the app. Check the edition before suggesting a feature.

### Scripting Resolve

The API guide is on the Mac at `/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/README.txt`. Read it before writing a script, because method names change between versions.

A script saved in `~/Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility/` appears under Workspace → Scripts, and the owner runs it from there. Good jobs for a script: building bins, importing a folder, laying clips on a timeline, adding markers, queueing renders. Work on a duplicate of the timeline, never the only copy.

## iMovie

No edit lists or caption files. Give it finished pieces: trimmed clips, cleaned sound, titles as PNG with transparency. For anything more, Resolve is free.

## Premiere Pro and Final Cut Pro

Premiere imports EDL and SRT. Final Cut takes FCPXML rather than EDL; Resolve can convert between them.

## Showing the owner

If `your_mac_point` is offered, use it to show where a control is. Leave the app in the owner's hands while they are editing.
