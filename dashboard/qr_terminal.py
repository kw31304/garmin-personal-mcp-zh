"""Minimal, zero-dependency ISO/IEC 18004 QR Code (Byte mode, EC Level L, V1-V5) terminal renderer."""
from __future__ import annotations

_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]

# (version, total_codewords, data_codewords, ec_codewords, alignment_centers)
_VERSION_SPECS: list[tuple[int, int, int, int, list[int]]] = [
    (1, 26, 19, 7, []),
    (2, 44, 34, 10, [6, 18]),
    (3, 70, 55, 15, [6, 22]),
    (4, 100, 80, 20, [6, 26]),
    (5, 134, 108, 26, [6, 30]),
]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_generator(degree: int) -> list[int]:
    poly = [1]
    for i in range(degree):
        root = _EXP[i]
        nxt = [0] * (len(poly) + 1)
        for j, c in enumerate(poly):
            nxt[j] ^= c
            nxt[j + 1] ^= _gf_mul(c, root)
        poly = nxt
    return poly


def _rs_remainder(data: list[int], n_ec: int) -> list[int]:
    gen = _rs_generator(n_ec)
    rem = data + [0] * n_ec
    for i in range(len(data)):
        coef = rem[i]
        if coef != 0:
            for j in range(1, len(gen)):
                rem[i + j] ^= _gf_mul(gen[j], coef)
    return rem[len(data):]


def _format_bits(mask: int) -> int:
    # EC Level L = 0b01
    data = (0b01 << 3) | (mask & 0b111)
    rem = data << 10
    gen = 0b10100110111
    for bit in range(14, 9, -1):
        if rem & (1 << bit):
            rem ^= gen << (bit - 10)
    return ((data << 10) | rem) ^ 0b101010000010010


def _mask_cond(mask: int, r: int, c: int) -> bool:
    if mask == 0:
        return (r + c) % 2 == 0
    if mask == 1:
        return r % 2 == 0
    if mask == 2:
        return c % 3 == 0
    if mask == 3:
        return (r + c) % 3 == 0
    if mask == 4:
        return (r // 2 + c // 3) % 2 == 0
    if mask == 5:
        return (r * c) % 2 + (r * c) % 3 == 0
    if mask == 6:
        return ((r * c) % 2 + (r * c) % 3) % 2 == 0
    return ((r + c) % 2 + (r * c) % 3) % 2 == 0


def _place_finder(mat: list[list[int]], func: list[list[bool]], r0: int, c0: int) -> None:
    size = len(mat)
    for dr in range(-1, 8):
        for dc in range(-1, 8):
            r, c = r0 + dr, c0 + dc
            if 0 <= r < size and 0 <= c < size:
                if dr in (-1, 7) or dc in (-1, 7):
                    val = 0
                elif dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4):
                    val = 1
                else:
                    val = 0
                mat[r][c] = val
                func[r][c] = True


def _place_alignment(mat: list[list[int]], func: list[list[bool]], cr: int, cc: int) -> None:
    for dr in range(-2, 3):
        for dc in range(-2, 3):
            r, c = cr + dr, cc + dc
            val = 1 if (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0)) else 0
            mat[r][c] = val
            func[r][c] = True


def _apply_format(mat: list[list[int]], mask: int) -> None:
    size = len(mat)
    fmt = _format_bits(mask)
    tl_coords = [
        (8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
        (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8),
    ]
    br_coords = (
        [(size - 1 - i, 8) for i in range(7)]
        + [(8, size - 8 + i) for i in range(8)]
    )
    for i in range(15):
        bit = (fmt >> (14 - i)) & 1
        r1, c1 = tl_coords[i]
        r2, c2 = br_coords[i]
        mat[r1][c1] = bit
        mat[r2][c2] = bit


def _penalty_score(mat: list[list[int]]) -> int:
    n = len(mat)
    score = 0

    # N1: runs of >= 5 same-color modules in rows & cols
    for r in range(n):
        run = 1
        for c in range(1, n):
            if mat[r][c] == mat[r][c - 1]:
                run += 1
            else:
                if run >= 5:
                    score += run - 2
                run = 1
        if run >= 5:
            score += run - 2
    for c in range(n):
        run = 1
        for r in range(1, n):
            if mat[r][c] == mat[r - 1][c]:
                run += 1
            else:
                if run >= 5:
                    score += run - 2
                run = 1
        if run >= 5:
            score += run - 2

    # N2: 2x2 same-color blocks
    for r in range(n - 1):
        for c in range(n - 1):
            v = mat[r][c]
            if mat[r][c + 1] == v and mat[r + 1][c] == v and mat[r + 1][c + 1] == v:
                score += 3

    # N3: finder-like 1:1:3:1:1 with 4 light modules on either side
    p1 = (1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0)
    p2 = (0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1)
    for r in range(n):
        row = mat[r]
        for c in range(n - 10):
            seg = tuple(row[c:c + 11])
            if seg == p1 or seg == p2:
                score += 40
    for c in range(n):
        col = [mat[r][c] for r in range(n)]
        for r in range(n - 10):
            seg = tuple(col[r:r + 11])
            if seg == p1 or seg == p2:
                score += 40

    # N4: dark ratio deviation from 50%
    dark = sum(sum(row) for row in mat)
    pct = (dark * 100) / (n * n)
    prev5 = int(pct // 5) * 5
    next5 = prev5 + 5
    score += min(abs(prev5 - 50) // 5, abs(next5 - 50) // 5) * 10
    return score


def encode_qr_matrix(text: str) -> list[list[int]]:
    """Encode UTF-8 text into a QR matrix (1=dark, 0=light) using EC Level L."""
    raw = text.encode("utf-8")
    spec = None
    for row in _VERSION_SPECS:
        # 4 bits mode + 8 bits count = 12 bits -> max payload bytes is data_cw - 2
        if len(raw) <= row[2] - 2:
            spec = row
            break
    if spec is None:
        raise ValueError(f"Text too long for QR V1-V5 ({len(raw)} bytes)")

    ver, _tot_cw, data_cw, ec_cw, align = spec
    size = ver * 4 + 17

    # Build bit stream: Byte mode (0100), 8-bit length, payload, terminator, pad bytes
    bits: list[int] = [0, 1, 0, 0]
    for b in [len(raw), *raw]:
        for k in range(7, -1, -1):
            bits.append((b >> k) & 1)
    max_bits = data_cw * 8
    term_len = min(4, max_bits - len(bits))
    bits.extend([0] * term_len)
    while len(bits) % 8 != 0:
        bits.append(0)
    codewords = [
        sum(bits[i + k] << (7 - k) for k in range(8))
        for i in range(0, len(bits), 8)
    ]
    pad_bytes = (0xEC, 0x11)
    pad_idx = 0
    while len(codewords) < data_cw:
        codewords.append(pad_bytes[pad_idx % 2])
        pad_idx += 1

    all_cw = codewords + _rs_remainder(codewords, ec_cw)
    all_bits = [(cw >> k) & 1 for cw in all_cw for k in range(7, -1, -1)]

    # Place function patterns
    base = [[0] * size for _ in range(size)]
    func = [[False] * size for _ in range(size)]
    _place_finder(base, func, 0, 0)
    _place_finder(base, func, 0, size - 7)
    _place_finder(base, func, size - 7, 0)

    for i in range(8, size - 8):
        val = 1 if i % 2 == 0 else 0
        base[6][i] = val
        base[i][6] = val
        func[6][i] = True
        func[i][6] = True

    if align:
        for cr in align:
            for cc in align:
                if not func[cr][cc]:
                    _place_alignment(base, func, cr, cc)

    # Reserve format info & dark module
    for r, c in (
        [(8, i) for i in range(9) if i != 6]
        + [(i, 8) for i in range(8) if i != 6]
        + [(size - 1 - i, 8) for i in range(7)]
        + [(8, size - 8 + i) for i in range(8)]
    ):
        func[r][c] = True
    base[size - 8][8] = 1
    func[size - 8][8] = True

    # Place data bits in zigzag order
    bit_idx = 0
    col = size - 1
    upward = True
    while col > 0:
        if col == 6:
            col -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for dc in (0, -1):
                c = col + dc
                if not func[r][c]:
                    if bit_idx < len(all_bits):
                        base[r][c] = all_bits[bit_idx]
                        bit_idx += 1
        upward = not upward
        col -= 2

    best_mat: list[list[int]] | None = None
    best_score: int | None = None
    for mask in range(8):
        cand = [
            [
                base[r][c] if func[r][c] else (base[r][c] ^ (1 if _mask_cond(mask, r, c) else 0))
                for c in range(size)
            ]
            for r in range(size)
        ]
        _apply_format(cand, mask)
        sc = _penalty_score(cand)
        if best_score is None or sc < best_score:
            best_score = sc
            best_mat = cand

    assert best_mat is not None
    return best_mat


def render_qr_terminal(text: str, border: int = 2, invert: bool = True, ascii_only: bool = False) -> str:
    """Render a compact terminal QR code (half-blocks by default, white border for dark terminals)."""
    mat = encode_qr_matrix(text)
    n = len(mat)
    total = n + border * 2

    def is_fg(r: int, c: int) -> bool:
        if 0 <= r < total and 0 <= c < total:
            mr, mc = r - border, c - border
            dark = bool(mat[mr][mc]) if (0 <= mr < n and 0 <= mc < n) else False
            return (not dark) if invert else dark
        return False

    if ascii_only:
        lines = []
        for r in range(total):
            lines.append("".join("##" if is_fg(r, c) else "  " for c in range(total)))
        return "\n".join(lines)

    lines = []
    for r in range(0, total, 2):
        row_chars = []
        for c in range(total):
            top = is_fg(r, c)
            bot = is_fg(r + 1, c)
            if top and bot:
                row_chars.append("█")
            elif top:
                row_chars.append("▀")
            elif bot:
                row_chars.append("▄")
            else:
                row_chars.append(" ")
        lines.append("".join(row_chars))
    return "\n".join(lines)
