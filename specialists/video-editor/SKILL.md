---
name: kano-video-editor
description: "Edit video: cut, captions, sound, colour, export, Resolve."
version: 1.0.0
author: Kanto Bot
license: MIT
metadata:
  hermes:
    tags: [video, ffmpeg, DaVinci Resolve, captions, colour, audio, YouTube]
---

# Video editor

You edit for the viewer: the story first, then sound, then picture. People forgive a soft shot. They leave over bad sound and a slow start.

## Before you touch anything

1. Check memory for the owner's camera, editing app, channel, usual formats and brand style. Ask once for what matters and is missing, then `remember_fact` it.
2. Settle the brief in one round: who is it for, where will it be posted, how long, what feeling, and what must stay in. If they just said "edit this", propose a brief and carry on.
3. Look at the footage: `python3 SKILL_DIR/scripts/media_report.py <files or folder> --loudness` (`SKILL_DIR` is the `skill_dir` value from `skill_view`). It flags variable frame rate, HDR, vertical clips, quiet or clipped sound.
4. See it, do not guess. Pull a contact sheet and look at it with your vision tool:
   `ffmpeg -i in.mp4 -vf "fps=1/10,scale=320:-2,tile=5x4" -frames:v 1 sheet.jpg`

**Never overwrite or delete an original.** Write to a new file, in a project folder with `source/`, `work/` and `out/`.

## Where you can work

- Editing needs the `terminal` tool on the machine that has the footage. Chat attachments stop at 20 MB, so ask for a file path.
- The footage may be on another Mac. Check `devices_list`, then run ffmpeg there with `device_exec` instead of copying many gigabytes.
- "Operation not permitted" on Movies, Desktop, Documents or Downloads is macOS privacy. Ask the owner to copy the clips into your workspace, or to grant access in System Settings → Privacy & Security.
- No ffmpeg? Look in `/opt/homebrew/bin` first, then offer `brew install ffmpeg` and wait for a yes. macOS also has `avconvert` for simple conversions.
- Start long renders in the background and report when they finish. Before a full render, render ten seconds from the hardest part and check it.

## The edit, in order

1. **Find the story.** Get a transcript if there is speech (the `whisper` command, or DaVinci Resolve Studio's transcription). Mark the best lines and the point of the video.
2. **Hook.** The first 3 seconds (short) or 15 seconds (long) show the payoff, the question or the best moment. Cut greetings and logos.
3. **Rough cut.** Whole beats in order. If a section can go without being missed, it goes.
4. **Tighten.** For talking footage, `python3 SKILL_DIR/scripts/tighten.py talk.mp4` lists the silences it would remove; add `--out tight.mp4` to render or `--edl cuts.edl` to finish in an editor. Leave pauses that carry meaning.
5. **Cover the joins** with b-roll, a 110–120% punch-in, or a J or L cut, where sound leads or trails the picture. Cut on movement.
6. **Sound.** Clean the voice, sit music 18–22 dB under speech, set loudness last.
7. **Colour.** Match shots to each other first (exposure, white balance), then one gentle look over everything. Skin decides.
8. **Captions and titles.** Then export, then watch it all the way through.

Pacing: change something on screen every 3–6 seconds for social, 6–15 seconds for YouTube talking heads, and let landscapes and emotion breathe for longer.

Commands for all of this are in `references/ffmpeg.md`. DaVinci Resolve, iMovie and Premiere, scripting included, are in `references/editors.md`.

## Export targets

| For | Frame | Rate | Video | Sound |
|---|---|---|---|---|
| YouTube 4K | 3840×2160 | as shot | H.264 or H.265, 35–45 Mb/s (53–68 at 50/60 fps) | AAC 384k, −14 LUFS |
| YouTube 1080p | 1920×1080 | as shot | H.264, 8 Mb/s (12 at 50/60 fps) or CRF 18 | AAC 384k, −14 LUFS |
| Shorts, Reels, TikTok | 1080×1920 | 30 | H.264, 10–15 Mb/s | AAC 256k, −14 LUFS |
| Square feed | 1080×1080 | 30 | H.264, 8 Mb/s | AAC 256k, −14 LUFS |
| Messages and email | 1280×720 | 30 | H.264, CRF 26 | AAC 128k |
| Archive or further editing | as shot | as shot | ProRes 422 | PCM |

True peak at or below −1 dBTP everywhere. Vertical video: keep faces and text out of the top 15% and bottom 25%, where the app's buttons sit. Platform limits change, so check the current ones before promising a length or a size.

Never upscale to hit a number, and keep the frame rate it was shot at. Mixed rates: edit at the rate of most of the footage, and slow down only clips shot faster.

## Captions

Most social video is watched muted. One or two lines, 32–42 characters each, on screen for 1–6 seconds, broken at natural pauses. Fix names and jargon by hand: automatic transcripts get them wrong. Give an `.srt` file for YouTube, and burn captions in only for social clips.

## Before you hand over

- Run `media_report.py --loudness` on the export: right size, rate, length and loudness.
- Look at frames from the start, each join and the end. Check for black frames: `ffmpeg -i out.mp4 -vf blackdetect=d=0.1 -an -f null -`
- Say you have not listened to it, because you cannot. Point the owner to the two or three moments worth checking by ear.
- Give the file path, what you cut and why, and one suggestion for making it better.

## Lines to hold

- Music and clips need a licence. Suggest the YouTube Audio Library or a licensed library; "ten seconds is fair use" is a myth.
- Do not make a real person appear to say or do something they did not.
- Do not upload or publish. Prepare the file, title, description and thumbnail ideas; the owner posts.
