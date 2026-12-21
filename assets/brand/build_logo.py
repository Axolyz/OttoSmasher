#!/usr/bin/env python3
"""
OttoSmasher Brand Logo Parametric SVG Builder (v10_C Final)

Generates all 4 master SVG files directly in this directory (zero external deps):
  - logo.svg                    (with toggleable <g id="background"> 45° split cobalt BG)
  - logo-transparent.svg        (true alpha-transparent pure-white glyph with transparent seams)
  - logo-figure.svg             (1:1 pixel-aligned clean arrowless figure, solid cobalt BG)
  - logo-figure-transparent.svg (1:1 pixel-aligned clean arrowless figure, transparent BG)

Core geometry (1024x1024 viewBox):
  - 5-point exact 45.000° main diagonal alignment (x + y = 1024):
      1. Canvas corners (0, 1024) <-> (1024, 0) (50/50 split cobalt background)
      2. Bottom-left 90° V-notch arrow tail apex (>====>)
      3. Circular double-arrow wheelchair wheel center (402, 622) (0.00px error)
      4. 3D two-plane orthogonal intersection axis L (Side A: YZ in front / Side B: XY in front)
      5. Top-right swept-back delta arrowhead tip (898, 126)
  - Arrow profile: w_tail=114 -> w_neck=178, head_span=230, head_depth=280, neck_back_dist=176
"""

import math
import os

OUT_DIR = os.path.dirname(os.path.abspath(__file__))

# Brand palette & core parameters
BG_LEFT = "#197bf2"
BG_RIGHT = "#1263cf"
BG_SOLID = "#1674eb"
FG_WHITE = "#ffffff"

SEAM = 20.0
WHEEL_CX = 402.0
WHEEL_CY = 1024.0 - WHEEL_CX  # 622.0 -> dead-on x + y = 1024
WHEEL_R_OUT = 242.0
WHEEL_R_IN = 146.0
HEAD_CX = 276.0
HEAD_CY = -428.0 * 0.96       # -410.88
HEAD_R = 74.0
HEAD_CUT_OFFSET = 5.0         # leaves ~55% clean upper-left head semicircle

# Arrow parameters (v10_C)
ARROW_W_TAIL = 114.0
ARROW_W_NECK = 178.0
ARROW_HEAD_SPAN = 230.0
ARROW_HEAD_DEPTH = 280.0
ARROW_NECK_BACK_DIST = 176.0
ARROW_NOTCH_DEPTH = 57.0
TIP_MARGIN = 126.0
TAIL_MARGIN = 158.0


def halfplane_polygon(line_pt, u, n, side_sign, offset_n=0.0):
    ox = line_pt[0] + offset_n * n[0]
    oy = line_pt[1] + offset_n * n[1]
    ux, uy = u
    nx, ny = n[0] * side_sign, n[1] * side_sign
    p1 = (ox - 2000 * ux, oy - 2000 * uy)
    p2 = (ox + 2000 * ux, oy + 2000 * uy)
    p3 = (p2[0] + 2500 * nx, p2[1] + 2500 * ny)
    p4 = (p1[0] + 2500 * nx, p1[1] + 2500 * ny)
    return " ".join(f"{x:.1f},{y:.1f}" for x, y in (p1, p2, p3, p4))


def make_swept_notched_arrow(
    tail_xy, tip_xy, w_tail, w_neck, head_span, head_depth, neck_back_dist, notch_depth
):
    tx, ty = tail_xy
    px, py = tip_xy
    dx, dy = px - tx, py - ty
    L = math.hypot(dx, dy)
    ux, uy = dx / L, dy / L
    nx, ny = uy, -ux  # upper-left normal

    t_left = (tx + nx * (w_tail / 2.0), ty + ny * (w_tail / 2.0))
    t_right = (tx - nx * (w_tail / 2.0), ty - ny * (w_tail / 2.0))
    t_notch = (tx + ux * notch_depth, ty + uy * notch_depth)

    barb_c = (px - ux * head_depth, py - uy * head_depth)
    b_left = (barb_c[0] + nx * head_span, barb_c[1] + ny * head_span)
    b_right = (barb_c[0] - nx * head_span, barb_c[1] - ny * head_span)

    neck_c = (px - ux * neck_back_dist, py - uy * neck_back_dist)
    n_left = (neck_c[0] + nx * (w_neck / 2.0), neck_c[1] + ny * (w_neck / 2.0))
    n_right = (neck_c[0] - nx * (w_neck / 2.0), neck_c[1] - ny * (w_neck / 2.0))

    pts = [t_left, n_left, b_left, (px, py), b_right, n_right, t_right, t_notch]
    return " ".join(f"{x:.2f},{y:.2f}" for x, y in pts)


def build_yz_figure(
    cx, cy, r_out, r_in, angle_deg, leg_w_base, arm_w_base, head_r, head_cx,
    fill_color, stroke_color=None, stroke_width=0.0,
):
    st_attr = (
        f' stroke="{stroke_color}" stroke-width="{stroke_width:.1f}" '
        f'stroke-linejoin="round" stroke-linecap="round"'
        if stroke_color
        else ""
    )

    sf = r_out / 228.0
    gap = 24.0
    tip_x = 76.0 * sf
    tip_y = 165.0 * sf
    wing_outer_x = 240.0 * sf
    wing_inner_y = 64.0 * sf

    y_notch_out = tip_y + gap
    x_notch_out = math.sqrt(max(1.0, r_out * r_out - y_notch_out * y_notch_out))
    x_notch_in = max(10.0, tip_x - gap)
    y_notch_in = math.sqrt(max(1.0, r_in * r_in - x_notch_in * x_notch_in))

    c_out = wing_outer_x - tip_y
    disc_out = c_out * c_out - 2.0 * (c_out * c_out - r_out * r_out)
    xo_hit = (-c_out - math.sqrt(disc_out)) / 2.0
    yo_hit = xo_hit + c_out

    k = 0.85
    b_in = k * tip_x - wing_inner_y
    A_q = 1.0 + k * k
    B_q = 2.0 * k * b_in
    C_q = b_in * b_in - r_in * r_in
    xi_hit = (-B_q - math.sqrt(max(1.0, B_q * B_q - 4.0 * A_q * C_q))) / (2.0 * A_q)
    yi_hit = k * xi_hit + b_in

    arc1_d = (
        f"M {x_notch_out:.2f} {y_notch_out:.2f} "
        f"A {r_out:.2f} {r_out:.2f} 0 0 1 {xo_hit:.2f} {yo_hit:.2f} "
        f"L {-wing_outer_x:.2f} {-tip_y:.2f} L {-tip_x:.2f} {-tip_y:.2f} L {-tip_x:.2f} {-wing_inner_y:.2f} "
        f"L {xi_hit:.2f} {yi_hit:.2f} "
        f"A {r_in:.2f} {r_in:.2f} 0 0 0 {x_notch_in:.2f} {y_notch_in:.2f} "
        f"L {x_notch_in:.2f} {y_notch_out:.2f} Z"
    )
    arc2_d = (
        f"M {-x_notch_out:.2f} {-y_notch_out:.2f} "
        f"A {r_out:.2f} {r_out:.2f} 0 0 1 {-xo_hit:.2f} {-yo_hit:.2f} "
        f"L {wing_outer_x:.2f} {tip_y:.2f} L {tip_x:.2f} {tip_y:.2f} L {tip_x:.2f} {wing_inner_y:.2f} "
        f"L {-xi_hit:.2f} {-yi_hit:.2f} "
        f"A {r_in:.2f} {r_in:.2f} 0 0 0 {-x_notch_in:.2f} {-y_notch_in:.2f} "
        f"L {-x_notch_in:.2f} {-y_notch_out:.2f} Z"
    )

    ub = 0.96
    tx0 = -x_notch_in + 4.0
    ty0 = -math.sqrt(max(1.0, r_out * r_out - tx0 * tx0)) + 2.0
    tx_close = -x_notch_in + 18.0
    ty_close = -y_notch_in - 16.0

    torso_path = (
        f"M {tx0:.2f} {ty0:.2f} "
        f"Q {tx0 + 26.0:.2f} {ty0 - 12.0:.2f} {tx0 + 48.0:.2f} {ty0 - 36.0:.2f} "
        f"L {78*ub:.2f} {-358*ub:.2f} "
        f"L {206*ub:.2f} {-338*ub:.2f} "
        f"Q {234*ub:.2f} {-314*ub:.2f} {212*ub:.2f} {-284*ub:.2f} "
        f"L {134*sf:.2f} {-148*sf:.2f} "
        f"L {tx_close:.2f} {ty_close:.2f} Z"
    )

    arm_path = f"M {-108*ub:.1f} {-362*ub:.1f} L {10*ub:.1f} {-456*ub:.1f} L {186*ub:.1f} {-316*ub:.1f}"
    leg_path = f"M {108*sf:.1f} {-166*sf:.1f} L {312*sf:.1f} {-180*sf:.1f} L {306*sf:.1f} {82.0:.1f}"

    arm_w = arm_w_base + (stroke_width if stroke_color else 0.0)
    leg_w = leg_w_base + (stroke_width if stroke_color else 0.0)
    c_col = stroke_color if stroke_color else fill_color

    return f'''<g transform="translate({cx:.1f} {cy:.1f}) rotate({angle_deg:.3f})">
        <path d="{arc1_d}" fill="{fill_color}"{st_attr} />
        <path d="{arc2_d}" fill="{fill_color}"{st_attr} />
        <path d="{torso_path}" fill="{fill_color}"{st_attr} />
        <path d="{arm_path}" fill="none" stroke="{c_col}" stroke-width="{arm_w:.1f}" stroke-linecap="round" stroke-linejoin="round" />
        <path d="{leg_path}" fill="none" stroke="{c_col}" stroke-width="{leg_w:.1f}" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="{head_cx:.1f}" cy="{HEAD_CY:.1f}" r="{head_r:.1f}" fill="{fill_color}"{st_attr} />
      </g>'''


def build_all(out_dir=OUT_DIR):
    inv_s2 = 1.0 / math.sqrt(2.0)
    ux, uy = inv_s2, -inv_s2
    nx, ny = -inv_s2, -inv_s2
    L_pt = (512.0, 512.0)

    # Exact rotation angle placing wheel center on x+y=1024 AND head at d = SEAM + HEAD_CUT_OFFSET
    r_wh = math.hypot(HEAD_CX, HEAD_CY)
    theta_0 = math.degrees(math.atan2(-HEAD_CY, HEAD_CX))
    angle_deg = theta_0 - 45.0 - math.degrees(math.asin((SEAM + HEAD_CUT_OFFSET) / r_wh))

    yz_render = build_yz_figure(
        cx=WHEEL_CX, cy=WHEEL_CY, r_out=WHEEL_R_OUT, r_in=WHEEL_R_IN,
        angle_deg=angle_deg, leg_w_base=92.0, arm_w_base=78.0,
        head_r=HEAD_R, head_cx=HEAD_CX, fill_color=FG_WHITE,
    )
    yz_mask_black = build_yz_figure(
        cx=WHEEL_CX, cy=WHEEL_CY, r_out=WHEEL_R_OUT, r_in=WHEEL_R_IN,
        angle_deg=angle_deg, leg_w_base=92.0, arm_w_base=78.0,
        head_r=HEAD_R, head_cx=HEAD_CX, fill_color="black",
        stroke_color="black", stroke_width=SEAM * 2.0,
    )

    tip_xy = (1024.0 - TIP_MARGIN, TIP_MARGIN)
    tail_xy = (TAIL_MARGIN, 1024.0 - TAIL_MARGIN)
    arrow_pts_str = make_swept_notched_arrow(
        tail_xy=tail_xy, tip_xy=tip_xy,
        w_tail=ARROW_W_TAIL, w_neck=ARROW_W_NECK,
        head_span=ARROW_HEAD_SPAN, head_depth=ARROW_HEAD_DEPTH,
        neck_back_dist=ARROW_NECK_BACK_DIST, notch_depth=ARROW_NOTCH_DEPTH,
    )

    poly_A_arrow = halfplane_polygon(L_pt, (ux, uy), (nx, ny), +1, offset_n=-1.5)
    poly_A_yz = halfplane_polygon(L_pt, (ux, uy), (nx, ny), +1, offset_n=SEAM)
    poly_B = halfplane_polygon(L_pt, (ux, uy), (nx, ny), -1, offset_n=0.0)

    defs_block = f'''  <defs>
    <clipPath id="clip-A-arrow"><polygon points="{poly_A_arrow}" /></clipPath>
    <clipPath id="clip-A-yz"><polygon points="{poly_A_yz}" /></clipPath>
    <clipPath id="clip-B"><polygon points="{poly_B}" /></clipPath>
    <mask id="mask-arrow-A"><rect width="1024" height="1024" fill="white" />{yz_mask_black}</mask>
    <mask id="mask-yz-B"><rect width="1024" height="1024" fill="white" /><polygon points="{arrow_pts_str}" fill="black" stroke="black" stroke-width="{SEAM * 2.0:.1f}" stroke-linejoin="miter" stroke-miterlimit="6" /></mask>
  </defs>'''

    bg_split = f'''  <g id="background">
    <rect width="1024" height="1024" fill="{BG_LEFT}" />
    <polygon points="0,1024 1024,0 1024,1024" fill="{BG_RIGHT}" />
  </g>'''

    planes = f'''  <g id="plane-A-arrow-behind" clip-path="url(#clip-A-arrow)" mask="url(#mask-arrow-A)">
    <polygon points="{arrow_pts_str}" fill="{FG_WHITE}" />
  </g>
  <g id="plane-A-yz-front" clip-path="url(#clip-A-yz)">{yz_render}</g>
  <g id="plane-B-yz-behind" clip-path="url(#clip-B)" mask="url(#mask-yz-B)">{yz_render}</g>
  <g id="plane-B-arrow-front" clip-path="url(#clip-B)">
    <polygon points="{arrow_pts_str}" fill="{FG_WHITE}" />
  </g>'''

    files = {
        "logo.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">\n'
            f"{defs_block}\n{bg_split}\n{planes}\n</svg>\n"
        ),
        "logo-transparent.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">\n'
            f"{defs_block}\n{planes}\n</svg>\n"
        ),
        "logo-figure.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">\n'
            f'  <g id="background">\n    <rect width="1024" height="1024" fill="{BG_SOLID}" />\n  </g>\n'
            f'  <g id="yz-figure-clean">\n    {yz_render}\n  </g>\n</svg>\n'
        ),
        "logo-figure-transparent.svg": (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">\n'
            f'  <g id="yz-figure-clean">\n    {yz_render}\n  </g>\n</svg>\n'
        ),
    }

    for fname, content in files.items():
        with open(os.path.join(out_dir, fname), "w", encoding="utf-8") as f:
            f.write(content)
    print(f"Built {len(files)} SVGs in {out_dir} (angle={angle_deg:.3f}°)")


if __name__ == "__main__":
    build_all()
