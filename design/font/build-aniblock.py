"""AniBlock — a geometric "block" typeface: monoline strokes with rounded corners on a
square grid, flat ends, square dots tilted like the AniBlox blocks. Built from skeletons."""
import math
from shapely.geometry import LineString, Polygon, MultiPolygon, Point, box
from shapely.ops import unary_union
from shapely import affinity
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

import os
W = int(os.environ.get("AB_W", 118))            # stroke weight
H = W / 2
CAP, XH, DESC = 700, 520, -200
B0 = H             # baseline centre line
T = CAP - H        # cap top centre line
X = XH - H         # x-height centre line
D = DESC + H       # descender centre line
R = int(os.environ.get("AB_R", 120))            # corner radius of the centre line (outer = R + H)
SB = 46            # side bearing

def fillet(pts, radii, closed=False):
    """Round the corners of a polyline: radii[i] for the corner at pts[i] (0 = sharp)."""
    n = len(pts)
    out = []
    idx = range(n) if closed else range(n)
    for i in idx:
        p = pts[i]
        r = radii[i] if isinstance(radii, (list, tuple)) else radii
        if (not closed and (i == 0 or i == n - 1)) or r <= 0:
            out.append(p); continue
        a, c = pts[i - 1], pts[(i + 1) % n]
        v1 = (a[0] - p[0], a[1] - p[1]); v2 = (c[0] - p[0], c[1] - p[1])
        l1 = math.hypot(*v1); l2 = math.hypot(*v2)
        if l1 == 0 or l2 == 0:
            out.append(p); continue
        u1 = (v1[0] / l1, v1[1] / l1); u2 = (v2[0] / l2, v2[1] / l2)
        cosang = max(-1, min(1, u1[0] * u2[0] + u1[1] * u2[1]))
        ang = math.acos(cosang)
        if ang < 1e-3 or abs(ang - math.pi) < 1e-3:
            out.append(p); continue
        t = r / math.tan(ang / 2)
        t = min(t, l1 * 0.5 if (closed or i - 1 > 0) else l1, l2 * 0.5 if (closed or i + 1 < n - 1) else l2)
        rr = t * math.tan(ang / 2)
        s = (p[0] + u1[0] * t, p[1] + u1[1] * t)
        e = (p[0] + u2[0] * t, p[1] + u2[1] * t)
        bis = (u1[0] + u2[0], u1[1] + u2[1]); bl = math.hypot(*bis)
        dc = rr / math.sin(ang / 2)
        cen = (p[0] + bis[0] / bl * dc, p[1] + bis[1] / bl * dc)
        a0 = math.atan2(s[1] - cen[1], s[0] - cen[0]); a1 = math.atan2(e[1] - cen[1], e[0] - cen[0])
        da = a1 - a0
        while da > math.pi: da -= 2 * math.pi
        while da < -math.pi: da += 2 * math.pi
        steps = max(4, int(abs(da) / (math.pi / 16)))
        for k in range(steps + 1):
            aa = a0 + da * k / steps
            out.append((cen[0] + rr * math.cos(aa), cen[1] + rr * math.sin(aa)))
    if closed:
        out.append(out[0])
    return out

def stroke(pts, r=R, closed=False, cap="flat"):
    if closed:
        line = LineString(fillet(pts, r, closed=True))
    else:
        line = LineString(fillet(pts, r) if r else pts)
    cs = {"flat": 2, "round": 1, "square": 3}[cap]
    return line.buffer(H, cap_style=cs, join_style=1, quad_segs=12)

def dot(x, y, s=W * 1.02, tilt=-8):
    sq = box(x - s / 2, y - s / 2, x + s / 2, y + s / 2)
    sq = sq.buffer(-s * 0.2).buffer(s * 0.2, quad_segs=8)
    return affinity.rotate(sq, tilt, origin=(x, y))

def bar(x0, y0, x1, y1):
    return stroke([(x0, y0), (x1, y1)], r=0)

def rrect(l, b, r_, t, rad=R):
    return stroke([(l, b), (l, t), (r_, t), (r_, b)], r=rad, closed=True)

G = {}   # name -> (unicode list, advance, shapes)

def glyph(chars, width, shapes, adv=None):
    """width: distance between the left and right centre lines."""
    geo = unary_union([s for s in shapes if s is not None])
    if width > 200:
        width = width + EXTRA
    a = adv if adv is not None else int(width + W + 2 * SB)
    for ch in chars:
        G[ch] = (a, geo)

# ---------- shapes on a box: left/right centre lines, bottom/top centre lines ----------
L0 = SB + H
# heavier weights get wider letters, so the counters stay open
EXTRA = max(0, W - 118) * 1.7
def box_for(w, top=T, bot=B0):
    if w > 200:
        w = w + EXTRA
    return L0, L0 + w, bot, top, (bot + top) / 2

def A_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, b - H), (L, t), (Rr, t), (Rr, b - H)]), bar(L, m - 10, Rr, m - 10)]
def B_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, m), (L, t), (Rr - 40, t), (Rr - 40, m), (L, m)], r=[0, 0, R * .8, R * .8, 0]),
            stroke([(L, m), (L, b), (Rr, b), (Rr, m), (L, m)], r=[0, 0, R * .9, R * .9, 0])]
def C_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t), (L, t), (L, b), (Rr, b)])]
def D_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, b), (L, t), (Rr, t), (Rr, b), (L, b)], r=[0, 0, R * 1.3, R * 1.3, 0])]
def E_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t), (L, t), (L, b), (Rr, b)], r=R * .45), bar(L, m, Rr - 50, m)]
def F_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t), (L, t), (L, b - H)], r=R * .45), bar(L, m, Rr - 50, m)]
def G_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t), (L, t), (L, b), (Rr, b), (Rr, m - 10), (L + w * .55, m - 10)], r=[0, R, R, R, R * .4, 0])]
def H_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [bar(L, b - H, L, t + H), bar(Rr, b - H, Rr, t + H), bar(L, m, Rr, m)]
def I_(w=0, top=T):
    L, Rr, b, t, m = box_for(0, top)
    return [bar(L, b - H, L, t + H)]
def J_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t + H), (Rr, b), (L, b), (L, b + (t - b) * .32)])]
def K_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    k = L + 40
    return [bar(L, b - H, L, t + H), stroke([(Rr + 10, t + H * .6), (k, m), (Rr + 10, b - H * .6)], r=0)]
def L_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t + H), (L, b), (Rr, b)], r=R * .45)]
def M_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    v = b + (t - b) * .32
    return [stroke([(L, b - H), (L, t), (c, v), (Rr, t), (Rr, b - H)], r=[0, R * .25, R * .25, R * .25, 0])]
def N_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, b - H), (L, t), (Rr, t), (Rr, b - H)], r=R)]
def O_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [rrect(L, b, Rr, t, R * 1.15)]
def P_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, b - H), (L, t), (Rr, t), (Rr, m - 15), (L, m - 15)], r=[0, 0, R, R, 0])]
def Q_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return O_(w, top) + [bar(Rr - 70, b + 70, Rr + 45, b - 55)]
def R_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return P_(w, top) + [stroke([(L + w * .45, m - 15), (Rr, m - 15 - 0.01), (Rr, b - H)], r=[0, R * .6, 0])]
def S_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    r = min(R, (t - b) / 4.2)
    return [stroke([(Rr, t), (L, t), (L, m), (Rr, m), (Rr, b), (L, b)], r=r * 1.0)]
def T_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [bar(L - H, t, Rr + H, t), bar(c, t, c, b - H)]
def U_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t + H), (L, b), (Rr, b), (Rr, t + H)])]
def V_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [stroke([(L, t + H), (L, b + (t - b) * .45), (c, b), (Rr, b + (t - b) * .45), (Rr, t + H)], r=[0, R * .9, R * .5, R * .9, 0])]
def W_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [stroke([(L, t + H), (L, b), (c, b), (c, m - 40)], r=[0, R * .8, R * .4, 0]), stroke([(c, b), (Rr, b), (Rr, t + H)], r=[0, R * .8, 0])]
def X_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [bar(L - 10, t + H * .5, Rr + 10, b - H * .5), bar(Rr + 10, t + H * .5, L - 10, b - H * .5)]
def Y_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [stroke([(L, t + H), (L, m), (Rr, m), (Rr, t + H)], r=R), bar(c, m, c, b - H)]
def Z_(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t), (Rr, t), (L, b), (Rr, b)], r=R * .35)]

CAPS = dict(A=(A_, 470), B=(B_, 450), C=(C_, 440), D=(D_, 470), E=(E_, 400), F=(F_, 390), G=(G_, 470), H=(H_, 450),
            I=(I_, 0), J=(J_, 380), K=(K_, 430), L=(L_, 380), M=(M_, 560), N=(N_, 450), O=(O_, 480), P=(P_, 430),
            Q=(Q_, 480), R=(R_, 440), S=(S_, 440), T=(T_, 440), U=(U_, 450), V=(V_, 470), W=(W_, 560), X=(X_, 450),
            Y=(Y_, 450), Z=(Z_, 420))
for ch, (f, w) in CAPS.items():
    glyph([ch], w, f(w))

# ---------- Cyrillic capitals ----------
def Be(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t), (L, t), (L, b), (Rr, b), (Rr, m), (L, m)], r=[0, R * .45, 0, R * .9, R * .9, 0])]
def Ge(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, t), (L, t), (L, b - H)], r=R * .45)]
def De(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    d = b - 150 if top == T else b - 130
    return [stroke([(L + 40, b), (L + 40, t), (Rr, t), (Rr, b)], r=[0, R * .8, R * .8, 0]),
            stroke([(L - 25, d), (L - 25, b), (Rr + 45, b), (Rr + 45, d)], r=0)]
def Zhe(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [bar(c, b - H, c, t + H), stroke([(L - 10, t + H * .6), (c - 40, m), (L - 10, b - H * .6)], r=0),
            stroke([(Rr + 10, t + H * .6), (c + 40, m), (Rr + 10, b - H * .6)], r=0), bar(c - 60, m, c + 60, m)]
def Ze(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t), (Rr, t), (Rr, b), (L, b)]), bar(L + 70, m, Rr, m)]
def Ii(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t + H), (L, b), (Rr, b), (Rr, t + H)], r=[0, 0, R, 0]), bar(Rr - 2, b + 30, L + 20, t - 40)]
def Ii_simple(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [bar(L, b - H, L, t + H), bar(Rr, b - H, Rr, t + H), bar(L, b + 20, Rr, t - 20)]
def Ishort(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return Ii_simple(w, top) + [bar(L + w * .22, t + 120, Rr - w * .22, t + 120)]
def El(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    # left leg ends in a small hook to the left, like a J
    return [stroke([(L - 40, b), (L + 50, b), (L + 50, t), (Rr, t), (Rr, b - H)], r=[0, R * .7, R * .5, R * .8, 0])]
def Pe(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, b - H), (L, t), (Rr, t), (Rr, b - H)], r=R * .45)]
def Uu(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t + H), (L, m), (Rr, m)], r=R), stroke([(Rr, t + H), (Rr, b), (L, b)], r=R)]
def Ef(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [rrect(L - 20, b + 90, Rr + 20, t - 90, R * .9), bar(c, b - H, c, t + H)]
def Tse(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    d = b - 150 if top == T else b - 130
    return [stroke([(L, t + H), (L, b), (Rr + 45, b), (Rr + 45, d)], r=0), bar(Rr, b, Rr, t + H)]
def Che(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t + H), (L, m), (Rr, m)], r=R), bar(Rr, t + H, Rr, b - H)]
def Sha(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    c = (L + Rr) / 2
    return [stroke([(L, t + H), (L, b), (Rr, b), (Rr, t + H)], r=R * .45), bar(c, b, c, t + H)]
def Shcha(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    d = b - 150 if top == T else b - 130
    c = (L + Rr) / 2
    return [stroke([(L, t + H), (L, b), (Rr + 45, b), (Rr + 45, d)], r=[0, R * .45, 0, 0]), bar(c, b, c, t + H), bar(Rr, b, Rr, t + H)]
def Soft(w, top=T, lead=0):
    L, Rr, b, t, m = box_for(w, top)
    L += lead; Rr += lead
    return [stroke([(L, t + H), (L, b), (Rr, b), (Rr, m), (L, m)], r=[0, 0, R * .9, R * .9, 0])]
def Hard(w, top=T):
    return Soft(w - 90, top, lead=90) + [bar(L0 - H, top, L0 + 90, top)]
def Yery(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return Soft(w - 150, top) + [bar(Rr, b - H, Rr, t + H)]
def E_rev(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(L, t), (Rr, t), (Rr, b), (L, b)]), bar(L + 90, m, Rr, m)]
def Yu(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [bar(L, b - H, L, t + H), bar(L, m, L + 120, m), rrect(L + 150, b, Rr, t, R * .9)]
def Ya(w, top=T):
    L, Rr, b, t, m = box_for(w, top)
    return [stroke([(Rr, b - H), (Rr, t), (L, t), (L, m - 15), (Rr, m - 15)], r=[0, 0, R, R, 0]),
            stroke([(Rr - w * .45, m - 15), (L, m - 15.01), (L, b - H)], r=[0, R * .6, 0])]

CYR = {"Б": (Be, 430), "Г": (Ge, 380), "Д": (De, 470), "Ж": (Zhe, 600), "З": (Ze, 420), "И": (Ii_simple, 450),
       "Й": (Ishort, 450), "Л": (El, 450), "П": (Pe, 450), "У": (Uu, 440), "Ф": (Ef, 520), "Ц": (Tse, 440),
       "Ч": (Che, 420), "Ш": (Sha, 560), "Щ": (Shcha, 560), "Ъ": (Hard, 500), "Ы": (Yery, 560), "Ь": (Soft, 420),
       "Э": (E_rev, 440), "Ю": (Yu, 600), "Я": (Ya, 440)}
for ch, (f, w) in CYR.items():
    glyph([ch], w, f(w))
for cyr, lat in {"А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X"}.items():
    glyph([cyr], CAPS[lat][1], CAPS[lat][0](CAPS[lat][1]))
glyph(["Ё"], 400, E_(400) + [dot(L0 + 110, T + 165), dot(L0 + 290, T + 165)])

# ---------- lowercase ----------
def lw(w): return w
asc = T
def a_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(L, t), (Rr, t), (Rr, b - H)], r=[0, R, 0]), stroke([(Rr, m - 10), (L, m - 10), (L, b), (Rr, b)], r=[0, R * .7, R * .7, 0])]
def b_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(L, b - H, L, asc + H), stroke([(L, t), (Rr, t), (Rr, b), (L, b)], r=[0, R, R, 0])]
def c_(w): return C_(w, X)
def d_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(Rr, b - H, Rr, asc + H), stroke([(Rr, t), (L, t), (L, b), (Rr, b)], r=[0, R, R, 0])]
def e_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(Rr, b), (L, b), (L, t), (Rr, t), (Rr, m), (L, m)], r=[0, R, R, R * .7, 0, 0])]
def f_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(Rr + 20, asc), (L + 70, asc), (L + 70, b - H)], r=R), bar(L - 20, t, Rr, t)]
def g_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(Rr, b + 10), (L, b + 10), (L, t), (Rr, t)], r=[0, R, R, 0]), stroke([(Rr, t + H), (Rr, D), (L, D)], r=R)]
def h_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(L, b - H, L, asc + H), stroke([(L, t), (Rr, t), (Rr, b - H)], r=[0, R, 0])]
def i_(w=0):
    L, Rr, b, t, m = box_for(0, X)
    return [bar(L, b - H, L, t + H), dot(L, t + H + 116)]
def j_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(Rr, t + H), (Rr, D), (L, D)], r=R), dot(Rr, t + H + 116)]
def k_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(L, b - H, L, asc + H), stroke([(Rr + 10, t + H * .6), (L + 40, m), (Rr + 10, b - H * .6)], r=0)]
def l_(w=0):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(L, asc + H), (L, b), (L + w, b)], r=R * .7)]
def m_(w):
    L, Rr, b, t, m = box_for(w, X)
    c = (L + Rr) / 2
    return [stroke([(L, b - H), (L, t), (c, t), (c, b - H)], r=[0, 0, R * .8, 0]), stroke([(c, t), (Rr, t), (Rr, b - H)], r=[0, R * .8, 0])]
def n_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(L, b - H, L, t + H), stroke([(L, t), (Rr, t), (Rr, b - H)], r=[0, R, 0])]
def o_(w): return O_(w, X)
def p_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(L, D - H, L, t + H), stroke([(L, t), (Rr, t), (Rr, b), (L, b)], r=[0, R, R, 0])]
def q_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(Rr, D - H, Rr, t + H), stroke([(Rr, t), (L, t), (L, b), (Rr, b)], r=[0, R, R, 0])]
def r_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [bar(L, b - H, L, t + H), stroke([(L, t), (Rr, t), (Rr, t - 60)], r=[0, R * .7, 0])]
def s_(w): return S_(w, X)
def t_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(L + 70, asc + H), (L + 70, b), (Rr, b)], r=R), bar(L - 20, t, Rr, t)]
def u_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(L, t + H), (L, b), (Rr, b)], r=[0, R, 0]), bar(Rr, t + H, Rr, b - H)]
def v_(w): return V_(w, X)
def w_(w): return W_(w, X)
def x_(w): return X_(w, X)
def y_(w):
    L, Rr, b, t, m = box_for(w, X)
    return [stroke([(L, t + H), (L, b), (Rr, b)], r=[0, R, 0]), stroke([(Rr, t + H), (Rr, D), (L, D)], r=R)]
def z_(w): return Z_(w, X)

LOW = dict(a=(a_, 400), b=(b_, 410), c=(c_, 380), d=(d_, 410), e=(e_, 400), f=(f_, 250), g=(g_, 410), h=(h_, 400),
           i=(i_, 0), j=(j_, 110), k=(k_, 370), l=(l_, 110), m=(m_, 560), n=(n_, 400), o=(o_, 410), p=(p_, 410),
           q=(q_, 410), r=(r_, 290), s=(s_, 380), t=(t_, 260), u=(u_, 400), v=(v_, 410), w=(w_, 560), x=(x_, 390),
           y=(y_, 400), z=(z_, 370))
for ch, (f, w) in LOW.items():
    glyph([ch], w, f(w))

# Cyrillic lowercase: Latin twins, small capitals of the rest, a few with their own shape
for cyr, lat in {"а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x"}.items():
    glyph([cyr], LOW[lat][1], LOW[lat][0](LOW[lat][1]))
SC = {"в": (B_, 390), "г": (Ge, 320), "д": (De, 410), "ж": (Zhe, 520), "з": (Ze, 360), "и": (Ii_simple, 390),
      "й": (Ishort, 390), "к": (K_, 370), "л": (El, 390), "м": (M_, 500), "н": (H_, 390), "п": (Pe, 390),
      "т": (T_, 380), "ф": (Ef, 460), "ц": (Tse, 390), "ч": (Che, 360), "ш": (Sha, 500), "щ": (Shcha, 500),
      "ъ": (Hard, 440), "ы": (Yery, 500), "ь": (Soft, 360), "э": (E_rev, 380), "ю": (Yu, 520), "я": (Ya, 380)}
for ch, (f, w) in SC.items():
    glyph([ch], w, f(w, X))
glyph(["б"], 410, [stroke([(L0 + 410, asc), (L0, asc), (L0, B0), (L0 + 410, B0), (L0 + 410, X), (L0, X)], r=[0, R * .45, R, R, R, 0])])
glyph(["ё"], 400, e_(400) + [dot(L0 + 110, X + 165), dot(L0 + 290, X + 165)])
# ф with ascender and descender
glyph(["ф"], 460, [rrect(L0, B0, L0 + 460, X, R * .9), bar(L0 + 230, D - H, L0 + 230, asc + H)])

# ---------- figures ----------
NW = 400
def fig(ch, shapes): glyph([ch], NW, shapes)
L, Rr, b, t, m = box_for(NW)
fig("0", [rrect(L, b, Rr, t, R * 1.15), dot((L + Rr) / 2, m, W * .9)])
fig("1", [stroke([(L + 70, t - 70), (L + 170, t), (L + 170, b - H)], r=[0, R * .4, 0]), bar(L + 40, b, Rr - 40, b)])
fig("2", [stroke([(L, t), (Rr, t), (Rr, m), (L, m), (L, b), (Rr, b)], r=[0, R, R * .8, R * .8, R * .4, 0])])
fig("3", [stroke([(L, t), (Rr, t), (Rr, b), (L, b)]), bar(L + 90, m, Rr, m)])
fig("4", [stroke([(L, t + H), (L, m - 20), (Rr + H, m - 20)], r=R * .6), bar(Rr - 50, t + H, Rr - 50, b - H)])
fig("5", [stroke([(Rr, t), (L, t), (L, m), (Rr, m), (Rr, b), (L, b)], r=[0, R * .35, 0, R, R, 0])])
fig("6", [stroke([(Rr, t), (L, t), (L, b), (Rr, b), (Rr, m), (L, m)], r=[0, R, R, R, R, 0])])
fig("7", [stroke([(L - H, t), (Rr, t), (L + 120, b - H)], r=[0, R * .3, 0])])
# two stacked rounded boxes, the upper one a little narrower
fig("8", [rrect(L + 30, m + 10, Rr - 30, t, R * .85), rrect(L, b, Rr, m + 10, R * .95)])
fig("9", [stroke([(L, b), (Rr, b), (Rr, t), (L, t), (L, m), (Rr, m)], r=[0, R, R, R, R, 0])])

# ---------- punctuation ----------
PW = 0
def p(chars, w, shapes, adv=None): glyph(chars, w, shapes, adv)
c0 = L0
p(["."], 0, [dot(c0, B0, W * 1.1, 0)])
p([","], 0, [dot(c0, B0, W * 1.1, 0), bar(c0 + 10, B0 - 40, c0 - 30, B0 - 150)])
p([":"], 0, [dot(c0, B0, W * 1.1, 0), dot(c0, X - 20, W * 1.1, 0)])
p([";"], 0, [dot(c0, X - 20, W * 1.1, 0), dot(c0, B0, W * 1.1, 0), bar(c0 + 10, B0 - 40, c0 - 30, B0 - 150)])
p(["!"], 0, [bar(c0, B0 + 150, c0, T + H), dot(c0, B0, W * 1.1, 0)])
p(["?"], 360, [stroke([(L0, T), (L0 + 360, T), (L0 + 360, (T + B0) / 2 + 60), (L0 + 180, (T + B0) / 2 + 60), (L0 + 180, B0 + 160)], r=[0, R, R * .7, R * .5, 0]), dot(L0 + 180, B0, W * 1.1, 0)])
p(["'"], 0, [bar(c0, T + H, c0, T - 170)])
p(['"'], 120, [bar(c0, T + H, c0, T - 170), bar(c0 + 120, T + H, c0 + 120, T - 170)])
p(["-", "‐"], 300, [bar(L0 - H, (XH) / 2, L0 + 300 + H, XH / 2)])
p(["–"], 440, [bar(L0 - H, XH / 2, L0 + 440 + H, XH / 2)])
p(["—"], 760, [bar(L0 - H, XH / 2, L0 + 760 + H, XH / 2)])
p(["_"], 440, [bar(L0 - H, DESC + H, L0 + 440 + H, DESC + H)])
p(["("], 150, [stroke([(L0 + 150, CAP + 40), (L0, CAP + 40), (L0, DESC + 20), (L0 + 150, DESC + 20)], r=R)])
p([")"], 150, [stroke([(L0, CAP + 40), (L0 + 150, CAP + 40), (L0 + 150, DESC + 20), (L0, DESC + 20)], r=R)])
p(["["], 150, [stroke([(L0 + 150, CAP + 40), (L0, CAP + 40), (L0, DESC + 20), (L0 + 150, DESC + 20)], r=0)])
p(["]"], 150, [stroke([(L0, CAP + 40), (L0 + 150, CAP + 40), (L0 + 150, DESC + 20), (L0, DESC + 20)], r=0)])
p(["{"], 200, [stroke([(L0 + 200, CAP + 40), (L0 + 70, CAP + 40), (L0 + 70, DESC + 20), (L0 + 200, DESC + 20)], r=R * .6), bar(L0 - H, 260, L0 + 70, 260)])
p(["}"], 200, [stroke([(L0, CAP + 40), (L0 + 130, CAP + 40), (L0 + 130, DESC + 20), (L0, DESC + 20)], r=R * .6), bar(L0 + 130, 260, L0 + 200 + H, 260)])
p(["/"], 340, [bar(L0, DESC + 40, L0 + 340, CAP + 20)])
p(["\\"], 340, [bar(L0, CAP + 20, L0 + 340, DESC + 40)])
p(["|"], 0, [bar(c0, DESC + 20, c0, CAP + 40)])
p(["+"], 400, [bar(L0, 300, L0 + 400, 300), bar(L0 + 200, 100, L0 + 200, 500)])
p(["="], 400, [bar(L0, 190, L0 + 400, 190), bar(L0, 410, L0 + 400, 410)])
p(["*"], 300, [bar(L0 + 150, T + H, L0 + 150, T - 290), bar(L0, T - 60, L0 + 300, T - 230), bar(L0, T - 230, L0 + 300, T - 60)])
p(["<"], 360, [stroke([(L0 + 360, 520), (L0, 300), (L0 + 360, 80)], r=0)])
p([">"], 360, [stroke([(L0, 520), (L0 + 360, 300), (L0, 80)], r=0)])
p(["~"], 420, [stroke([(L0, 260), (L0, 360), (L0 + 210, 360), (L0 + 210, 240), (L0 + 420, 240), (L0 + 420, 340)], r=R * .6)])
p(["^"], 360, [stroke([(L0, T - 200), (L0 + 180, T + H * .3), (L0 + 360, T - 200)], r=0)])
p(["`"], 120, [bar(L0, T + 60, L0 + 120, T - 90)])
p(["#"], 460, [bar(L0 + 130, B0 - 20, L0 + 170, T + 20), bar(L0 + 300, B0 - 20, L0 + 340, T + 20), bar(L0 - 20, 460, L0 + 480, 460), bar(L0 - 20, 230, L0 + 480, 230)])
p(["%"], 520, [rrect(L0, T - 200, L0 + 170, T, R * .5), rrect(L0 + 350, B0, L0 + 520, B0 + 200, R * .5), bar(L0 + 40, B0 - H, L0 + 480, T + H)])
p(["@"], 600, [stroke([(L0 + 420, B0 + 140), (L0 + 420, 470), (L0 + 190, 470), (L0 + 190, 230), (L0 + 600, 230), (L0 + 600, T), (L0, T), (L0, B0 - 60), (L0 + 520, B0 - 60)], r=[0, R * .5, R * .5, R * .5, R * .6, R, R, R, 0])])
p(["&"], 480, [stroke([(L0 + 500, B0 - H), (L0 + 90, 420), (L0 + 90, T), (L0 + 330, T), (L0 + 330, 440), (L0, 260), (L0, B0), (L0 + 300, B0), (L0 + 480, 260)], r=[0, R * .5, R * .7, R * .7, R * .5, R * .6, R, R * .7, 0])])
p(["$"], 440, S_(440) + [bar(L0 + 220, B0 - 120, L0 + 220, T + 120)])
p(["№"], 680, N_(420) + [rrect(L0 + 560, 330, L0 + 700, T, R * .4), bar(L0 + 540, 190, L0 + 720, 190)])
p(["«"], 380, [stroke([(L0 + 170, 470), (L0, 300), (L0 + 170, 130)], r=0), stroke([(L0 + 380, 470), (L0 + 210, 300), (L0 + 380, 130)], r=0)])
p(["»"], 380, [stroke([(L0, 470), (L0 + 170, 300), (L0, 130)], r=0), stroke([(L0 + 210, 470), (L0 + 380, 300), (L0 + 210, 130)], r=0)])
p(["…"], 520, [dot(L0, B0, W * 1.1, 0), dot(L0 + 260, B0, W * 1.1, 0), dot(L0 + 520, B0, W * 1.1, 0)])
p(["•"], 0, [dot(c0 + 20, 300, W * 1.6, -8)], adv=int(SB * 2 + W * 1.6 + 40))
p(["°"], 160, [rrect(L0, T - 160, L0 + 160, T, R * .5)])
p(["€"], 440, C_(440) + [bar(L0 - 80, 400, L0 + 280, 400), bar(L0 - 80, 260, L0 + 280, 260)])
p(["·"], 0, [dot(c0, 300, W * 1.1, 0)])
p(["’", "‘"], 0, [bar(c0, T + H, c0, T - 170)])
p(["“", "”", "„"], 120, [bar(c0, T + H, c0, T - 170), bar(c0 + 120, T + H, c0 + 120, T - 170)])
p(["×"], 320, [bar(L0, 140, L0 + 320, 460), bar(L0, 460, L0 + 320, 140)])
G[" "] = (260, None)
G[" "] = (260, None)

# ---------- outlines → TrueType ----------
def draw(pen, geo):
    if geo is None or geo.is_empty:
        return
    polys = [geo] if isinstance(geo, Polygon) else list(getattr(geo, "geoms", []))
    for poly in polys:
        if not isinstance(poly, Polygon):
            continue
        poly = poly.simplify(1.2)
        from shapely.geometry.polygon import orient
        poly = orient(poly, sign=-1.0)  # exterior clockwise (TrueType), holes counter-clockwise
        for ring in [poly.exterior] + list(poly.interiors):
            pts = [(round(x), round(y)) for x, y in list(ring.coords)[:-1]]
            clean = [pp for i, pp in enumerate(pts) if pp != pts[i - 1]]
            if len(clean) < 3:
                continue
            pen.moveTo(clean[0])
            for pp in clean[1:]:
                pen.lineTo(pp)
            pen.closePath()

names = [".notdef"] + [f"uni{ord(c):04X}" for c in G]
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(names)
fb.setupCharacterMap({ord(c): f"uni{ord(c):04X}" for c in G})
glyphs = {}; metrics = {}
pen = TTGlyphPen(None); pen.moveTo((60, 0)); pen.lineTo((60, 700)); pen.lineTo((440, 700)); pen.lineTo((440, 0)); pen.closePath()
glyphs[".notdef"] = pen.glyph(); metrics[".notdef"] = (500, 60)
for c, (adv, geo) in G.items():
    pen = TTGlyphPen(None)
    draw(pen, geo)
    g = pen.glyph()
    n = f"uni{ord(c):04X}"
    glyphs[n] = g
    lsb = int(geo.bounds[0]) if geo is not None and not geo.is_empty else 0
    metrics[n] = (adv, lsb)
fb.setupGlyf(glyphs)
fb.setupHorizontalMetrics(metrics)
fb.setupHorizontalHeader(ascent=940, descent=-260)
fb.setupNameTable({"familyName": "AniBlock", "styleName": "Bold", "uniqueFontIdentifier": "AniBlock Bold 1.0",
                   "fullName": "AniBlock Bold", "psName": "AniBlock-Bold", "version": "Version 1.000",
                   "copyright": "© 2026 Anidius", "manufacturer": "Anidius", "designer": "Anidius & Claude"})
fb.setupOS2(sTypoAscender=900, sTypoDescender=-250, sTypoLineGap=100, usWinAscent=960, usWinDescent=280,
            sxHeight=XH, sCapHeight=CAP, usWeightClass=700, fsSelection=0x20, achVendID="ANIB")
fb.setupPost()
fb.updateHead(macStyle=1)
fb.setupDummyDSIG() if hasattr(fb, "setupDummyDSIG") else None
fb.save(os.environ.get("AB_OUT", "/tmp/font/AniBlock-Bold.ttf"))
print(len(G), "glyphs")
