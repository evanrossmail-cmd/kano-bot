#!/usr/bin/env python3
"""Cut the silences out of a talking video. Needs ffmpeg; standard library only. The original is never changed.

    python3 tighten.py talk.mp4                         # only list what would be cut
    python3 tighten.py talk.mp4 --out tight.mp4         # render it
    python3 tighten.py talk.mp4 --edl cuts.edl          # an edit list to finish in DaVinci Resolve or Premiere

--threshold is how quiet counts as silence (dB below full scale), --min-silence the shortest gap to cut,
--pad the breath left on each side. If words are clipped, raise --pad or lower --threshold.
"""
import argparse
import os
import re
import subprocess
import sys
from array import array

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from media_report import clock, report, tool  # noqa: E402


def silences(path, threshold, shortest):
    text = subprocess.run([tool("ffmpeg"), "-hide_banner", "-nostats", "-i", path, "-vn", "-af", f"silencedetect=noise={threshold}dB:d={shortest}", "-f", "null", "-"], capture_output=True, text=True).stderr
    starts = [float(x) for x in re.findall(r"silence_start: (-?[\d.]+)", text)]
    ends = [float(x) for x in re.findall(r"silence_end: (-?[\d.]+)", text)]
    return starts, ends


def keep_list(starts, ends, total, pad):
    keep, at = [], 0.0
    for i, s in enumerate(starts):
        e = ends[i] if i < len(ends) else total
        stop = max(0.0, s) + (pad if s > 0.05 else 0)
        resume = e - pad if e < total - 0.05 else total
        if resume <= stop:
            continue
        if stop - at > 0.08:
            keep.append((at, stop))
        at = resume
    if total - at > 0.08:
        keep.append((at, total))
    return keep


def exact_rate(video):
    a, b = (video["rate"] if video else "25/1").split("/")
    return float(a) / float(b)


def cut_sound(path, keep, out, channels):
    """Write only the kept sound as raw audio, with a 10 ms fade at every join so none of them click."""
    channels = 1 if channels == 1 else 2
    size, fade = 2 * channels, 480
    p = subprocess.Popen([tool("ffmpeg"), "-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:a:0", "-f", "s16le", "-ar", "48000", "-ac", str(channels), "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    at = 0
    with open(out, "wb") as f:
        for s, e in keep:
            start, count = round(s * 48000), round(e * 48000) - round(s * 48000)
            while at < start:
                got = p.stdout.read(min(1 << 20, (start - at) * size))
                if not got:
                    break
                at += len(got) // size
            block = array("h", p.stdout.read(count * size)[: count * size])
            at += len(block) // channels
            block.extend([0] * (count * channels - len(block)))  # the sound track can end before the picture
            for i in range(min(fade, count // 2)):
                for c in range(channels):
                    block[i * channels + c] = block[i * channels + c] * i // fade
                    j = (count - 1 - i) * channels + c
                    block[j] = block[j] * i // fade
            block.tofile(f)
    p.stdout.close()
    p.wait()
    return channels


def timecode(seconds, fps):
    base = round(fps)
    frames = round(seconds * fps)
    return f"{frames // (base * 3600):02d}:{frames // (base * 60) % 60:02d}:{frames // base % 60:02d}:{frames % base:02d}"


def main():
    ap = argparse.ArgumentParser(description="Cut the silences out of a talking video.")
    ap.add_argument("input")
    ap.add_argument("--out")
    ap.add_argument("--edl")
    ap.add_argument("--threshold", type=float, default=-35)
    ap.add_argument("--min-silence", type=float, default=0.6)
    ap.add_argument("--pad", type=float, default=0.12)
    ap.add_argument("--crf", type=int, default=18)
    a = ap.parse_args()
    path = os.path.expanduser(a.input)
    info = report(path, False)
    if "error" in info:
        sys.exit(f"Could not read {path}: {info['error']}")
    if not info.get("audio"):
        sys.exit("This file has no sound, so there are no silences to find.")
    total, video = info["seconds"], info.get("video")
    keep = keep_list(*silences(path, a.threshold, a.min_silence), total, a.pad)
    if not keep:
        sys.exit("Everything is below the threshold. Lower it, for example --threshold -45.")
    fps = exact_rate(video)
    if video:
        # Cut on whole frames, so picture and sound lose exactly the same amount at every join.
        frames = [(round(s * fps), round(e * fps)) for s, e in keep]
        keep = [(s / fps, e / fps) for s, e in frames if e > s]
    length = sum(e - s for s, e in keep)
    print(f"{len(keep)} pieces kept: {clock(total)} becomes {clock(length)} ({(total - length) / total * 100 if total else 0:.0f}% shorter).")
    for s, e in keep[:200]:
        print(f"  keep {s:8.2f} → {e:8.2f}  ({e - s:.2f} s)")
    if a.edl:
        name = os.path.basename(path)
        lines, at = ["TITLE: Tightened", "FCM: NON-DROP FRAME", ""], 3600.0
        for i, (s, e) in enumerate(keep, 1):
            n = round(e * fps) - round(s * fps)
            lines += [f"{i:03d}  AX       AA/V  C        {timecode(s, fps)} {timecode(e, fps)} {timecode(at, fps)} {timecode(at + n / fps, fps)}", f"* FROM CLIP NAME: {name}", ""]
            at += n / fps
        open(os.path.expanduser(a.edl), "w").write("\n".join(lines))
        print(f"Wrote {a.edl}")
    if a.out:
        out = os.path.expanduser(a.out)
        if os.path.abspath(out) == os.path.abspath(path):
            sys.exit("Choose a different output name: the original is never overwritten.")
        sound, script = out + ".sound.tmp", out + ".filter.tmp"
        args = ["-f", "s16le", "-ar", "48000", "-ac", str(cut_sound(path, keep, sound, info["audio"][0]["channels"])), "-i", sound]
        try:
            if video:
                picks = "+".join(f"gte(n,{round(s * fps)})*lt(n,{round(e * fps)})" for s, e in keep)
                with open(script, "w") as f:
                    f.write(f"[0:v:0]fps={video['rate']},select='{picks}',setpts=N/FRAME_RATE/TB[v]")
                args = ["-i", path, *args, "-filter_complex_script", script, "-map", "[v]", "-map", "1:a", "-c:v", "libx264", "-crf", str(a.crf), "-preset", "medium", "-pix_fmt", "yuv420p"]
            r = subprocess.run([tool("ffmpeg"), "-hide_banner", "-loglevel", "error", "-n", *args, "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", out], capture_output=True, text=True)
        finally:
            for f in (sound, script):
                if os.path.exists(f):
                    os.remove(f)
        if r.returncode:
            sys.exit(f"ffmpeg stopped: {r.stderr.strip()[-600:]}")
        print(f"Wrote {out} ({clock(report(out, False)['seconds'])})")


if __name__ == "__main__":
    main()
