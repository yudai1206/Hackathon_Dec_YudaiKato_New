"""YOKOZE RIVER NETWORK: OSM 水路から横瀬川の河川網を作り、延長・合流点・ストレーラー次数を計算する。

入力 : data/raw/osm_waterways_yokoze_20261220.json（Overpass API の応答そのまま。変更しない）
出力 : data/processed/river_network.geojson   区間（合流点で切った線）
       data/processed/confluences.geojson     合流点
       data/processed/network_summary.json    集計（画面が読む）
       data/processed/validation.md           河川網の完全性の検証結果

実行 : python scripts/build_network.py   （必要：pyproj。他は標準ライブラリ）
出力はすべて OSM 由来の派生データなので ODbL 1.0。
"""
from __future__ import annotations

import json
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

from pyproj import Geod

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data/raw/osm_waterways_yokoze_20261220.json"
OUT = ROOT / "data/processed"

MAIN_NAME = "横瀬川"
# 取得時の Overpass クエリの bbox（south, west, north, east）。data/raw/SOURCES.md と同じ値
BBOX = (35.93, 139.07, 36.02, 139.18)
GEOD = Geod(ellps="WGS84")

log_lines: list[str] = []


def log(msg: str = "") -> None:
    print(msg)
    log_lines.append(msg)


def in_bbox(lon: float, lat: float) -> bool:
    s, w, n, e = BBOX
    return s <= lat <= n and w <= lon <= e


def length_m(coords: list[tuple[float, float]]) -> float:
    lons, lats = zip(*coords)
    return GEOD.line_length(lons, lats)


def outside_length_m(coords: list[tuple[float, float]]) -> float:
    """bbox の外にある部分のおおよその長さ（両端が外の小区間を合計）"""
    total = 0.0
    for a, b in zip(coords, coords[1:]):
        if not (in_bbox(*a) and in_bbox(*b)):
            total += length_m([a, b])
    return total


def main() -> None:
    raw = json.loads(RAW.read_text(encoding="utf-8"))
    ways = [e for e in raw["elements"] if e["type"] == "way"]
    osm_base = raw["osm3s"]["timestamp_osm_base"]
    log(f"入力：{RAW.name}（way {len(ways)} 本、timestamp_osm_base {osm_base}）")

    # ---------------------------------------------------------- 1. 合流点（共有ノード）で way を区間に切る
    occ = Counter(n for w in ways for n in w["nodes"])
    coord_of: dict[int, tuple[float, float]] = {}
    for w in ways:
        for n, p in zip(w["nodes"], w["geometry"]):
            coord_of[n] = (p["lon"], p["lat"])

    segs = []  # 各区間：OSM の向き（上流→下流）のまま
    for w in ways:
        nodes = w["nodes"]
        cut = [0] + [i for i in range(1, len(nodes) - 1) if occ[nodes[i]] > 1] + [len(nodes) - 1]
        for a, b in zip(cut, cut[1:]):
            ns = nodes[a : b + 1]
            segs.append({
                "id": len(segs), "way": w["id"], "nodes": ns,
                "coords": [coord_of[n] for n in ns],
                "name": w["tags"].get("name"), "waterway": w["tags"].get("waterway"),
                "tunnel": w["tags"].get("tunnel"),
            })
    log(f"区間：{len(segs)}（共有ノードで way を分割）")

    # ---------------------------------------------------------- 2. 河口（解析の下流端）
    main_segs = [s for s in segs if s["name"] == MAIN_NAME]
    starts = Counter(s["nodes"][0] for s in main_segs)
    sinks = [s["nodes"][-1] for s in main_segs if starts[s["nodes"][-1]] == 0]
    assert len(sinks) == 1, f"{MAIN_NAME} の下流端が1つに決まらない：{sinks}"
    mouth = sinks[0]
    mouth_lonlat = coord_of[mouth]
    log(f"下流端：node {mouth}（{mouth_lonlat[1]:.6f}N, {mouth_lonlat[0]:.6f}E、bbox内={in_bbox(*mouth_lonlat)}）")

    # ---------------------------------------------------------- 3. 河口から上流へたどり、根付き木を作る
    by_node = defaultdict(list)
    for s in segs:
        by_node[s["nodes"][0]].append(s["id"])
        by_node[s["nodes"][-1]].append(s["id"])

    down_node: dict[int, int] = {}  # 区間 → 下流側のノード
    up_node: dict[int, int] = {}
    visited_nodes = {mouth}
    cycles, mismatches = [], []
    queue = [mouth]
    while queue:
        u = queue.pop()
        for sid in by_node[u]:
            if sid in down_node:
                continue
            s = segs[sid]
            v = s["nodes"][0] if s["nodes"][-1] == u else s["nodes"][-1]
            if v in visited_nodes:
                cycles.append(sid)  # 2つ目の経路で既知のノードに着いた＝環（分流・中州など）
                down_node[sid], up_node[sid] = u, v
                continue
            down_node[sid], up_node[sid] = u, v
            if s["nodes"][-1] != u:
                mismatches.append(sid)  # OSM の向きと推定した流れの向きが逆
            visited_nodes.add(v)
            queue.append(v)

    net = [segs[i] for i in sorted(down_node) if i not in cycles]
    net_ids = {s["id"] for s in net}
    net_ways = {s["way"] for s in net}
    log(f"河川網：区間 {len(net)}、way {len(net_ways)}（河口から連結しているもの）")
    log(f"環（ループ）：{len(cycles)}、OSMの向きが流れと逆の区間：{len(mismatches)}"
        + (f"（OSM way {', '.join(str(segs[i]['way']) for i in mismatches)}）" if mismatches else ""))

    upstream = defaultdict(list)  # ノード → そのノードに流れ込む区間
    for sid in net_ids:
        upstream[down_node[sid]].append(sid)

    # ---------------------------------------------------------- 4. 延長、上流延長、ストレーラー次数
    for s in net:
        s["len"] = length_m(s["coords"])
        s["out_len"] = outside_length_m(s["coords"])
        if s["id"] in mismatches:
            s["coords"] = s["coords"][::-1]  # 表示用に上流→下流へそろえる

    order: dict[int, int] = {}
    up_len: dict[int, float] = {}  # 区間の上端より上流（その区間を含む）の最長経路
    def visit(sid: int) -> None:
        stack = [(sid, False)]
        while stack:
            x, done = stack.pop()
            ins = upstream[up_node[x]]
            if not done:
                stack.append((x, True))
                stack.extend((y, False) for y in ins if y not in order)
                continue
            if not ins:
                order[x] = 1
                up_len[x] = segs[x]["len"]
            else:
                os_ = sorted((order[y] for y in ins), reverse=True)
                order[x] = os_[0] + 1 if len(os_) > 1 and os_[0] == os_[1] else os_[0]
                up_len[x] = segs[x]["len"] + max(up_len[y] for y in ins)
    for sid in upstream[mouth]:
        visit(sid)
    assert set(order) == net_ids

    # ---------------------------------------------------------- 5. 河川単位（本流・支流）
    # 合流点から上流へ向かうとき、同じ名前の枝を優先して同じ単位を続ける。同名が無ければ、
    # 名前のない枝のうち上流延長が最長のものを続ける（名前のある別の川は別の単位として始める）。
    unit_of: dict[int, int] = {}
    units: list[dict] = []

    def new_unit(first: int, parent: int | None, level: int) -> None:
        uid = len(units)
        units.append({"id": uid, "segs": [], "parent": parent, "level": level, "mouth_node": down_node[first]})
        stack = [(first, uid)]
        while stack:
            sid, u = stack.pop()
            unit_of[sid] = u
            units[u]["segs"].append(sid)
            ins = upstream[up_node[sid]]
            if not ins:
                continue
            uname = units[u].get("name", segs[units[u]["segs"][0]]["name"])
            units[u]["name"] = uname
            same = [y for y in ins if uname and segs[y]["name"] == uname]
            unnamed = [y for y in ins if segs[y]["name"] is None]
            cont = max(same, key=lambda y: up_len[y]) if same else (max(unnamed, key=lambda y: up_len[y]) if unnamed else None)
            for y in ins:
                if y == cont:
                    stack.append((y, u))
                else:
                    pending.append((y, u, units[u]["level"] + 1))

    pending: list[tuple[int, int | None, int]] = []
    roots = sorted(upstream[mouth], key=lambda y: (segs[y]["name"] != MAIN_NAME, -up_len[y]))
    pending.append((roots[0], None, 0))
    for y in roots[1:]:
        pending.append((y, 0, 1))  # 下流端で本流に合流する枝
    while pending:
        first, parent, level = pending.pop(0)
        new_unit(first, parent, level)

    for u in units:
        u["name"] = segs[u["segs"][0]]["name"]
        u["length_m"] = sum(segs[s]["len"] for s in u["segs"])
        u["max_order"] = max(order[s] for s in u["segs"])
        u["names_in_unit"] = sorted({segs[s]["name"] for s in u["segs"] if segs[s]["name"]})
    main_unit = units[0]
    assert main_unit["name"] == MAIN_NAME

    # ---------------------------------------------------------- 6. 合流点
    confl = []
    for node, ins in upstream.items():
        if len(ins) < 2:
            continue
        outs = [s for s in net_ids if up_node[s] == node]
        recv = unit_of[outs[0]] if outs else unit_of[max(ins, key=lambda y: up_len[y])]
        trib = [unit_of[y] for y in ins if unit_of[y] != recv]
        confl.append({
            "node": node, "lonlat": coord_of[node], "n_in": len(ins),
            "order_after": order[outs[0]] if outs else None,
            "receiving": recv, "tributaries": sorted(set(trib)),
            "is_mouth": node == mouth,
        })

    # ---------------------------------------------------------- 7. 完全性の検証
    sources = [s for s in net if not upstream[up_node[s["id"]]]]
    src_outside = [s for s in sources if not in_bbox(*coord_of[up_node[s["id"]]])]
    out_len = sum(s["out_len"] for s in net)
    total_len = sum(s["len"] for s in net)
    named_main_len = sum(s["len"] for s in net if s["name"] == MAIN_NAME)
    multi_out = [n for n in visited_nodes if sum(1 for s in net if up_node[s["id"]] == n) > 1]

    checks = {
        "single_outlet": True,
        "loops": len(cycles),
        "bifurcations": len(multi_out),
        "direction_mismatch": len(mismatches),
        "sources_outside_bbox": len(src_outside),
        "length_outside_bbox_m": round(out_len, 1),
        "mouth_in_bbox": in_bbox(*mouth_lonlat),
    }
    strahler_ok = checks["loops"] == 0 and checks["bifurcations"] == 0 and checks["sources_outside_bbox"] == 0
    log(f"水源（1次の上端）：{len(sources)}、bbox外の水源：{len(src_outside)}、分流ノード：{len(multi_out)}")
    log(f"bbox外の区間の長さ：{out_len:.1f} m")
    log(f"ストレーラー次数の採用：{'する（条件つき）' if strahler_ok else 'しない'}")

    # ---------------------------------------------------------- 8. 出力
    OUT.mkdir(parents=True, exist_ok=True)
    def unit_label(u: dict) -> str:
        return u["name"] or f"名称なし #{u['id']}"

    feats = []
    for s in net:
        u = units[unit_of[s["id"]]]
        feats.append({
            "type": "Feature",
            "properties": {
                "seg": s["id"], "osm_way": s["way"], "name": s["name"], "waterway": s["waterway"],
                "tunnel": s["tunnel"] == "culvert" or s["tunnel"] == "yes",
                "seg_m": round(s["len"], 1), "strahler": order[s["id"]],
                "unit": u["id"], "unit_name": unit_label(u), "unit_m": round(u["length_m"], 1),
                "level": u["level"], "main": u["id"] == 0,
                "into": unit_label(units[u["parent"]]) if u["parent"] is not None else None,
                "upstream_m": round(up_len[s["id"]], 1),
            },
            "geometry": {"type": "LineString", "coordinates": [[round(x, 6), round(y, 6)] for x, y in s["coords"]]},
        })
    fc_meta = {"license": "ODbL-1.0", "attribution": "© OpenStreetMap contributors"}
    (OUT / "river_network.geojson").write_text(json.dumps({"type": "FeatureCollection", **fc_meta, "features": feats}, ensure_ascii=False), encoding="utf-8")

    cfeats = []
    for c in confl:
        cfeats.append({
            "type": "Feature",
            "properties": {
                "node": c["node"], "n_in": c["n_in"], "order_after": c["order_after"], "is_mouth": c["is_mouth"],
                "receiving": unit_label(units[c["receiving"]]),
                "receiving_main": c["receiving"] == 0,
                "tributaries": "、".join(unit_label(units[t]) for t in c["tributaries"]),
            },
            "geometry": {"type": "Point", "coordinates": [round(c["lonlat"][0], 6), round(c["lonlat"][1], 6)]},
        })
    (OUT / "confluences.geojson").write_text(json.dumps({"type": "FeatureCollection", **fc_meta, "features": cfeats}, ensure_ascii=False), encoding="utf-8")

    tribs = units[1:]
    by_order = defaultdict(lambda: {"segments": 0, "length_m": 0.0})
    for s in net:
        by_order[order[s["id"]]]["segments"] += 1
        by_order[order[s["id"]]]["length_m"] += s["len"]
    by_level = Counter(u["level"] for u in tribs)
    xs = [c[0] for s in net for c in s["coords"]]; ys = [c[1] for s in net for c in s["coords"]]
    summary = {
        "title": "YOKOZE RIVER NETWORK",
        "generated_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": {"file": RAW.name, "timestamp_osm_base": osm_base, "bbox_swne": BBOX,
                   "license": "ODbL-1.0", "attribution": "© OpenStreetMap contributors"},
        "bounds": [min(xs), min(ys), max(xs), max(ys)],
        "mouth": {"node": mouth, "lon": mouth_lonlat[0], "lat": mouth_lonlat[1]},
        "totals": {
            "network_length_m": round(total_len, 1),
            "main_unit_length_m": round(main_unit["length_m"], 1),
            "main_named_length_m": round(named_main_len, 1),
            "tributaries": len(tribs),
            "tributaries_named": sum(1 for u in tribs if u["name"]),
            "tributaries_unnamed": sum(1 for u in tribs if not u["name"]),
            "direct_tributaries": by_level.get(1, 0),
            "confluences": len(confl),
            "segments": len(net), "osm_ways": len(net_ways), "sources": len(sources),
        },
        "levels": {str(k): v for k, v in sorted(by_level.items())},
        "strahler": {
            "adopted": strahler_ok,
            "max": max(order.values()),
            "main_at_mouth": max(order[s] for s in upstream[mouth]),
            "by_order": {str(k): {"segments": v["segments"], "length_m": round(v["length_m"], 1)} for k, v in sorted(by_order.items())},
        },
        "checks": checks,
        "named_units": sorted(
            [{"name": u["name"], "length_m": round(u["length_m"], 1), "level": u["level"], "max_order": u["max_order"],
              "into": unit_label(units[u["parent"]]) if u["parent"] is not None else None} for u in units if u["name"]],
            key=lambda r: -r["length_m"]),
    }
    (OUT / "network_summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    v = [
        "# 河川網の検証結果（validation.md）", "",
        f"`scripts/build_network.py` が自動生成。生成日時（UTC）：{summary['generated_utc']}", "",
        "## ログ", "", *[f"- {l}" for l in log_lines], "",
        "## 完全性のチェック", "",
        "| 項目 | 結果 | 意味 |", "|---|---:|---|",
        f"| 環（ループ） | {checks['loops']} | 0 なら河口を根とする木になっている |",
        f"| 分流ノード | {checks['bifurcations']} | 0 なら1つのノードから2方向へ流れ出る箇所がない |",
        f"| OSMの向きが逆の区間 | {checks['direction_mismatch']} | 木の構造から推定した流向と OSM の way の向きの不一致（次数の計算には影響しない） |",
        f"| bbox外にある水源 | {checks['sources_outside_bbox']} | 0 なら上流側が取得範囲で切れていない |",
        f"| 下流端がbbox内か | {checks['mouth_in_bbox']} | False：下流端より先と、bbox外の区間に入る支流は未確認 |",
        f"| bbox外の区間の長さ | {checks['length_outside_bbox_m']:,} m | この区間に合流する、bbox に一切かからない水路は取得されていない |",
        "",
        f"ストレーラー次数の採用：**{'採用（条件つき）' if strahler_ok else '不採用'}**", "",
        "## ストレーラー次数ごとの区間", "", "| 次数 | 区間数 | 延長（m） |", "|---:|---:|---:|",
        *[f"| {k} | {r['segments']} | {r['length_m']:,.1f} |" for k, r in summary["strahler"]["by_order"].items()], "",
        "## 名前のある河川単位", "", "| 名称 | 延長（m） | 支流レベル | 最大次数 | 流入先 |", "|---|---:|---:|---:|---|",
        *[f"| {r['name']} | {r['length_m']:,.1f} | {r['level']} | {r['max_order']} | {r['into'] or '（解析の下流端）'} |" for r in summary["named_units"]],
        "",
    ]
    (OUT / "validation.md").write_text("\n".join(v), encoding="utf-8")
    log(json.dumps(summary["totals"], ensure_ascii=False))


if __name__ == "__main__":
    main()
