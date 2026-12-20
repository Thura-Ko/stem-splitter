import os, struct, zlib
W = H = 1024
def hx(c): return bytes.fromhex(c.lstrip("#"))
bg = hx("1e1b4b")
bars = [("f87171",500),("a78bfa",700),("38bdf8",300),("34d399",620),("fbbf24",420),("9ca3af",780)]
px = bytearray((bg + bytes(255)) * (W * H))
def setpx(x, y, col):
    if 0 <= x < W and 0 <= y < H:
        i = (y * W + x) * 4
        px[i:i+3] = col  # alpha left as 255
x = 130
for c, h in bars:
    col = hx(c); y0 = 900 - h
    for y in range(y0, 900):
        for xx in range(x, x + 110):
            setpx(xx, y, col)
    for y in range(y0, y0 + 40):
        shave = 40 - (y - y0)
        for dx in range(shave):
            setpx(x + dx, y, bg); setpx(x + 109 - dx, y, bg)
    x += 135
for cx, cy, r in [(140,160,60),(280,180,40)]:
    for y in range(cy-r, cy+r):
        for xx in range(cx-r, cx+r):
            if (y-cy)**2 + (xx-cx)**2 <= r*r:
                setpx(xx, y, hx("6d28d9"))
raw = b"".join(b"\x00" + bytes(px[y*W*4:(y+1)*W*4]) for y in range(H))
def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "icons", "icon.png")
os.makedirs(os.path.dirname(out), exist_ok=True)
open(out, "wb").write(png)
print("icon written:", len(png), "bytes")
