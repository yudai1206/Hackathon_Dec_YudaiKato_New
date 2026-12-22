// YOKOZE RIVER NETWORK — MapLibre GL JS（CDN 5.6.0）、ビルドなし
const DATA = {
  network: "./data/processed/river_network.geojson",
  confluences: "./data/processed/confluences.geojson",
  summary: "./data/processed/network_summary.json",
};
const OSM_ATTR = '河川：© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> (ODbL)';
const GSI_ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';

// 青系の段階色（暗い→明るい）。次数・レベルが高いほど明るく太く
const BLUES = ["#2a5d8f", "#3a8fd0", "#5ec8ff", "#bfeaff"];
const PITCH_3D = 50;
const EXAGGERATION = 1.6;

const $ = (id) => document.getElementById(id);
const km = (m) => (m / 1000).toLocaleString("ja-JP", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const kmFine = (m) => (m / 1000).toLocaleString("ja-JP", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------------------------------------------------------------- 地理院 標高タイル（dem_png）→ terrarium 変換
// dem_png：x = R·2^16 + G·2^8 + B、x < 2^23 なら h = 0.01x、x = 2^23 は欠測、それ以外は h = 0.01(x − 2^24)
maplibregl.addProtocol("gsidem", async (params, abort) => {
  const url = params.url.replace("gsidem://", "");
  const res = await fetch(url, { signal: abort.signal });
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let img;
  if (res.ok) {
    const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    ctx.drawImage(bmp, 0, 0);
    img = ctx.getImageData(0, 0, 256, 256);
  } else {
    img = ctx.createImageData(256, 256); // データのないタイル（404）は標高0とする
  }
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const x = d[i] * 65536 + d[i + 1] * 256 + d[i + 2];
    let h = x < 8388608 ? x * 0.01 : x === 8388608 ? 0 : (x - 16777216) * 0.01;
    if (!res.ok) h = 0;
    const v = h + 32768;
    d[i] = Math.floor(v / 256);
    d[i + 1] = Math.floor(v) % 256;
    d[i + 2] = Math.floor((v - Math.floor(v)) * 256);
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return { data: await blob.arrayBuffer() };
});

const style = {
  version: 8,
  glyphs: "https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf",
  sources: {
    pale: { type: "raster", tiles: ["https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png"], tileSize: 256, minzoom: 5, maxzoom: 18, attribution: GSI_ATTR },
    dem: { type: "raster-dem", tiles: ["gsidem://https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png"], tileSize: 256, minzoom: 1, maxzoom: 14, encoding: "terrarium", attribution: GSI_ATTR },
    // hillshade は地形と別のソースにする（同じソースだと描画品質が落ちると MapLibre が警告する）
    demHs: { type: "raster-dem", tiles: ["gsidem://https://cyberjapandata.gsi.go.jp/xyz/dem_png/{z}/{x}/{y}.png"], tileSize: 256, minzoom: 1, maxzoom: 14, encoding: "terrarium" },
  },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#070b14" } },
    // 淡色地図を反転・無彩色にして暗い背景にする
    { id: "pale", type: "raster", source: "pale", paint: { "raster-saturation": -1, "raster-brightness-min": 0.42, "raster-brightness-max": 0.0, "raster-opacity": 0.55, "raster-contrast": 0.1 } },
    { id: "hillshade", type: "hillshade", source: "demHs", paint: { "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#22406a", "hillshade-accent-color": "#0a1424", "hillshade-exaggeration": 0.45 } },
  ],
};

const state = { mode: "strahler", is3D: false, summary: null, selected: null };

const map = new maplibregl.Map({
  container: "map", style, center: [139.12, 35.98], zoom: 11.5, maxPitch: 75,
  attributionControl: { compact: false },
  locale: { "NavigationControl.ZoomIn": "拡大", "NavigationControl.ZoomOut": "縮小", "NavigationControl.ResetBearing": "方位を北に戻す" },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");

class ViewControl {
  onAdd() {
    this.el = document.createElement("div");
    this.el.className = "maplibregl-ctrl maplibregl-ctrl-group view-ctrl";
    this.el.innerHTML = '<button type="button" data-view="2d" aria-pressed="true">2D</button><button type="button" data-view="3d" aria-pressed="false">3D</button>';
    this.el.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-view]");
      if (b) setView(b.dataset.view === "3d");
    });
    return this.el;
  }
  onRemove() { this.el.remove(); }
}
map.addControl(new ViewControl(), "top-right");

function setView(is3D) {
  state.is3D = is3D;
  for (const b of document.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", String((b.dataset.view === "3d") === is3D));
  if (is3D) {
    map.setTerrain({ source: "dem", exaggeration: EXAGGERATION });
    map.setSky({ "sky-color": "#0b1424", "horizon-color": "#13263f", "fog-color": "#070b14", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.4 });
    map.easeTo({ pitch: PITCH_3D, bearing: -20, zoom: map.getZoom() - 0.2, duration: 900 });
  } else {
    map.setTerrain(null);
    map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
  }
}

// ---------------------------------------------------------------- 色・線幅
function colorExpr(mode) {
  if (mode === "strahler") return ["match", ["get", "strahler"], 1, BLUES[0], 2, BLUES[1], 3, BLUES[2], BLUES[3]];
  return ["match", ["get", "level"], 0, BLUES[3], 1, BLUES[2], 2, BLUES[1], BLUES[0]];
}
function widthExpr(mode) {
  const w = mode === "strahler" ? ["get", "strahler"] : ["match", ["get", "level"], 0, 4, 1, 2.6, 2, 1.7, 1];
  return ["interpolate", ["linear"], ["zoom"], 10, ["*", 0.55, w], 13, ["*", 1.1, w], 16, ["*", 2.2, w]];
}

function applyMode(mode) {
  state.mode = mode;
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
  map.setPaintProperty("rivers", "line-color", colorExpr(mode));
  map.setPaintProperty("rivers", "line-width", widthExpr(mode));
  map.setPaintProperty("rivers-glow", "line-color", colorExpr(mode));
  map.setPaintProperty("rivers-glow", "line-width", widthGlow(mode));
  renderLegend();
}
function widthGlow(mode) {
  const w = mode === "strahler" ? ["get", "strahler"] : ["match", ["get", "level"], 0, 4, 1, 2.6, 2, 1.7, 1];
  return ["interpolate", ["linear"], ["zoom"], 10, ["*", 2, w], 16, ["*", 7, w]];
}

function renderLegend() {
  const s = state.summary;
  let rows;
  if (state.mode === "strahler") {
    rows = Object.entries(s.strahler.by_order).map(([k, r], i) => ({ c: BLUES[Math.min(i, 3)], w: 1 + Number(k) * 1.2, label: `${k}次`, cnt: `${km(r.length_m)} km` }));
  } else {
    const n = s.levels;
    rows = [
      { c: BLUES[3], w: 5, label: "本流（横瀬川）", cnt: "1本" },
      { c: BLUES[2], w: 3.3, label: "レベル1：本流に直接合流", cnt: `${n["1"] ?? 0}本` },
      { c: BLUES[1], w: 2.2, label: "レベル2", cnt: `${n["2"] ?? 0}本` },
      { c: BLUES[0], w: 1.3, label: "レベル3以上", cnt: `${Object.entries(n).filter(([k]) => Number(k) >= 3).reduce((a, [, v]) => a + v, 0)}本` },
    ];
  }
  $("legend").innerHTML = rows.map((r) => `<li><span class="sw" style="background:${r.c};height:${r.w}px"></span>${r.label}<span class="cnt">${r.cnt}</span></li>`).join("")
    + `<li><span class="dot"></span>合流地点<span class="cnt">${s.totals.confluences}か所</span></li>`;
}

// ---------------------------------------------------------------- パネル
function renderSummary(s) {
  const t = s.totals;
  $("sLen").innerHTML = `${km(t.network_length_m)}<small>km</small>`;
  $("sTrib").innerHTML = `${t.tributaries}<small>本</small>`;
  $("sConf").innerHTML = `${t.confluences}<small>か所</small>`;
  $("sMain").innerHTML = `${km(t.main_unit_length_m)}<small>km</small>`;
  $("sNote").textContent = `支流 ${t.tributaries} 本の内訳：名前あり ${t.tributaries_named}・名前なし ${t.tributaries_unnamed}（本流に直接合流 ${t.direct_tributaries}）。`
    + `本流の延長は、OSM で name=横瀬川 の区間 ${km(t.main_named_length_m)} km に、その上流の名前のない源流部を加えた値。`
    + `ストレーラー次数は最大 ${s.strahler.max}（解析の下流端で ${s.strahler.main_at_mouth}）。すべて OSM の水路から算出した値で、実測値ではありません。`;
  const c = s.checks;
  const mouth = `${s.mouth.lat.toFixed(4)}°N, ${s.mouth.lon.toFixed(4)}°E`;
  $("limits").innerHTML = [
    `対象：OSM の <code>waterway=river / stream</code> のうち、データ中の横瀬川の下流端（${mouth}）から上流へつながる水路（${t.osm_ways} way、${t.segments} 区間、水源 ${t.sources}）。`,
    `取得範囲：Overpass の bbox ${s.source.bbox_swne.join(", ")}（南, 西, 北, 東）。横瀬町のメッシュの範囲に余白を加えたもの。`,
    `下流端は bbox の北の外にあり、荒川との合流点はデータに含まれていません。bbox の外を通る区間（約 ${km(c.length_outside_bbox_m)} km）に合流する、bbox に一切かからない水路は取得されていません。総延長と支流数は、この範囲の値です。`,
    `検証：ループ ${c.loops}、分流 ${c.bifurcations}、bbox の外にある水源 ${c.sources_outside_bbox}。河口を根とする木になっているため、ストレーラー次数を${s.strahler.adopted ? "<b>条件つきで採用</b>" : "<b>採用していません</b>"}。OSM の way の向きが推定した流向と逆の区間が ${c.direction_mismatch} 本あり、流向は木の構造から決めています。`,
    "次数や支流数は OSM に描かれた水路の細かさに左右されます。描かれていない小さな沢や水路（<code>ditch / drain / canal</code> は対象外）は含まれず、実際の水文学的な次数とは一致しない場合があります。",
    "OSM の河川名・形状の正確さは確認していません。正確な流域界は作成していません（今回の範囲外）。",
  ].map((x) => `<li>${x}</li>`).join("");
  $("srcDate").innerHTML = `データ取得：${s.source.timestamp_osm_base.slice(0, 10)}（Overpass API、<code>timestamp_osm_base</code> ${s.source.timestamp_osm_base}）。解析：<code>scripts/build_network.py</code>（${s.generated_utc.slice(0, 10)} 生成）。`;
}

function showInfo(p) {
  const el = $("info");
  if (!p) { el.hidden = true; return; }
  const segName = p.name ?? "名称なし（OSM で name 未設定）";
  el.hidden = false;
  el.innerHTML = `<h3>${p.unit_name}</h3>
    <dl>
      <dt>算出延長</dt><dd><b>${kmFine(p.unit_m)} km</b>（${Math.round(p.unit_m).toLocaleString("ja-JP")} m）</dd>
      <dt>区分</dt><dd>${p.main ? "本流" : `支流（レベル${p.level}）`}</dd>
      <dt>流入先</dt><dd>${p.into ?? "解析の下流端（荒川との合流点は範囲外）"}</dd>
      <dt>選んだ区間</dt><dd>${segName}・${Math.round(p.seg_m).toLocaleString("ja-JP")} m・${p.strahler}次${p.tunnel ? "・暗渠" : ""}</dd>
      <dt>OSM way</dt><dd><a href="https://www.openstreetmap.org/way/${p.osm_way}" target="_blank" rel="noopener">${p.osm_way}</a></dd>
    </dl>`;
}

function select(p) {
  state.selected = p ? p.unit : null;
  map.setFilter("rivers-selected", ["==", ["get", "unit"], state.selected ?? -1]);
  showInfo(p);
}

// ---------------------------------------------------------------- 読み込み
map.on("load", async () => {
  const [network, confl, summary] = await Promise.all(Object.values(DATA).map((u) => fetch(u).then((r) => r.json())));
  state.summary = summary;
  if (!summary.strahler.adopted) {
    document.querySelector('[data-mode="strahler"]').remove();
    state.mode = "level";
  }

  map.addSource("rivers", { type: "geojson", data: network, attribution: OSM_ATTR });
  map.addSource("confluences", { type: "geojson", data: confl, attribution: OSM_ATTR });

  map.addLayer({ id: "rivers-glow", type: "line", source: "rivers", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": colorExpr(state.mode), "line-width": widthGlow(state.mode), "line-opacity": 0.16, "line-blur": 4 } });
  map.addLayer({ id: "rivers", type: "line", source: "rivers", layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": colorExpr(state.mode), "line-width": widthExpr(state.mode), "line-opacity": ["case", ["get", "tunnel"], 0.5, 1] } });
  map.addLayer({ id: "rivers-selected", type: "line", source: "rivers", filter: ["==", ["get", "unit"], -1], layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 16, 7], "line-opacity": 0.9 } });
  map.addLayer({ id: "confluences", type: "circle", source: "confluences",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, ["+", 1.5, ["*", 0.6, ["coalesce", ["get", "order_after"], 1]]], 15, ["+", 3, ["*", 1.5, ["coalesce", ["get", "order_after"], 1]]]],
      "circle-color": ["case", ["get", "receiving_main"], "#ffffff", "#bfeaff"],
      "circle-stroke-color": "#1d6fb0", "circle-stroke-width": 1.2, "circle-opacity": 0.95,
    } });
  map.addLayer({ id: "labels", type: "symbol", source: "rivers", minzoom: 12, filter: ["!=", ["get", "name"], null],
    layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": ["Open Sans Regular"], "text-size": 11, "symbol-spacing": 400 },
    paint: { "text-color": "#cfe9ff", "text-halo-color": "#070b14", "text-halo-width": 1.5 } });

  renderSummary(summary);
  renderLegend();
  const [w, s, e, n] = summary.bounds;
  map.fitBounds([[w, s], [e, n]], { padding: { top: 40, bottom: 40, left: window.innerWidth > 767 ? 380 : 30, right: 60 }, duration: 0 });

  // 操作
  for (const b of document.querySelectorAll("[data-mode]")) b.addEventListener("click", () => applyMode(b.dataset.mode));
  const hoverLayers = ["rivers", "confluences"];
  for (const id of hoverLayers) {
    map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
  }
  const popup = new maplibregl.Popup({ closeButton: false, offset: 10 });
  map.on("click", (e) => {
    const box = [[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]];
    const c = map.queryRenderedFeatures(box, { layers: ["confluences"] })[0];
    if (c) {
      const p = c.properties;
      popup.setLngLat(c.geometry.coordinates).setHTML(`<b>合流地点</b><br>${p.tributaries} → ${p.receiving}${p.order_after ? `<br>合流後 ${p.order_after}次` : ""}${p.is_mouth === true || p.is_mouth === "true" ? "<br>（解析の下流端）" : ""}`).addTo(map);
      return;
    }
    popup.remove();
    const f = map.queryRenderedFeatures(box, { layers: ["rivers"] })[0];
    select(f ? f.properties : null);
  });
  window.__ready = true;
});

window.__app = { map, setView, applyMode, select, state };
