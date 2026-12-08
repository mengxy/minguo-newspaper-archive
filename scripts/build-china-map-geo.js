import fs from 'node:fs/promises';
import path from 'node:path';

const INPUT_PATH = process.argv[2] || '/tmp/china_100000_full.json';
const OUTPUT_PATH = path.resolve(process.cwd(), 'data/map/china-provinces-svg.json');

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 820;

const ALBERS = {
  lon0: 105,
  lat0: 35,
  lat1: 25,
  lat2: 47,
};

function rad(deg) {
  return (deg * Math.PI) / 180;
}

function initAlbersParams() {
  const phi1 = rad(ALBERS.lat1);
  const phi2 = rad(ALBERS.lat2);
  const phi0 = rad(ALBERS.lat0);
  const lam0 = rad(ALBERS.lon0);
  const n = 0.5 * (Math.sin(phi1) + Math.sin(phi2));
  const C = Math.cos(phi1) ** 2 + 2 * n * Math.sin(phi1);
  const rho0 = Math.sqrt(Math.max(0, C - 2 * n * Math.sin(phi0))) / n;
  return { ...ALBERS, n, C, rho0, lam0 };
}

function rawAlbers([lon, lat], p) {
  const theta = p.n * (rad(lon) - p.lam0);
  const rho = Math.sqrt(Math.max(0, p.C - 2 * p.n * Math.sin(rad(lat)))) / p.n;
  return [rho * Math.sin(theta), -(p.rho0 - rho * Math.cos(theta))];
}

function projectPoint(lonLat, proj) {
  const [rx, ry] = rawAlbers(lonLat, proj);
  return [
    Math.round((proj.tx + proj.scale * rx) * 10) / 10,
    Math.round((proj.ty + proj.scale * ry) * 10) / 10,
  ];
}

function pointSegDist(pt, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

function simplifyDP(pts, epsilon) {
  if (pts.length <= 3) return pts;
  let maxDist = 0;
  let index = 0;
  const end = pts.length - 1;
  for (let i = 1; i < end; i++) {
    const d = pointSegDist(pts[i], pts[0], pts[end]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = simplifyDP(pts.slice(0, index + 1), epsilon);
    const right = simplifyDP(pts.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[end]];
}

function dedupeAdj(pts) {
  const out = [];
  for (const p of pts) {
    if (!out.length || out[out.length - 1][0] !== p[0] || out[out.length - 1][1] !== p[1]) {
      out.push(p);
    }
  }
  return out;
}

function ringBBox(pts) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

function ringToSvgPath(pts) {
  if (pts.length < 3) return '';
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    d += `L${pts[i][0]} ${pts[i][1]}`;
  }
  return `${d}Z`;
}

function lineToSvgPath(pts) {
  if (pts.length < 2) return '';
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length; i++) {
    d += `L${pts[i][0]} ${pts[i][1]}`;
  }
  return d;
}

const PROVINCE_META = {
  '110000': { histName: '京兆(北京)', shortName: '', labelLonLat: [116.4, 39.9] },
  '120000': { histName: '天津', shortName: '', labelLonLat: [117.2, 39.1] },
  '130000': { histName: '直隶', shortName: '直隶', labelLonLat: [115.2, 38.2] },
  '140000': { histName: '山西', shortName: '晋', labelLonLat: [112.3, 37.6] },
  '150000': { histName: '察绥热(内蒙)', shortName: '察绥热', labelLonLat: [113.5, 42.6] },
  '210000': { histName: '奉天', shortName: '奉', labelLonLat: [123.0, 41.5] },
  '220000': { histName: '吉林', shortName: '吉', labelLonLat: [126.2, 43.7] },
  '230000': { histName: '黑龙江', shortName: '黑', labelLonLat: [127.7, 48.0] },
  '310000': { histName: '上海', shortName: '', labelLonLat: [121.47, 31.23] },
  '320000': { histName: '江苏', shortName: '苏', labelLonLat: [119.5, 33.1] },
  '330000': { histName: '浙江', shortName: '浙', labelLonLat: [120.1, 29.1] },
  '340000': { histName: '安徽', shortName: '皖', labelLonLat: [117.2, 31.8] },
  '350000': { histName: '福建', shortName: '闽', labelLonLat: [118.0, 26.1] },
  '360000': { histName: '江西', shortName: '赣', labelLonLat: [115.7, 27.6] },
  '370000': { histName: '山东', shortName: '鲁', labelLonLat: [118.2, 36.3] },
  '410000': { histName: '河南', shortName: '豫', labelLonLat: [113.6, 33.9] },
  '420000': { histName: '湖北', shortName: '鄂', labelLonLat: [112.3, 31.0] },
  '430000': { histName: '湖南', shortName: '湘', labelLonLat: [111.7, 27.6] },
  '440000': { histName: '广东', shortName: '粤', labelLonLat: [113.4, 23.5] },
  '450000': { histName: '广西', shortName: '桂', labelLonLat: [108.8, 23.8] },
  '460000': { histName: '琼崖(海南)', shortName: '琼', labelLonLat: [109.8, 19.2] },
  '500000': { histName: '川东(重庆)', shortName: '渝', labelLonLat: [107.8, 30.0] },
  '510000': { histName: '四川', shortName: '川', labelLonLat: [102.7, 30.6] },
  '520000': { histName: '贵州', shortName: '黔', labelLonLat: [106.9, 26.8] },
  '530000': { histName: '云南', shortName: '滇', labelLonLat: [101.5, 25.0] },
  '540000': { histName: '西藏', shortName: '藏', labelLonLat: [88.4, 31.6] },
  '610000': { histName: '陕西', shortName: '陕', labelLonLat: [108.9, 34.9] },
  '620000': { histName: '甘肃', shortName: '甘', labelLonLat: [103.8, 35.8] },
  '630000': { histName: '青海', shortName: '青', labelLonLat: [96.0, 35.7] },
  '640000': { histName: '宁夏', shortName: '宁', labelLonLat: [106.1, 37.3] },
  '650000': { histName: '新疆', shortName: '新', labelLonLat: [85.3, 41.4] },
  '710000': { histName: '台湾(日据)', shortName: '台', labelLonLat: [120.95, 23.7] },
  '810000': { histName: '香港(英占)', shortName: '', labelLonLat: [114.17, 22.32] },
  '820000': { histName: '澳门(葡占)', shortName: '', labelLonLat: [113.55, 22.2] },
};

const RIVERS_RAW = [
  {
    name: '长江',
    coords: [
      [91.1, 33.4], [94.8, 33.8], [97.2, 33.0], [99.0, 30.0], [100.1, 27.0],
      [102.8, 26.6], [104.6, 28.8], [106.55, 29.56], [108.4, 30.8], [111.3, 30.7],
      [112.9, 29.5], [114.3, 30.58], [115.0, 30.2], [116.0, 29.75], [117.05, 30.52],
      [118.37, 31.33], [118.78, 32.06], [119.45, 32.2], [120.88, 31.95], [121.75, 31.4],
    ],
  },
  {
    name: '黄河',
    coords: [
      [96.0, 34.8], [99.2, 34.5], [101.8, 34.2], [100.5, 35.8], [103.8, 36.06],
      [106.2, 38.45], [106.8, 40.2], [109.8, 40.6], [111.2, 40.1], [110.5, 37.5],
      [110.3, 34.6], [112.5, 34.8], [113.7, 34.9], [115.0, 35.6], [116.9, 36.7],
      [118.1, 37.4], [119.1, 37.75],
    ],
  },
];

const RAILWAYS_RAW = [
  {
    id: 'jingfeng',
    name: '京奉线',
    coords: [
      [116.4, 39.9], [117.2, 39.12], [118.18, 39.63], [119.75, 40.0], [121.13, 41.1], [123.43, 41.8],
    ],
  },
  {
    id: 'jinpu',
    name: '津浦线',
    coords: [
      [117.2, 39.12], [116.36, 37.45], [117.0, 36.67], [117.18, 34.26], [117.39, 32.94], [118.72, 32.11],
    ],
  },
  {
    id: 'jinghan',
    name: '京汉线',
    coords: [
      [116.4, 39.9], [115.47, 38.87], [114.51, 38.04], [113.66, 34.76], [114.07, 32.12], [114.3, 30.58],
    ],
  },
  {
    id: 'huning',
    name: '沪宁线',
    coords: [
      [118.78, 32.06], [119.45, 32.2], [120.62, 31.3], [121.47, 31.23],
    ],
  },
  {
    id: 'longhai',
    name: '陇海线',
    coords: [
      [110.29, 34.61], [112.45, 34.62], [113.66, 34.76], [114.35, 34.8], [117.18, 34.26],
    ],
  },
];

function iterCoords(geometry, cb) {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const poly of polys) {
    for (const ring of poly) {
      for (const pt of ring) cb(pt);
    }
  }
}

async function main() {
  const raw = JSON.parse(await fs.readFile(INPUT_PATH, 'utf-8'));
  const params = initAlbersParams();

  // Compute raw bounding box for mainland + Hainan Island + Taiwan (lat >= 17.8)
  let minRX = Infinity;
  let maxRX = -Infinity;
  let minRY = Infinity;
  let maxRY = -Infinity;

  for (const feat of raw.features) {
    const adcode = String(feat.properties?.adcode || '');
    if (!feat.properties?.name || adcode === '100000_JD') continue;
    iterCoords(feat.geometry, ([lon, lat]) => {
      if (lat < 17.8) return;
      const [rx, ry] = rawAlbers([lon, lat], params);
      if (rx < minRX) minRX = rx;
      if (rx > maxRX) maxRX = rx;
      if (ry < minRY) minRY = ry;
      if (ry > maxRY) maxRY = ry;
    });
  }

  const padLeft = 28;
  const padRight = 28;
  const padTop = 24;
  const padBottom = 30;
  const availW = VIEW_WIDTH - padLeft - padRight;
  const availH = VIEW_HEIGHT - padTop - padBottom;
  const scale = Math.min(availW / (maxRX - minRX), availH / (maxRY - minRY));
  const usedW = (maxRX - minRX) * scale;
  const usedH = (maxRY - minRY) * scale;
  const tx = padLeft + (availW - usedW) / 2 - minRX * scale;
  const ty = padTop + (availH - usedH) / 2 - minRY * scale;

  const proj = { ...params, scale, tx, ty };

  const provinces = [];
  const scsRawPolys = [];
  const scsLinesRaw = [];

  for (const feat of raw.features) {
    const adcode = String(feat.properties?.adcode || '');
    const modernName = String(feat.properties?.name || '').trim();
    const polys = feat.geometry.type === 'Polygon' ? [feat.geometry.coordinates] : feat.geometry.coordinates;

    if (!modernName || adcode === '100000_JD') {
      for (const poly of polys) {
        for (const ring of poly) {
          scsLinesRaw.push(ring);
        }
      }
      continue;
    }

    const meta = PROVINCE_META[adcode] || {
      histName: modernName.replace(/(省|市|自治区|回族|维吾尔|壮族|特别行政区)$/g, ''),
      shortName: modernName.slice(0, 1),
      labelLonLat: feat.properties?.centroid || feat.properties?.center,
    };

    const ringPaths = [];
    let biggestArea = -1;
    let biggestCenter = null;

    for (const poly of polys) {
      for (let rIdx = 0; rIdx < poly.length; rIdx++) {
        const ring = poly[rIdx];
        // Separate tiny South China Sea reefs (lat < 17.8) into the inset box
        let maxLat = -Infinity;
        for (const [, lat] of ring) {
          if (lat > maxLat) maxLat = lat;
        }
        if (maxLat < 17.8) {
          scsRawPolys.push(ring);
          continue;
        }

        const projected = ring.map((pt) => projectPoint(pt, proj));
        const bbox = ringBBox(projected);
        const isSmallEnclave = adcode === '810000' || adcode === '820000' || adcode === '310000';
        const minSpan = isSmallEnclave ? 1.5 : 5.0;

        if (rIdx > 0 && bbox.w + bbox.h < minSpan) continue;
        if (poly.length > 1 && rIdx === 0 && bbox.w + bbox.h < minSpan && ringPaths.length > 0) continue;

        const eps = isSmallEnclave ? 0.5 : 1.15;
        const simp = dedupeAdj(simplifyDP(projected, eps));
        if (simp.length < 3) continue;

        const areaScore = bbox.w * bbox.h;
        if (areaScore > biggestArea) {
          biggestArea = areaScore;
          biggestCenter = [
            Math.round(((bbox.minX + bbox.maxX) / 2) * 10) / 10,
            Math.round(((bbox.minY + bbox.maxY) / 2) * 10) / 10,
          ];
        }

        const d = ringToSvgPath(simp);
        if (d) ringPaths.push(d);
      }
    }

    const labelXY = meta.labelLonLat
      ? projectPoint(meta.labelLonLat, proj)
      : biggestCenter || [0, 0];

    provinces.push({
      adcode,
      modernName,
      histName: meta.histName,
      shortName: meta.shortName,
      labelXY,
      d: ringPaths.join(''),
    });
  }

  // Project South China Sea inset (lon 106..123, lat 3..24.5) into box x:856..972, y:634..790
  const insetBox = { x: 856, y: 634, w: 116, h: 156 };
  const scsBounds = { minLon: 106.5, maxLon: 123.0, minLat: 3.0, maxLat: 24.5 };
  function projectScs([lon, lat]) {
    const x =
      insetBox.x +
      ((lon - scsBounds.minLon) / (scsBounds.maxLon - scsBounds.minLon)) * insetBox.w;
    const y =
      insetBox.y +
      ((scsBounds.maxLat - lat) / (scsBounds.maxLat - scsBounds.minLat)) * insetBox.h;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  }

  const scsDecorPaths = [];
  for (const ring of scsLinesRaw) {
    const pts = dedupeAdj(simplifyDP(ring.map(projectScs), 0.9));
    if (pts.length >= 2) {
      // Only keep short nine-dash line segments / boundaries inside inset
      const box = ringBBox(pts);
      if (box.w + box.h > 2) scsDecorPaths.push(lineToSvgPath(pts));
    }
  }
  const scsIslandPaths = [];
  for (const ring of scsRawPolys) {
    const pts = dedupeAdj(simplifyDP(ring.map(projectScs), 0.6));
    if (pts.length >= 3) {
      const d = ringToSvgPath(pts);
      if (d) scsIslandPaths.push(d);
    }
  }

  const rivers = RIVERS_RAW.map((r) => ({
    name: r.name,
    d: lineToSvgPath(r.coords.map((pt) => projectPoint(pt, proj))),
  }));

  const railways = RAILWAYS_RAW.map((rw) => ({
    id: rw.id,
    name: rw.name,
    d: lineToSvgPath(rw.coords.map((pt) => projectPoint(pt, proj))),
    labelXY: projectPoint(rw.coords[Math.floor(rw.coords.length / 2)], proj),
  }));

  const payload = {
    viewBox: `0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`,
    width: VIEW_WIDTH,
    height: VIEW_HEIGHT,
    projection: {
      type: 'albers',
      lon0: proj.lon0,
      lat0: proj.lat0,
      lat1: proj.lat1,
      lat2: proj.lat2,
      n: proj.n,
      C: proj.C,
      rho0: proj.rho0,
      lam0: proj.lam0,
      scale: proj.scale,
      tx: proj.tx,
      ty: proj.ty,
    },
    provinces,
    rivers,
    railways,
    scsInset: {
      box: insetBox,
      decorPaths: scsDecorPaths,
      islandPaths: scsIslandPaths,
    },
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(payload), 'utf-8');
  const st = await fs.stat(OUTPUT_PATH);
  console.log(
    `Built ${OUTPUT_PATH}: ${provinces.length} provinces, ${(st.size / 1024).toFixed(1)} KB`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
