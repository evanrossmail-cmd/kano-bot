#!/usr/bin/env python3
"""Describe video and audio files the way an editor needs. Needs ffmpeg and ffprobe; standard library only.

    python3 media_report.py clip.mov [more files or a folder] [--loudness] [--json]

Reports length, frame size and rate, variable frame rate, codec, HDR or log, rotation, audio layout and,
with --loudness, integrated loudness and true peak (this reads the whole file, so it takes longer).
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys

VIDEO = {".mp4", ".mov", ".m4v", ".mkv", ".avi", ".webm", ".mts", ".m2ts", ".mxf", ".braw", ".insv", ".360"}
AUDIO = {".wav", ".mp3", ".m4a", ".aac", ".flac", ".aif", ".aiff", ".ogg", ".opus"}


def tool(name):
    found = os.environ.get(name.upper()) or shutil.which(name) or next((p for p in (f"/opt/homebrew/bin/{name}", f"/usr/local/bin/{name}") if os.path.exists(p)), None)
    if not found:
        sys.exit(f"{name} is not installed. Ask the owner before running: brew install ffmpeg")
    return found


def rate(text):
    try:
        a, b = (text or "0/1").split("/")
        return float(a) / float(b) if float(b) else 0.0
    except ValueError:
        return 0.0


def exact(fps):
    """A constant frame rate as a fraction ffmpeg takes: 29.97 is really 30000/1001."""
    for base in (24, 30, 48, 60, 120):
        if abs(fps - base * 1000 / 1001) < 0.004:
            return f"{base * 1000}/1001"
    return f"{round(fps)}/1" if abs(fps - round(fps)) < 0.02 else f"{round(fps * 1000)}/1000"


def clock(seconds):
    s = int(round(seconds))
    return f"{s // 3600}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def report(path, loudness):
    r = subprocess.run([tool("ffprobe"), "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], capture_output=True, text=True)
    if r.returncode:
        return {"file": path, "error": (r.stderr.strip().splitlines() or ["cannot be read"])[-1]}
    info = json.loads(r.stdout)
    fmt = info.get("format", {})
    out = {"file": path, "seconds": round(float(fmt.get("duration") or 0), 2), "size_mb": round(int(fmt.get("size") or 0) / 1e6, 1), "notes": []}
    video = next((s for s in info["streams"] if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    audio = [s for s in info["streams"] if s["codec_type"] == "audio"]
    if video:
        avg, nominal = rate(video.get("avg_frame_rate")), rate(video.get("r_frame_rate"))
        turn = next((abs(int(float(d["rotation"]))) for d in video.get("side_data_list", []) if "rotation" in d), 0) % 180
        w, h = video.get("width", 0), video.get("height", 0)
        if turn == 90:
            w, h = h, w
        transfer = video.get("color_transfer", "")
        out["video"] = {"codec": video.get("codec_name"), "width": w, "height": h, "fps": round(avg or nominal, 3), "rate": exact(avg or nominal), "pixel_format": video.get("pix_fmt"),
                        "transfer": transfer or "unknown", "primaries": video.get("color_primaries", "unknown"), "mbps": round(int(video.get("bit_rate") or fmt.get("bit_rate") or 0) / 1e6, 1)}
        if avg and nominal and abs(avg - nominal) / nominal > 0.005:
            out["notes"].append(f"Variable frame rate ({avg:.2f} average, {nominal:.2f} nominal): sound can drift in an editor. Convert it to a constant rate first.")
        if transfer in ("smpte2084", "arib-std-b67"):
            out["notes"].append("HDR footage: tone-map it for a normal (SDR) export or it will look washed out.")
        if video.get("codec_name") == "hevc":
            out["notes"].append("H.265: heavy to scrub in an editor. Make proxies or ProRes copies if playback stutters.")
        if h > w:
            out["notes"].append("Vertical video.")
        if video.get("field_order") not in (None, "progressive", "unknown"):
            out["notes"].append("Interlaced: deinterlace it (bwdif) before scaling.")
    if audio:
        out["audio"] = [{"codec": s.get("codec_name"), "channels": s.get("channels"), "rate": int(s.get("sample_rate") or 0)} for s in audio]
        if len(audio) > 1:
            out["notes"].append(f"{len(audio)} separate audio tracks: check which one is the good microphone.")
        if loudness:
            t = subprocess.run([tool("ffmpeg"), "-hide_banner", "-nostats", "-i", path, "-vn", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], capture_output=True, text=True).stderr
            grab = lambda p: next((float(m) for m in re.findall(p, t)[-1:]), None)
            out["loudness_lufs"], out["true_peak_dbfs"] = grab(r"I:\s+(-?[\d.]+) LUFS"), grab(r"Peak:\s+(-?[\d.]+) dBFS")
            if out["true_peak_dbfs"] is not None and out["true_peak_dbfs"] > -0.5:
                out["notes"].append("The sound peaks at the limit and may be clipped. Listen before relying on it.")
            if out["loudness_lufs"] is not None and out["loudness_lufs"] < -30:
                out["notes"].append("Very quiet recording: raising it will raise the background noise too.")
    elif video:
        out["notes"].append("No sound.")
    return out


def main():
    ap = argparse.ArgumentParser(description="Describe video and audio files for an editor.")
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--loudness", action="store_true")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    files = []
    for p in a.paths:
        p = os.path.expanduser(p)
        if os.path.isdir(p):
            files += sorted(os.path.join(p, f) for f in os.listdir(p) if not f.startswith(".") and os.path.splitext(f)[1].lower() in VIDEO | AUDIO)
        else:
            files.append(p)
    if not files:
        sys.exit("No video or audio files found there.")
    results = [report(f, a.loudness) for f in files]
    if a.json:
        print(json.dumps(results, indent=1))
        return
    for r in results:
        print(f"\n{r['file']}")
        if "error" in r:
            print(f"  Could not read it: {r['error']}")
            continue
        print(f"  {clock(r['seconds'])} · {r['size_mb']} MB")
        if "video" in r:
            v = r["video"]
            print(f"  Video {v['width']}×{v['height']} · {v['fps']} fps · {v['codec']} {v['pixel_format']} · {v['mbps']} Mb/s · {v['transfer']}")
        for i, s in enumerate(r.get("audio", [])):
            print(f"  Audio {i + 1}: {s['channels']} channel(s) · {s['rate']} Hz · {s['codec']}")
        if r.get("loudness_lufs") is not None:
            print(f"  Loudness {r['loudness_lufs']} LUFS · true peak {r['true_peak_dbfs']} dBFS")
        for n in r["notes"]:
            print(f"  ! {n}")
    print(f"\n{len(results)} file(s), {clock(sum(r.get('seconds', 0) for r in results))} in total.")


if __name__ == "__main__":
    main()
