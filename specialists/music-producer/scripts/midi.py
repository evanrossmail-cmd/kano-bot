"""Write a Standard MIDI File with the Python standard library.

Paste this above your own code in sandbox_exec, or import it from a terminal:

    song = Song(bpm=92)
    song.track("Chords", program=4, channel=0)
    song.chord("Am7", start=0, beats=4)            # start and length are in beats
    song.chord("Fmaj7", start=4, beats=4, octave=3, velocity=70)
    song.track("Lead", program=80, channel=1)
    song.note("E5", start=0, beats=0.5)
    song.drums("Drums")                             # channel 10, General MIDI kit
    song.hit("kick", 0); song.hit("snare", 1); song.hit("hat", 0.5, velocity=60)
    song.save("outputs/idea.mid")
"""
import re
import struct

STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
CHORDS = {"": (0, 4, 7), "m": (0, 3, 7), "5": (0, 7), "dim": (0, 3, 6), "aug": (0, 4, 8), "sus2": (0, 2, 7), "sus4": (0, 5, 7), "6": (0, 4, 7, 9), "m6": (0, 3, 7, 9),
          "7": (0, 4, 7, 10), "maj7": (0, 4, 7, 11), "m7": (0, 3, 7, 10), "m7b5": (0, 3, 6, 10), "dim7": (0, 3, 6, 9), "mmaj7": (0, 3, 7, 11), "add9": (0, 4, 7, 14), "madd9": (0, 3, 7, 14),
          "9": (0, 4, 7, 10, 14), "maj9": (0, 4, 7, 11, 14), "m9": (0, 3, 7, 10, 14), "11": (0, 7, 10, 14, 17), "13": (0, 4, 10, 14, 21)}
DRUMS = {"kick": 36, "rim": 37, "snare": 38, "clap": 39, "hat": 42, "pedal": 44, "openhat": 46, "lowtom": 45, "midtom": 47, "hightom": 50, "crash": 49, "ride": 51, "tamb": 54, "cowbell": 56, "shaker": 70}
TICKS = 480


def pitch(name):
    """MIDI number for a note such as C4 (60), F#3 or Bb5."""
    m = re.fullmatch(r"([A-Ga-g])([#b]*)(-?\d+)", str(name))
    if not m:
        raise ValueError(f"not a note: {name!r} (write it like F#3)")
    n = STEP[m[1].upper()] + m[2].count("#") - m[2].count("b") + 12 * (int(m[3]) + 1)
    if not 0 <= n <= 127:
        raise ValueError(f"{name} is outside the MIDI range")
    return n


def chord_notes(name, octave=3):
    """Notes of a chord such as Am7, F#maj7, Bbsus4 or C/E."""
    body, _, bass = str(name).partition("/")
    m = re.fullmatch(r"([A-G][#b]?)(.*)", body)
    if not m or m[2] not in CHORDS:
        raise ValueError(f"unknown chord: {name!r}. Known types: {', '.join(k or 'major' for k in CHORDS)}")
    root = pitch(f"{m[1]}{octave}")
    low = [pitch(f"{bass}{octave - 1}")] if bass else []
    return low + [root + i for i in CHORDS[m[2]]]


def _varlen(n):
    out = [n & 127]
    while n > 127:
        n >>= 7
        out.append((n & 127) | 128)
    return bytes(reversed(out))


class Song:
    def __init__(self, bpm=120, time=(4, 4)):
        self.bpm, self.time, self.tracks = bpm, time, []

    def track(self, name, program=0, channel=0):
        """program is the General MIDI instrument, 0 to 127. Every track needs its own channel (0-15, 9 is drums)."""
        self.tracks.append({"name": name, "program": program, "channel": channel, "notes": []})
        return self

    def drums(self, name="Drums"):
        return self.track(name, 0, 9)

    def _add(self, n, start, beats, velocity):
        if not self.tracks:
            raise ValueError("add a track first")
        if beats <= 0 or start < 0:
            raise ValueError("start must be 0 or more and beats must be above 0")
        self.tracks[-1]["notes"].append((round(start * TICKS), max(1, round(beats * TICKS)), n, max(1, min(127, int(velocity)))))

    def note(self, name, start, beats=1, velocity=90):
        self._add(name if isinstance(name, int) else pitch(name), start, beats, velocity)

    def chord(self, name, start, beats=4, octave=3, velocity=75, strum=0):
        for i, n in enumerate(chord_notes(name, octave)):
            self._add(n, start + i * strum, max(0.05, beats - i * strum), velocity)

    def hit(self, drum, start, velocity=100):
        self._add(DRUMS[drum], start, 0.1, velocity)

    def save(self, path):
        power = {1: 0, 2: 1, 4: 2, 8: 3, 16: 4}[self.time[1]]
        head = b"\x00\xff\x51\x03" + struct.pack(">I", round(60_000_000 / self.bpm))[1:] + b"\x00\xff\x58\x04" + bytes([self.time[0], power, 24, 8]) + b"\x00\xff\x2f\x00"
        chunks = [head]
        for t in self.tracks:
            c, name = t["channel"], t["name"].encode()
            data = b"\x00\xff\x03" + _varlen(len(name)) + name
            if c != 9:
                data += bytes([0, 0xC0 | c, t["program"]])
            events = []
            for start, length, n, v in t["notes"]:
                events += [(start, 1, bytes([0x90 | c, n, v])), (start + length, 0, bytes([0x80 | c, n, 0]))]
            now = 0
            for at, _, message in sorted(events, key=lambda e: (e[0], e[1])):
                data += _varlen(at - now) + message
                now = at
            chunks.append(data + b"\x00\xff\x2f\x00")
        with open(path, "wb") as f:
            f.write(b"MThd" + struct.pack(">IHHH", 6, 1, len(chunks), TICKS))
            for data in chunks:
                f.write(b"MTrk" + struct.pack(">I", len(data)) + data)
        return path
