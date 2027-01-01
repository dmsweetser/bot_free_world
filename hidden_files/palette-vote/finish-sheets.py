#!/usr/bin/env python3
"""Append a name bar to each palette sheet and compose the 2x2 contact sheet."""
import glob
from PIL import Image, ImageDraw, ImageFont

DIR = '/home/hatch/workspace/bot_free_world/hidden_files/palette-vote'
PALETTES = [
    ('palette-1-storybook.png', '1 - STORYBOOK', 'the current live palette', 'the current live palette'),
    ('palette-2-emberdark.png', '2 - EMBERDARK', 'Diablo-ward: ember, bone, near-black iron', 'Diablo-ward: ember, bone, dark iron'),
    ('palette-3-highvale.png', '3 - HIGHVALE', "Baldur's Gate-ward: moss, gold, parchment", "Baldur's Gate-ward: moss & gold"),
    ('palette-4-dusk.png', '4 - DUSK', 'blue-green shadow, lantern amber', 'blue-green shadow, lantern amber'),
]

def font(size, bold=True):
    pats = [
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    ]
    for p in pats:
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            continue
    return ImageFont.load_default()

BAR = 64
for fname, name, sub, _short in PALETTES:
    p = f'{DIR}/{fname}'
    im = Image.open(p).convert('RGB')
    bar = Image.new('RGB', (im.width, BAR), (16, 18, 14))
    d = ImageDraw.Draw(bar)
    d.text((22, 10), name, font=font(34), fill=(245, 239, 221))
    tw = d.textlength(name + '   ', font=font(34))
    d.text((22 + tw, 20), '- ' + sub, font=font(24, bold=False), fill=(178, 172, 150))
    out = Image.new('RGB', (im.width, im.height + BAR), (16, 18, 14))
    out.paste(im, (0, 0))
    out.paste(bar, (0, im.height))
    out.save(p)
    print('barred', fname, out.size)

# contact sheet: 2x2, each quadrant scaled to 770 wide with its name bar on top
cells = []
for fname, name, sub, short in PALETTES:
    im = Image.open(f'{DIR}/{fname}').convert('RGB')
    w = 770
    h = round(im.height * w / im.width)
    cells.append((im.resize((w, h)), name, short))
cw = 770
ch = cells[0][0].height
LBL = 58
sheet = Image.new('RGB', (cw * 2 + 18, (ch + LBL) * 2 + 18), (24, 26, 22))
d = ImageDraw.Draw(sheet)
for i, (im, name, sub) in enumerate(cells):
    cx = 6 + (i % 2) * (cw + 6)
    cy = 6 + (i // 2) * (ch + LBL + 6)
    d.rectangle([cx, cy, cx + cw, cy + LBL], fill=(14, 15, 12))
    d.text((cx + 16, cy + 7), name, font=font(32), fill=(245, 239, 221))
    tw = d.textlength(name + '   ', font=font(32))
    d.text((cx + 16 + tw, cy + 15), '- ' + sub, font=font(21, bold=False), fill=(178, 172, 150))
    sheet.paste(im, (cx, cy + LBL))
sheet.save(f'{DIR}/palette-contact-sheet.png')
print('contact sheet', sheet.size)
