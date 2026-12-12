# 生成 kits/world-map/data/world.geojson：Natural Earth 1:10m admin-0 countries（中国视角版 _chn，Public domain）简化到约 0.02°
import json, sys
src, out = sys.argv[1], sys.argv[2]   # 可选 sys.argv[3] / [4]：争议地区的源文件 / 输出
SHORT = {'CHN': '中国', 'PRK': '朝鲜', 'KOR': '韩国', 'COD': '刚果（金）', 'COG': '刚果（布）', 'ARE': '阿联酋', 'BIH': '波黑', 'MNG': '蒙古', 'PNG': '巴布亚新几内亚', 'TTO': '特立尼达和多巴哥'}
MERGE = {'Scarborough Reef': 'CHN', 'Hong Kong': 'CHN', 'Macao': 'CHN'}  # 单列的地物 / 特别行政区并进中国，中国整块上色

def dp(pts, tol):
    if len(pts) < 3: return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True; stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop(); (x0, y0), (x1, y1) = pts[a], pts[b]; dx, dy = x1 - x0, y1 - y0; L = (dx * dx + dy * dy) ** .5
        best, bi = -1, -1
        for i in range(a + 1, b):
            x, y = pts[i]
            d = abs(dy * (x - x0) - dx * (y - y0)) / L if L else ((x - x0) ** 2 + (y - y0) ** 2) ** .5
            if d > best: best, bi = d, i
        if best > tol: keep[bi] = True; stack += [(a, bi), (bi, b)]
    return [p for p, k in zip(pts, keep) if k]

def area(r): return abs(sum(r[i][0] * r[i - 1][1] - r[i - 1][0] * r[i][1] for i in range(len(r)))) / 2

d = json.load(open(src)); byA3 = {}
for f in d['features']:
    p = f['properties']; a3 = MERGE.get(p['NAME'], MERGE.get(p['ADMIN'], p['ADM0_A3'])); g = f['geometry']
    polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
    rings = []
    for poly in polys:
        for j, ring in enumerate(poly):
            r = [[round(x, 3), round(y, 3)] for x, y in dp(ring, .02)]
            if len(r) >= 4 and area(r) > .0004: rings.append((j > 0, r))
    if a3 in byA3: byA3[a3]['rings'] += rings; continue
    iso = p.get('ISO_A2_EH')
    byA3[a3] = {'key': (iso if iso and iso != '-99' else a3).lower(), 'name': p['NAME'], 'zh': SHORT.get(a3, p.get('NAME_ZH') or p['NAME']),
                'label': [round(p['LABEL_X'], 2), round(p['LABEL_Y'], 2)], 'rings': rings}
feats = []
for a3, c in byA3.items():
    if not c['rings']: continue
    # 只留外环：洞多是被包住的别国（莱索托、梵蒂冈），它们自己会盖在上面
    feats.append({'type': 'Feature', 'properties': {'key': c['key'], 'a3': a3, 'name': c['name'], 'zh': c['zh'], 'label': c['label']},
                  'geometry': {'type': 'MultiPolygon', 'coordinates': [[r] for h, r in c['rings'] if not h]}})
keys = [f['properties']['key'] for f in feats]; dup = {k for k in keys if keys.count(k) > 1}
for f in feats:
    # 同一个 ISO 码下的海外领地改用三字码，本土（三字码以 ISO 码开头）保留两字码
    k = f['properties']['key']
    if k in dup and not f['properties']['a3'].lower().startswith(k): f['properties']['key'] = f['properties']['a3'].lower()
s = json.dumps({'type': 'FeatureCollection', 'features': feats}, ensure_ascii=False, separators=(',', ':'))
open(out, 'w').write(s); print(len(feats), 'countries', len(s) // 1024, 'KB', 'dup keys→a3:', sorted(dup))

# 争议地区：Natural Earth 1:10m admin-0 disputed areas（Public domain）→ disputes.geojson
# 和中国有关的（藏南、阿克赛钦、钓鱼岛、南海诸岛、台湾、中不边界等）不收：底图已按中国视角画，这些地方本来就是中国的
if len(sys.argv) > 4:
    d = json.load(open(sys.argv[3])); feats = []
    for f in d['features']:
        p = f['properties']; note = p.get('NOTE_BRK') or p.get('NOTE_ADM0') or ''
        if 'China' in note or 'Taiwan' in note or p['ADM0_A3'] in ('CHN', 'TWN') or p['NAME'] in ('Spratly Is.', 'Paracel Is.', 'Nansei-shoto', 'Taiwan'): continue
        g = f['geometry']; polys = g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]
        rings = [[[round(x, 3), round(y, 3)] for x, y in dp(poly[0], .01)] for poly in polys]
        rings = [r for r in rings if len(r) >= 4]
        if not rings: continue
        feats.append({'type': 'Feature', 'properties': {'key': p['BRK_A3'].lower(), 'zh': p.get('NAME_ZH') or p['NAME'], 'name': p['NAME'], 'admin': p['ADM0_A3'].lower(), 'note': note,
                      'label': [round(p['LABEL_X'], 2), round(p['LABEL_Y'], 2)]}, 'geometry': {'type': 'MultiPolygon', 'coordinates': [[r] for r in rings]}})
    s = json.dumps({'type': 'FeatureCollection', 'features': feats}, ensure_ascii=False, separators=(',', ':'))
    open(sys.argv[4], 'w').write(s); print(len(feats), 'disputed areas', len(s) // 1024, 'KB')
