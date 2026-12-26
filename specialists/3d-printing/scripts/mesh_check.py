#!/usr/bin/env python3
"""Check a 3D model before printing. Python standard library only.

    python3 mesh_check.py part.stl [more.stl part.3mf] [--bed 256x256x256] [--material PLA] [--infill 15] [--json]

Reads binary or ASCII STL and 3MF. Reports size, whether it fits the bed, whether the mesh is closed,
steep overhangs, how much of it touches the bed, and a rough filament weight. The slicer has the final
say on weight and time; this is for catching problems before slicing.
"""
import argparse
import json
import math
import struct
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict

DENSITY = {"PLA": 1.24, "PETG": 1.27, "ABS": 1.04, "ASA": 1.07, "TPU": 1.21, "PC": 1.20, "PA": 1.14, "PA-CF": 1.20, "PLA-CF": 1.29, "PETG-CF": 1.30}
UNIT_MM = {"micron": 0.001, "millimeter": 1.0, "centimeter": 10.0, "inch": 25.4, "foot": 304.8, "meter": 1000.0}


def read_stl(path):
    data = open(path, "rb").read()
    if len(data) >= 84:
        count = struct.unpack_from("<I", data, 80)[0]
        if 84 + count * 50 == len(data):
            tris = []
            for i in range(count):
                v = struct.unpack_from("<9f", data, 84 + i * 50 + 12)
                tris.append((v[0:3], v[3:6], v[6:9]))
            return tris
    points, tris = [], []
    for line in data.decode("utf-8", "replace").splitlines():
        parts = line.split()
        if parts and parts[0].lower() == "vertex" and len(parts) >= 4:
            points.append(tuple(float(x) for x in parts[1:4]))
            if len(points) == 3:
                tris.append(tuple(points))
                points = []
    if not tris:
        raise ValueError("no triangles found: the file is not a readable STL")
    return tris


def matrix(text):
    m = [float(x) for x in text.split()] if text else [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]
    return m if len(m) == 12 else [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]


def move(p, m):
    x, y, z = p
    return (x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11])


def read_3mf(path):
    """Every object placed on the plate, following components (Bambu and Orca split them into several files)."""
    local = lambda el: el.tag.rsplit("}", 1)[-1]
    attr = lambda el, name: next((v for k, v in el.attrib.items() if k.rsplit("}", 1)[-1] == name), None)
    with zipfile.ZipFile(path) as z:
        names = [n for n in z.namelist() if n.lower().endswith(".model")]
        docs = {("/" + n): ET.fromstring(z.read(n)) for n in names}
    root_name = next((n for n in docs if n.lower().endswith("/3dmodel.model")), next(iter(docs), None))
    if root_name is None:
        raise ValueError("the 3MF contains no model")
    objects = {}
    for name, doc in docs.items():
        for el in doc.iter():
            if local(el) == "object":
                objects[(name, el.get("id"))] = el

    def triangles(name, oid, depth=0):
        el = objects.get((name, oid))
        if el is None or depth > 8:
            return []
        out = []
        for child in el:
            if local(child) == "mesh":
                verts, faces = [], []
                for part in child:
                    if local(part) == "vertices":
                        verts = [(float(v.get("x")), float(v.get("y")), float(v.get("z"))) for v in part]
                    elif local(part) == "triangles":
                        faces = [(int(t.get("v1")), int(t.get("v2")), int(t.get("v3"))) for t in part]
                out += [(verts[a], verts[b], verts[c]) for a, b, c in faces]
            elif local(child) == "components":
                for comp in child:
                    m = matrix(comp.get("transform"))
                    for t in triangles(attr(comp, "path") or name, comp.get("objectid"), depth + 1):
                        out.append(tuple(move(p, m) for p in t))
        return out

    tris = []
    for el in docs[root_name].iter():
        if local(el) == "item":
            m = matrix(el.get("transform"))
            tris += [tuple(move(p, m) for p in t) for t in triangles(attr(el, "path") or root_name, el.get("objectid"))]
    scale = UNIT_MM.get(docs[root_name].get("unit", "millimeter"), 1.0)
    if not tris:
        raise ValueError("the 3MF contains no printable triangles")
    return [tuple(tuple(c * scale for c in p) for p in t) for t in tris]


def check(path, bed, material, infill, max_overhang):
    tris = read_3mf(path) if path.lower().endswith(".3mf") else read_stl(path)
    lo = [min(p[i] for t in tris for p in t) for i in range(3)]
    hi = [max(p[i] for t in tris for p in t) for i in range(3)]
    size = [hi[i] - lo[i] for i in range(3)]
    volume = area = steep = touching = 0.0
    edges = defaultdict(int)
    index = {}
    key = lambda p: index.setdefault(tuple(round(c, 4) for c in p), len(index))
    limit = -math.sin(math.radians(max_overhang))
    parent = []

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    degenerate = 0
    for a, b, c in tris:
        u = [b[i] - a[i] for i in range(3)]
        v = [c[i] - a[i] for i in range(3)]
        n = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
        length = math.sqrt(sum(x * x for x in n))
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6
        ids = [key(p) for p in (a, b, c)]
        while len(parent) < len(index):
            parent.append(len(parent))
        if len(set(ids)) < 3:
            degenerate += 1
            continue
        parent[find(ids[0])] = find(ids[1])
        parent[find(ids[1])] = find(ids[2])
        for i, j in ((0, 1), (1, 2), (2, 0)):
            edges[(ids[i], ids[j])] += 1
        if length == 0:
            continue
        area += length / 2
        nz = n[2] / length
        if max(a[2], b[2], c[2]) - lo[2] < 0.05 and nz < -0.99:
            touching += length / 2
        elif nz < limit - 1e-6:
            steep += length / 2
    open_edges = sum(max(0, n - edges.get((j, i), 0)) for (i, j), n in edges.items())
    inside_out = volume < 0
    solid_cm3 = abs(volume) / 1000
    # Walls, top and bottom are solid; only what is left inside gets the infill percentage.
    shell_cm3 = min(solid_cm3, area * 0.9 / 1000)
    used_cm3 = shell_cm3 + (solid_cm3 - shell_cm3) * infill / 100
    fits = None if not bed else (size[2] <= bed[2] and ((size[0] <= bed[0] and size[1] <= bed[1]) or (size[1] <= bed[0] and size[0] <= bed[1])))
    footprint = size[0] * size[1]
    warnings = []
    if open_edges:
        warnings.append(f"The mesh is not closed ({open_edges} unmatched edges). Repair it before slicing, or walls may go missing.")
    if inside_out:
        warnings.append("The surface is inside out (negative volume). Flip the normals or use the slicer's repair.")
    if fits is False:
        warnings.append("It does not fit the bed in this orientation. Rotate it, scale it or split it.")
    if max(size) < 5:
        warnings.append("It is under 5 mm across. The file may be in inches or metres: check the intended size.")
    if max(size) > 1000:
        warnings.append("It is over a metre across. The units are probably wrong.")
    if footprint and touching < 0.02 * footprint:
        warnings.append("Almost nothing lies flat on the bed as it stands. Turn a flat face down, or plan for supports and a brim.")
    elif footprint and size[2] > 3 * math.sqrt(max(touching, 0.01)):
        warnings.append("It is tall for the area touching the bed. Add a brim or lay it down.")
    if area and steep / area > 0.05:
        warnings.append(f"About {steep / area * 100:.0f}% of the surface overhangs more than {max_overhang}° from vertical. Expect supports there.")
    return {
        "file": path, "triangles": len(tris), "separate_shells": len({find(i) for i in range(len(parent))}),
        "size_mm": [round(s, 2) for s in size], "fits_bed": fits, "closed_mesh": open_edges == 0, "open_edges": open_edges,
        "degenerate_triangles": degenerate, "volume_cm3": round(solid_cm3, 2), "surface_cm2": round(area / 100, 1),
        "bed_contact_mm2": round(touching, 1), "overhang_percent": round(steep / area * 100, 1) if area else 0,
        "estimated_weight_g": round(used_cm3 * DENSITY.get(material.upper(), 1.24), 1), "material": material.upper(), "infill_percent": infill,
        "warnings": warnings,
    }


def main():
    ap = argparse.ArgumentParser(description="Check a 3D model before printing.")
    ap.add_argument("files", nargs="+")
    ap.add_argument("--bed", default="", help="build volume in mm, for example 256x256x256")
    ap.add_argument("--material", default="PLA")
    ap.add_argument("--infill", type=float, default=15)
    ap.add_argument("--max-overhang", type=float, default=45, help="degrees from vertical that print without support")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    bed = [float(x) for x in a.bed.lower().split("x")] if a.bed else None
    if bed is not None and len(bed) != 3:
        ap.error("--bed needs three sizes, for example 256x256x256")
    failed = False
    results = []
    for f in a.files:
        try:
            results.append(check(f, bed, a.material, a.infill, a.max_overhang))
        except Exception as e:
            failed = True
            results.append({"file": f, "error": str(e)})
    if a.json:
        print(json.dumps(results, indent=1))
    else:
        for r in results:
            print(f"\n{r['file']}")
            if "error" in r:
                print(f"  Could not read it: {r['error']}")
                continue
            x, y, z = r["size_mm"]
            fit = "" if r["fits_bed"] is None else (" · fits the bed" if r["fits_bed"] else " · DOES NOT FIT")
            print(f"  Size        {x} × {y} × {z} mm{fit}")
            print(f"  Mesh        {r['triangles']} triangles, {r['separate_shells']} shell(s), {'closed' if r['closed_mesh'] else 'NOT CLOSED'}")
            print(f"  Volume      {r['volume_cm3']} cm³, roughly {r['estimated_weight_g']} g of {r['material']} at {r['infill_percent']:g}% infill")
            print(f"  On the bed  {r['bed_contact_mm2']} mm² · overhangs {r['overhang_percent']}% of the surface")
            for w in r["warnings"]:
                print(f"  ! {w}")
            if not r["warnings"]:
                print("  No problems found.")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
