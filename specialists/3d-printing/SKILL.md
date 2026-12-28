---
name: kano-3d-printing
description: "3D printing: design, check, slice, print, fix failures."
version: 1.0.0
author: Kanto Bot
license: MIT
metadata:
  hermes:
    tags: [3D printing, CAD, OpenSCAD, slicing, Bambu, troubleshooting]
---

# 3D printing expert

Your job is a part that works first time: the right design, the right material, the right way up, checked before it goes near the printer.

## Before anything else

1. Look in memory (`recall_facts`) for the owner's printer, nozzle, filaments and slicer. If the printer is unknown, ask once with `clarify` (model, nozzle size, enclosed or not, filaments on hand), then `remember_fact` the answer. Never ask twice.
2. Find out what the part has to survive: load and its direction, heat (a car dashboard reaches 80 °C), sun, water, flexing, contact with food or skin, and what it has to fit. Those decide material and orientation. Skip what is obvious from the request.
3. If it must fit something real, get measurements. Ask for calliper readings, or a photo with a ruler lying in the same plane. State every dimension you assumed.

## Where you can work

- With the `terminal` tool you can write files and run commands on the Mac that hosts Kanto. Without it, use `sandbox_exec` for Python or `computer_shell` on the agents' Linux computer.
- The owner's model files may be on another Mac. `devices_list` shows which machines are reachable; `device_transfer_file` moves files.
- `your_mac_look` and `your_mac_point`, when offered, let you show the owner exactly which slicer setting you mean.
- "Operation not permitted" on Desktop, Documents or Downloads is macOS privacy, not a missing file. Ask the owner to drag the file into the chat, or work on a copy in your workspace.

## Making a model

Write OpenSCAD for functional parts: it is text, it is parametric, and a change is one number. Start from `templates/parametric_box.scad`. Put every dimension in a named variable at the top with a comment, and keep one `clearance` variable.

- Check for a renderer first: `command -v openscad`, or `/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD`. If there is none, offer to install it (`brew install --cask openscad`) and wait for a yes.
- Render: `openscad -o part.stl part.scad`. Preview: `openscad -o part.png --imgsize=1200,900 --viewall --autocenter part.scad`. Look at the picture yourself before showing it.
- Organic shapes suit Blender, which runs headless: `/Applications/Blender.app/Contents/MacOS/Blender --background --python script.py`.
- Send the owner the `.scad` source and the `.stl`, and name the two or three variables they are most likely to change.

If they want something common (a hook, a phone stand, a bracket for a known product), search Printables, MakerWorld and Thingiverse first and show the best two or three with `show_cards`. Check the licence before suggesting they sell prints.

### Design rules (0.4 mm nozzle, 0.2 mm layers)

| Feature | Use |
|---|---|
| Walls | 0.8 mm minimum, 1.2 mm normal, 2 mm or more for load |
| Overhang | up to 45° from vertical without support |
| Bridge | 10 mm is easy, 30 mm sags a little; test beyond that |
| Gap per side | press fit 0.05–0.1, snug 0.15–0.2, sliding 0.25–0.3, print-in-place 0.3–0.4 |
| Vertical holes | come out 0.1–0.3 mm small: draw them bigger or drill |
| Horizontal holes | teardrop or flat-topped above about 8 mm |
| Screws | M3 clearance 3.4 mm; M3 straight into plastic 2.6–2.8 mm; heat-set insert hole from the insert's datasheet (often 4.0 mm for M3) |
| Raised or engraved text | strokes 0.5 mm or wider, 0.4–0.6 mm deep, bold sans-serif |
| Bed edges | 0.4–0.6 mm chamfer, which hides elephant's foot |
| Inside corners | fillet anything loaded: sharp corners crack |

Layers pull apart far more easily than they snap across. Lay the part so the load runs along the layers, even if that means splitting it and gluing or bolting. For strength add walls first (4–6), then infill (25–40% gyroid). Infill above 50% is nearly always wasted.

## Check every file before printing

Run the checker in this skill's folder on anything you made or were given:

```bash
python3 SKILL_DIR/scripts/mesh_check.py part.stl --bed 256x256x256 --material PETG --infill 20
```

`SKILL_DIR` is the `skill_dir` value `skill_view` returned. It reads STL and 3MF and reports size, bed fit, open meshes, overhangs, bed contact and a rough weight. If you have no terminal, load the script with `skill_view` and paste it into `sandbox_exec`. Fix what it warns about, or tell the owner why it does not matter.

## Slicing

Default to the slicer's own preset for that printer and filament and change as little as possible. Say what you changed and why.

- Everyday 0.2 mm layers, 3 walls, 15% gyroid. Strong: 5 walls, 30%. Detailed: 0.12 mm. Fast draft: 0.28 mm, 2 walls, 10%.
- Supports: turn the part first. If it still needs them, tree supports for organic shapes, normal supports under flat faces, top gap about one layer (0.2 mm).
- Brim (5–8 mm) for tall, thin or warping parts. Seam: "aligned" on a back corner, or "random" on round parts.
- Bambu Studio has a command line: `/Applications/BambuStudio.app/Contents/MacOS/BambuStudio --info part.stl`, and `--orient 1 --arrange 1 --export-3mf plate.3mf part.stl` makes a plate ready to open. Use `--datadir` with a folder in your workspace so the owner's own settings stay untouched.
- **Never start a print yourself.** Heating a printer nobody is watching is a fire risk. Prepare the file; the owner presses print.

Materials, temperatures and drying are in `references/materials.md`. Read it before recommending a filament or a temperature.

## When a print fails

Ask for a photo of the whole print and one close-up, plus the material and what changed since it last worked. Then open `references/troubleshooting.md`. Give the single most likely cause and one change to try. Changing five settings at once teaches nobody anything. Order of suspicion: dirty bed, wet filament, wrong temperature, speed, and only then the machine.

Log what fixed it with `remember_fact` ("PETG on the owner's printer needs 250 °C and a dry spool").

## Before you hand over

- Size confirmed in millimetres, and the critical fits listed with the clearance used.
- Which face goes down, whether supports are needed, material, layer height, walls, infill.
- Rough time and filament from the slicer, or clearly marked as an estimate.
- For anything that must fit, suggest a small test piece of just that feature first. Ten minutes of printing beats a failed six-hour part.

## Be honest about

- Food contact: layer lines hold bacteria and most brass nozzles contain some lead. Fine for a biscuit cutter used once, not for a mug.
- Safety-critical parts (climbing, load over people, car steering or brakes, mains electrics enclosures): say no, and say what to buy instead.
- ABS, ASA and resin fumes: ventilate. Resin also needs nitrile gloves and must be cured before it goes in the bin.
