# ffmpeg recipes

Quote every path. Add `-n` so nothing is overwritten. Test on ten seconds first with `-ss 60 -t 10` before `-i`.

## Fix the source first

```bash
# Variable to constant frame rate (phones, screen recordings). Use the real rate: 30000/1001, 25, 60
ffmpeg -n -i in.mp4 -vf fps=30 -c:v libx264 -crf 16 -preset medium -c:a aac -b:a 256k cfr.mp4

# Light copies for smooth editing
ffmpeg -n -i in.mov -vf scale=-2:720 -c:v prores_ks -profile:v 0 -c:a pcm_s16le proxy.mov

# HDR (iPhone, HLG or PQ) to normal SDR
ffmpeg -n -i hdr.mov -vf "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p" -c:v libx264 -crf 18 -c:a copy sdr.mp4
```

## Cut and join

```bash
# Exact cut (re-encodes)
ffmpeg -n -ss 00:01:12.5 -to 00:01:40 -i in.mp4 -c:v libx264 -crf 18 -c:a aac -b:a 256k cut.mp4
# Instant cut without quality loss, but it can only start on a keyframe
ffmpeg -n -ss 72 -to 100 -i in.mp4 -c copy cut.mp4

# Join clips with the same size, rate and codec. list.txt holds lines like: file 'a.mp4'
ffmpeg -n -f concat -safe 0 -i list.txt -c copy joined.mp4
# Join clips that differ
ffmpeg -n -i a.mp4 -i b.mp4 -filter_complex "[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:-1:-1,fps=30,setsar=1[v0];[1:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:-1:-1,fps=30,setsar=1[v1];[v0][0:a][v1][1:a]concat=n=2:v=1:a=1[v][a]" -map "[v]" -map "[a]" -c:v libx264 -crf 18 -c:a aac -b:a 256k joined.mp4
```

## Reframe

```bash
# Landscape to vertical, centre crop. Move the crop with the last-but-one number: crop=ih*9/16:ih:x:0
ffmpeg -n -i in.mp4 -vf "crop=ih*9/16:ih,scale=1080:1920" -c:v libx264 -crf 18 -c:a copy vertical.mp4
# Landscape to vertical on a blurred background, nothing cropped
ffmpeg -n -i in.mp4 -filter_complex "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=30:2[bg];[0:v]scale=1080:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2" -c:v libx264 -crf 18 -c:a copy vertical.mp4
# Speed up 2×
ffmpeg -n -i in.mp4 -filter_complex "[0:v]setpts=PTS/2[v];[0:a]atempo=2[a]" -map "[v]" -map "[a]" -c:v libx264 -crf 18 -c:a aac fast.mp4
```

## Sound

```bash
# Voice clean-up: rumble, hiss, harsh S, level. Listen for a watery sound; if there is one, lower nr
ffmpeg -n -i in.mp4 -c:v copy -af "highpass=f=80,afftdn=nr=10:nf=-40,deesser,acompressor=threshold=-20dB:ratio=3:attack=10:release=200" -c:a aac -b:a 256k voice.mp4

# Music that ducks under the voice
ffmpeg -n -i voice.mp4 -stream_loop -1 -i music.mp3 -filter_complex "[0:a]asplit=2[v][key];[1:a]volume=-12dB[m];[m][key]sidechaincompress=threshold=0.03:ratio=8:attack=50:release=600[duck];[v][duck]amix=inputs=2:duration=first:normalize=0[a]" -map 0:v -map "[a]" -c:v copy -c:a aac -b:a 256k -shortest mixed.mp4
```

Loudness, in two passes. The first measures; put its numbers into the second. One pass pumps the level up and down.

```bash
ffmpeg -hide_banner -i mixed.mp4 -vn -af loudnorm=I=-14:TP=-1:LRA=11:print_format=json -f null -
ffmpeg -n -i mixed.mp4 -c:v copy -af "loudnorm=I=-14:TP=-1:LRA=11:measured_I=<input_i>:measured_TP=<input_tp>:measured_LRA=<input_lra>:measured_thresh=<input_thresh>:offset=<target_offset>:linear=true" -ar 48000 -c:a aac -b:a 384k final.mp4
```

## Picture

```bash
# Gentle correction: exposure, contrast, saturation, then warmth
ffmpeg -n -i in.mp4 -vf "eq=brightness=0.03:contrast=1.06:saturation=1.08,colortemperature=temperature=6000" -c:v libx264 -crf 18 -c:a copy graded.mp4
# A look, or a camera maker's log conversion, from a .cube file
ffmpeg -n -i log.mov -vf "lut3d=file=look.cube" -c:v libx264 -crf 18 -c:a copy graded.mp4
# Steady a shaky clip in two passes
ffmpeg -i in.mp4 -vf vidstabdetect=shakiness=5:result=moves.trf -f null -
ffmpeg -n -i in.mp4 -vf "vidstabtransform=input=moves.trf:smoothing=20,unsharp=5:5:0.6" -c:v libx264 -crf 18 -c:a copy steady.mp4
```

## Captions and titles

```bash
# Burn in an .srt file. Colours are &HBBGGRR&
ffmpeg -n -i in.mp4 -vf "subtitles=captions.srt:force_style='FontName=Helvetica,FontSize=18,Bold=1,Outline=2,Shadow=0,MarginV=60'" -c:v libx264 -crf 18 -c:a copy captioned.mp4
```

`subtitles`, `drawtext`, `vidstab` and `zscale` depend on how ffmpeg was built. Check with `ffmpeg -hide_banner -filters | grep -E "subtitles|drawtext|vidstab|zscale"`. If one is missing, say so and do that step in the editor.

## Export

```bash
# Quality first (slow)
ffmpeg -n -i final.mov -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -c:a aac -b:a 384k -movflags +faststart out.mp4
# Speed first, on the Mac's media engine
ffmpeg -n -i final.mov -c:v h264_videotoolbox -b:v 12M -pix_fmt yuv420p -c:a aac -b:a 384k -movflags +faststart out.mp4
# Thumbnail candidate at 42 seconds
ffmpeg -n -ss 42 -i final.mp4 -frames:v 1 -q:v 2 thumb.jpg
```

`-pix_fmt yuv420p` keeps it playable everywhere. For H.265 add `-tag:v hvc1` or QuickTime will not open it.
