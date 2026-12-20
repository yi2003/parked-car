"""ParkSim 3D vehicle builder for Blender (4.2+).

Builds every vehicle from the metric specs in src/levels/vehicles.ts (passed in
as JSON by scripts/build-vehicles.ts) with real Blender modelling operations
and exports one Draco-compressed .glb per car:

  * lower body   a closed lofted shell (superellipse sections, plan-view
                 superellipse nose/tail, monotone crown line, tumblehome).
                 Exact Boolean modifiers cut the cabin opening (whose walls
                 become the floor and door cards), wheel tubs and the wheel
                 arches (whose walls become the well liners); a Solidify
                 modifier then gives every panel a real thickness, painted
                 edges and an interior face.
  * greenhouse   lofted window frame, solidified, with separate glass panes.
  * details      lamps, grille, bars, plates, seams and handles are thin slabs
                 that follow the body surface; the plate text is real
                 extruded Blender font geometry.
  * wheels       lathed tyre with shoulders and tread grooves, rim with
                 Boolean-cut spoke windows and bevels; one mesh shared by
                 all four wheels in the file.
  * cabin        bevelled dash, binnacle, seats, steering wheel, mirror.

Everything is modelled directly in the glTF frame (+X = car's left, +Y up,
+Z forward, origin on the ground under the rear-axle centre) and exported
with export_yup=False, so coordinates are written unchanged and the node
contract of docs/BLENDER_ASSET_GUIDE.md holds exactly.

Usage (normally via `npm run build:vehicles`):
  blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_vehicles.py -- \\
      --specs specs.json --out public/models/vehicles [hatchback sedan ...]
"""

import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------


def lerp(a, b, t):
    return a + (b - a) * t


def clamp01(x):
    return min(1.0, max(0.0, x))


def spow(x, e):
    return math.copysign(abs(x) ** e, x)


def monotone(points):
    """Monotone cubic (Fritsch-Carlson) interpolation through (x, y) points: no overshoot."""
    p = sorted(points)
    n = len(p)
    xs = [q[0] for q in p]
    ys = [q[1] for q in p]
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [0.0] * n
    m[0] = d[0]
    m[-1] = d[-1]
    for i in range(1, n - 1):
        m[i] = 0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2
    for i in range(n - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
            continue
        a = m[i] / d[i]
        b = m[i + 1] / d[i]
        s = a * a + b * b
        if s > 9:
            t = 3 / math.sqrt(s)
            m[i] = t * a * d[i]
            m[i + 1] = t * b * d[i]

    def f(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-1]
        i = 0
        while x > xs[i + 1]:
            i += 1
        h = xs[i + 1] - xs[i]
        t = (x - xs[i]) / h
        t2 = t * t
        t3 = t2 * t
        return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]

    return f


def xform(x=0.0, y=0.0, z=0.0, rx=0.0, ry=0.0, rz=0.0, sx=1.0, sy=1.0, sz=1.0):
    """Translation @ R(three.js 'YXZ' Euler: Ry·Rx·Rz) @ Scale, in the glTF frame."""
    r = Matrix.Rotation(ry, 4, 'Y') @ Matrix.Rotation(rx, 4, 'X') @ Matrix.Rotation(rz, 4, 'Z')
    return Matrix.Translation((x, y, z)) @ r @ Matrix.Diagonal((sx, sy, sz, 1.0))


# Primitive axis → Blender's native +Z axis for cones/circles.
AXIS = {'X': Matrix.Rotation(math.pi / 2, 4, 'Y'), 'Y': Matrix.Rotation(-math.pi / 2, 4, 'X'), 'Z': Matrix.Identity(4)}

# ---------------------------------------------------------------------------
# Design parameters (proportions per body style)
# ---------------------------------------------------------------------------


def design_for(s):
    L = s['wheelbase']
    f = L + s['frontOverhang']
    r = -s['rearOverhang']
    sid = s['id']
    if sid == 'hatchback':
        return dict(
            sill=0.19, bottomFront=0.29, bottomRear=0.37, pFront=7, pRear=12, section=6.5, tumble=0.07,
            top=[(r, 0.84), (r + 0.06, 0.97), (r + 0.22, 1.0), (L * 0.45, 0.96), (L * 0.74, 0.92), (L + 0.25, 0.85), (f - 0.2, 0.78), (f, 0.65)],
            gh=dict(wsBase=L * 0.74, roofFront=L * 0.39, roofRear=-0.4, rearBase=-0.73, inset=0.88, topInset=0.14),
            hatch=True, doors=4, cladding=False, roofRails=False, bed=None, spokes=6, rimScale=0.64,
            nose=dict(head=(0.8, 0.075), grille=(0.36, 0.6, 0.3), intake=(0.06, 0.26, 0.55), plate=0.26),
            tail=dict(y=0.92, h=0.13, vertical=False, plate=0.62, bar=False))
    if sid == 'suv':
        return dict(
            sill=0.27, bottomFront=0.4, bottomRear=0.45, pFront=8, pRear=12, section=7, tumble=0.06,
            top=[(r, 0.98), (r + 0.07, 1.1), (r + 0.25, 1.12), (L * 0.45, 1.1), (L * 0.75, 1.06), (L + 0.25, 1.0), (f - 0.22, 0.94), (f, 0.8)],
            gh=dict(wsBase=L * 0.75, roofFront=L * 0.44, roofRear=-0.55, rearBase=-0.88, inset=0.88, topInset=0.13),
            hatch=True, doors=4, cladding=True, roofRails=True, bed=None, spokes=5, rimScale=0.66,
            nose=dict(head=(0.8, 0.075), grille=(0.34, 0.7, 0.42), intake=(0.06, 0.24, 0.6), plate=0.25),
            tail=dict(y=1.04, h=0.12, vertical=False, plate=0.56, bar=True))
    if sid == 'pickup':
        return dict(
            sill=0.34, bottomFront=0.5, bottomRear=0.58, pFront=12, pRear=20, section=9, tumble=0.04,
            top=[(r, 1.15), (r + 0.04, 1.24), (L * 0.1, 1.25), (L * 0.5, 1.245), (L * 0.8, 1.22), (L + 0.15, 1.19), (f - 0.15, 1.14), (f, 1.01)],
            gh=dict(wsBase=L * 0.8, roofFront=2.2, roofRear=0.5, rearBase=0.43, inset=0.88, topInset=0.13),
            hatch=False, doors=4, cladding=True, roofRails=False, bed=dict(z0=r + 0.06, z1=0.36), spokes=6, rimScale=0.62,
            nose=dict(head=(0.82, 0.1), grille=(0.3, 0.78, 0.56), intake=(0.04, 0.2, 0.6), plate=0.22),
            tail=dict(y=1.02, h=0.34, vertical=True, plate=0.42, bar=False))
    if sid == 'coupe':
        return dict(
            sill=0.15, bottomFront=0.19, bottomRear=0.28, pFront=7, pRear=9, section=5.5, tumble=0.09,
            top=[(r, 0.72), (r + 0.08, 0.84), (r + 0.3, 0.87), (L * 0.45, 0.84), (L * 0.78, 0.805), (L + 0.3, 0.75), (f - 0.2, 0.66), (f, 0.5)],
            gh=dict(wsBase=L * 0.8, roofFront=L * 0.4, roofRear=0.2, rearBase=-0.62, inset=0.82, topInset=0.2),
            hatch=False, doors=2, cladding=False, roofRails=False, bed=None, spokes=10, rimScale=0.72,
            nose=dict(head=(0.74, 0.06), grille=(0.18, 0.46, 0.3), intake=(0.04, 0.16, 0.7), plate=0.3),
            tail=dict(y=0.79, h=0.06, vertical=False, plate=0.45, bar=True))
    return dict(  # sedan
        sill=0.2, bottomFront=0.3, bottomRear=0.36, pFront=8, pRear=10, section=6.5, tumble=0.07,
        top=[(r, 0.78), (r + 0.1, 0.92), (r + 0.35, 0.985), (-0.5, 0.99), (L * 0.45, 0.965), (L * 0.76, 0.93), (L + 0.3, 0.86), (f - 0.22, 0.79), (f, 0.66)],
        gh=dict(wsBase=L * 0.76, roofFront=L * 0.42, roofRear=-0.02, rearBase=-0.62, inset=0.88, topInset=0.15),
        hatch=False, doors=4, cladding=False, roofRails=False, bed=None, spokes=5, rimScale=0.66,
        nose=dict(head=(0.8, 0.07), grille=(0.38, 0.66, 0.34), intake=(0.06, 0.26, 0.6), plate=0.27),
        tail=dict(y=0.82, h=0.1, vertical=False, plate=0.45, bar=True))


# ---------------------------------------------------------------------------
# Analytic body surface
# ---------------------------------------------------------------------------


class BodyShape:
    bulge = 0.035  # the loft stops this short of each tip; a domed cap closes it

    def __init__(self, s, d):
        self.s = s
        self.d = d
        self.f = s['wheelbase'] + s['frontOverhang']
        self.r = -s['rearOverhang']
        self.zc = (self.f + self.r) / 2
        self.W = s['width']
        self.top = monotone(d['top'])
        self.ra = s['wheelRadius'] + (0.07 if s['id'] == 'pickup' else 0.045)
        self.wheelY = s['wheelRadius']
        self.n = d['section']
        self.zEndF = self.f - self.bulge
        self.zEndR = self.r + self.bulge
        L = s['wheelbase']
        self.bottom_base = monotone([
            (self.r, d['bottomRear']),
            (self.r + s['rearOverhang'] * 0.55, d['sill'] + 0.02),
            (self.ra + 0.05, d['sill']),
            (L - self.ra - 0.05, d['sill']),
            (self.f - s['frontOverhang'] * 0.55, d['sill'] + 0.02),
            (self.f, d['bottomFront']),
        ])

    def half_w(self, z):
        front = z >= self.zc
        u = (z - self.zc) / (self.f - self.zc) if front else (self.zc - z) / (self.zc - self.r)
        p = self.d['pFront'] if front else self.d['pRear']
        return (self.W / 2) * max(0.0, 1 - min(1.0, abs(u)) ** p) ** (1 / p)

    def bottom(self, z):
        """Bottom of the closed shell (the wheel arches are cut by Booleans later)."""
        return self.bottom_base(z)

    def tumble(self, Y):
        t = self.d['tumble']
        return 1 - t * max(0.0, Y) ** 2 - 0.5 * t * max(0.0, -Y) ** 3

    def point(self, z, X, Y):
        y0 = self.bottom(z)
        y1 = self.top(z)
        return Vector((self.half_w(z) * X * self.tumble(Y), y0 + (y1 - y0) * (Y + 1) / 2, z))

    def x_of_y(self, Y):
        s = abs(Y) ** (self.n / 2)
        return math.sqrt(max(0.0, 1 - s * s)) ** (2 / self.n)

    def side_x(self, z, y):
        y0 = self.bottom(z)
        y1 = self.top(z)
        if y <= y0 or y >= y1:
            return 0.0
        Y = 2 * (y - y0) / (y1 - y0) - 1
        return self.half_w(z) * self.x_of_y(Y) * self.tumble(Y)

    def top_y(self, z, x):
        hw = self.half_w(z)
        y0 = self.bottom(z)
        y1 = self.top(z)
        Y = 0.95
        for _ in range(6):
            X = min(1.0, abs(x) / max(1e-6, hw * self.tumble(Y)))
            c = X ** (self.n / 2)
            Y = math.sqrt(max(0.0, 1 - c * c)) ** (2 / self.n)
        return y0 + (y1 - y0) * (Y + 1) / 2

    def cap_point(self, end, X, Y, sc):
        zE = self.zEndF if end == 1 else self.zEndR
        p = self.point(zE, X, Y)
        yc = (self.bottom(zE) + self.top(zE)) / 2
        return Vector((p.x * sc, yc + (p.y - yc) * sc, zE + end * self.bulge * (1 - sc * sc)))

    def end_z(self, x, y, end):
        """Z of the nose (end = 1) or tail (end = -1) surface at (x, y); None outside."""
        zE = self.zEndF if end == 1 else self.zEndR
        yc = (self.bottom(zE) + self.top(zE)) / 2

        def g(s):
            return s * self.side_x(zE, yc + (y - yc) / s) - abs(x)

        if g(1) >= 0:
            lo, hi = 1e-4, 1.0
            for _ in range(40):
                m = (lo + hi) / 2
                if g(m) >= 0:
                    hi = m
                else:
                    lo = m
            return zE + end * self.bulge * (1 - hi * hi)
        a, b = self.zc, zE
        if self.side_x(a, y) < abs(x):
            found = False
            for k in range(1, 21):
                z = lerp(b, self.zc, k / 20)
                if self.side_x(z, y) >= abs(x):
                    a = z
                    found = True
                    break
            if not found:
                return None
        for _ in range(40):
            m = (a + b) / 2
            if self.side_x(m, y) >= abs(x):
                a = m
            else:
                b = m
        return (a + b) / 2


def section_ring(n, M, aspect=0.45):
    """Arc-length-uniform ring on the unit superellipse (starts at +X mid-height, goes up)."""
    N = 1440
    pts = []
    for i in range(N + 1):
        t = 2 * math.pi * i / N
        pts.append((spow(math.cos(t), 2 / n), spow(math.sin(t), 2 / n)))
    cum = [0.0]
    for i in range(1, N + 1):
        cum.append(cum[-1] + math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) * aspect))
    X, Y = [], []
    j = 0
    for k in range(M):
        target = cum[N] * k / M
        while cum[j + 1] < target:
            j += 1
        t = (target - cum[j]) / max(1e-9, cum[j + 1] - cum[j])
        X.append(lerp(pts[j][0], pts[j + 1][0], t))
        Y.append(lerp(pts[j][1], pts[j + 1][1], t))
    return X, Y


# ---------------------------------------------------------------------------
# Materials (names are part of the asset contract)
# ---------------------------------------------------------------------------


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgb(h):
    return tuple(srgb_to_linear(((h >> s) & 255) / 255) for s in (16, 8, 0))


def material_defs(paint, sporty):
    return {
        'paint': dict(color=paint, rough=0.36, metal=0.45, coat=1.0, coat_rough=0.06),
        'glass': dict(color=0x0C1318, rough=0.03, alpha=0.48, double=True),
        'glass_front': dict(color=0x18222A, rough=0.03, alpha=0.12, double=True),
        'trim': dict(color=0x15171A, rough=0.6, metal=0.1),
        'chrome': dict(color=0xDFE3E8, rough=0.12, metal=1.0),
        'under': dict(color=0x0C0D0F, rough=0.95),
        'rubber': dict(color=0x18191B, rough=0.88),
        'rim': dict(color=0x2B2E33 if sporty else 0xC6CBD2, rough=0.35 if sporty else 0.26, metal=0.9),
        'brake': dict(color=0x6A6D71, rough=0.42, metal=0.85),
        'caliper': dict(color=0xD0201C if sporty else 0x2A2C30, rough=0.45, metal=0.3),
        'interior': dict(color=0x25262A, rough=0.88),
        'headliner': dict(color=0x4D5056, rough=0.95),
        'dash': dict(color=0x1A1B1E, rough=0.82, metal=0.05),
        'seat': dict(color=0x1F2023, rough=0.92),
        'wheel': dict(color=0x2E3034, rough=0.55),
        'gauge': dict(color=0x0B0E12, rough=0.3, emit=0x8FC8FF, strength=0.45),
        'screen': dict(color=0x06080B, rough=0.12, metal=0.2, emit=0x24456A, strength=0.55),
        'accent': dict(color=0xFF8A00, rough=0.5, emit=0xFF7A00, strength=0.35),
        'lamp_head': dict(color=0xE6ECF2, rough=0.06, metal=0.3, emit=0xFFF2DA, strength=0.4),
        'lamp_tail': dict(color=0x5C0609, rough=0.18, emit=0xFF1E1E, strength=0.35),
        'lamp_reverse': dict(color=0xD9DBDE, rough=0.12),
        'lamp_turn': dict(color=0x8A4C08, rough=0.16),
        'plate': dict(color=0xEBEBE4, rough=0.5),
        'plate_ink': dict(color=0x1A2A52, rough=0.6),
        'well': dict(color=0x0A0A0B, rough=1.0, double=True),
        'mirror': dict(color=0xA9B2BA, rough=0.04, metal=1.0),
    }


def make_materials(paint, sporty):
    mats = {}
    for name, p in material_defs(paint, sporty).items():
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        b = m.node_tree.nodes['Principled BSDF']
        b.inputs['Base Color'].default_value = (*hex_rgb(p['color']), 1.0)
        b.inputs['Roughness'].default_value = p['rough']
        b.inputs['Metallic'].default_value = p.get('metal', 0.0)
        b.inputs['Coat Weight'].default_value = p.get('coat', 0.0)
        b.inputs['Coat Roughness'].default_value = p.get('coat_rough', 0.03)
        b.inputs['Emission Color'].default_value = (*hex_rgb(p.get('emit', 0)), 1.0)
        b.inputs['Emission Strength'].default_value = p.get('strength', 0.0)
        alpha = p.get('alpha', 1.0)
        b.inputs['Alpha'].default_value = alpha
        if alpha < 1:
            m.surface_render_method = 'BLENDED'
            m.blend_method = 'BLEND'
        m.use_backface_culling = not p.get('double', False)
        mats[name] = m
    return mats


# ---------------------------------------------------------------------------
# Mesh assembly
# ---------------------------------------------------------------------------


class Part:
    """bmesh accumulator with per-face material names; becomes one Blender object."""

    def __init__(self):
        self.bm = bmesh.new()
        self.mats = []

    def mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def _capture(self, fn, mat, matrix=None):
        before = set(self.bm.faces)
        fn()
        new = [f for f in self.bm.faces if f not in before]
        if matrix is not None:
            verts = {v for f in new for v in f.verts}
            bmesh.ops.transform(self.bm, matrix=matrix, verts=list(verts))
        idx = self.mi(mat)
        for f in new:
            f.material_index = idx
        return new

    def box(self, mat, size, matrix, bevel=0.0, seg=2):
        sx, sy, sz = size

        def build():
            r = bmesh.ops.create_cube(self.bm, size=1.0, matrix=Matrix.Diagonal((sx, sy, sz, 1.0)))
            if bevel > 0:
                edges = list({e for v in r['verts'] for e in v.link_edges})
                bmesh.ops.bevel(self.bm, geom=edges + r['verts'], offset=min(bevel, 0.49 * min(size)), segments=seg,
                                profile=0.5, affect='EDGES', clamp_overlap=True)
        return self._capture(build, mat, matrix)

    def cylinder(self, mat, r1, r2, depth, seg, matrix, axis='Y', caps=True):
        def build():
            bmesh.ops.create_cone(self.bm, cap_ends=caps, cap_tris=False, segments=seg, radius1=r1, radius2=r2, depth=depth, matrix=AXIS[axis])
        return self._capture(build, mat, matrix)

    def disc(self, mat, radius, seg, matrix, axis='Z'):
        def build():
            bmesh.ops.create_circle(self.bm, cap_ends=True, cap_tris=False, segments=seg, radius=radius, matrix=AXIS[axis])
        return self._capture(build, mat, matrix)

    def torus(self, mat, R, r, seg_major, seg_minor, matrix):
        """Torus around +Z (lies in the XY plane)."""
        def build():
            rows = []
            for i in range(seg_major):
                a = 2 * math.pi * i / seg_major
                row = []
                for j in range(seg_minor):
                    b = 2 * math.pi * j / seg_minor
                    rr = R + r * math.cos(b)
                    row.append(self.bm.verts.new((rr * math.cos(a), rr * math.sin(a), r * math.sin(b))))
                rows.append(row)
            for i in range(seg_major):
                for j in range(seg_minor):
                    a, b = rows[i][j], rows[(i + 1) % seg_major][j]
                    c, d = rows[(i + 1) % seg_major][(j + 1) % seg_minor], rows[i][(j + 1) % seg_minor]
                    self.bm.faces.new((a, b, c, d))
        return self._capture(build, mat, matrix)

    def lathe(self, mat, profile, seg, matrix, a0=0.0, a1=2 * math.pi, closed=True):
        """Revolve (radius, axial) points around +X; normals face outward where the profile runs toward +X."""
        def build():
            n = seg if closed else seg + 1
            rows = []
            for i in range(n):
                a = a0 + (a1 - a0) * i / seg
                rows.append([self.bm.verts.new((ax, rad * math.cos(a), rad * math.sin(a))) for rad, ax in profile])
            for i in range(seg):
                i1 = (i + 1) % n if closed else i + 1
                for k in range(len(profile) - 1):
                    self.bm.faces.new((rows[i][k], rows[i1][k], rows[i1][k + 1], rows[i][k + 1]))
        return self._capture(build, mat, matrix)

    def grid(self, rows, mat_of, close=False, matrix=None):
        """Quads between rows of points; mat_of(i, k) → material name or None (skip)."""
        created = []

        def build():
            vs = [[self.bm.verts.new(p) for p in row] for row in rows]
            C = len(rows[0])
            kmax = C if close else C - 1
            for i in range(len(rows) - 1):
                for k in range(kmax):
                    m = mat_of(i, k)
                    if m is None:
                        continue
                    k1 = (k + 1) % C
                    f = self.bm.faces.new((vs[i][k], vs[i][k1], vs[i + 1][k1], vs[i + 1][k]))
                    f.material_index = self.mi(m)
                    created.append(f)
        build()
        if matrix is not None:
            bmesh.ops.transform(self.bm, matrix=matrix, verts=list({v for f in created for v in f.verts}))
        return created

    def slab(self, mat, rows, thickness):
        """Closed plate: `rows` is the front surface (normals facing the viewer), the back is pushed
        `thickness` behind it along the surface normal, and the rim closes the edges."""
        nv, nu = len(rows), len(rows[0])

        def normal(i, k):
            du = rows[i][min(k + 1, nu - 1)] - rows[i][max(k - 1, 0)]
            dv = rows[min(i + 1, nv - 1)][k] - rows[max(i - 1, 0)][k]
            n = du.cross(dv)
            return n.normalized() if n.length > 1e-12 else Vector((0, 0, 1))

        back = [[rows[i][k] - normal(i, k) * thickness for k in range(nu)] for i in range(nv)]

        def build():
            bm = self.bm
            F = [[bm.verts.new(p) for p in row] for row in rows]
            B = [[bm.verts.new(p) for p in row] for row in back]
            for i in range(nv - 1):
                for k in range(nu - 1):
                    bm.faces.new((F[i][k], F[i][k + 1], F[i + 1][k + 1], F[i + 1][k]))
                    bm.faces.new((B[i][k], B[i + 1][k], B[i + 1][k + 1], B[i][k + 1]))
            ring = [(0, k) for k in range(nu)] + [(i, nu - 1) for i in range(1, nv)] + [(nv - 1, k) for k in range(nu - 2, -1, -1)] + [(i, 0) for i in range(nv - 2, 0, -1)]
            for j in range(len(ring)):
                a, b = ring[j], ring[(j + 1) % len(ring)]
                bm.faces.new((F[b[0]][b[1]], F[a[0]][a[1]], B[a[0]][a[1]], B[b[0]][b[1]]))
        return self._capture(build, mat)

    def add_mesh(self, mat, mesh, matrix):
        def build():
            tmp = bmesh.new()
            tmp.from_mesh(mesh)
            bmesh.ops.transform(tmp, matrix=matrix, verts=tmp.verts)
            tmp_mesh = bpy.data.meshes.new('tmp')
            tmp.to_mesh(tmp_mesh)
            tmp.free()
            self.bm.from_mesh(tmp_mesh)
            bpy.data.meshes.remove(tmp_mesh)
        return self._capture(build, mat)

    def to_object(self, name, parent, mats, smooth_angle=35.0, recalc=False):
        bm = self.bm
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        if recalc:
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        smooth_edges(bm, smooth_angle)
        mesh = bpy.data.meshes.new(name)
        bm.to_mesh(mesh)
        bm.free()
        for m in self.mats:
            mesh.materials.append(mats[m])
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        obj.parent = parent
        return obj


def smooth_edges(bm, angle_deg):
    thr = math.radians(angle_deg)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        if len(e.link_faces) == 2:
            a, b = e.link_faces
            e.smooth = a.material_index == b.material_index and e.calc_face_angle(0.0) < thr
        else:
            e.smooth = False


def orient_out(bm, faces, axis_y):
    """Point every face away from the line x = 0, y = axis_y (the cabin's long axis)."""
    flip = []
    for fc in faces:
        fc.normal_update()
        c = fc.calc_center_median()
        if fc.normal.dot(Vector((c.x, c.y - axis_y, 0))) < 0:
            flip.append(fc)
    if flip:
        bmesh.ops.reverse_faces(bm, faces=flip)
    for fc in flip:
        fc.normal_update()


def empty(name, parent=None, loc=(0, 0, 0), yaw=0.0, pitch=0.0, rot_x=0.0):
    o = bpy.data.objects.new(name, None)
    o.empty_display_size = 0.1
    bpy.context.scene.collection.objects.link(o)
    o.parent = parent
    o.location = loc
    o.rotation_mode = 'QUATERNION'
    o.rotation_quaternion = (Matrix.Rotation(yaw, 4, 'Y') @ Matrix.Rotation(pitch or rot_x, 4, 'X')).to_quaternion()
    return o


def bake(obj):
    """Apply the object's modifiers (works in background mode)."""
    dg = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(dg)
    mesh = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    old = obj.data
    obj.modifiers.clear()
    obj.data = mesh
    bpy.data.meshes.remove(old)


def resmooth(obj, angle_deg):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    smooth_edges(bm, angle_deg)
    bm.to_mesh(obj.data)
    bm.free()


def transfer_skin_normals(obj, ref, tol=6e-4):
    """Boolean cuts leave n-gons that shade unevenly; give every vertex still on the
    original skin the skin's own interpolated normal (Data Transfer, custom normals)."""
    me = obj.data
    vg = obj.vertex_groups.new(name='skin')
    on_skin = []
    inv = ref.matrix_world.inverted()
    for v in me.vertices:
        ok, loc, _n, _i = ref.closest_point_on_mesh(inv @ v.co)
        if ok and (loc - v.co).length < tol:
            on_skin.append(v.index)
    vg.add(on_skin, 1.0, 'REPLACE')
    dt = obj.modifiers.new('skin_normals', 'DATA_TRANSFER')
    dt.object = ref
    dt.use_loop_data = True
    dt.data_types_loops = {'CUSTOM_NORMAL'}
    dt.loop_mapping = 'POLYINTERP_NEAREST'
    dt.vertex_group = 'skin'
    bake(obj)
    obj.vertex_groups.clear()


def cutter(name, bm_fn, mat=None):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bm_fn(bm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    if mat is not None:
        me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.hide_render = True
    return o


def boolean(obj, other, op):
    m = obj.modifiers.new(f'{op}_{other.name}', 'BOOLEAN')
    m.operation = op
    m.object = other
    m.solver = 'EXACT'
    m.material_mode = 'TRANSFER'
    return m


def prism(bm, outline, y0, y1):
    """Closed prism from a plan-view polygon [(x, z)] between heights y0(i) and y1."""
    lo = [bm.verts.new((x, y0[i] if isinstance(y0, list) else y0, z)) for i, (x, z) in enumerate(outline)]
    hi = [bm.verts.new((x, y1, z)) for x, z in outline]
    n = len(outline)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bm.faces.new(list(reversed(lo)))
    bm.faces.new(hi)


# ---------------------------------------------------------------------------
# Car builder
# ---------------------------------------------------------------------------


def build_car(spec):
    s = spec
    sid = s['id']
    d = design_for(s)
    shape = BodyShape(s, d)
    mats = make_materials(s['bodyColor'], sid == 'coupe')
    L = s['wheelbase']
    f, r, W = shape.f, shape.r, shape.W
    gh = d['gh']
    height = s['height']

    root = empty(sid)
    body = empty('body', root)
    interior = empty('interior', body)
    nodes = {n: empty(n, body) for n in ('light_head', 'light_brake', 'light_reverse', 'turn_L', 'turn_R')}

    def gh_xb(z):
        return shape.half_w(z) * gh['inset']

    def gh_base(z):
        return shape.top_y(z, gh_xb(z)) - 0.012

    roof_line = monotone([
        (gh['rearBase'], gh_base(gh['rearBase'])),
        (gh['roofRear'], height - 0.028),
        ((gh['roofRear'] + gh['roofFront']) / 2, height),
        (gh['roofFront'], height - 0.02),
        (gh['wsBase'], gh_base(gh['wsBase'])),
    ])
    zB = s['driverSeat']['z'] - 0.18  # B-pillar just behind the driver's eye

    # ------------------------------------------------------------------ lower body
    RX, RY = section_ring(d['section'], 48)
    M = len(RX)
    zs = []
    nEnd = 22
    phiF = math.acos(((shape.zEndF - shape.zc) / (f - shape.zc)) ** (d['pFront'] / 2))
    phiR = math.acos(((shape.zc - shape.zEndR) / (shape.zc - r)) ** (d['pRear'] / 2))
    for i in range(nEnd + 1):
        t = i / nEnd
        zs.append(shape.zc + (f - shape.zc) * math.cos(lerp(phiF, math.pi / 2, t)) ** (2 / d['pFront']))
        zs.append(shape.zc - (shape.zc - r) * math.cos(lerp(phiR, math.pi / 2, t)) ** (2 / d['pRear']))
    z = shape.zEndR + 0.07
    while z < shape.zEndF - 0.07:
        zs.append(z)
        z += 0.07
    # Extra stations around the arches so the Boolean edges stay round.
    for zw in (0.0, L):
        for k in range(-8, 9):
            zs.append(zw + shape.ra * 1.05 * k / 8)
    zs = sorted(zs)
    zs = [z for i, z in enumerate(zs) if i == 0 or z - zs[i - 1] > 0.006]
    cap_s = [0.86, 0.7, 0.52, 0.34, 0.17]
    rows = [[shape.cap_point(-1, RX[k], RY[k], sc) for k in range(M)] for sc in reversed(cap_s)]
    rows += [[shape.point(z, RX[k], RY[k]) for k in range(M)] for z in zs]
    rows += [[shape.cap_point(1, RX[k], RY[k], sc) for k in range(M)] for sc in cap_s]
    row_z = [r_[0].z for r_ in rows]

    def body_mat(i, k):
        zMid = (row_z[i] + row_z[i + 1]) / 2
        Ym = (RY[k] + RY[(k + 1) % M]) / 2
        p = (rows[i][k] + rows[i + 1][(k + 1) % M]) / 2
        tip = abs(zMid - shape.zc) / ((f - shape.zc) if zMid > shape.zc else (shape.zc - r))
        if Ym < -0.82:
            return 'under'
        if tip > 0.9 and Ym < -0.62:
            return 'trim'
        return 'paint'

    lower = Part()
    lower.mi('paint')
    lower.mi('under')
    lower.mi('trim')
    lower.mi('well')
    lower.mi('interior')
    lower.grid(rows, body_mat, close=True)
    # Domed tips: fan to a center point.
    for end, row in ((-1, rows[0]), (1, rows[-1])):
        zE = shape.zEndF if end == 1 else shape.zEndR
        c = lower.bm.verts.new((0.0, (shape.bottom(zE) + shape.top(zE)) / 2, zE + end * shape.bulge))
        ring_v = [lower.bm.verts.new(p) for p in row]
        for k in range(M):
            a, b = ring_v[k], ring_v[(k + 1) % M]
            fc = lower.bm.faces.new((a, b, c) if end == 1 else (b, a, c))
            fc.material_index = lower.mi('paint')
    bmesh.ops.remove_doubles(lower.bm, verts=lower.bm.verts, dist=1e-7)
    bmesh.ops.recalc_face_normals(lower.bm, faces=lower.bm.faces)
    if d['cladding']:
        # Rocker cladding: split the skin along an exact horizontal line instead of per quad.
        y_clad = d['sill'] + 0.17
        bm = lower.bm
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, y_clad, 0), plane_no=(0, 1, 0))
        paint_i, trim_i = lower.mi('paint'), lower.mi('trim')
        for fc in bm.faces:
            if fc.material_index == paint_i and fc.calc_center_median().y < y_clad:
                fc.material_index = trim_i
    lower_obj = lower.to_object('body_shell', body, mats, smooth_angle=60, recalc=True)

    # Cabin opening: walls become door cards, the bottom becomes the floor.
    cab0 = gh['rearBase'] + 0.015
    cab1 = gh['wsBase'] - 0.015
    floor_y = d['sill'] + 0.12
    nz = 40
    zc_ = [lerp(cab0, cab1, i / nz) for i in range(nz + 1)]
    outline = [(gh_xb(z) - 0.015, z) for z in zc_] + [(-(gh_xb(z) - 0.015), z) for z in reversed(zc_)]
    cab_cut = cutter('cut_cabin', lambda bm: prism(bm, outline, floor_y, height + 1.0), mats['interior'])
    # Wheel tubs keep the cabin closed above the wells; the wells are cut afterwards.
    tubs, wells = [], []
    inner_x = s['track'] / 2 - s['tireWidth'] / 2 - 0.08
    for zw in (0.0, L):
        for sx in (1, -1):
            # Only arches that reach into the cabin opening need a tub.
            needs_tub = zw - shape.ra - 0.03 < cab1 and zw + shape.ra + 0.03 > cab0

            def tub(bm, zw=zw, sx=sx):
                # Upper part of a cylinder around the wheel from the cabin floor up, kept
                # inside the body so it never shows from outside.
                R_ = shape.ra + 0.03
                ymin = floor_y - 0.01
                x0 = inner_x - 0.03
                x1 = min(shape.side_x(zw + R_ * k / 6, ymin) for k in range(-6, 7)) - 0.03
                ymax = min(shape.top_y(zw + R_ * k / 6, x1) for k in range(-6, 7)) - 0.03
                t0 = math.asin(max(-1.0, min(1.0, (ymin - shape.wheelY) / R_)))
                arc = [(zw + R_ * math.cos(t), min(ymax, shape.wheelY + R_ * math.sin(t))) for t in (lerp(t0, math.pi - t0, i / 32) for i in range(33))]
                lo = [bm.verts.new((sx * x0, y, z)) for z, y in arc]
                hi = [bm.verts.new((sx * x1, y, z)) for z, y in arc]
                n = len(arc)
                for i in range(n):
                    j = (i + 1) % n
                    bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
                bm.faces.new(lo)
                bm.faces.new(list(reversed(hi)))
            if needs_tub:
                tubs.append(cutter(f'tub_{zw}_{sx}', tub, mats['interior']))

            def well(bm, zw=zw, sx=sx):
                x0, x1 = inner_x, W / 2 + 0.3
                bmesh.ops.create_cone(bm, cap_ends=True, segments=48, radius1=shape.ra, radius2=shape.ra, depth=x1 - x0,
                                      matrix=Matrix.Translation((sx * (x0 + x1) / 2, shape.wheelY, zw)) @ AXIS['X'])
            wells.append(cutter(f'well_{zw}_{sx}', well, mats['well']))
    # Untouched copy of the analytic skin: its normals are re-applied after the cuts.
    ref = bpy.data.objects.new('shell_ref', lower_obj.data.copy())
    bpy.context.scene.collection.objects.link(ref)
    boolean(lower_obj, cab_cut, 'DIFFERENCE')
    bake(lower_obj)
    for t in tubs:
        boolean(lower_obj, t, 'UNION')
    bake(lower_obj)
    for w_ in wells:
        boolean(lower_obj, w_, 'DIFFERENCE')
    bake(lower_obj)
    # Round the cut edges (arch lips, cabin opening) instead of leaving knife edges.
    bev = lower_obj.modifiers.new('edges', 'BEVEL')
    bev.width = 0.007
    bev.segments = 2
    bev.limit_method = 'ANGLE'
    bev.angle_limit = math.radians(50)
    bev.miter_outer = 'MITER_ARC'
    bake(lower_obj)
    resmooth(lower_obj, 45)
    transfer_skin_normals(lower_obj, ref)
    for c in [cab_cut, ref] + tubs + wells:
        bpy.data.objects.remove(c, do_unlink=True)

    # ------------------------------------------------------------------ greenhouse
    nGh, nSide, nCorner, nRoof = 46, 5, 4, 10
    ghZ = [lerp(gh['rearBase'], gh['wsBase'], i / nGh) for i in range(nGh + 1)]
    for zk in (gh['roofRear'], gh['roofFront']):
        if not any(abs(z - zk) < 0.01 for z in ghZ):
            ghZ.append(zk)
    ghZ.sort()
    hMax = height - gh_base((gh['roofFront'] + gh['roofRear']) / 2)
    crown = 0.03

    def gh_section(z):
        yb = gh_base(z)
        yTop = max(yb + 0.006, roof_line(z))
        H = yTop - yb
        xb = gh_xb(z)
        xt = xb - gh['topInset'] * clamp01(H / max(0.05, hMax))
        rr = min(0.085, 0.4 * H)
        yE = yTop - crown * clamp01(H / 0.2)
        xc = xt - rr * 0.85
        half = [Vector((lerp(xb, xt, t), lerp(yb, yE - rr, t), z)) for t in (0, 0.045, 0.35, 0.65, 0.945)]
        for i in range(nCorner):
            t = i / nCorner
            x = (1 - t) ** 2 * xt + 2 * (1 - t) * t * xt + t * t * xc
            y = (1 - t) ** 2 * (yE - rr) + 2 * (1 - t) * t * yE + t * t * yE
            half.append(Vector((x, y, z)))
        out = list(half)
        for i in range(nRoof + 1):
            x = lerp(xc, -xc, i / nRoof)
            out.append(Vector((x, yE + (yTop - yE) * (1 - (x / max(1e-6, xc)) ** 2), z)))
        out += [Vector((-p.x, p.y, z)) for p in reversed(half)]
        return out

    gpts = [gh_section(z) for z in ghZ]
    C = len(gpts[0])

    def gh_mat(i, k):
        zMid = (ghZ[i] + ghZ[i + 1]) / 2
        kk = k if k < C / 2 else C - 2 - k
        part = 'side' if kk < nSide else 'corner' if kk < nSide + nCorner else 'roof'
        zone = 'ws' if zMid > gh['roofFront'] + 0.01 else 'rear' if zMid < gh['roofRear'] - 0.01 else 'roof'
        if part == 'roof':
            return 'glass_front' if zone == 'ws' else 'glass' if zone == 'rear' else 'paint'
        if part == 'corner':
            return 'glass_front' if zone == 'ws' and kk > nSide else 'paint'
        m = 'glass'
        if kk == nSide - 1:
            m = 'paint' if zone == 'ws' else 'trim'
        if kk == 0:
            m = 'chrome' if d['doors'] == 2 or sid == 'sedan' else 'trim'
        if zMid > gh['wsBase'] - 0.1:
            m = 'trim'
        if abs(zMid - zB) < 0.055 and d['doors'] == 4:
            m = 'trim'
        if not d['hatch'] and not d['bed'] and zMid < gh['roofRear'] + 0.14:
            m = 'paint'
        if d['hatch'] and zMid < gh['rearBase'] + 0.24:
            m = 'paint'
        if d['bed'] and zMid < gh['roofRear'] + 0.04:
            m = 'paint'
        return m

    def frame_mat(i, k):
        m = gh_mat(i, k)
        return None if m.startswith('glass') else m

    def glass_mat(i, k):
        m = gh_mat(i, k)
        return m if m.startswith('glass') else None

    frame = Part()
    frame.grid(gpts, frame_mat)
    orient_out(frame.bm, frame.bm.faces, height - 0.45)
    frame_obj = frame.to_object('body_cabin', body, mats)
    nf = len(frame_obj.data.materials)
    for _ in range(nf):
        frame_obj.data.materials.append(mats['headliner'])
    sol = frame_obj.modifiers.new('frame', 'SOLIDIFY')
    sol.thickness = 0.02
    sol.offset = -1.0
    sol.use_rim = True
    sol.use_even_offset = True
    sol.material_offset = nf
    bake(frame_obj)
    resmooth(frame_obj, 40)

    # Glass panes sit 4 mm inside the frame's outer skin.
    glass = Part()
    ins = []
    for row in gpts:
        ins.append([p.copy() for p in row])
    gfaces = glass.grid(ins, glass_mat)
    orient_out(glass.bm, gfaces, height - 0.45)
    normals = {}
    for fc in gfaces:
        for v in fc.verts:
            normals.setdefault(v, Vector()).__iadd__(fc.normal)
    for v, n in normals.items():
        if n.length:
            v.co -= n.normalized() * 0.004
    glass.to_object('body_glass', body, mats, smooth_angle=50)

    # ------------------------------------------------------------------ surface details
    details = Part()

    def surf_rows(nu, nv, P, offset, outward):
        rows_ = []
        for i in range(nv + 1):
            row = []
            for k in range(nu + 1):
                p = P(k / nu, i / nv)
                if p is None:
                    return None
                row.append(p)
            rows_.append(row)
        # Offset along the surface normal (oriented toward `outward`).
        out = []
        for i in range(nv + 1):
            orow = []
            for k in range(nu + 1):
                du = rows_[i][min(k + 1, nu)] - rows_[i][max(k - 1, 0)]
                dv = rows_[min(i + 1, nv)][k] - rows_[max(i - 1, 0)][k]
                n = du.cross(dv)
                if n.length < 1e-9:
                    n = outward(rows_[i][k]).copy()
                n.normalize()
                if n.dot(outward(rows_[i][k])) < 0:
                    n = -n
                orow.append(rows_[i][k] + n * offset)
            out.append(orow)
        return out

    def add_patch(part, mat, nu, nv, P, offset, outward, thickness=0.004):
        rows_ = surf_rows(nu, nv, P, offset, outward if callable(outward) else (lambda p, o=outward: o))
        if rows_ is None:
            return
        # Orient quads so their normals face outward before giving them thickness.
        probe = rows_[nv // 2][nu // 2]
        out_dir = outward(probe) if callable(outward) else outward
        du = rows_[0][1] - rows_[0][0]
        dv = rows_[1][0] - rows_[0][0]
        if du.cross(dv).dot(out_dir) < 0:
            rows_ = [list(reversed(row)) for row in rows_]
        part.slab(mat, rows_, thickness)

    PZ = Vector((0, 0, 1))
    NZ = Vector((0, 0, -1))

    def on_end(x, y, end):
        # Corners that fall just outside the outline are pulled in onto the body edge.
        for k in range(12):
            xx = x * (1 - 0.02 * k)
            z = shape.end_z(xx, y, end)
            if z is not None:
                return Vector((xx, y, z))
        return None

    def front(x, y):
        return on_end(x, y, 1)

    def back(x, y):
        return on_end(x, y, -1)

    def side(sx):
        def fn(z, y):
            x = shape.side_x(z, y)
            return None if x <= 0 else Vector((sx * x, y, z))
        return fn

    def outward_from(sx, end):
        def fn(p):
            v = Vector((sx * 0.6, 0, end)).normalized()
            return v + Vector((math.copysign(0.2, p.x), 0, 0))
        return fn

    def plate(surf, py, out):
        add_patch(details, 'plate', 8, 2, lambda u, v: surf(lerp(-0.26, 0.26, u), py - 0.057 + v * 0.114), 0.012, out, 0.008)
        # Registration as real extruded font geometry.
        cu = bpy.data.curves.new('plate_text', 'FONT')
        cu.body = 'PARK 3D'
        cu.size = 0.07
        cu.extrude = 0.0025
        cu.align_x = 'CENTER'
        cu.align_y = 'CENTER'
        cu.resolution_u = 2
        to = bpy.data.objects.new('plate_text', cu)
        bpy.context.scene.collection.objects.link(to)
        dg = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(to.evaluated_get(dg))
        c = surf(0.0, py)
        if c is not None:
            facing = 0.0 if out.z > 0 else math.pi
            details.add_mesh('plate_ink', me, xform(c.x, c.y, c.z + out.z * 0.0145, ry=facing))
        bpy.data.objects.remove(to, do_unlink=True)
        bpy.data.meshes.remove(me)
        bpy.data.curves.remove(cu)

    # Nose fascia.
    nz_ = f - 0.1
    ny0, ny1 = shape.bottom(nz_), shape.top(nz_)

    def fy(frac):
        return lerp(ny0, ny1, frac)

    xo = W / 2 - 0.07
    head_p, tail_p, rev_p, turnL_p, turnR_p = Part(), Part(), Part(), Part(), Part()
    hc, hh = d['nose']['head']
    for sx in (1, -1):
        xi = min(xo - 0.24, W / 2 - (0.62 if sid == 'pickup' else 0.5))
        add_patch(head_p, 'lamp_head', 14, 4, lambda u, v, sx=sx, xi=xi: front(sx * lerp(xi, xo, u), fy(hc) - hh / 2 + u * 0.025 + v * (hh + u * 0.02)), 0.008, outward_from(sx, 1), 0.006)
        add_patch(details, 'trim', 14, 2, lambda u, v, sx=sx, xi=xi: front(sx * lerp(xi - 0.015, xo + 0.01, u), fy(hc) - hh / 2 - 0.014 + u * 0.025 + v * (hh + 0.028 + u * 0.02)), 0.003, outward_from(sx, 1), 0.003)
        add_patch(turnL_p if sx > 0 else turnR_p, 'lamp_turn', 6, 2, lambda u, v, sx=sx: front(sx * lerp(xo - 0.17, xo - 0.02, u), fy(hc) - hh / 2 - 0.045 + v * 0.025 + u * 0.02), 0.007, outward_from(sx, 1), 0.004)
        # Side mirrors: rounded housing, glass, stalk.
        mz = s['mirrorZ']
        my = gh_base(mz) + 0.1
        mx = shape.side_x(mz, gh_base(mz) - 0.04) or shape.half_w(mz) * 0.95
        details.box('paint', (0.15, 0.11, 0.19), xform(sx * (mx + 0.1), my, mz, ry=sx * 0.12), bevel=0.045, seg=4)
        details.box('mirror', (0.125, 0.085, 0.004), xform(sx * (mx + 0.1) + sx * 0.012, my, mz - 0.097, ry=math.pi + sx * 0.12), bevel=0.0015, seg=1)
        details.box('trim', (0.1, 0.045, 0.08), xform(sx * (mx + 0.03), my - 0.03, mz + 0.02), bevel=0.012, seg=2)

    g0, g1, gw = d['nose']['grille']
    gx = (W / 2) * gw
    add_patch(details, 'trim', 16, 4, lambda u, v: front(lerp(-gx, gx, u) * (1 - 0.08 * v), lerp(fy(g0), fy(g1), v)), 0.005, PZ, 0.006)
    bars = 3 if sid == 'pickup' else 0 if sid == 'coupe' else 2
    for b in range(1, bars + 1):
        yb = lerp(fy(g0), fy(g1), b / (bars + 1))
        add_patch(details, 'chrome', 16, 1, lambda u, v, yb=yb: front(lerp(-gx * 0.96, gx * 0.96, u), yb - 0.008 + v * 0.016), 0.012, PZ, 0.008)
    i0, i1, iw = d['nose']['intake']
    add_patch(details, 'trim', 16, 2, lambda u, v: front(lerp(-iw, iw, u) * (W / 2), lerp(fy(i0), fy(i1), v)), 0.005, PZ, 0.005)
    plate(front, fy(d['nose']['plate']), PZ)

    # Tail.
    tz = r + 0.1
    ty0 = shape.bottom(tz)
    th = d['tail']['h']
    ty = min(d['tail']['y'], shape.top(shape.zEndR) - 0.03 - th / 2)
    txo = W / 2 - 0.05
    vert = d['tail']['vertical']
    for sx in (1, -1):
        txi = txo - 0.13 if vert else txo - (0.5 if sid == 'coupe' else 0.38)
        add_patch(tail_p, 'lamp_tail', 12, 4, lambda u, v, sx=sx, txi=txi: back(sx * lerp(txi, txo, u), ty - th / 2 + v * th + (0 if vert else u * 0.015)), 0.008, outward_from(sx, -1), 0.006)
        add_patch(details, 'trim', 12, 2, lambda u, v, sx=sx, txi=txi: back(sx * lerp(txi - 0.012, txo + 0.008, u), ty - th / 2 - 0.012 + v * (th + 0.024) + (0 if vert else u * 0.015)), 0.003, outward_from(sx, -1), 0.003)
        ry_ = ty - th / 2 + 0.09 if vert else ty - th / 2 - 0.045
        rx0 = txi + 0.015 if vert else txi + 0.03
        add_patch(rev_p, 'lamp_reverse', 4, 1, lambda u, v, sx=sx, rx0=rx0, ry_=ry_: back(sx * lerp(rx0, rx0 + 0.1, u), ry_ + v * 0.035), 0.011 if vert else 0.008, outward_from(sx, -1), 0.004)
        tny = ty + th / 2 - 0.08 if vert else ty - th / 2 - 0.045
        add_patch(turnL_p if sx > 0 else turnR_p, 'lamp_turn', 4, 1, lambda u, v, sx=sx, tny=tny: back(sx * lerp(txo - 0.13, txo - 0.02, u), tny + v * 0.035), 0.011 if vert else 0.008, outward_from(sx, -1), 0.004)
        if sid != 'pickup' or sx < 0:
            ex = sx * (W / 2 - 0.36)
            ey = ty0 + 0.07
            ez = shape.end_z(ex, ey + 0.02, -1)
            if ez is not None and (sid == 'coupe' or sx < 0):
                details.cylinder('chrome', 0.04, 0.038, 0.12, 24, xform(ex, ey, ez - 0.01), axis='Z', caps=False)
                details.disc('under', 0.034, 24, xform(ex, ey, ez - 0.05, ry=math.pi))
    if d['tail']['bar']:
        bx = W / 2 - (0.55 if sid == 'coupe' else 0.43)
        add_patch(tail_p, 'lamp_tail', 18, 1, lambda u, v: back(lerp(-bx, bx, u), ty + th / 2 - 0.028 + v * 0.02), 0.007, NZ, 0.004)
    plate(back, lerp(ty0, ty - th / 2, d['tail']['plate']), NZ)
    add_patch(details, 'trim', 16, 2, lambda u, v: back(lerp(-1, 1, u) * (W / 2 - 0.3), ty0 + 0.015 + v * 0.07), 0.004, NZ, 0.005)

    # Door shut lines and handles.
    def belt_at(z):
        return gh_base(z) - 0.015

    arch_top = shape.wheelY + shape.ra + 0.02
    zFront = min(gh['wsBase'] - 0.06, L - shape.ra - 0.12)
    zRear = gh['rearBase'] + 0.06 if d['bed'] else 0.08 if d['doors'] == 4 else s['driverSeat']['z'] - 0.2
    seams = [(zFront, d['sill'] + 0.04, belt_at(zFront))]
    if d['doors'] == 4:
        seams.append((zB, d['sill'] + 0.04, belt_at(zB)))
    seams.append((zRear, arch_top if abs(zRear) < shape.ra else d['sill'] + 0.04, belt_at(zRear)))
    handles = [zB + 0.16, zRear + 0.16] if d['doors'] == 4 else [zRear + 0.2]
    for sx in (1, -1):
        out = Vector((sx, 0, 0))
        for z0, y0, y1 in seams:
            add_patch(details, 'trim', 1, 10, lambda u, v, z0=z0, y0=y0, y1=y1, sx=sx: side(sx)(z0 - 0.003 + u * 0.006, lerp(y0, y1, v)), 0.0015, out, 0.002)
        for hz in handles:
            hy = belt_at(hz) - 0.11
            add_patch(details, 'trim', 4, 1, lambda u, v, hz=hz, hy=hy, sx=sx: side(sx)(hz - 0.08 + u * 0.16, hy - 0.018 + v * 0.036), 0.002, out, 0.002)
            add_patch(details, 'chrome' if d['doors'] == 2 or sid == 'sedan' else 'paint', 4, 2,
                      lambda u, v, hz=hz, hy=hy, sx=sx: side(sx)(hz - 0.072 + u * 0.144, hy - 0.012 + v * 0.024), 0.012, out, 0.01)

    if d['cladding']:
        # Wheel-arch flares that follow the side surface around each opening.
        for zw in (0.0, L):
            for sx in (1, -1):
                t0 = math.asin(max(-1.0, min(1.0, (d['sill'] + 0.02 - shape.wheelY) / shape.ra)))

                def flare(u, v, zw=zw, sx=sx, t0=t0):
                    t = lerp(math.pi - t0, t0, u)
                    rad = shape.ra + 0.003 + v * 0.07
                    z = zw + rad * math.cos(t)
                    return side(sx)(z, max(shape.wheelY + rad * math.sin(t), shape.bottom(z) + 0.012))
                add_patch(details, 'trim', 40, 3, flare, 0.005, Vector((sx, 0, 0)), 0.012)

    if d['roofRails']:
        for sx in (1, -1):
            z0 = gh['roofRear'] + 0.08
            z1 = gh['roofFront'] - 0.06
            x = gh_xb((z0 + z1) / 2) - gh['topInset'] - 0.02
            details.box('trim', (0.035, 0.035, z1 - z0), xform(sx * x, height + 0.012, (z0 + z1) / 2), bevel=0.012, seg=2)
            for zf in (z0 + 0.06, z1 - 0.06):
                details.box('trim', (0.03, 0.04, 0.05), xform(sx * x, height - 0.01, zf), bevel=0.006, seg=1)
    if d['bed']:
        bx = W / 2 - 0.08
        bed = d['bed']
        add_patch(details, 'trim', 10, 12, lambda u, v: (lambda x, z: Vector((x, shape.top_y(z, x), z)))(lerp(-bx, bx, u), lerp(bed['z0'], bed['z1'], v)), 0.006, Vector((0, 1, 0)), 0.006)

    details.to_object('body_details', body, mats)
    head_p.to_object('light_head_lens', nodes['light_head'], mats)
    tail_p.to_object('light_brake_lens', nodes['light_brake'], mats)
    rev_p.to_object('light_reverse_lens', nodes['light_reverse'], mats)
    turnL_p.to_object('turn_L_lens', nodes['turn_L'], mats)
    turnR_p.to_object('turn_R_lens', nodes['turn_R'], mats)

    # ------------------------------------------------------------------ interior
    cabin = Part()
    seat = s['driverSeat']
    eye = s['eyeHeight']
    belt = gh_base(seat['z'] + 0.6)
    zDash = seat['z'] + 0.7
    hoodZ = L + 0.2
    hoodY = shape.top(hoodZ)

    def sight(z):
        return eye + (hoodY - eye) * (z - seat['z']) / (hoodZ - seat['z'])

    dashTop = min(belt - 0.005, sight(zDash) - 0.07)
    zWs = gh['wsBase'] - 0.02
    wsY = gh_base(zWs)
    dashW = 2 * (shape.half_w(zDash) * gh['inset'] - 0.04)

    def quad_bezier(p0, p1, p2, n):
        return [((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1])
                for t in (i / n for i in range(1, n + 1))]

    prof = [(zDash, dashTop - 0.05)]
    prof += quad_bezier(prof[-1], (zDash - 0.015, dashTop + 0.005), (zDash + 0.06, dashTop), 6)
    prof += quad_bezier(prof[-1], (lerp(zDash, zWs, 0.5), dashTop + 0.01), (zWs, min(dashTop - 0.01, wsY + 0.01)), 10)
    prof += [(zWs - 0.06, dashTop - 0.4), (zDash + 0.12, dashTop - 0.36)]
    prof += quad_bezier(prof[-1], (zDash - 0.04, dashTop - 0.2), (zDash, dashTop - 0.05), 6)[:-1]

    def dash_build():
        bm = cabin.bm
        hw = dashW / 2 - 0.03
        left = [bm.verts.new((hw, y, z)) for z, y in prof]
        right = [bm.verts.new((-hw, y, z)) for z, y in prof]
        n = len(prof)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((left[i], left[j], right[j], right[i]))
        bm.faces.new(left)
        bm.faces.new(list(reversed(right)))
        ends = set(left) | set(right)
        outline = [e for e in bm.edges if e.verts[0] in ends and e.verts[1] in ends and ((e.verts[0] in left) == (e.verts[1] in left))]
        bmesh.ops.bevel(bm, geom=outline, offset=0.02, segments=2, profile=0.5, affect='EDGES', clamp_overlap=True)
    cabin._capture(dash_build, 'dash')
    # Instrument binnacle and gauges.
    hood = xform(seat['x'], dashTop - 0.005, zDash + 0.1, ry=-math.pi / 2, sy=0.42)
    cabin.lathe('dash', [(0.15, -0.085), (0.15, 0.085)], 20, hood, a0=-math.pi / 2, a1=math.pi / 2, closed=False)
    cabin.lathe('dash', [(0.143, 0.085), (0.143, -0.085)], 20, hood, a0=-math.pi / 2, a1=math.pi / 2, closed=False)
    for gx_ in (-0.06, 0.06):
        cabin.disc('gauge', 0.04, 24, xform(seat['x'] + gx_, dashTop + 0.028, zDash + 0.13, rx=-0.3, ry=math.pi))
    cabin.box('screen', (0.26, 0.16, 0.02), xform(0, dashTop + 0.055, zDash + 0.1, rx=-0.35), bevel=0.008, seg=2)
    for v in (-0.62, -0.16, 0.16, 0.62):
        cabin.box('trim', (0.17, 0.05, 0.05), xform(v * (dashW / 1.6), dashTop - 0.065, zDash - 0.02), bevel=0.012, seg=2)
    cabin.box('chrome', (dashW - 0.2, 0.008, 0.02), xform(0, dashTop - 0.105, zDash - 0.02))
    cabin.box('dash', (0.22, 0.2, 0.6), xform(0, eye - 0.78, seat['z'] + 0.15), bevel=0.04, seg=3)
    cushion = eye - 0.74

    def seat_row(z, xs, width):
        for x in xs:
            cabin.box('seat', (width, 0.13, 0.5), xform(x, cushion, z + 0.02), bevel=0.05, seg=3)
            cabin.box('seat', (width * 0.96, 0.64, 0.13), xform(x, cushion + 0.34, z - 0.26, rx=-0.2), bevel=0.05, seg=3)
            cabin.box('seat', (0.26, 0.17, 0.1), xform(x, cushion + 0.74, z - 0.35, rx=-0.12), bevel=0.04, seg=3)

    seat_row(seat['z'], [seat['x'], -seat['x']], 0.5)
    if d['doors'] == 4:
        seat_row(seat['z'] - 0.88, [0.36, -0.36], 0.58)
    rmZ = seat['z'] + 0.6
    rmY = roof_line(rmZ) - 0.05
    cabin.box('trim', (0.17, 0.05, 0.026), xform(0, rmY, rmZ), bevel=0.012, seg=2)
    cabin.box('mirror', (0.156, 0.038, 0.002), xform(0, rmY, rmZ - 0.014))
    cabin.to_object('interior_trim', interior, mats)

    column = empty('steering_column', interior, loc=(seat['x'], eye - 0.4, seat['z'] + 0.52), rot_x=0.42)
    col = Part()
    col.cylinder('trim', 0.03, 0.04, 0.32, 16, xform(0, 0, 0.2), axis='Z')
    col.to_object('steering_column_shroud', column, mats)
    swn = empty('steering_wheel', column)
    sw = Part()
    sw.torus('wheel', 0.178, 0.019, 48, 12, Matrix.Identity(4))
    sw.cylinder('seat', 0.065, 0.07, 0.05, 24, xform(0, 0, 0.012), axis='Z')
    for a in (0.0, math.pi, -math.pi / 2):
        sw.box('trim', (0.13, 0.032, 0.022), xform(math.cos(a) * 0.12, math.sin(a) * 0.12, 0.008, rz=a), bevel=0.01, seg=2)
    sw.box('accent', (0.03, 0.028, 0.042), xform(0, 0.178, 0), bevel=0.006, seg=1)
    sw.to_object('steering_wheel_rim', swn, mats)

    # Camera anchors (local +Z is the viewing direction).
    empty('cam_driver', body, loc=(seat['x'], eye, seat['z']))
    mz = s['mirrorZ']
    my = gh_base(mz) + 0.1
    mx = (shape.side_x(mz, gh_base(mz) - 0.04) or shape.half_w(mz) * 0.95) + 0.1
    empty('cam_mirror_L', body, loc=(mx + 0.012, my, mz - 0.125), yaw=math.pi - 0.18, pitch=0.04)
    empty('cam_mirror_R', body, loc=(-mx - 0.012, my, mz - 0.125), yaw=math.pi + 0.18, pitch=0.04)
    empty('cam_mirror_rear', body, loc=(0, rmY, rmZ - 0.04), yaw=math.pi, pitch=0.03)
    by = lerp(shape.bottom(r + 0.1), d['tail']['y'] - d['tail']['h'] / 2, d['tail']['plate']) + 0.1
    empty('cam_backup', body, loc=(0, by, (shape.end_z(0, by, -1) or r) - 0.03), yaw=math.pi, pitch=0.55)

    # ------------------------------------------------------------------ wheels
    wheel_mesh = build_wheel_mesh(s, d, mats)
    rr = s['wheelRadius'] * d['rimScale']
    t = s['track'] / 2

    def caliper(parent, left, name):
        cp = Part()
        sx = 1 if left else -1
        cp.box('caliper', (0.05, 0.14, 0.09), xform(sx * 0.015, rr * 0.55, -rr * 0.5, rx=-0.8), bevel=0.015, seg=2)
        cp.to_object(name, parent, mats)

    for name, x, zz, left, steer in (('FL', t, L, True, True), ('FR', -t, L, False, True), ('RL', t, 0.0, True, False), ('RR', -t, 0.0, False, False)):
        if steer:
            pivot = empty(f'steer_{name}', root, loc=(x, shape.wheelY, zz))
            w = empty(f'wheel_{name}', pivot)
            caliper(pivot, left, f'caliper_{name}')
        else:
            w = empty(f'wheel_{name}', root, loc=(x, shape.wheelY, zz))
            holder = empty(f'brakes_{name}', root, loc=(x, shape.wheelY, zz))
            caliper(holder, left, f'caliper_{name}')
        wo = bpy.data.objects.new(f'wheel_{name}_mesh', wheel_mesh)
        bpy.context.scene.collection.objects.link(wo)
        wo.parent = w
        if not left:
            wo.rotation_euler = (0, math.pi, 0)  # outer face toward -X; the node itself stays unrotated
    return root


def build_wheel_mesh(s, d, mats):
    """Tyre + rim + brake disc around +X, outer face +X. Shared by all four wheels."""
    R = s['wheelRadius']
    w = s['tireWidth']
    rimR = R * d['rimScale']
    hw = w / 2
    seg = 56
    wp = Part()
    prof = [(rimR * 0.98, -hw * 0.86), (lerp(rimR, R, 0.45), -hw - 0.008), (lerp(rimR, R, 0.8), -hw - 0.004), (R - 0.03, -hw + 0.003), (R - 0.01, -hw + 0.016), (R, -hw + 0.04)]
    for gq in (-0.45, 0.0, 0.45):
        ax = gq * hw
        prof += [(R, ax - 0.011), (R - 0.009, ax - 0.007), (R - 0.009, ax + 0.007), (R, ax + 0.011)]
    prof += [(R, hw - 0.04), (R - 0.01, hw - 0.016), (R - 0.03, hw - 0.003), (lerp(rimR, R, 0.8), hw + 0.004), (lerp(rimR, R, 0.45), hw + 0.008), (rimR * 0.98, hw * 0.86)]
    wp.lathe('rubber', prof, seg, Matrix.Identity(4))
    wp.lathe('rim', [(rimR * 0.985, hw * 0.86), (rimR * 0.985, -hw * 0.86)], seg, Matrix.Identity(4))
    wp.torus('rim', rimR * 0.985, 0.009, seg, 8, xform(hw * 0.55, 0, 0, ry=math.pi / 2))
    wp.cylinder('brake', rimR * 0.78, rimR * 0.78, 0.026, seg, xform(-0.01, 0, 0), axis='X')
    wheel_obj = wp.to_object('wheel_shared', None, mats, smooth_angle=45)

    # Rim face: a disc with Boolean-cut spoke windows, then bevelled.
    face_me = bpy.data.meshes.new('rim_face')
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=rimR, radius2=rimR, depth=0.026,
                          matrix=Matrix.Translation((hw * 0.42, 0, 0)) @ AXIS['X'])
    bm.to_mesh(face_me)
    bm.free()
    face_me.materials.append(mats['rim'])
    face = bpy.data.objects.new('rim_face', face_me)
    bpy.context.scene.collection.objects.link(face)
    N = d['spokes']
    hubR = rimR * 0.3
    win_me = bpy.data.meshes.new('rim_windows')
    bm = bmesh.new()
    for k in range(N):
        a0 = 2 * math.pi * k / N
        a1 = 2 * math.pi * (k + 1) / N
        wOut = (0.06 if N > 6 else 0.11) * (5 / N)
        wIn = (0.16 if N > 6 else 0.3) * (5 / N)
        outR = rimR * 0.86
        steps = 8
        poly = [(math.cos(lerp(a0 + wOut, a1 - wOut, i / steps)) * outR, math.sin(lerp(a0 + wOut, a1 - wOut, i / steps)) * outR) for i in range(steps + 1)]
        poly += [(math.cos(lerp(a0 + wIn, a1 - wIn, i / steps)) * hubR * 1.35, math.sin(lerp(a0 + wIn, a1 - wIn, i / steps)) * hubR * 1.35) for i in range(steps, -1, -1)]
        lo = [bm.verts.new((hw * 0.42 - 0.05, y, z)) for y, z in poly]
        hi = [bm.verts.new((hw * 0.42 + 0.05, y, z)) for y, z in poly]
        n = len(poly)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
        bm.faces.new(list(reversed(lo)))
        bm.faces.new(hi)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(win_me)
    bm.free()
    windows = bpy.data.objects.new('rim_windows', win_me)
    bpy.context.scene.collection.objects.link(windows)
    boolean(face, windows, 'DIFFERENCE')
    bev = face.modifiers.new('bevel', 'BEVEL')
    bev.width = 0.004
    bev.segments = 2
    bev.limit_method = 'ANGLE'
    bev.angle_limit = math.radians(40)
    bake(face)
    bpy.data.objects.remove(windows, do_unlink=True)
    # Hub + centre cap.
    hub = Part()
    hub.cylinder('rim', hubR * 0.55, hubR * 0.65, 0.03, 24, xform(hw * 0.42 + 0.03, 0, 0), axis='X')
    hub.disc('chrome', hubR * 0.42, 24, xform(hw * 0.42 + 0.0455, 0, 0), axis='X')
    for k in range(5):
        a = 2 * math.pi * k / 5
        hub.cylinder('chrome', 0.009, 0.009, 0.02, 8, xform(hw * 0.42 + 0.03, math.cos(a) * hubR * 0.8, math.sin(a) * hubR * 0.8), axis='X')
    hub_obj = hub.to_object('hub', None, mats)
    # Join everything into the shared wheel mesh.
    combined = Part()
    for o in (wheel_obj, face, hub_obj):
        me = o.data
        tmp = bmesh.new()
        tmp.from_mesh(me)
        mapping = [combined.mi(m.name) for m in me.materials]
        tm = bpy.data.meshes.new('tmp')
        for fc in tmp.faces:
            fc.material_index = mapping[fc.material_index] if mapping else 0
        tmp.to_mesh(tm)
        tmp.free()
        combined.bm.from_mesh(tm)
        bpy.data.meshes.remove(tm)
        bpy.data.objects.remove(o, do_unlink=True)
    final = combined.to_object('wheel', None, mats, smooth_angle=45)
    mesh = final.data
    bpy.data.objects.remove(final, do_unlink=True)
    return mesh


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def export(path):
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format='GLB',
        export_yup=False,  # modelled in the glTF frame already
        export_apply=True,
        export_texcoords=False,
        export_normals=True,
        export_materials='EXPORT',
        export_vertex_color='NONE',
        export_attributes=False,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
        export_skins=False,
        export_morph=False,
        use_visible=False,
        use_selection=False,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    specs_path, out_dir, ids = None, None, []
    it = iter(argv)
    for a in it:
        if a == '--specs':
            specs_path = next(it)
        elif a == '--out':
            out_dir = next(it)
        else:
            ids.append(a)
    with open(specs_path) as fh:
        specs = json.load(fh)
    os.makedirs(out_dir, exist_ok=True)
    for sid, spec in specs.items():
        if ids and sid not in ids:
            continue
        reset_scene()
        build_car(spec)
        tris = 0
        for o in bpy.context.scene.objects:
            if o.type == 'MESH':
                o.data.calc_loop_triangles()
                tris += len(o.data.loop_triangles)
        path = os.path.join(out_dir, f'{sid}.glb')
        export(path)
        print(f'[build_vehicles] {sid} {tris} tris -> {path} ({os.path.getsize(path) // 1024} KB)', flush=True)


main()
