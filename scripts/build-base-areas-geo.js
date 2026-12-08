import fs from 'node:fs/promises';
import path from 'node:path';

const PROVINCES_SVG_PATH = path.resolve(process.cwd(), 'data/map/china-provinces-svg.json');
const OUTPUT_PATH = path.resolve(process.cwd(), 'data/map/base-areas-detail-svg.json');

function rad(deg) {
  return (deg * Math.PI) / 180;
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

async function fetchAreaJson(adcode) {
  const url = `https://geo.datav.aliyun.com/areas_v3/bound/${adcode}_full.json`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; bainian-map-builder/1.0)' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return res.json();
}

function projectGeometryPath(geometry, proj, eps, minSpan = 2.0) {
  const polys = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const parts = [];
  let biggestArea = -1;
  let biggestCenter = null;

  for (const poly of polys) {
    for (let rIdx = 0; rIdx < poly.length; rIdx++) {
      const projected = poly[rIdx].map((pt) => projectPoint(pt, proj));
      const bbox = ringBBox(projected);
      if (rIdx > 0 && bbox.w + bbox.h < minSpan) continue;
      if (poly.length > 1 && rIdx === 0 && bbox.w + bbox.h < minSpan && parts.length > 0) continue;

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
      if (d) parts.push(d);
    }
  }
  return { d: parts.join(''), centerXY: biggestCenter || [0, 0] };
}

const PREF_PROVINCES = ['360000', '430000', '420000', '440000', '410000', '340000', '350000'];

const COUNTY_PREF_SOURCES = [
  '360800', '360300', '430200', '441500', '421100',
  '411500', '361100', '421000', '430800', '422800',
  '430600', '430100', '360400', '360900', '360700',
];

const BASE_GROUPS = {
  jinggangshan_1927: ['360881', '360830', '360827', '430224'],
  jinggangshan_1928: ['360881', '360830', '360827', '360321', '430224', '430225'],
  hailufeng: ['441521', '441581', '441523'],
  eyubian_1927: ['421122', '421181'],
  eyubian_1928: ['421122', '421181', '411523', '411522'],
  gandongbei: ['361126', '361125', '361181'],
  xiangexi: ['421083', '421023', '430822', '422828'],
  xiangegan: ['430626', '430181', '360424', '360926'],
  gannan_donggu: ['360803', '360825', '360732', '360730'],
};

const DETAIL_RIVERS_RAW = [
  {
    name: '湘江',
    coords: [[110.9, 25.4], [111.6, 26.4], [112.6, 26.9], [113.0, 27.8], [112.94, 28.23], [112.9, 29.3]],
  },
  {
    name: '赣江',
    coords: [[114.94, 25.83], [114.98, 26.45], [114.99, 27.11], [115.4, 27.85], [115.89, 28.68], [116.25, 29.25]],
  },
  {
    name: '汉水',
    coords: [[110.8, 32.6], [112.14, 32.01], [112.6, 31.2], [113.4, 30.65], [114.27, 30.58]],
  },
  {
    name: '东江',
    coords: [[115.5, 24.6], [114.7, 23.75], [114.4, 23.1], [113.75, 23.03]],
  },
];

const MOUNTAINS_RAW = [
  { name: '罗霄山脉', lonLat: [113.45, 26.95] },
  { name: '大别山', lonLat: [115.75, 31.35] },
  { name: '幕阜山', lonLat: [114.30, 29.18] },
  { name: '怀玉山', lonLat: [118.05, 28.78] },
  { name: '武陵山', lonLat: [110.2, 29.4] },
];

const DETAIL_TOWNS_RAW = [
  // 国民政府中心城市
  { name: '南昌', type: 'kmt_city', lonLat: [115.89, 28.68] },
  { name: '长沙', type: 'kmt_city', lonLat: [112.94, 28.23] },
  { name: '武汉', type: 'kmt_city', lonLat: [114.3, 30.58] },
  { name: '广州', type: 'kmt_city', lonLat: [113.26, 23.13] },
  { name: '九江', type: 'kmt_city', lonLat: [115.99, 29.71] },
  { name: '吉安', type: 'kmt_city', lonLat: [114.99, 27.11] },
  { name: '赣州', type: 'kmt_city', lonLat: [114.94, 25.83] },
  { name: '衡阳', type: 'kmt_city', lonLat: [112.61, 26.89] },
  { name: '萍乡', type: 'kmt_city', lonLat: [113.85, 27.62] },
  { name: '郴州', type: 'kmt_city', lonLat: [113.03, 25.77] },
  { name: '汕头', type: 'kmt_city', lonLat: [116.68, 23.35] },
  { name: '信阳', type: 'kmt_city', lonLat: [114.07, 32.12] },
  { name: '安庆', type: 'kmt_city', lonLat: [117.05, 30.52] },
  // 根据地/起义重要据点
  { name: '宁冈', type: 'red_town', lonLat: [113.88, 26.68] },
  { name: '永新', type: 'red_town', lonLat: [114.26, 27.02] },
  { name: '遂川', type: 'red_town', lonLat: [114.52, 26.28] },
  { name: '平江', type: 'red_town', lonLat: [113.58, 28.71] },
  { name: '黄安', type: 'red_town', lonLat: [114.62, 31.28] },
  { name: '麻城', type: 'red_town', lonLat: [115.01, 31.17] },
  { name: '弋阳', type: 'red_town', lonLat: [117.44, 28.38] },
  { name: '海丰', type: 'red_town', lonLat: [115.22, 22.97] },
  { name: '陆丰', type: 'red_town', lonLat: [115.72, 22.95] },
  { name: '洪湖', type: 'red_town', lonLat: [113.47, 29.82] },
  { name: '桑植', type: 'red_town', lonLat: [110.16, 29.40] },
  { name: '东固', type: 'red_town', lonLat: [115.45, 26.74] },
  { name: '兴国', type: 'red_town', lonLat: [115.36, 26.28] },
];

async function main() {
  const provincesSvg = JSON.parse(await fs.readFile(PROVINCES_SVG_PATH, 'utf-8'));
  const proj = provincesSvg.projection;

  console.log('Fetching prefecture boundaries for 7 provinces...');
  const prefectures = [];
  for (const provAdcode of PREF_PROVINCES) {
    const fc = await fetchAreaJson(provAdcode);
    for (const feat of fc.features || []) {
      const adcode = String(feat.properties?.adcode || '');
      const name = String(feat.properties?.name || '');
      if (!adcode || !feat.geometry) continue;
      const { d } = projectGeometryPath(feat.geometry, proj, 0.7, 2.5);
      if (d) {
        prefectures.push({ adcode, provAdcode, name, d });
      }
    }
  }

  console.log('Fetching county boundaries from 15 prefectures...');
  const countyByAdcode = new Map();
  for (const prefAdcode of COUNTY_PREF_SOURCES) {
    const fc = await fetchAreaJson(prefAdcode);
    for (const feat of fc.features || []) {
      const adcode = String(feat.properties?.adcode || '');
      const name = String(feat.properties?.name || '');
      if (!adcode || !feat.geometry) continue;
      const { d, centerXY } = projectGeometryPath(feat.geometry, proj, 0.35, 1.5);
      if (d) {
        countyByAdcode.set(adcode, { adcode, name, d, centerXY });
      }
    }
  }

  const basePolygons = {};
  for (const [geoId, adcodes] of Object.entries(BASE_GROUPS)) {
    const counties = [];
    for (const code of adcodes) {
      const entry = countyByAdcode.get(code);
      if (!entry) {
        throw new Error(`Missing county adcode ${code} for ${geoId}`);
      }
      counties.push(entry);
    }
    basePolygons[geoId] = {
      geoId,
      d: counties.map((c) => c.d).join(''),
      counties,
    };
  }

  const detailRivers = DETAIL_RIVERS_RAW.map((r) => ({
    name: r.name,
    d: lineToSvgPath(r.coords.map((pt) => projectPoint(pt, proj))),
  }));

  const mountains = MOUNTAINS_RAW.map((m) => ({
    name: m.name,
    xy: projectPoint(m.lonLat, proj),
  }));

  const detailTowns = DETAIL_TOWNS_RAW.map((t) => ({
    name: t.name,
    type: t.type,
    xy: projectPoint(t.lonLat, proj),
  }));

  const payload = {
    prefectures,
    basePolygons,
    detailRivers,
    mountains,
    detailTowns,
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(payload), 'utf-8');
  const st = await fs.stat(OUTPUT_PATH);
  console.log(
    `Built ${OUTPUT_PATH}: ${prefectures.length} prefectures, ${Object.keys(basePolygons).length} basePolygons, ${detailRivers.length} rivers, ${mountains.length} mountains, ${detailTowns.length} towns (${(st.size / 1024).toFixed(1)} KB)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
