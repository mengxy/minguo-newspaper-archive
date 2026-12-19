import fs from 'node:fs/promises';
import path from 'node:path';
import { fileExists, readJson } from '../../shared/utils.js';
import { extractDayMapEvents } from './map-geo.js';
import { escapeHtml, getPublicSiteConfig } from './render.js';

function getMapDataDir() {
  return path.resolve(process.cwd(), 'data/map');
}

async function loadMapStaticSources() {
  const dir = getMapDataDir();
  const geo = await readJson(path.join(dir, 'china-provinces-svg.json'));
  const eras = await readJson(path.join(dir, 'warlord-eras-1926-1928.json'));
  const detailPath = path.join(dir, 'base-areas-detail-svg.json');
  const detailGeo = (await fileExists(detailPath))
    ? await readJson(detailPath).catch(() => null)
    : null;
  const overridesPath = path.join(dir, 'event-overrides.json');
  const overridesMap = (await fileExists(overridesPath))
    ? await readJson(overridesPath).catch(() => ({}))
    : {};
  return { geo, eras, detailGeo, overridesMap };
}

function resolveStageForDate(stages, isoDate) {
  let chosen = stages[0];
  for (const st of stages) {
    if (st.date <= isoDate) {
      chosen = st;
    }
  }
  return chosen;
}

/**
 * 构建供前端舆图与外部调用的 /map/data.json 结构
 */
export async function buildMapDataJson(archive, overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const { geo, eras, detailGeo, overridesMap } = await loadMapStaticSources();

  const days = archive.daysAsc.map((day) => {
    const stage = resolveStageForDate(eras.stages, day.date);
    const extracted = extractDayMapEvents(day, overridesMap);
    return {
      date: day.date,
      minguo_date: day.minguo_date || '',
      headline: day.headline || '',
      excerpt: day.excerpt || '',
      article_url: `/day/${day.date}/`,
      paper_names: day.paper_names || [],
      stage_id: stage.id,
      events: extracted.events,
      overseas_events: extracted.overseasEvents,
      routes: extracted.routes,
    };
  });

  return JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      site_url: siteConfig.siteUrl,
      title: eras.title,
      geo,
      detailGeo,
      factions: eras.factions,
      stages: eras.stages,
      days,
    },
    null,
    0
  );
}

const MAP_WORKBENCH_CSS = `
.wrap{max-width:1360px}
.map-controls{margin-top:12px;background:var(--card);border:1px solid var(--line);border-top:3px solid var(--red);padding:10px 14px;display:flex;flex-direction:column;gap:8px}
.timeline-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.map-mode-tabs{display:flex;gap:6px;flex-wrap:wrap}
.mode-btn{appearance:none;border:1px solid var(--line);background:var(--bg);color:var(--ink);padding:5px 11px;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit}
.mode-btn.active,.mode-btn:hover{border-color:var(--red);background:var(--red);color:#fff}
.tl-nav-btns{display:flex;gap:5px;align-items:center}
.tl-btn{appearance:none;border:1px solid var(--line);background:var(--bg);color:var(--ink);padding:4px 9px;font-size:12.5px;font-weight:700;cursor:pointer;font-family:inherit}
.tl-btn:hover:not(:disabled){border-color:var(--strong);background:var(--strong);color:var(--bg)}
.tl-btn.active{border-color:var(--strong);background:var(--strong);color:var(--bg)}
.tl-btn:disabled{opacity:.42;cursor:not-allowed}
.tl-btn.playing{border-color:var(--red);background:var(--red);color:#fff}
.tl-slider{flex:1 1 160px;accent-color:var(--red);cursor:pointer;height:6px;min-width:120px}
.tl-readout{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tl-date{font-family:var(--mono);font-size:14.5px;font-weight:700;color:var(--red)}
.tl-stage-pill{font-size:11.5px;font-weight:700;padding:2px 7px;background:var(--inset);border:1px solid var(--line);color:var(--strong)}
.tl-day-btn{text-decoration:none;background:var(--red);color:#fff;border:1px solid var(--red);padding:4px 10px;font-size:12px;font-weight:700;white-space:nowrap}
.tl-day-btn:hover{opacity:.9}

.legend-row{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-top:7px;border-top:1px dashed var(--line)}
.faction-pills,.cat-pills,.layer-pills{display:flex;gap:5px;flex-wrap:wrap;align-items:center}
.fac-pill{appearance:none;display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);background:var(--bg);color:var(--ink);padding:3px 8px;font-size:11.5px;font-weight:600;cursor:pointer;font-family:inherit;transition:all .15s ease}
.fac-pill:hover{border-color:var(--strong)}
.fac-pill.active{border-color:var(--strong);background:var(--strong);color:var(--bg)}
.fac-swatch{width:10px;height:10px;border:1px solid rgba(0,0,0,.35);display:inline-block;flex-shrink:0}
.fac-note{font-size:10px;padding:0 4px;border:1px solid rgba(155,34,38,.35);background:var(--red-soft);color:var(--red);border-radius:2px;font-weight:700;line-height:1.35}
.fac-pill.active .fac-note{background:rgba(255,255,255,.18);color:var(--bg);border-color:rgba(255,255,255,.45)}
.fac-cnt{font-family:var(--mono);font-size:10.5px;opacity:.75}
.cat-pill{appearance:none;border:1px solid var(--line);background:var(--bg);color:var(--sub);padding:3px 9px;font-size:11.5px;font-weight:600;cursor:pointer;font-family:inherit}
.cat-pill.active,.cat-pill:hover{border-color:var(--red);background:var(--red-soft);color:var(--red)}

.map-grid{margin-top:12px;display:grid;grid-template-columns:minmax(0,1.58fr) minmax(320px,395px);gap:14px;align-items:start}
.map-stage-card{background:var(--card);border:1px solid var(--line);padding:9px;position:relative}
.map-toolbar{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:7px;font-size:12px}
.layer-chk{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:var(--sub);user-select:none}
.layer-chk input{accent-color:var(--red)}
.map-canvas-wrap{position:relative;width:100%;aspect-ratio:1000/820;max-height:675px;background:#F2EAD9;border:2px double #7A6E5A;overflow:hidden;user-select:none;touch-action:none}
.map-svg{width:100%;height:100%;display:block;cursor:grab}
.map-svg.dragging{cursor:grabbing}
.prov-path{fill-opacity:.86;stroke:#FAF7F0;stroke-width:1.0;stroke-linejoin:round;transition:fill .45s ease,opacity .25s ease,stroke .25s ease;cursor:pointer}
.prov-path:hover{stroke:#1C1917;stroke-width:1.6;fill-opacity:.95}
.prov-path.changed{stroke:#9B2226;stroke-width:1.7}
.prov-path.dimmed{opacity:.24}
.prov-label{font-family:var(--serif);font-size:10px;font-weight:700;fill:#1C1917;fill-opacity:.76;text-anchor:middle;dominant-baseline:central;pointer-events:none;paint-order:stroke;stroke:#FAF7F0;stroke-width:2.3px;stroke-linejoin:round}
.pref-path{fill:none;stroke:#FAF7F0;stroke-width:.48;stroke-opacity:.52;stroke-dasharray:2 1.8;pointer-events:none}
.river-path{fill:none;stroke:#DCECF2;stroke-width:1.8;stroke-opacity:.68;stroke-linecap:round;pointer-events:none}
.detail-river{fill:none;stroke:#DCECF5;stroke-width:1.1;stroke-opacity:.78;stroke-linecap:round;pointer-events:none}
.mtn-label{font-family:var(--serif);font-size:5.2px;font-style:italic;font-weight:700;fill:#5C4630;fill-opacity:.84;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#FAF7F0;stroke-width:1.2px;pointer-events:none}
.town-dot-kmt{fill:#FAF7F0;stroke:#0D2F66;stroke-width:.75;pointer-events:none}
.town-dot-red{fill:#FDE047;stroke:#991B1B;stroke-width:.65;pointer-events:none}
.town-lbl{font-family:var(--sans);font-size:4.7px;font-weight:700;fill:#1C1917;paint-order:stroke;stroke:#FAF7F0;stroke-width:1.3px;stroke-linejoin:round;pointer-events:none}
.town-lbl-red{fill:#7F1D1D;stroke:#FFFBEB}
.rail-halo{fill:none;stroke:#FAF7F0;stroke-width:3.4;stroke-opacity:.92;stroke-linecap:round;pointer-events:none}
.rail-core{fill:none;stroke:#292524;stroke-width:1.8;stroke-dasharray:5 5;pointer-events:none}
.rail-label-bg{fill:#FAF7F0;fill-opacity:.92;stroke:#7A6E5A;stroke-width:.7;pointer-events:none}
.rail-label{font-size:9px;font-weight:700;fill:#292524;font-family:var(--serif);text-anchor:middle;dominant-baseline:central;pointer-events:none}

.base-area-group{cursor:pointer;transition:opacity .2s ease}
.base-area-group.dimmed{opacity:.22}
.base-halo{fill:none;stroke:#FEF3C7;stroke-width:2.6;stroke-opacity:.92;stroke-linejoin:round;pointer-events:none}
.base-poly{stroke:#7A0D13;stroke-width:1.2;stroke-linejoin:round;transition:stroke-width .15s ease,filter .15s ease}
.base-county-seam{fill:none;stroke:#FEF3C7;stroke-width:.55;stroke-opacity:.72;stroke-dasharray:1.6 1.2;pointer-events:none}
.base-area-group:hover .base-halo,.base-area-group.active .base-halo{stroke:#FDE047;stroke-width:3.8;stroke-opacity:1}
.base-area-group:hover .base-poly,.base-area-group.active .base-poly{stroke:#450A0A;stroke-width:1.7}
.base-label{font-family:var(--serif);font-size:8.6px;font-weight:700;fill:#991B1B;text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#FFFBEB;stroke-width:2.6px;stroke-linejoin:round;pointer-events:none}
.base-chip{appearance:none;font-family:inherit;cursor:pointer;font-size:11px;padding:2px 7px;background:#FEF2F2;border:1px solid #C81E25;color:#991B1B;font-weight:600;transition:all .15s ease}
.base-chip:hover,.base-chip.active{background:#C81E25;color:#FEF3C7;border-color:#7A0D13}
.map-svg.zoom-detail .prov-label{font-size:7.6px;stroke-width:1.6px}
.map-svg.zoom-detail .base-label{font-size:6.0px;stroke-width:1.6px}
.map-svg.zoom-detail .pin-label{font-size:6.2px;stroke-width:1.7px}
.map-svg.zoom-detail .pin-circle,.map-svg.zoom-detail .pin-count{transform:scale(.58)}
.map-svg.zoom-detail .pin-pulse{transform:scale(.58)}
.map-svg.zoom-detail .route-halo{stroke-width:3.2}
.map-svg.zoom-detail .route-core{stroke-width:1.5}

.route-group{transition:opacity .2s ease}
.route-group.dimmed{opacity:.22}
.route-halo{fill:none;stroke:#FFFDF7;stroke-width:5.2;stroke-opacity:.96;stroke-linecap:round;pointer-events:none}
.route-core{fill:none;stroke-width:2.3;stroke-dasharray:9 5;stroke-linecap:round;animation:dashFlow 1.6s linear infinite;pointer-events:none}
.route-arrow{stroke:#FFFDF7;stroke-width:2.2;paint-order:stroke;stroke-linejoin:round;pointer-events:none}
.route-origin{fill:#FFFDF7;stroke:#1C1917;stroke-width:2;pointer-events:none}
.route-pill-bg{fill:#FFFDF7;fill-opacity:.96;stroke:#292524;stroke-width:1;pointer-events:none}
.route-pill-txt{font-size:9.5px;font-weight:700;font-family:var(--sans);fill:#1C1917;text-anchor:middle;dominant-baseline:central;pointer-events:none}
.route-group.active .route-halo{stroke:#FEF08A;stroke-width:7.5}
.route-group.active .route-core{stroke:#DC2626 !important;stroke-width:3.3}
.route-group.active .route-arrow{fill:#DC2626 !important;stroke:#FEF08A}
.route-group.active .route-pill-bg{fill:#FEF9C3;stroke:#DC2626;stroke-width:1.4}
@keyframes dashFlow{to{stroke-dashoffset:-28}}

.pin-group{cursor:pointer}
.pin-group:hover .pin-circle,.pin-group.active .pin-circle{transform:scale(1.22)}
.pin-circle{transform-box:fill-box;transform-origin:center;transition:transform .15s ease}
.pin-ring-hi{fill:none;stroke:#FEF08A;stroke-width:3;pointer-events:none}
.pin-pulse{fill:none;stroke:#9B2226;stroke-width:1.8;transform-box:fill-box;transform-origin:center;animation:pinPulse 2s ease-out infinite;pointer-events:none}
@keyframes pinPulse{0%{transform:scale(1);opacity:.9}100%{transform:scale(2.1);opacity:0}}
.pin-label{font-size:9.8px;font-weight:700;fill:#1C1917;font-family:var(--sans);paint-order:stroke;stroke:#FAF7F0;stroke-width:3px;stroke-linejoin:round;pointer-events:none}
.pin-count{font-size:9px;font-weight:700;fill:#fff;font-family:var(--mono);text-anchor:middle;dominant-baseline:central;pointer-events:none}

.map-tooltip{position:absolute;z-index:20;pointer-events:none;background:rgba(28,25,23,.93);color:#F5F0E6;padding:8px 11px;font-size:12px;line-height:1.5;max-width:250px;border:1px solid #9B2226;box-shadow:0 6px 18px rgba(0,0,0,.22)}
.map-tooltip.hidden{display:none}
.overseas-tray{position:absolute;left:10px;bottom:10px;z-index:12;background:rgba(250,247,240,.95);border:1px solid #8F8470;padding:6px 8px;max-width:265px;box-shadow:0 4px 12px rgba(28,25,23,.12)}
.overseas-tray.hidden{display:none}
.overseas-head{font-family:var(--serif);font-size:11.5px;font-weight:700;color:var(--strong);margin-bottom:4px;display:flex;justify-content:space-between;gap:8px}
.overseas-list{display:flex;flex-direction:column;gap:4px}
.ov-chip{appearance:none;text-align:left;border:1px solid var(--line);background:var(--bg);padding:4px 7px;font-size:11.5px;cursor:pointer;font-family:inherit;color:var(--ink)}
.ov-chip:hover{border-color:var(--red);color:var(--red)}

.map-sidebar{display:flex;flex-direction:column;gap:10px}
.side-card{background:var(--card);border:1px solid var(--line);padding:12px 14px}
.side-head{margin:0 0 7px;font-family:var(--serif);font-size:16.5px;display:flex;justify-content:space-between;align-items:baseline;gap:8px;border-bottom:1px solid var(--line);padding-bottom:5px}
.era-summary{margin:0 0 8px;font-size:12.5px;line-height:1.62;color:var(--sub)}
.prop-bar{height:9px;display:flex;overflow:hidden;border:1px solid rgba(28,25,23,.25);background:var(--inset);margin-bottom:7px}
.prop-seg{height:100%;transition:width .4s ease}
.diff-list{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.diff-chip{font-size:11px;padding:2px 6px;background:var(--red-soft);border:1px solid rgba(155,34,38,.28);color:var(--red)}

.ev-filter-bar{display:flex;justify-content:space-between;align-items:center;gap:8px;background:var(--inset);border:1px solid var(--line);padding:5px 9px;font-size:12px;margin-bottom:7px}
.ev-list{display:flex;flex-direction:column;gap:8px;max-height:500px;overflow-y:auto;padding-right:2px}
.ev-card{border:1px solid var(--line);background:var(--bg);padding:9px 11px;transition:border-color .15s ease,background .15s ease;cursor:pointer}
.ev-card:hover,.ev-card.highlighted{border-color:var(--red);background:#FDF9F1}
.ev-card-top{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:3px;font-size:11px}
.ev-cat{font-weight:700;padding:1px 6px;color:#fff}
.ev-place{font-weight:700;color:var(--strong)}
.ev-inferred{color:var(--muted)}
.ev-title{margin:0 0 3px;font-family:var(--serif);font-size:14.5px;line-height:1.35;color:var(--ink)}
.ev-sum{margin:0 0 5px;font-size:12px;line-height:1.56;color:var(--sub)}
.ev-clip{display:block;max-width:100%;max-height:96px;object-fit:contain;border:1px solid var(--line);background:#faf5ea;margin:5px 0}
.ev-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--muted)}
.ev-foot a{color:var(--red);font-weight:700;text-decoration:none}
.ev-foot a:hover{text-decoration:underline}

.map-workbench{display:block}
.mobile-controls-title{display:none;font-family:var(--serif);font-size:15px;font-weight:700;color:var(--ink);padding-bottom:6px;border-bottom:1px solid var(--line)}
.mobile-filter-toggle{display:none;appearance:none;width:100%;border:1px solid var(--line);background:var(--bg);color:var(--sub);padding:4px 9px;font-size:11.5px;font-weight:600;cursor:pointer;font-family:inherit;justify-content:space-between;align-items:center}
@media(max-width:980px){
  .map-grid{grid-template-columns:minmax(0,1fr);margin-top:8px;gap:10px}
  .map-canvas-wrap{max-height:none}
  .ev-list{max-height:none}
  .overseas-tray{position:static;max-width:none;margin-top:8px}
  .side-card-events{order:-1}
}
@media(max-width:720px){
  .map-workbench{display:flex;flex-direction:column}
  .map-grid{order:1}
  .map-controls{order:2;margin-top:12px;padding:10px 12px;gap:8px}
  .mobile-controls-title{display:block}
  .map-mode-tabs{width:100%;display:grid;grid-template-columns:1fr 1fr;gap:5px}
  .mode-btn{padding:5px 6px;font-size:12px;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .tl-stage-pill{display:none}
  .mobile-filter-toggle{display:flex}
  .legend-row{display:none;padding-top:6px}
  .legend-row.open{display:flex}
  .map-toolbar{display:none}
  .map-stage-card{padding:4px}
  .map-canvas-wrap{touch-action:pan-y}
  .map-svg{cursor:default}
  .side-card{padding:10px 12px}
}
`.trim();

/**
 * 构建可嵌入首页或独立页面的「左图右史」交互工作台片段
 */
export function renderMapWorkbench(archive) {
  const daysCount = archive?.daysAsc?.length || 0;
  const featured = archive?.featuredDay || archive?.days?.[0] || null;
  const defaultDayUrl = featured ? `/day/${escapeHtml(featured.date)}/` : '/archive/';

  const html = `
    <div class="map-workbench">
    <section class="map-controls" aria-label="左图右史时间轴与势力筛选">
      <div class="mobile-controls-title">时间轴推演与筛选</div>
      <div class="timeline-row">
        <div class="map-mode-tabs" role="tablist" aria-label="舆图模式切换">
          <button type="button" class="mode-btn active" id="modeDailyBtn" role="tab" aria-selected="true">📰 逐日报纸 (${daysCount}期)</button>
          <button type="button" class="mode-btn" id="modeEraBtn" role="tab" aria-selected="false">⚔️ 北伐推演 (1926–28)</button>
        </div>
        <div class="tl-nav-btns">
          <button type="button" class="tl-btn" id="tlPrev" title="上一节点">←</button>
          <button type="button" class="tl-btn" id="tlPlay" title="自动播放演进">▶ 播放</button>
          <button type="button" class="tl-btn" id="tlNext" title="下一节点">→</button>
        </div>
        <input type="range" class="tl-slider" id="tlSlider" min="0" max="0" value="0" aria-label="历史时间轴滑块" />
        <div class="tl-readout">
          <span class="tl-date" id="tlDateLabel">${featured ? escapeHtml(featured.date) : '载入中…'}</span>
          <span class="tl-stage-pill" id="tlEraLabel">${featured?.minguo_date ? escapeHtml(featured.minguo_date) : '民国15年'}</span>
        </div>
        <a class="tl-day-btn" id="tlDayLink" href="${defaultDayUrl}">阅读本日全报 →</a>
      </div>

      <button type="button" class="mobile-filter-toggle" id="mobileFilterToggle" aria-expanded="false">
        <span>筛选势力与新闻分类</span>
        <span id="mobileFilterArrow">▾</span>
      </button>

      <div class="legend-row" id="mapLegendRow">
        <div class="faction-pills" id="factionPills" aria-label="势力图例筛选"></div>
        <div class="cat-pills" id="catPills" aria-label="新闻分类筛选">
          <button type="button" class="cat-pill active" data-cat="ALL">全部事件</button>
          <button type="button" class="cat-pill" data-cat="军事">军事</button>
          <button type="button" class="cat-pill" data-cat="时政外交">时政外交</button>
          <button type="button" class="cat-pill" data-cat="金融商业">金融商业</button>
          <button type="button" class="cat-pill" data-cat="社会民生">社会民生</button>
        </div>
      </div>
    </section>

    <div class="map-grid" aria-label="左图右史交互舞台">
      <section class="map-stage-card" aria-label="中国时局舆图">
        <div class="map-toolbar">
          <div class="layer-pills map-layers-group">
            <label class="layer-chk"><input type="checkbox" id="chkBaseAreas" checked /> 革命根据地</label>
            <label class="layer-chk"><input type="checkbox" id="chkRoutes" checked /> 调兵/迁徙路线</label>
            <label class="layer-chk"><input type="checkbox" id="chkRail" /> 1926铁路干线</label>
            <label class="layer-chk"><input type="checkbox" id="chkLabels" checked /> 省名标注</label>
          </div>
          <div class="layer-pills">
            <button type="button" class="tl-btn" id="zoomInBtn" title="放大">＋</button>
            <button type="button" class="tl-btn" id="zoomOutBtn" title="缩小">－</button>
            <button type="button" class="tl-btn active" id="viewFocusBtn" title="聚焦北伐与核心战区">主战场</button>
            <button type="button" class="tl-btn" id="viewBasesBtn" title="放大至南方省际山区与县域根据地详图">根据地详图</button>
            <button type="button" class="tl-btn" id="viewFullBtn" title="查看全国完整版图（含新藏与黑龙江）">全国全景</button>
            <button type="button" class="tl-btn" id="exportPngBtn" title="导出当前舆图为PNG">📷 导出舆图</button>
          </div>
        </div>

        <div class="map-canvas-wrap" id="mapCanvasWrap">
          <svg id="chinaMapSvg" class="map-svg" viewBox="0 0 1000 820" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="1926至1928中国军阀割据与每日新闻舆图">
            <defs>
              <pattern id="pat-occupied" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="7" height="7" fill="#C4BCB0" />
                <line x1="0" y1="0" x2="0" y2="7" stroke="#7A7368" stroke-width="2" />
              </pattern>
              <pattern id="pat-ccp" width="6.5" height="6.5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
                <rect width="6.5" height="6.5" fill="#D62828" fill-opacity="0.78" />
                <line x1="0" y1="0" x2="0" y2="6.5" stroke="#9B111E" stroke-width="1.9" />
              </pattern>
              <g id="icon-ccp-emblem">
                <circle cx="0" cy="0" r="6.5" fill="#C81E25" stroke="#FEF3C7" stroke-width="1.2" />
                <circle cx="0" cy="0" r="5.3" fill="none" stroke="#FDE047" stroke-width="0.5" stroke-opacity="0.75" />
                <line x1="-3.0" y1="3.0" x2="1.9" y2="-1.9" stroke="#FDE047" stroke-width="1.1" stroke-linecap="round" />
                <path d="M0.1 -3.3 L2.7 -0.7 L3.7 -2.0 Q3.0 -3.6 1.4 -4.0 Z" fill="#FDE047" />
                <path d="M0.8 -3.6 C-3.3 -2.2 -3.4 1.6 1.5 2.2 L1.3 1.4 C-2.1 1.0 -2.1 -1.4 0.8 -3.6 Z" fill="#FDE047" />
                <line x1="1.3" y1="1.8" x2="3.2" y2="3.3" stroke="#FDE047" stroke-width="1.25" stroke-linecap="round" />
              </g>
            </defs>
            <g id="mapViewport">
              <rect x="0" y="0" width="1000" height="820" fill="#F2EAD9" />
              <g id="layerGraticule" opacity="0.2" stroke="#9D8F78" stroke-width="0.6" stroke-dasharray="3 4"></g>
              <g id="layerProvinces"></g>
              <g id="layerPrefectures"></g>
              <g id="layerRivers"></g>
              <g id="layerDetailRivers"></g>
              <g id="layerBaseAreas"></g>
              <g id="layerMountains"></g>
              <g id="layerDetailTowns"></g>
              <g id="layerRailways"></g>
              <g id="layerScsInset"></g>
              <g id="layerLabels"></g>
              <g id="layerRoutes"></g>
              <g id="layerPins"></g>
            </g>
            <g id="mapCartouche" pointer-events="none">
              <rect x="18" y="18" width="234" height="76" fill="#FAF7F0" fill-opacity="0.93" stroke="#7A6E5A" stroke-width="1.4" />
              <rect x="22" y="22" width="226" height="68" fill="none" stroke="#9B2226" stroke-width="0.8" />
              <text x="135" y="42" text-anchor="middle" font-family="Songti SC, STSong, serif" font-size="15" font-weight="700" fill="#1C1917">民國時局割據輿圖</text>
              <text id="cartoucheDate" x="135" y="62" text-anchor="middle" font-family="monospace" font-size="12" font-weight="700" fill="#9B2226">1926 · 民国15年</text>
              <text id="cartoucheSub" x="135" y="80" text-anchor="middle" font-family="Songti SC, STSong, serif" font-size="11" fill="#57534E">百年前的今天 · bainian.today</text>
            </g>
            <g id="mapCompass" transform="translate(952,58)" pointer-events="none" opacity="0.72">
              <circle cx="0" cy="0" r="20" fill="#FAF7F0" fill-opacity="0.85" stroke="#7A6E5A" stroke-width="1" />
              <polygon points="0,-16 4,-2 0,-5 -4,-2" fill="#9B2226" />
              <polygon points="0,16 4,2 0,5 -4,2" fill="#57534E" />
              <text x="0" y="-22" text-anchor="middle" font-size="10" font-family="Songti SC, serif" font-weight="700" fill="#1C1917">北</text>
            </g>
          </svg>
          <div id="mapTooltip" class="map-tooltip hidden" role="status"></div>
          <div id="overseasTray" class="overseas-tray hidden" aria-label="域外电讯"></div>
        </div>
      </section>

      <aside class="map-sidebar" aria-label="战局与事件简报">
        <section class="side-card side-card-stage">
          <h2 class="side-head">
            <span id="stageTitle">加载中…</span>
          </h2>
          <div id="stageTurning" style="font-size:12px;font-weight:700;color:var(--red);margin-bottom:5px"></div>
          <p class="era-summary" id="stageSummary"></p>
          <div class="prop-bar" id="propBar" title="各派系控制省级行政区比例"></div>
          <div id="stageChanges"></div>
        </section>

        <section class="side-card side-card-events">
          <h2 class="side-head">
            <span id="eventsHeading">当天要闻</span>
            <a id="dayArticleLink" class="nav-link" style="font-size:11.5px;padding:3px 8px" href="${defaultDayUrl}">读当日全报 →</a>
          </h2>
          <div id="cityFilterBar" class="ev-filter-bar" style="display:none">
            <span id="cityFilterLabel"></span>
            <button type="button" class="tl-btn" id="clearCityBtn" style="padding:2px 8px;font-size:11px">显示全部</button>
          </div>
          <div class="ev-list" id="eventsList"></div>
        </section>
      </aside>
    </div>
    </div>
  `;

  const script = `<script>
(function(){
  var CAT_COLORS = {
    '军事': '#9B2226',
    '时政外交': '#2B5B84',
    '金融商业': '#9A6B22',
    '社会民生': '#4A6B4E'
  };

  var VIEW_PRESETS = {
    focus: { zoom: 1.42, panX: -222, panY: -133 },
    bases: { zoom: 2.55, panX: -556, panY: -446 },
    full: { zoom: 1, panX: 0, panY: 0 }
  };

  var state = {
    data: null,
    mode: 'daily',
    dailyIdx: 0,
    eraIdx: 0,
    factionFilter: '',
    catFilter: 'ALL',
    cityFilter: '',
    activeEventId: '',
    showBaseAreas: true,
    showRail: false,
    showRoutes: true,
    showLabels: true,
    playing: false,
    playTimer: null,
    zoom: VIEW_PRESETS.focus.zoom,
    panX: VIEW_PRESETS.focus.panX,
    panY: VIEW_PRESETS.focus.panY,
    viewPreset: 'focus'
  };

  var svg = document.getElementById('chinaMapSvg');
  var viewport = document.getElementById('mapViewport');
  var layerGraticule = document.getElementById('layerGraticule');
  var layerProvinces = document.getElementById('layerProvinces');
  var layerPrefectures = document.getElementById('layerPrefectures');
  var layerRivers = document.getElementById('layerRivers');
  var layerDetailRivers = document.getElementById('layerDetailRivers');
  var layerBaseAreas = document.getElementById('layerBaseAreas');
  var layerMountains = document.getElementById('layerMountains');
  var layerDetailTowns = document.getElementById('layerDetailTowns');
  var layerRailways = document.getElementById('layerRailways');
  var layerScsInset = document.getElementById('layerScsInset');
  var layerLabels = document.getElementById('layerLabels');
  var layerRoutes = document.getElementById('layerRoutes');
  var layerPins = document.getElementById('layerPins');
  var tooltip = document.getElementById('mapTooltip');
  var overseasTray = document.getElementById('overseasTray');

  function el(tag, attrs) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) {
          node.setAttribute(k, String(attrs[k]));
        }
      }
    }
    return node;
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function projectLonLat(lonLat) {
    var p = state.data.geo.projection;
    var rad = Math.PI / 180;
    var theta = p.n * (lonLat[0] * rad - p.lam0);
    var rho = Math.sqrt(Math.max(0, p.C - 2 * p.n * Math.sin(lonLat[1] * rad))) / p.n;
    var rx = rho * Math.sin(theta);
    var ry = -(p.rho0 - rho * Math.cos(theta));
    return [
      Math.round((p.tx + p.scale * rx) * 10) / 10,
      Math.round((p.ty + p.scale * ry) * 10) / 10
    ];
  }

  function getFactionMap() {
    var m = {};
    var list = state.data.factions || [];
    for (var i = 0; i < list.length; i++) m[list[i].id] = list[i];
    return m;
  }

  function getActiveStage() {
    var stages = state.data.stages || [];
    if (state.mode === 'era') {
      return stages[state.eraIdx] || stages[0];
    }
    var day = getActiveDay();
    if (!day) return stages[0];
    for (var i = 0; i < stages.length; i++) {
      if (stages[i].id === day.stage_id) return stages[i];
    }
    return stages[0];
  }

  function getActiveDay() {
    var days = state.data.days || [];
    if (!days.length) return null;
    return days[state.dailyIdx] || days[days.length - 1];
  }

  function buildStaticLayers() {
    var geo = state.data.geo;

    layerGraticule.innerHTML = '';
    for (var lat = 20; lat <= 50; lat += 10) {
      var pts = [];
      for (var lon = 75; lon <= 135; lon += 5) pts.push(projectLonLat([lon, lat]));
      layerGraticule.appendChild(el('path', { d: 'M' + pts.map(function(pt){ return pt[0] + ' ' + pt[1]; }).join('L'), fill: 'none' }));
    }
    for (var lon2 = 80; lon2 <= 130; lon2 += 10) {
      var pts2 = [];
      for (var lat2 = 18; lat2 <= 52; lat2 += 4) pts2.push(projectLonLat([lon2, lat2]));
      layerGraticule.appendChild(el('path', { d: 'M' + pts2.map(function(pt){ return pt[0] + ' ' + pt[1]; }).join('L'), fill: 'none' }));
    }

    layerProvinces.innerHTML = '';
    for (var i = 0; i < geo.provinces.length; i++) {
      var prov = geo.provinces[i];
      var path = el('path', {
        d: prov.d,
        'class': 'prov-path',
        'data-adcode': prov.adcode
      });
      (function(p, node){
        node.addEventListener('mouseenter', function(ev){ showProvTooltip(ev, p); });
        node.addEventListener('mousemove', moveTooltip);
        node.addEventListener('mouseleave', hideTooltip);
        node.addEventListener('click', function(){
          var st = getActiveStage();
          var facId = st.territory[p.adcode];
          if (facId) {
            state.factionFilter = (state.factionFilter === facId) ? '' : facId;
            renderAll();
          }
        });
      })(prov, path);
      layerProvinces.appendChild(path);
    }

    layerRivers.innerHTML = '';
    for (var r = 0; r < (geo.rivers || []).length; r++) {
      layerRivers.appendChild(el('path', { d: geo.rivers[r].d, 'class': 'river-path' }));
    }

    var dg = state.data.detailGeo || {};
    layerPrefectures.innerHTML = '';
    for (var pf = 0; pf < (dg.prefectures || []).length; pf++) {
      layerPrefectures.appendChild(el('path', { d: dg.prefectures[pf].d, 'class': 'pref-path' }));
    }
    layerDetailRivers.innerHTML = '';
    for (var dr = 0; dr < (dg.detailRivers || []).length; dr++) {
      layerDetailRivers.appendChild(el('path', { d: dg.detailRivers[dr].d, 'class': 'detail-river' }));
    }
    layerMountains.innerHTML = '';
    for (var mt = 0; mt < (dg.mountains || []).length; mt++) {
      var mtn = dg.mountains[mt];
      var mtTxt = el('text', { x: mtn.xy[0], y: mtn.xy[1], 'class': 'mtn-label' });
      mtTxt.textContent = '▲ ' + mtn.name;
      layerMountains.appendChild(mtTxt);
    }
    layerDetailTowns.innerHTML = '';
    for (var tw = 0; tw < (dg.detailTowns || []).length; tw++) {
      var town = dg.detailTowns[tw];
      var isRedTown = town.type === 'red_town';
      layerDetailTowns.appendChild(el('circle', {
        cx: town.xy[0],
        cy: town.xy[1],
        r: isRedTown ? 1.85 : 2.1,
        'class': isRedTown ? 'town-dot-red' : 'town-dot-kmt'
      }));
      var twLbl = el('text', {
        x: Math.round((town.xy[0] + 3.2) * 10) / 10,
        y: Math.round((town.xy[1] + 1.8) * 10) / 10,
        'class': 'town-lbl' + (isRedTown ? ' town-lbl-red' : '')
      });
      twLbl.textContent = town.name;
      layerDetailTowns.appendChild(twLbl);
    }

    // 1926 铁路干线（双层套线 + 盒状标签，默认收起以免干扰主体线路）
    layerRailways.innerHTML = '';
    for (var rw = 0; rw < (geo.railways || []).length; rw++) {
      var rail = geo.railways[rw];
      layerRailways.appendChild(el('path', { d: rail.d, 'class': 'rail-halo' }));
      layerRailways.appendChild(el('path', { d: rail.d, 'class': 'rail-core' }));
      if (rail.labelXY) {
        var rwTxt = rail.name;
        var rwW = rwTxt.length * 10 + 8;
        layerRailways.appendChild(el('rect', {
          x: rail.labelXY[0] - rwW / 2, y: rail.labelXY[1] - 13,
          width: rwW, height: 14, rx: 2.5, 'class': 'rail-label-bg'
        }));
        var rt = el('text', { x: rail.labelXY[0], y: rail.labelXY[1] - 6, 'class': 'rail-label' });
        rt.textContent = rwTxt;
        layerRailways.appendChild(rt);
      }
    }

    layerScsInset.innerHTML = '';
    if (geo.scsInset) {
      var b = geo.scsInset.box;
      layerScsInset.appendChild(el('rect', {
        x: b.x, y: b.y, width: b.w, height: b.h,
        fill: '#EAE0CC', stroke: '#7A6E5A', 'stroke-width': 1.2
      }));
      for (var dIdx = 0; dIdx < geo.scsInset.decorPaths.length; dIdx++) {
        layerScsInset.appendChild(el('path', {
          d: geo.scsInset.decorPaths[dIdx],
          fill: 'none', stroke: '#7A6E5A', 'stroke-width': 1.1, 'stroke-dasharray': '4 3'
        }));
      }
      for (var iIdx = 0; iIdx < geo.scsInset.islandPaths.length; iIdx++) {
        layerScsInset.appendChild(el('path', {
          d: geo.scsInset.islandPaths[iIdx],
          fill: '#1B52A4', stroke: '#0D2F66', 'stroke-width': 0.5
        }));
      }
      var scsTxt = el('text', {
        x: b.x + b.w / 2, y: b.y + b.h - 8,
        'text-anchor': 'middle', 'font-size': 9.5, 'font-family': 'Songti SC, serif', fill: '#57534E'
      });
      scsTxt.textContent = '南海诸岛';
      layerScsInset.appendChild(scsTxt);
    }

    layerLabels.innerHTML = '';
    for (var j = 0; j < geo.provinces.length; j++) {
      var pv = geo.provinces[j];
      if (!pv.shortName) continue;
      var lb = el('text', {
        x: pv.labelXY[0], y: pv.labelXY[1],
        'class': 'prov-label'
      });
      lb.textContent = pv.shortName;
      layerLabels.appendChild(lb);
    }
  }

  function showProvTooltip(ev, prov) {
    var st = getActiveStage();
    var fmap = getFactionMap();
    var facId = st.territory[prov.adcode];
    var fac = fmap[facId] || { name: '未知', leader: '' };
    var ch = null;
    for (var i = 0; i < (st.changedProvinces || []).length; i++) {
      if (st.changedProvinces[i].adcode === prov.adcode) ch = st.changedProvinces[i];
    }
    var html = '<strong>' + escHtml(prov.histName) + '</strong> <span style="opacity:.7">(' + escHtml(prov.modernName) + ')</span><br/>';
    html += '势力：<span style="color:#FDE68A">' + escHtml(fac.name) + '</span>';
    if (fac.leader) html += '<br/>代表：' + escHtml(fac.leader);
    if (fac.desc) html += '<br/><span style="opacity:.82;font-size:11px">' + escHtml(fac.desc) + '</span>';
    if (ch) html += '<br/><span style="color:#FCA5A5">本阶段易手：' + escHtml(ch.note) + '</span>';
    tooltip.innerHTML = html;
    tooltip.classList.remove('hidden');
    moveTooltip(ev);
  }

  function moveTooltip(ev) {
    var wrap = document.getElementById('mapCanvasWrap').getBoundingClientRect();
    var x = ev.clientX - wrap.left + 14;
    var y = ev.clientY - wrap.top + 14;
    if (x + 230 > wrap.width) x = Math.max(8, x - 245);
    if (y + 100 > wrap.height) y = Math.max(8, y - 105);
    tooltip.style.left = x + 'px';
    tooltip.style.top = y + 'px';
  }

  function hideTooltip() {
    tooltip.classList.add('hidden');
  }

  function renderTerritory() {
    var stage = getActiveStage();
    var fmap = getFactionMap();
    var changedSet = {};
    for (var i = 0; i < (stage.changedProvinces || []).length; i++) {
      changedSet[stage.changedProvinces[i].adcode] = true;
    }

    var counts = {};
    var paths = layerProvinces.querySelectorAll('.prov-path');
    for (var j = 0; j < paths.length; j++) {
      var pNode = paths[j];
      var ad = pNode.getAttribute('data-adcode');
      var facId = stage.territory[ad];
      counts[facId] = (counts[facId] || 0) + 1;
      var fac = fmap[facId];
      var fillVal = fac ? (fac.pattern === 'hatch' ? 'url(#pat-occupied)' : fac.color) : '#D6CEBE';
      pNode.setAttribute('fill', fillVal);

      if (changedSet[ad]) pNode.classList.add('changed');
      else pNode.classList.remove('changed');

      if (state.factionFilter && facId !== state.factionFilter) pNode.classList.add('dimmed');
      else pNode.classList.remove('dimmed');
    }

    var baseCounts = {};
    var stageBases = stage.baseAreas || [];
    for (var bi = 0; bi < stageBases.length; bi++) {
      var bfId = stageBases[bi].faction || 'ccp';
      baseCounts[bfId] = (baseCounts[bfId] || 0) + 1;
    }

    var pillsHtml = '<button type="button" class="fac-pill ' + (!state.factionFilter ? 'active' : '') + '" data-fac="">全部势力</button>';
    var factions = state.data.factions || [];
    for (var k = 0; k < factions.length; k++) {
      var f = factions[k];
      var cnt = counts[f.id] || 0;
      var bCnt = baseCounts[f.id] || 0;
      if (!cnt && !bCnt) continue;
      var cntText = cnt ? String(cnt) : (bCnt + '处');
      var swatchHtml = f.pattern === 'ccp'
        ? '<svg width="13" height="13" viewBox="-7.5 -7.5 15 15" style="flex-shrink:0" aria-hidden="true"><use href="#icon-ccp-emblem"/></svg>'
        : '<span class="fac-swatch" style="' + (f.pattern === 'hatch'
          ? 'background:repeating-linear-gradient(45deg,#C4BCB0 0 3px,#7A7368 3px 5px)'
          : 'background:' + escHtml(f.color)) + '"></span>';
      pillsHtml += '<button type="button" class="fac-pill ' + (state.factionFilter === f.id ? 'active' : '') + '" data-fac="' + escHtml(f.id) + '" title="' + escHtml(f.name + (f.desc ? '：' + f.desc : '')) + '">' +
        swatchHtml +
        '<span>' + escHtml(f.shortName) + '</span>' +
        (f.legendNote ? '<span class="fac-note">' + escHtml(f.legendNote) + '</span>' : '') +
        '<span class="fac-cnt">' + escHtml(cntText) + '</span>' +
      '</button>';
    }
    var pillsBox = document.getElementById('factionPills');
    pillsBox.innerHTML = pillsHtml;
    var btns = pillsBox.querySelectorAll('.fac-pill');
    for (var b = 0; b < btns.length; b++) {
      btns[b].addEventListener('click', function(){
        var fid = this.getAttribute('data-fac') || '';
        state.factionFilter = (state.factionFilter === fid) ? '' : fid;
        renderAll();
      });
    }

    var totalProv = 34;
    var propHtml = '';
    for (var m = 0; m < factions.length; m++) {
      var fm = factions[m];
      var c = counts[fm.id] || 0;
      if (!c) continue;
      var pct = ((c / totalProv) * 100).toFixed(1);
      propHtml += '<div class="prop-seg" style="width:' + pct + '%;background:' + escHtml(fm.color) + '" title="' + escHtml(fm.name) + '：' + c + ' 省区"></div>';
    }
    document.getElementById('propBar').innerHTML = propHtml;
    document.getElementById('stageTitle').textContent = stage.title;
    document.getElementById('stageTurning').textContent = stage.turningPoint ? ('关键转折：' + stage.turningPoint) : '';
    document.getElementById('stageSummary').textContent = stage.summary || '';

    var changesHtml = '';
    if (state.factionFilter && fmap[state.factionFilter]) {
      var selFac = fmap[state.factionFilter];
      changesHtml += '<div style="margin:5px 0 7px;padding:7px 9px;background:var(--inset);border-left:3px solid ' + escHtml(selFac.color) + ';font-size:11.5px;line-height:1.5">' +
        '<strong>' + escHtml(selFac.name) + '</strong>' +
        (selFac.leader ? ' <span style="color:var(--muted)">(' + escHtml(selFac.leader) + ')</span>' : '') +
        (selFac.desc ? '<div style="color:var(--sub);margin-top:2px">' + escHtml(selFac.desc) + '</div>' : '') +
      '</div>';
    }
    if (stage.changedProvinces && stage.changedProvinces.length) {
      changesHtml += '<div style="font-size:11.5px;font-weight:700;color:var(--strong)">本阶段版图易手：</div><div class="diff-list">';
      for (var ci = 0; ci < stage.changedProvinces.length; ci++) {
        var cp = stage.changedProvinces[ci];
        var fromF = fmap[cp.from] ? fmap[cp.from].shortName : cp.from;
        var toF = fmap[cp.to] ? fmap[cp.to].shortName : cp.to;
        changesHtml += '<span class="diff-chip" title="' + escHtml(cp.note) + '">' + escHtml(cp.name) + '：' + escHtml(fromF) + '→' + escHtml(toF) + '</span>';
      }
      changesHtml += '</div>';
    }
    if (stageBases.length) {
      changesHtml += '<div style="font-size:11.5px;font-weight:700;color:#991B1B;margin-top:7px;display:flex;align-items:center;justify-content:space-between;gap:6px"><span>☭ 工农革命根据地（局部割据 · ' + stageBases.length + '处）</span><button type="button" class="tl-btn" id="jumpBasesDetailBtn" style="padding:2px 7px;font-size:11px">🔍 查看详图</button></div><div class="diff-list">';
      for (var bci = 0; bci < stageBases.length; bci++) {
        var baItem = stageBases[bci];
        var bFac = baItem.faction || 'ccp';
        changesHtml += '<button type="button" class="base-chip ' + (state.factionFilter === bFac ? 'active' : '') + '" data-base-id="' + escHtml(baItem.id) + '" data-faction="' + escHtml(bFac) + '" title="' + escHtml(baItem.summary || baItem.region) + '">☭ ' + escHtml(baItem.shortLabel || baItem.name) + ' (' + escHtml(baItem.region) + ')</button>';
      }
      changesHtml += '</div>';
    }
    var changesEl = document.getElementById('stageChanges');
    changesEl.innerHTML = changesHtml;
    var jumpDetailBtn = document.getElementById('jumpBasesDetailBtn');
    if (jumpDetailBtn) {
      jumpDetailBtn.addEventListener('click', function(){ setViewPreset('bases'); });
    }
    var baseChips = changesEl.querySelectorAll('.base-chip');
    for (var bIdx = 0; bIdx < baseChips.length; bIdx++) {
      (function(chip){
        var bId = chip.getAttribute('data-base-id') || '';
        var bFac = chip.getAttribute('data-faction') || 'ccp';
        chip.addEventListener('mouseenter', function(){ highlightBaseArea(bId); });
        chip.addEventListener('mouseleave', function(){ highlightBaseArea(''); });
        chip.addEventListener('click', function(){
          state.factionFilter = (state.factionFilter === bFac) ? '' : bFac;
          renderAll();
        });
      })(baseChips[bIdx]);
    }
  }

  function showBaseAreaTooltip(ev, ba) {
    var fmap = getFactionMap();
    var fac = fmap[ba.faction || 'ccp'] || { name: '工农革命根据地' };
    var html = '<strong>☭ ' + escHtml(ba.name) + '</strong> <span style="opacity:.78">(' + escHtml(ba.region) + ')</span><br/>';
    html += '势力：<span style="color:#FDE047">' + escHtml(fac.name) + '</span>';
    if (ba.established) html += '<br/>创立：' + escHtml(ba.established);
    if (ba.leaders) html += '<br/>领导：' + escHtml(ba.leaders);
    if (ba.summary) html += '<br/><span style="opacity:.85;font-size:11px">' + escHtml(ba.summary) + '</span>';
    tooltip.innerHTML = html;
    tooltip.classList.remove('hidden');
    moveTooltip(ev);
  }

  function highlightBaseArea(baseId) {
    var groups = layerBaseAreas.querySelectorAll('.base-area-group');
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      var gId = g.getAttribute('data-base-id') || '';
      var gFac = g.getAttribute('data-faction') || 'ccp';
      if (baseId) {
        if (gId === baseId) {
          g.classList.add('active');
          g.classList.remove('dimmed');
          layerBaseAreas.appendChild(g);
        } else {
          g.classList.remove('active');
          g.classList.add('dimmed');
        }
      } else {
        g.classList.toggle('active', Boolean(state.factionFilter && state.factionFilter === gFac));
        g.classList.toggle('dimmed', Boolean(state.factionFilter && state.factionFilter !== gFac));
      }
    }
  }

  function renderBaseAreas() {
    layerBaseAreas.innerHTML = '';
    var stage = getActiveStage();
    var bases = stage.baseAreas || [];
    var basePolys = (state.data.detailGeo && state.data.detailGeo.basePolygons) || {};
    var emblemScale = state.zoom >= 1.85 ? 0.65 : 0.92;
    for (var i = 0; i < bases.length; i++) {
      var ba = bases[i];
      var geoEntry = ba.geoId ? basePolys[ba.geoId] : null;
      var d = '';
      if (geoEntry && geoEntry.d) {
        d = geoEntry.d;
      } else if (ba.polygon && ba.polygon.length) {
        var pts = [];
        for (var p = 0; p < ba.polygon.length; p++) {
          pts.push(projectLonLat(ba.polygon[p]));
        }
        d = 'M' + pts.map(function(pt){ return pt[0] + ' ' + pt[1]; }).join('L') + 'Z';
      }
      if (!d) continue;
      var facId = ba.faction || 'ccp';
      var cxy = projectLonLat(ba.center || (ba.polygon && ba.polygon[0]) || [114.17, 26.57]);
      var off = ba.labelOffset || [0, 14];
      var cls = 'base-area-group';
      if (state.factionFilter && state.factionFilter !== facId) cls += ' dimmed';
      else if (state.factionFilter === facId) cls += ' active';

      var g = el('g', {
        'class': cls,
        'data-base-id': ba.id,
        'data-faction': facId
      });
      g.appendChild(el('path', { d: d, 'class': 'base-halo' }));
      g.appendChild(el('path', { d: d, 'class': 'base-poly', fill: 'url(#pat-ccp)' }));
      if (geoEntry && geoEntry.counties) {
        for (var cIdx = 0; cIdx < geoEntry.counties.length; cIdx++) {
          g.appendChild(el('path', { d: geoEntry.counties[cIdx].d, 'class': 'base-county-seam' }));
        }
      }
      g.appendChild(el('use', {
        href: '#icon-ccp-emblem',
        'class': 'base-emblem',
        'data-cx': cxy[0],
        'data-cy': cxy[1],
        transform: 'translate(' + cxy[0] + ',' + cxy[1] + ') scale(' + emblemScale + ')'
      }));
      var lbl = el('text', {
        x: Math.round((cxy[0] + off[0]) * 10) / 10,
        y: Math.round((cxy[1] + off[1]) * 10) / 10,
        'class': 'base-label'
      });
      lbl.textContent = ba.shortLabel || ba.name;
      g.appendChild(lbl);

      (function(item, fId){
        g.addEventListener('mouseenter', function(ev){ showBaseAreaTooltip(ev, item); });
        g.addEventListener('mousemove', moveTooltip);
        g.addEventListener('mouseleave', hideTooltip);
        g.addEventListener('click', function(ev){
          ev.stopPropagation();
          state.factionFilter = (state.factionFilter === fId) ? '' : fId;
          renderAll();
        });
      })(ba, facId);

      layerBaseAreas.appendChild(g);
    }
  }

  function curvedRouteGeom(a, b, bend) {
    var mx = (a[0] + b[0]) / 2;
    var my = (a[1] + b[1]) / 2;
    var dx = b[0] - a[0];
    var dy = b[1] - a[1];
    var len = Math.hypot(dx, dy) || 1;
    var nx = -dy / len;
    var ny = dx / len;
    var offset = Math.min(46, Math.max(18, len * (bend || 0.24)));
    var cx = Math.round((mx + nx * offset) * 10) / 10;
    var cy = Math.round((my + ny * offset) * 10) / 10;

    // 终点切线角度，并将箭头尖端沿反方向回退 9px，避开城市圆点
    var tx = b[0] - cx;
    var ty = b[1] - cy;
    var tLen = Math.hypot(tx, ty) || 1;
    var ux = tx / tLen;
    var uy = ty / tLen;
    var tipX = Math.round((b[0] - ux * 9) * 10) / 10;
    var tipY = Math.round((b[1] - uy * 9) * 10) / 10;
    var angleDeg = Math.round((Math.atan2(uy, ux) * 180 / Math.PI) * 10) / 10;

    // 标签放在曲线中点外侧 14px，避免压在虚线上
    var midX = (a[0] + 2 * cx + b[0]) / 4;
    var midY = (a[1] + 2 * cy + b[1]) / 4;
    var lblX = Math.round((midX + nx * 13) * 10) / 10;
    var lblY = Math.round((midY + ny * 13) * 10) / 10;

    return {
      d: 'M' + a[0] + ' ' + a[1] + ' Q' + cx + ' ' + cy + ' ' + tipX + ' ' + tipY,
      tip: [tipX, tipY],
      angleDeg: angleDeg,
      labelXY: [lblX, lblY]
    };
  }

  function appendCasedRoute(opts) {
    var g = el('g', {
      'class': 'route-group',
      'data-route-id': opts.id || '',
      'data-event-id': opts.eventId || ''
    });
    var geom = curvedRouteGeom(opts.a, opts.b, opts.bend || 0.24);
    g.appendChild(el('path', { d: geom.d, 'class': 'route-halo' }));
    g.appendChild(el('path', { d: geom.d, 'class': 'route-core', stroke: opts.color || '#1C1917' }));
    g.appendChild(el('circle', { cx: opts.a[0], cy: opts.a[1], r: 4.0, 'class': 'route-origin' }));
    g.appendChild(el('polygon', {
      points: '0,-4.8 10,0 0,4.8 2,0',
      fill: opts.color || '#1C1917',
      'class': 'route-arrow',
      transform: 'translate(' + geom.tip[0] + ',' + geom.tip[1] + ') rotate(' + geom.angleDeg + ')'
    }));

    var txt = opts.label || '';
    if (txt) {
      var pillW = Math.max(46, txt.length * 10.5 + 12);
      var lx = Math.max(36, Math.min(964, geom.labelXY[0]));
      var ly = Math.max(16, Math.min(804, geom.labelXY[1]));
      var pillScale = state.zoom >= 1.85 ? 0.58 : 1;
      var pg = el('g', {
        'class': 'route-pill',
        'data-lx': lx,
        'data-ly': ly,
        transform: pillScale === 1 ? '' : ('translate(' + (lx * (1 - pillScale)).toFixed(1) + ',' + (ly * (1 - pillScale)).toFixed(1) + ') scale(' + pillScale + ')')
      });
      pg.appendChild(el('rect', {
        x: Math.round((lx - pillW / 2) * 10) / 10,
        y: Math.round((ly - 8.5) * 10) / 10,
        width: pillW,
        height: 17,
        rx: 3.5,
        'class': 'route-pill-bg'
      }));
      var t = el('text', { x: lx, y: ly + 0.5, 'class': 'route-pill-txt' });
      t.textContent = txt;
      pg.appendChild(t);
      g.appendChild(pg);
    }

    layerRoutes.appendChild(g);
  }

  function highlightMapForEvent(evId, placeName) {
    var routes = layerRoutes.querySelectorAll('.route-group');
    var hasMatchedRoute = false;
    if (evId) {
      for (var i = 0; i < routes.length; i++) {
        if (routes[i].getAttribute('data-event-id') === evId) {
          hasMatchedRoute = true;
          break;
        }
      }
    }
    for (var j = 0; j < routes.length; j++) {
      var r = routes[j];
      var match = evId && r.getAttribute('data-event-id') === evId;
      if (!evId) {
        r.classList.remove('active', 'dimmed');
      } else if (match) {
        r.classList.add('active');
        r.classList.remove('dimmed');
        layerRoutes.appendChild(r);
      } else if (hasMatchedRoute) {
        r.classList.remove('active');
        r.classList.add('dimmed');
      } else {
        r.classList.remove('active', 'dimmed');
      }
    }

    var pins = layerPins.querySelectorAll('.pin-group');
    for (var p = 0; p < pins.length; p++) {
      var pg = pins[p];
      if (placeName && pg.getAttribute('data-place') === placeName) {
        pg.classList.add('active');
        layerPins.appendChild(pg);
      } else {
        pg.classList.remove('active');
      }
    }
  }

  function renderRoutesAndPins() {
    layerRoutes.innerHTML = '';
    layerPins.innerHTML = '';

    var stage = getActiveStage();
    var fmap = getFactionMap();
    var day = getActiveDay();

    if (state.showRoutes) {
      if (state.mode === 'era') {
        var fronts = stage.frontlines || [];
        for (var i = 0; i < fronts.length; i++) {
          var fl = fronts[i];
          var facCol = (fmap[fl.faction] && fmap[fl.faction].stroke) || '#1C1917';
          appendCasedRoute({
            id: 'front_' + i,
            eventId: '',
            a: projectLonLat(fl.from),
            b: projectLonLat(fl.to),
            bend: 0.22 + (i % 2) * 0.08,
            color: facCol,
            label: fl.label
          });
        }
      } else if (day && day.routes) {
        for (var j = 0; j < day.routes.length; j++) {
          var r = day.routes[j];
          if (state.catFilter !== 'ALL' && r.category !== state.catFilter) continue;
          appendCasedRoute({
            id: r.id,
            eventId: r.eventId || '',
            a: projectLonLat(r.fromLonLat),
            b: projectLonLat(r.toLonLat),
            bend: 0.24 + (j % 2) * 0.09,
            color: '#1C1917',
            label: r.fromName + ' → ' + r.toName
          });
        }
      }
    }

    var rawEvents = [];
    if (state.mode === 'era') {
      var miles = stage.milestones || [];
      var baseCenters = (stage.baseAreas || []).map(function(b){ return projectLonLat(b.center || [0, 0]); });
      for (var m = 0; m < miles.length; m++) {
        var ml = miles[m];
        if (ml.faction === 'ccp' && ml.lonLat) {
          var mxy = projectLonLat(ml.lonLat);
          var overlapsEmblem = false;
          for (var bc = 0; bc < baseCenters.length; bc++) {
            if (Math.hypot(baseCenters[bc][0] - mxy[0], baseCenters[bc][1] - mxy[1]) < 8) {
              overlapsEmblem = true;
              break;
            }
          }
          if (overlapsEmblem) continue;
        }
        rawEvents.push({
          id: 'ms_' + m,
          title: ml.title,
          summary: ml.summary,
          place: ml.place,
          lonLat: ml.lonLat,
          category: ml.category || '军事',
          faction: ml.faction || '',
          isHeadline: m === 0,
          sources: []
        });
      }
    } else if (day) {
      for (var e = 0; e < (day.events || []).length; e++) {
        var evItem = day.events[e];
        if (state.catFilter !== 'ALL' && evItem.category !== state.catFilter) continue;
        if (state.factionFilter && evItem.faction && evItem.faction !== state.factionFilter) continue;
        rawEvents.push(evItem);
      }
    }

    var clusters = [];
    for (var idx = 0; idx < rawEvents.length; idx++) {
      var item = rawEvents[idx];
      var xy = projectLonLat(item.lonLat);
      var target = null;
      for (var c = 0; c < clusters.length; c++) {
        if (clusters[c].place === item.place || Math.hypot(clusters[c].xy[0] - xy[0], clusters[c].xy[1] - xy[1]) < 12) {
          target = clusters[c];
          break;
        }
      }
      if (!target) {
        target = { place: item.place, xy: xy, items: [] };
        clusters.push(target);
      }
      target.items.push(item);
    }

    for (var ci = 0; ci < clusters.length; ci++) {
      var cl = clusters[ci];
      var top = cl.items[0];
      var color = CAT_COLORS[top.category] || '#9B2226';
      var isSelectedCity = state.cityFilter && state.cityFilter === cl.place;
      var g = el('g', {
        'class': 'pin-group' + (isSelectedCity ? ' active' : ''),
        'data-place': cl.place,
        transform: 'translate(' + cl.xy[0] + ',' + cl.xy[1] + ')'
      });

      if (top.isHeadline || isSelectedCity) {
        layerRoutes.appendChild(el('circle', { cx: cl.xy[0], cy: cl.xy[1], r: 9, 'class': 'pin-pulse' }));
      }
      g.appendChild(el('circle', { cx: 0, cy: 0, r: 14, fill: 'transparent' }));
      g.appendChild(el('circle', {
        cx: 0, cy: 0,
        r: cl.items.length > 1 ? 8.5 : 6.5,
        fill: color,
        stroke: isSelectedCity ? '#FDE68A' : '#FAF7F0',
        'stroke-width': isSelectedCity ? 2.5 : 1.8,
        'class': 'pin-circle'
      }));
      if (cl.items.length > 1) {
        var cntTxt = el('text', { x: 0, y: 0.4, 'class': 'pin-count' });
        cntTxt.textContent = String(cl.items.length);
        g.appendChild(cntTxt);
      }
      var lbTxt = el('text', { x: 11, y: 3.5, 'class': 'pin-label' });
      lbTxt.textContent = cl.place;
      g.appendChild(lbTxt);

      (function(cluster){
        g.addEventListener('click', function(ev){
          ev.stopPropagation();
          state.activeEventId = '';
          state.cityFilter = (state.cityFilter === cluster.place) ? '' : cluster.place;
          renderEventsSidebar();
          renderRoutesAndPins();
        });
        g.addEventListener('mouseenter', function(ev){
          var html = '<strong>' + escHtml(cluster.place) + '</strong>（' + cluster.items.length + ' 则）<br/>' +
            cluster.items.slice(0, 3).map(function(x){ return '• ' + escHtml(x.title); }).join('<br/>');
          tooltip.innerHTML = html;
          tooltip.classList.remove('hidden');
          moveTooltip(ev);
        });
        g.addEventListener('mousemove', moveTooltip);
        g.addEventListener('mouseleave', hideTooltip);
      })(cl);

      layerPins.appendChild(g);
    }

    if (state.mode === 'daily' && day && day.overseas_events && day.overseas_events.length) {
      var ovHtml = '<div class="overseas-head"><span>🌐 域外电讯 (' + day.overseas_events.length + ')</span></div><div class="overseas-list">';
      for (var o = 0; o < day.overseas_events.length; o++) {
        var ov = day.overseas_events[o];
        ovHtml += '<button type="button" class="ov-chip" data-ov-id="' + escHtml(ov.id) + '"><strong>' + escHtml(ov.place) + '</strong> · ' + escHtml(ov.title) + '</button>';
      }
      ovHtml += '</div>';
      overseasTray.innerHTML = ovHtml;
      overseasTray.classList.remove('hidden');
      var ovBtns = overseasTray.querySelectorAll('.ov-chip');
      for (var ob = 0; ob < ovBtns.length; ob++) {
        ovBtns[ob].addEventListener('click', function(){
          var ovId = this.getAttribute('data-ov-id');
          var card = document.querySelector('[data-ev-id="' + ovId + '"]');
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('highlighted');
          }
        });
      }
    } else {
      overseasTray.classList.add('hidden');
    }

    if (state.activeEventId) {
      highlightMapForEvent(state.activeEventId, '');
    }
  }

  function renderEventsSidebar() {
    var stage = getActiveStage();
    var fmap = getFactionMap();
    var day = getActiveDay();
    var listEl = document.getElementById('eventsList');
    var linkEl = document.getElementById('dayArticleLink');
    var headingEl = document.getElementById('eventsHeading');
    var filterBar = document.getElementById('cityFilterBar');

    if (state.cityFilter) {
      filterBar.style.display = 'flex';
      document.getElementById('cityFilterLabel').textContent = '已选地点：' + state.cityFilter;
    } else {
      filterBar.style.display = 'none';
    }

    if (state.mode === 'era') {
      headingEl.textContent = '本阶段历史大事件';
      var linkedDay = null;
      for (var d = 0; d < state.data.days.length; d++) {
        if (state.data.days[d].date >= stage.date) { linkedDay = state.data.days[d]; break; }
      }
      if (linkedDay) {
        linkEl.href = linkedDay.article_url;
        linkEl.textContent = '查看相近日期报纸 (' + linkedDay.date + ') →';
        linkEl.style.display = '';
      } else {
        linkEl.style.display = 'none';
      }

      var miles = stage.milestones || [];
      var mHtml = '';
      for (var i = 0; i < miles.length; i++) {
        var ml = miles[i];
        if (state.cityFilter && ml.place !== state.cityFilter) continue;
        var col = CAT_COLORS[ml.category] || '#9B2226';
        mHtml += '<article class="ev-card" data-place="' + escHtml(ml.place) + '">' +
          '<div class="ev-card-top">' +
            '<span class="ev-cat" style="background:' + col + '">' + escHtml(ml.category || '史事') + '</span>' +
            '<span class="ev-place">📍 ' + escHtml(ml.place) + '</span>' +
          '</div>' +
          '<h3 class="ev-title">' + escHtml(ml.title) + '</h3>' +
          '<p class="ev-sum">' + escHtml(ml.summary) + '</p>' +
        '</article>';
      }
      listEl.innerHTML = mHtml || '<p style="font-size:13px;color:var(--muted)">暂无筛选条件下的事件。</p>';
      bindSidebarCardEvents();
      return;
    }

    if (!day) {
      listEl.innerHTML = '<p>暂无归档日报。</p>';
      return;
    }

    headingEl.textContent = day.date + ' 当天要闻';
    linkEl.href = day.article_url;
    linkEl.textContent = '阅读当日全报 →';
    linkEl.style.display = '';

    var cardsHtml = '';
    var events = day.events || [];
    for (var j = 0; j < events.length; j++) {
      var ev = events[j];
      if (state.catFilter !== 'ALL' && ev.category !== state.catFilter) continue;
      if (state.factionFilter && ev.faction && ev.faction !== state.factionFilter) continue;
      if (state.cityFilter && ev.place !== state.cityFilter) continue;

      var cColor = CAT_COLORS[ev.category] || '#9B2226';
      var facBadge = ev.faction && fmap[ev.faction]
        ? '<span style="padding:1px 6px;border:1px solid ' + escHtml(fmap[ev.faction].color) + ';color:' + escHtml(fmap[ev.faction].color) + '">' + escHtml(fmap[ev.faction].shortName) + '</span>'
        : '';
      var srcText = (ev.sources || []).map(function(s){ return '《' + s.paper_name + '》' + s.edition; }).join(' ');

      cardsHtml += '<article class="ev-card ' + ((state.cityFilter === ev.place || state.activeEventId === ev.id) ? 'highlighted' : '') + '" data-ev-id="' + escHtml(ev.id) + '" data-place="' + escHtml(ev.place) + '">' +
        '<div class="ev-card-top">' +
          '<span class="ev-cat" style="background:' + cColor + '">' + escHtml(ev.category) + '</span>' +
          '<span class="ev-place">📍 ' + escHtml(ev.place) + '</span>' +
          (ev.locationInferred ? '<span class="ev-inferred">(报馆所在地)</span>' : '') +
          (ev.routeFrom && ev.routeTo ? '<span style="color:var(--red);font-weight:700">(' + escHtml(ev.routeFrom) + '→' + escHtml(ev.routeTo) + ')</span>' : '') +
          facBadge +
        '</div>' +
        '<h3 class="ev-title">' + escHtml(ev.title) + '</h3>' +
        '<p class="ev-sum">' + escHtml(ev.summary) + '</p>' +
        (ev.clip_url ? '<img class="ev-clip" src="' + escHtml(ev.clip_url) + '" alt="' + escHtml(ev.title) + '" loading="lazy" decoding="async" />' : '') +
        '<div class="ev-foot"><span>' + escHtml(srcText || day.paper_names.map(function(n){return '《'+n+'》';}).join(' ')) + '</span>' +
          '<a href="' + escHtml(day.article_url) + '">查看原版影印 →</a></div>' +
      '</article>';
    }

    var ovEvents = (!state.cityFilter && !state.factionFilter) ? (day.overseas_events || []) : [];
    for (var k = 0; k < ovEvents.length; k++) {
      var ov = ovEvents[k];
      if (state.catFilter !== 'ALL' && ov.category !== state.catFilter) continue;
      cardsHtml += '<article class="ev-card" data-ev-id="' + escHtml(ov.id) + '">' +
        '<div class="ev-card-top">' +
          '<span class="ev-cat" style="background:#2B5B84">域外电讯</span>' +
          '<span class="ev-place">🌐 ' + escHtml(ov.place) + ' (' + escHtml(ov.region) + ')</span>' +
        '</div>' +
        '<h3 class="ev-title">' + escHtml(ov.title) + '</h3>' +
        '<p class="ev-sum">' + escHtml(ov.summary) + '</p>' +
        '<div class="ev-foot"><span>' + escHtml((ov.sources || []).join(' ')) + '</span>' +
          '<a href="' + escHtml(day.article_url) + '">查看原版影印 →</a></div>' +
      '</article>';
    }

    listEl.innerHTML = cardsHtml || '<p style="font-size:13px;color:var(--muted)">当前筛选条件下暂无事件，可点击“全部事件”或“显示全部”。</p>';
    bindSidebarCardEvents();
  }

  function bindSidebarCardEvents() {
    var cards = document.querySelectorAll('#eventsList .ev-card');
    for (var i = 0; i < cards.length; i++) {
      (function(card){
        var evId = card.getAttribute('data-ev-id') || '';
        var place = card.getAttribute('data-place') || '';
        card.addEventListener('mouseenter', function(){
          highlightMapForEvent(evId, place);
        });
        card.addEventListener('mouseleave', function(){
          if (state.activeEventId) {
            highlightMapForEvent(state.activeEventId, '');
          } else {
            highlightMapForEvent('', '');
          }
        });
        card.addEventListener('click', function(ev){
          if (ev.target && ev.target.closest && ev.target.closest('a')) return;
          state.activeEventId = (state.activeEventId === evId) ? '' : evId;
          var all = document.querySelectorAll('#eventsList .ev-card');
          for (var j = 0; j < all.length; j++) {
            all[j].classList.toggle('highlighted', Boolean(state.activeEventId && all[j].getAttribute('data-ev-id') === state.activeEventId));
          }
          highlightMapForEvent(state.activeEventId, state.activeEventId ? place : '');
        });
      })(cards[i]);
    }
  }

  function renderTimelineHeader() {
    var slider = document.getElementById('tlSlider');
    var prevBtn = document.getElementById('tlPrev');
    var nextBtn = document.getElementById('tlNext');
    var dateLbl = document.getElementById('tlDateLabel');
    var eraLbl = document.getElementById('tlEraLabel');
    var dayBtn = document.getElementById('tlDayLink');
    var cDate = document.getElementById('cartoucheDate');
    var cSub = document.getElementById('cartoucheSub');

    if (state.mode === 'era') {
      var stages = state.data.stages || [];
      slider.max = String(Math.max(0, stages.length - 1));
      slider.value = String(state.eraIdx);
      prevBtn.disabled = state.eraIdx <= 0;
      nextBtn.disabled = state.eraIdx >= stages.length - 1;
      var st = getActiveStage();
      dateLbl.textContent = st.date;
      eraLbl.textContent = st.minguo + ' · ' + st.title;
      cDate.textContent = st.date + ' · ' + st.minguo;
      cSub.textContent = st.turningPoint || st.title;
      var linkedDay = null;
      for (var d = 0; d < state.data.days.length; d++) {
        if (state.data.days[d].date >= st.date) { linkedDay = state.data.days[d]; break; }
      }
      if (linkedDay) {
        dayBtn.href = linkedDay.article_url;
        dayBtn.textContent = '读相近日报 →';
        dayBtn.style.display = '';
      } else {
        dayBtn.style.display = 'none';
      }
    } else {
      var days = state.data.days || [];
      slider.max = String(Math.max(0, days.length - 1));
      slider.value = String(state.dailyIdx);
      prevBtn.disabled = state.dailyIdx <= 0;
      nextBtn.disabled = state.dailyIdx >= days.length - 1;
      var day = getActiveDay();
      var st2 = getActiveStage();
      if (day) {
        dateLbl.textContent = day.date;
        eraLbl.textContent = (day.minguo_date ? day.minguo_date + ' · ' : '') + st2.title;
        cDate.textContent = day.date + (day.minguo_date ? ' (' + day.minguo_date + ')' : '');
        cSub.textContent = st2.title;
        dayBtn.href = day.article_url;
        dayBtn.textContent = '阅读本日全报 →';
        dayBtn.style.display = '';
        try {
          var isLatest = state.dailyIdx === days.length - 1;
          var u = new URL(location.href);
          var hadQueryDate = u.searchParams.has('date');
          if (hadQueryDate) u.searchParams.delete('date');
          var nextHash = isLatest && !location.hash.includes('date=') && !hadQueryDate ? location.hash : ('#date=' + day.date);
          var nextUrl = u.pathname + u.search + nextHash;
          if (nextUrl !== location.pathname + location.search + location.hash) {
            history.replaceState(null, '', nextUrl);
          }
        } catch (e) {}
      }
    }
  }

  function renderLayerVisibility() {
    var hasBases = Boolean((getActiveStage().baseAreas || []).length);
    var isDetailZoom = state.zoom >= 1.85;
    layerBaseAreas.style.display = state.showBaseAreas ? '' : 'none';
    layerPrefectures.style.display = (isDetailZoom || hasBases) ? '' : 'none';
    layerDetailRivers.style.display = (isDetailZoom || hasBases) ? '' : 'none';
    layerMountains.style.display = isDetailZoom ? '' : 'none';
    layerDetailTowns.style.display = isDetailZoom ? '' : 'none';
    layerRailways.style.display = state.showRail ? '' : 'none';
    layerLabels.style.display = state.showLabels ? '' : 'none';
  }

  function updateViewPresetButtons() {
    var focusBtn = document.getElementById('viewFocusBtn');
    var basesBtn = document.getElementById('viewBasesBtn');
    var fullBtn = document.getElementById('viewFullBtn');
    if (focusBtn) focusBtn.classList.toggle('active', state.viewPreset === 'focus');
    if (basesBtn) basesBtn.classList.toggle('active', state.viewPreset === 'bases');
    if (fullBtn) fullBtn.classList.toggle('active', state.viewPreset === 'full');
  }

  function setViewPreset(name) {
    var p = VIEW_PRESETS[name] || VIEW_PRESETS.focus;
    state.zoom = p.zoom;
    state.panX = p.panX;
    state.panY = p.panY;
    state.viewPreset = name;
    updateViewPresetButtons();
    applyTransform();
  }

  function applyTransform() {
    var cx = 500;
    var cy = 410;
    var tx = cx - cx * state.zoom + state.panX;
    var ty = cy - cy * state.zoom + state.panY;
    viewport.setAttribute('transform', 'translate(' + tx.toFixed(1) + ',' + ty.toFixed(1) + ') scale(' + state.zoom.toFixed(3) + ')');
    var isDetail = state.zoom >= 1.85;
    svg.classList.toggle('zoom-detail', isDetail);
    var eScale = isDetail ? 0.65 : 0.92;
    var emblems = layerBaseAreas.querySelectorAll('.base-emblem');
    for (var i = 0; i < emblems.length; i++) {
      var em = emblems[i];
      em.setAttribute('transform', 'translate(' + em.getAttribute('data-cx') + ',' + em.getAttribute('data-cy') + ') scale(' + eScale + ')');
    }
    var pScale = isDetail ? 0.58 : 1;
    var rPills = layerRoutes.querySelectorAll('.route-pill');
    for (var rp = 0; rp < rPills.length; rp++) {
      var pill = rPills[rp];
      var plx = Number(pill.getAttribute('data-lx') || 0);
      var ply = Number(pill.getAttribute('data-ly') || 0);
      if (pScale === 1) pill.removeAttribute('transform');
      else pill.setAttribute('transform', 'translate(' + (plx * (1 - pScale)).toFixed(1) + ',' + (ply * (1 - pScale)).toFixed(1) + ') scale(' + pScale + ')');
    }
    if (state.data) renderLayerVisibility();
  }

  function renderAll() {
    renderTimelineHeader();
    renderTerritory();
    renderBaseAreas();
    renderRoutesAndPins();
    renderEventsSidebar();
    renderLayerVisibility();
    updateViewPresetButtons();
    applyTransform();
  }

  function togglePlay() {
    var playBtn = document.getElementById('tlPlay');
    if (state.playing) {
      clearInterval(state.playTimer);
      state.playing = false;
      playBtn.classList.remove('playing');
      playBtn.textContent = '▶ 播放';
      return;
    }
    state.playing = true;
    playBtn.classList.add('playing');
    playBtn.textContent = '❚❚ 暂停';
    state.playTimer = setInterval(function(){
      state.activeEventId = '';
      if (state.mode === 'era') {
        var maxE = state.data.stages.length - 1;
        state.eraIdx = state.eraIdx >= maxE ? 0 : state.eraIdx + 1;
      } else {
        var maxD = state.data.days.length - 1;
        state.dailyIdx = state.dailyIdx >= maxD ? 0 : state.dailyIdx + 1;
        state.cityFilter = '';
      }
      renderAll();
    }, 1700);
  }

  function stopPlay() {
    if (state.playing) togglePlay();
  }

  function exportPng() {
    var clone = svg.cloneNode(true);
    clone.setAttribute('width', '2000');
    clone.setAttribute('height', '1640');
    var xml = new XMLSerializer().serializeToString(clone);
    var blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function(){
      var canvas = document.createElement('canvas');
      canvas.width = 2000;
      canvas.height = 1640;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#F2EAD9';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      var a = document.createElement('a');
      var st = getActiveStage();
      var day = getActiveDay();
      a.download = (state.mode === 'daily' && day ? day.date : st.date) + '_时局舆图.png';
      a.href = canvas.toDataURL('image/png');
      a.click();
    };
    img.src = url;
  }

  function bindControls() {
    document.getElementById('modeDailyBtn').addEventListener('click', function(){
      stopPlay();
      state.mode = 'daily';
      state.cityFilter = '';
      state.activeEventId = '';
      this.classList.add('active');
      document.getElementById('modeEraBtn').classList.remove('active');
      document.getElementById('catPills').style.display = '';
      renderAll();
    });
    document.getElementById('modeEraBtn').addEventListener('click', function(){
      stopPlay();
      state.mode = 'era';
      state.cityFilter = '';
      state.activeEventId = '';
      this.classList.add('active');
      document.getElementById('modeDailyBtn').classList.remove('active');
      document.getElementById('catPills').style.display = 'none';
      renderAll();
    });

    document.getElementById('tlPrev').addEventListener('click', function(){
      stopPlay();
      state.activeEventId = '';
      if (state.mode === 'era' && state.eraIdx > 0) state.eraIdx--;
      else if (state.mode === 'daily' && state.dailyIdx > 0) { state.dailyIdx--; state.cityFilter = ''; }
      renderAll();
    });
    document.getElementById('tlNext').addEventListener('click', function(){
      stopPlay();
      state.activeEventId = '';
      if (state.mode === 'era' && state.eraIdx < state.data.stages.length - 1) state.eraIdx++;
      else if (state.mode === 'daily' && state.dailyIdx < state.data.days.length - 1) { state.dailyIdx++; state.cityFilter = ''; }
      renderAll();
    });
    document.getElementById('tlPlay').addEventListener('click', togglePlay);
    document.getElementById('tlSlider').addEventListener('input', function(){
      stopPlay();
      state.activeEventId = '';
      var v = Number(this.value) || 0;
      if (state.mode === 'era') state.eraIdx = v;
      else { state.dailyIdx = v; state.cityFilter = ''; }
      renderAll();
    });

    var catBtns = document.querySelectorAll('#catPills .cat-pill');
    for (var i = 0; i < catBtns.length; i++) {
      catBtns[i].addEventListener('click', function(){
        for (var j = 0; j < catBtns.length; j++) catBtns[j].classList.remove('active');
        this.classList.add('active');
        state.catFilter = this.getAttribute('data-cat') || 'ALL';
        state.activeEventId = '';
        renderRoutesAndPins();
        renderEventsSidebar();
      });
    }

    document.getElementById('chkBaseAreas').addEventListener('change', function(){
      state.showBaseAreas = this.checked;
      renderLayerVisibility();
    });
    document.getElementById('chkRail').addEventListener('change', function(){
      state.showRail = this.checked;
      renderLayerVisibility();
    });
    document.getElementById('chkRoutes').addEventListener('change', function(){
      state.showRoutes = this.checked;
      renderRoutesAndPins();
    });
    document.getElementById('chkLabels').addEventListener('change', function(){
      state.showLabels = this.checked;
      renderLayerVisibility();
    });

    document.getElementById('clearCityBtn').addEventListener('click', function(){
      state.cityFilter = '';
      state.activeEventId = '';
      renderRoutesAndPins();
      renderEventsSidebar();
    });

    document.getElementById('zoomInBtn').addEventListener('click', function(){
      state.zoom = Math.min(4, state.zoom * 1.3);
      state.viewPreset = '';
      updateViewPresetButtons();
      applyTransform();
    });
    document.getElementById('zoomOutBtn').addEventListener('click', function(){
      state.zoom = Math.max(1, state.zoom / 1.3);
      if (state.zoom <= 1.02) {
        state.zoom = 1; state.panX = 0; state.panY = 0;
        state.viewPreset = 'full';
      } else {
        state.viewPreset = '';
      }
      updateViewPresetButtons();
      applyTransform();
    });
    document.getElementById('viewFocusBtn').addEventListener('click', function(){
      setViewPreset('focus');
    });
    document.getElementById('viewBasesBtn').addEventListener('click', function(){
      setViewPreset('bases');
    });
    document.getElementById('viewFullBtn').addEventListener('click', function(){
      setViewPreset('full');
    });
    document.getElementById('exportPngBtn').addEventListener('click', exportPng);
    var mFilterBtn = document.getElementById('mobileFilterToggle');
    var mLegendRow = document.getElementById('mapLegendRow');
    var mFilterArrow = document.getElementById('mobileFilterArrow');
    if (mFilterBtn && mLegendRow) {
      mFilterBtn.addEventListener('click', function(){
        var open = mLegendRow.classList.toggle('open');
        mFilterBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (mFilterArrow) mFilterArrow.textContent = open ? '▴' : '▾';
      });
    }

    svg.addEventListener('wheel', function(ev){
      ev.preventDefault();
      var factor = ev.deltaY < 0 ? 1.15 : 0.87;
      state.zoom = Math.max(1, Math.min(4, state.zoom * factor));
      if (state.zoom <= 1.02) {
        state.zoom = 1; state.panX = 0; state.panY = 0;
        state.viewPreset = 'full';
      } else {
        state.viewPreset = '';
      }
      updateViewPresetButtons();
      applyTransform();
    }, { passive: false });

    var dragging = false;
    var sx = 0, sy = 0, spx = 0, spy = 0;
    svg.addEventListener('pointerdown', function(ev){
      if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) return;
      if (ev.target && ev.target.closest && ev.target.closest('.pin-group')) return;
      dragging = true;
      sx = ev.clientX; sy = ev.clientY;
      spx = state.panX; spy = state.panY;
      svg.classList.add('dragging');
    });
    window.addEventListener('pointermove', function(ev){
      if (!dragging) return;
      var rect = svg.getBoundingClientRect();
      var scaleX = 1000 / Math.max(1, rect.width);
      var scaleY = 820 / Math.max(1, rect.height);
      state.panX = spx + (ev.clientX - sx) * scaleX;
      state.panY = spy + (ev.clientY - sy) * scaleY;
      state.viewPreset = '';
      updateViewPresetButtons();
      applyTransform();
    });
    window.addEventListener('pointerup', function(){
      dragging = false;
      svg.classList.remove('dragging');
    });
  }

  function readRequestedDate() {
    try {
      var hash = (location.hash || '').replace(/^#/, '');
      if (hash) {
        var hd = new URLSearchParams(hash).get('date') || '';
        if (hd) return hd;
      }
      return new URLSearchParams(location.search).get('date') || '';
    } catch (e) {
      return '';
    }
  }

  function init() {
    fetch('/map/data.json')
      .then(function(r){ if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function(data){
        state.data = data;
        var days = data.days || [];
        state.dailyIdx = Math.max(0, days.length - 1);
        var qDate = readRequestedDate();
        if (qDate) {
          for (var i = 0; i < days.length; i++) {
            if (days[i].date === qDate) { state.dailyIdx = i; break; }
          }
        }
        buildStaticLayers();
        bindControls();
        renderAll();
      })
      .catch(function(err){
        document.getElementById('stageTitle').textContent = '舆图数据加载失败';
        document.getElementById('stageSummary').textContent = String(err && err.message ? err.message : err);
      });
  }

  var started = false;
  function startWhenVisible() {
    if (started) return;
    var root = document.querySelector('.map-workbench');
    var forceImmediate = false;
    try {
      forceImmediate = Boolean(readRequestedDate()) || location.hash === '#map';
    } catch (e) {}
    if (!root || forceImmediate || typeof IntersectionObserver === 'undefined') {
      started = true;
      init();
      return;
    }
    var io = new IntersectionObserver(function(entries){
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].isIntersecting) {
          started = true;
          io.disconnect();
          init();
          break;
        }
      }
    }, { rootMargin: '400px 0px' });
    io.observe(root);
  }

  startWhenVisible();
})();
</script>`;

  return { css: MAP_WORKBENCH_CSS, html, script };
}

/**
 * 渲染 /map/index.html：无损重定向回首页 /（保留 ?date=... 查询参数与书签兼容性）
 */
export function renderMapRedirectPage(overrides = {}) {
  const siteConfig = getPublicSiteConfig(overrides);
  const canonicalUrl = `${siteConfig.siteUrl}/`;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>正在前往左图右史 · ${escapeHtml(siteConfig.siteName)}</title>
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <meta http-equiv="refresh" content="0;url=/" />
  <script>(function(){var p=new URLSearchParams(location.search);var d=p.get('date');var h=location.hash||'';if(d){p.delete('date');h='#date='+encodeURIComponent(d);}var q=p.toString();location.replace('/'+(q?'?'+q:'')+h);})();</script>
</head>
<body style="font-family:sans-serif;background:#F5F0E6;color:#1C1917;padding:40px">
  <p>正在跳转至 <a href="/">「左图右史」首页</a>…</p>
</body>
</html>`;
}
