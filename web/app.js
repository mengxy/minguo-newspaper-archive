const state = {
  archive: null,
  activeTab: 'curate',
  query: '',
  paperFilter: 'all',
  sourceFilter: 'all',
  viewMode: 'timeline',
  flatItems: [],
  activeIndex: -1,
  drawerOpen: true,
  zoom: 1,
  fitZoom: 1,
  panX: 0,
  panY: 0,
  isDragging: false,
  dragStartX: 0,
  dragStartY: 0,
  jobs: [],
  activeJobId: null,
  selectedJobId: null,
  pollTimer: null,
  lastSeenSavedCount: 0,
  lastSeenJobStatus: null,
  activeDigestMarkdown: '',
  activeDigestDate: '',
  activeCoverPrompt: '',
  readerHighlightBox2d: null,
  curate: {
    date: '',
    itemsData: null,
    ocrExists: false,
    categoryFilter: 'all',
    modeFilter: 'all',
    lastDate: '',
    lastMarkdown: '',
    resultViewMode: 'rendered',
    saveTimer: null,
  },
  promptLab: {
    loaded: false,
    config: null,
    draftSystemPrompt: '',
    draftUserPrompts: { xiaohongshu: '', x: '' },
    lastTestDate: '',
    lastTestMarkdown: '',
    resultViewMode: 'rendered',
  },
};

const els = {
  archiveUpdatedAt: document.getElementById('archiveUpdatedAt'),
  statNodes: document.getElementById('statNodes'),
  statPapers: document.getElementById('statPapers'),
  statTitles: document.getElementById('statTitles'),
  statBriefs: document.getElementById('statBriefs'),
  statBytes: document.getElementById('statBytes'),
  today100Date: document.getElementById('today100Date'),
  today100Era: document.getElementById('today100Era'),
  today100TodayRef: document.getElementById('today100TodayRef'),
  today100StatusText: document.getElementById('today100StatusText'),
  today100Msg: document.getElementById('today100Msg'),
  today100ScrapeBtn: document.getElementById('today100ScrapeBtn'),
  today100Next7Btn: document.getElementById('today100Next7Btn'),
  today100CurateBtn: document.getElementById('today100CurateBtn'),
  today100DigestBtn: document.getElementById('today100DigestBtn'),
  today100JumpBtn: document.getElementById('today100JumpBtn'),
  workbenchTabs: document.getElementById('workbenchTabs'),
  scrapeTabDot: document.getElementById('scrapeTabDot'),
  tabCurate: document.getElementById('tabCurate'),
  tabPrompt: document.getElementById('tabPrompt'),
  tabScrape: document.getElementById('tabScrape'),
  tabArchive: document.getElementById('tabArchive'),
  curateDateSelect: document.getElementById('curateDateSelect'),
  curateStyleSelect: document.getElementById('curateStyleSelect'),
  curateOcrBadge: document.getElementById('curateOcrBadge'),
  curateOcrBtn: document.getElementById('curateOcrBtn'),
  curateItemsBadge: document.getElementById('curateItemsBadge'),
  curateParseBtn: document.getElementById('curateParseBtn'),
  curateReparseBtn: document.getElementById('curateReparseBtn'),
  curateClipBtn: document.getElementById('curateClipBtn'),
  curateXhsCardsBtn: document.getElementById('curateXhsCardsBtn'),
  curateGenerateBtn: document.getElementById('curateGenerateBtn'),
  curateFilterMode: document.getElementById('curateFilterMode'),
  curateSelectRecommendedBtn: document.getElementById('curateSelectRecommendedBtn'),
  curateSelectAllBtn: document.getElementById('curateSelectAllBtn'),
  curateClearSelectionBtn: document.getElementById('curateClearSelectionBtn'),
  curateSelectedCount: document.getElementById('curateSelectedCount'),
  curateCategoryFilters: document.getElementById('curateCategoryFilters'),
  curateStatusMsg: document.getElementById('curateStatusMsg'),
  curateItemsList: document.getElementById('curateItemsList'),
  curateResultMeta: document.getElementById('curateResultMeta'),
  curateJumpPromptBtn: document.getElementById('curateJumpPromptBtn'),
  curateViewRenderedBtn: document.getElementById('curateViewRenderedBtn'),
  curateViewRawBtn: document.getElementById('curateViewRawBtn'),
  curateResultRendered: document.getElementById('curateResultRendered'),
  curateResultRaw: document.getElementById('curateResultRaw'),
  curateOpenSavedBtn: document.getElementById('curateOpenSavedBtn'),
  curateCopyBtn: document.getElementById('curateCopyBtn'),
  curateAdoptBtn: document.getElementById('curateAdoptBtn'),
  curateXhsCardsPanel: document.getElementById('curateXhsCardsPanel'),
  curateXhsCardsTitle: document.getElementById('curateXhsCardsTitle'),
  curateXhsCardsGrid: document.getElementById('curateXhsCardsGrid'),
  toggleScrapePanelBtn: document.getElementById('toggleScrapePanelBtn'),
  expandScrapePanelBtn: document.getElementById('expandScrapePanelBtn'),
  activeJobBanner: document.getElementById('activeJobBanner'),
  activeJobBannerText: document.getElementById('activeJobBannerText'),
  scrapeConsole: document.getElementById('scrapeConsole'),
  scrapeForm: document.getElementById('scrapeForm'),
  jobFromDate: document.getElementById('jobFromDate'),
  jobToDate: document.getElementById('jobToDate'),
  jobDayCount: document.getElementById('jobDayCount'),
  jobPaperToggles: document.getElementById('jobPaperToggles'),
  customPapersInput: document.getElementById('customPapersInput'),
  jobEditions: document.getElementById('jobEditions'),
  jobSource: document.getElementById('jobSource'),
  jobForce: document.getElementById('jobForce'),
  startJobBtn: document.getElementById('startJobBtn'),
  cancelJobBtn: document.getElementById('cancelJobBtn'),
  jobFormError: document.getElementById('jobFormError'),
  jobStatusBadge: document.getElementById('jobStatusBadge'),
  jobRangeTitle: document.getElementById('jobRangeTitle'),
  jobElapsed: document.getElementById('jobElapsed'),
  jobProgressFill: document.getElementById('jobProgressFill'),
  mCurrentDate: document.getElementById('mCurrentDate'),
  mProcessed: document.getElementById('mProcessed'),
  mSaved: document.getElementById('mSaved'),
  mUnavailable: document.getElementById('mUnavailable'),
  mSkipped: document.getElementById('mSkipped'),
  mFailed: document.getElementById('mFailed'),
  jobLogBox: document.getElementById('jobLogBox'),
  recentJobsWrap: document.getElementById('recentJobsWrap'),
  recentJobsList: document.getElementById('recentJobsList'),
  refreshBtn: document.getElementById('refreshBtn'),
  searchInput: document.getElementById('searchInput'),
  viewTimelineBtn: document.getElementById('viewTimelineBtn'),
  viewGalleryBtn: document.getElementById('viewGalleryBtn'),
  paperFilters: document.getElementById('paperFilters'),
  sourceFilters: document.getElementById('sourceFilters'),
  workspaceGrid: document.querySelector('.workspace-grid'),
  timelineRailWrap: document.getElementById('timelineRailWrap'),
  timelineRail: document.getElementById('timelineRail'),
  visibleCountBadge: document.getElementById('visibleCountBadge'),
  archiveMain: document.getElementById('archiveMain'),
  readerModal: document.getElementById('readerModal'),
  readerSeal: document.getElementById('readerSeal'),
  readerBody: document.querySelector('.reader-body'),
  readerTitle: document.getElementById('readerTitle'),
  digestModal: document.getElementById('digestModal'),
  digestModalTitle: document.getElementById('digestModalTitle'),
  digestModalSubtitle: document.getElementById('digestModalSubtitle'),
  digestModalBody: document.getElementById('digestModalBody'),
  copyDigestBtn: document.getElementById('copyDigestBtn'),
  downloadDigestLink: document.getElementById('downloadDigestLink'),
  closeDigestBtn: document.getElementById('closeDigestBtn'),
  digestCoverPanel: document.getElementById('digestCoverPanel'),
  digestCoverImg: document.getElementById('digestCoverImg'),
  digestCoverEmpty: document.getElementById('digestCoverEmpty'),
  digestCoverKeywords: document.getElementById('digestCoverKeywords'),
  digestCoverPromptText: document.getElementById('digestCoverPromptText'),
  copyCoverPromptBtn: document.getElementById('copyCoverPromptBtn'),
  regenCoverBtn: document.getElementById('regenCoverBtn'),
  downloadCoverLink: document.getElementById('downloadCoverLink'),
  readerSubtitle: document.getElementById('readerSubtitle'),
  readerViewport: document.getElementById('readerViewport'),
  readerStage: document.getElementById('readerStage'),
  readerImage: document.getElementById('readerImage'),
  readerHighlightBox: document.getElementById('readerHighlightBox'),
  readerDrawer: document.getElementById('readerDrawer'),
  readerMetaList: document.getElementById('readerMetaList'),
  readerLinks: document.getElementById('readerLinks'),
  readerBrief: document.getElementById('readerBrief'),
  zoomOutBtn: document.getElementById('zoomOutBtn'),
  zoomInBtn: document.getElementById('zoomInBtn'),
  zoomFitBtn: document.getElementById('zoomFitBtn'),
  zoomActualBtn: document.getElementById('zoomActualBtn'),
  zoomLabel: document.getElementById('zoomLabel'),
  prevItemBtn: document.getElementById('prevItemBtn'),
  nextItemBtn: document.getElementById('nextItemBtn'),
  toggleDrawerBtn: document.getElementById('toggleDrawerBtn'),
  closeModalBtn: document.getElementById('closeModalBtn'),
  promptLabPanel: document.getElementById('promptLabPanel'),
  plConfigBadge: document.getElementById('plConfigBadge'),
  plDateSelect: document.getElementById('plDateSelect'),
  plStyleSelect: document.getElementById('plStyleSelect'),
  plMaxImages: document.getElementById('plMaxImages'),
  plTemperature: document.getElementById('plTemperature'),
  plSelectionPreview: document.getElementById('plSelectionPreview'),
  plOcrStatus: document.getElementById('plOcrStatus'),
  plExtractOcrBtn: document.getElementById('plExtractOcrBtn'),
  plForceOcrBtn: document.getElementById('plForceOcrBtn'),
  plToggleOcrBtn: document.getElementById('plToggleOcrBtn'),
  plOcrPreview: document.getElementById('plOcrPreview'),
  plSystemPrompt: document.getElementById('plSystemPrompt'),
  plUserPrompt: document.getElementById('plUserPrompt'),
  plSavePromptBtn: document.getElementById('plSavePromptBtn'),
  plResetPromptBtn: document.getElementById('plResetPromptBtn'),
  plUseCuratedItems: document.getElementById('plUseCuratedItems'),
  plTestBtn: document.getElementById('plTestBtn'),
  plStatusMsg: document.getElementById('plStatusMsg'),
  plResultMeta: document.getElementById('plResultMeta'),
  plViewRenderedBtn: document.getElementById('plViewRenderedBtn'),
  plViewRawBtn: document.getElementById('plViewRawBtn'),
  plResultRendered: document.getElementById('plResultRendered'),
  plResultRaw: document.getElementById('plResultRaw'),
  plCopyResultBtn: document.getElementById('plCopyResultBtn'),
  plAdoptResultBtn: document.getElementById('plAdoptResultBtn'),
};

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function renderMarkdownSafe(mdText) {
  const lines = String(mdText || '').split(/\r?\n/);
  const html = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    if (trimmed === '---') {
      closeList();
      html.push('<hr />');
      continue;
    }
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      closeList();
      const level = headingMatch[1].length;
      html.push(`<h${level}>${formatInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`);
      continue;
    }
    const listMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${formatInlineMarkdown(escapeHtml(listMatch[1]))}</li>`);
      continue;
    }
    closeList();
    html.push(`<p>${formatInlineMarkdown(escapeHtml(trimmed))}</p>`);
  }
  closeList();
  return html.join('\n');
}

function renderStats() {
  const stats = state.archive?.stats;
  if (!stats) return;

  els.statNodes.textContent = `${stats.scraped_nodes} / ${stats.total_nodes}`;
  els.statPapers.textContent = String(stats.total_papers);
  els.statTitles.textContent = `${stats.unique_paper_names.length} 种`;
  els.statBriefs.textContent = String(stats.total_briefs);
  els.statBytes.textContent = formatBytes(stats.total_bytes);

  const generatedAt = state.archive?.generated_at
    ? new Date(state.archive.generated_at).toLocaleString('zh-CN')
    : '';
  els.archiveUpdatedAt.textContent = `索引更新：${generatedAt}`;
}

function renderFilterChips() {
  const stats = state.archive?.stats;
  if (!stats) return;

  const paperChips = [
    `<button type="button" class="filter-chip ${state.paperFilter === 'all' ? 'active' : ''}" data-paper="all">全部 (${stats.total_papers})</button>`,
    ...stats.unique_paper_names.map(
      (item) =>
        `<button type="button" class="filter-chip ${state.paperFilter === item.name ? 'active' : ''}" data-paper="${escapeHtml(
          item.name
        )}">《${escapeHtml(item.name)}》 (${item.count})</button>`
    ),
  ];
  els.paperFilters.innerHTML = paperChips.join('');

  const sourceChips = [
    `<button type="button" class="filter-chip ${state.sourceFilter === 'all' ? 'active' : ''}" data-source="all">全部来源</button>`,
    ...stats.sources.map(
      (item) =>
        `<button type="button" class="filter-chip ${state.sourceFilter === item.id ? 'active' : ''}" data-source="${escapeHtml(
          item.id
        )}">${escapeHtml(item.label)} (${item.count})</button>`
    ),
  ];
  els.sourceFilters.innerHTML = sourceChips.join('');
}

function getFilteredNodes() {
  const nodes = state.archive?.nodes || [];
  const q = state.query.trim().toLowerCase();

  return nodes
    .map((node) => {
      const nodeTextMatch =
        !q ||
        node.date.toLowerCase().includes(q) ||
        (node.event || '').toLowerCase().includes(q) ||
        (node.minguo_date || '').toLowerCase().includes(q);

      const filteredPapers = (node.papers || []).filter((paper) => {
        if (state.paperFilter !== 'all' && paper.paper_name !== state.paperFilter) {
          return false;
        }
        if (state.sourceFilter !== 'all' && paper.source !== state.sourceFilter) {
          return false;
        }
        if (q && !nodeTextMatch) {
          return (
            paper.paper_name.toLowerCase().includes(q) ||
            (paper.source_label || '').toLowerCase().includes(q)
          );
        }
        return true;
      });

      return { ...node, filteredPapers };
    })
    .filter((node) => node.filteredPapers.length > 0);
}

function renderCardHtml(node, paper, flatIndex) {
  const dimText = paper.dimensions ? `${paper.dimensions.width}×${paper.dimensions.height}` : '原图';
  const sourceClass = paper.source === 'read.nlc.cn' ? 'nlc' : '';
  const thumbHtml = paper.image_url
    ? `<img class="paper-thumb" src="${escapeHtml(paper.image_url)}" alt="${escapeHtml(node.date)} 《${escapeHtml(
        paper.paper_name
      )}》第1版" loading="lazy" />`
    : `<div class="loading-state">暂无图片</div>`;

  return `
    <article class="paper-card" data-flat-index="${flatIndex}" tabindex="0" role="button" aria-label="阅览 ${escapeHtml(
      node.date
    )} ${escapeHtml(paper.paper_name)}">
      <div class="paper-thumb-wrap">
        ${thumbHtml}
        ${paper.brief_url ? '<span class="brief-ribbon">AI 速览</span>' : ''}
        <span class="thumb-overlay-badge">${escapeHtml(dimText)}</span>
      </div>
      <div class="paper-card-body">
        <div class="paper-card-head">
          <h4 class="paper-name">《${escapeHtml(paper.paper_name)}》</h4>
          <span class="paper-edition">${escapeHtml(paper.edition || '第1版')}</span>
        </div>
        <div class="paper-card-sub">${escapeHtml(node.date)} · ${escapeHtml(node.event)}</div>
        <div class="paper-specs">
          <span class="source-pill ${sourceClass}">${escapeHtml(paper.source_label)}</span>
          <span>${escapeHtml(formatBytes(paper.bytes))}</span>
        </div>
      </div>
    </article>
  `;
}

function renderArchive() {
  const filteredNodes = getFilteredNodes();
  state.flatItems = [];

  for (const node of filteredNodes) {
    for (const paper of node.filteredPapers) {
      state.flatItems.push({ node, paper });
    }
  }

  els.visibleCountBadge.textContent = `${filteredNodes.length} 节点 / ${state.flatItems.length} 份`;

  if (state.viewMode === 'gallery') {
    els.workspaceGrid.classList.add('gallery-mode');
    els.timelineRailWrap.classList.add('hidden');
  } else {
    els.workspaceGrid.classList.remove('gallery-mode');
    els.timelineRailWrap.classList.remove('hidden');
  }

  // 左侧编年时间线轨
  if (filteredNodes.length === 0) {
    els.timelineRail.innerHTML = '<div class="rail-item"><div class="rail-event">无匹配节点</div></div>';
  } else {
    els.timelineRail.innerHTML = filteredNodes
      .map(
        (node, idx) => `
        <button type="button" class="rail-item ${idx === 0 ? 'active' : ''}" data-jump-date="${escapeHtml(node.date)}">
          <div class="rail-date">
            <span>${escapeHtml(node.date)}</span>
            <span class="rail-paper-count">${node.filteredPapers.length} 份</span>
          </div>
          <div class="rail-event">${escapeHtml(node.event)}</div>
        </button>
      `
      )
      .join('');
  }

  if (filteredNodes.length === 0) {
    els.archiveMain.innerHTML = '<div class="empty-state">未找到符合当前筛选条件的报纸头版档案。</div>';
    return;
  }

  let flatCursor = 0;

  if (state.viewMode === 'gallery') {
    const cards = state.flatItems.map(({ node, paper }, idx) => renderCardHtml(node, paper, idx)).join('');
    els.archiveMain.innerHTML = `<section class="gallery-grid">${cards}</section>`;
    return;
  }

  els.archiveMain.innerHTML = filteredNodes
    .map((node) => {
      const cardsHtml = node.filteredPapers
        .map((paper) => renderCardHtml(node, paper, flatCursor++))
        .join('');

      const unavailableHtml =
        node.unavailable_papers && node.unavailable_papers.length > 0
          ? `<div class="unavailable-note">当日库藏暂缺（已自动标记）：${node.unavailable_papers
              .map((n) => `《${escapeHtml(n)}》`)
              .join('、')}</div>`
          : '';

      const digestBtnHtml = node.digest_markdown
        ? `<button type="button" class="btn-digest" data-open-digest="${escapeHtml(node.date)}">📄 阅读汇总稿</button>`
        : '';

      const curateBtnHtml = `<button type="button" class="btn-outline btn-sm" data-curate-date="${escapeHtml(node.date)}">📰 选题编稿</button>`;

      const metaLinkHtml = node.meta_url
        ? `<a class="node-meta-link" href="${escapeHtml(node.meta_url)}" target="_blank" rel="noreferrer">查看元数据 JSON</a>`
        : '';

      return `
        <section class="date-section" id="node-${escapeHtml(node.date)}">
          <header class="date-section-header">
            <div>
              <div class="date-badge-row">
                <span class="date-iso">${escapeHtml(node.date)}</span>
                ${node.minguo_date ? `<span class="era-tag">${escapeHtml(node.minguo_date)}</span>` : ''}
              </div>
              <h3 class="event-title">${escapeHtml(node.event)}</h3>
            </div>
            <div class="node-actions-row">
              ${curateBtnHtml}
              ${digestBtnHtml}
              ${metaLinkHtml}
            </div>
          </header>
          <div class="papers-grid">${cardsHtml}</div>
          ${unavailableHtml}
        </section>
      `;
    })
    .join('');
}

/* ==================== 高清阅览器控制 ==================== */
function applyImageTransform() {
  const target = els.readerStage || els.readerImage;
  target.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  els.zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
}

function fitImageToViewport() {
  const natW = els.readerImage.naturalWidth;
  const natH = els.readerImage.naturalHeight;
  if (!natW || !natH) return;

  const rect = els.readerViewport.getBoundingClientRect();
  const availW = Math.max(200, rect.width - 40);
  const availH = Math.max(200, rect.height - 40);
  state.fitZoom = Math.min(availW / natW, availH / natH, 1);
  state.zoom = state.fitZoom;
  state.panX = 0;
  state.panY = 0;
  applyImageTransform();
}

function applyReaderHighlightAndFocus(box2d) {
  if (!els.readerHighlightBox) {
    fitImageToViewport();
    return;
  }
  const valid =
    Array.isArray(box2d) &&
    box2d.length === 4 &&
    box2d.every((n) => Number.isFinite(Number(n)));

  if (!valid) {
    els.readerHighlightBox.classList.add('hidden');
    fitImageToViewport();
    return;
  }

  const [y1, x1, y2, x2] = box2d.map((n) => Math.max(0, Math.min(1000, Number(n))));
  els.readerHighlightBox.style.top = `${y1 / 10}%`;
  els.readerHighlightBox.style.left = `${x1 / 10}%`;
  els.readerHighlightBox.style.height = `${Math.max(1, y2 - y1) / 10}%`;
  els.readerHighlightBox.style.width = `${Math.max(1, x2 - x1) / 10}%`;
  els.readerHighlightBox.classList.remove('hidden');

  const natW = els.readerImage.naturalWidth;
  const natH = els.readerImage.naturalHeight;
  if (!natW || !natH) return;

  const rect = els.readerViewport.getBoundingClientRect();
  const availW = Math.max(200, rect.width - 40);
  const availH = Math.max(200, rect.height - 40);
  state.fitZoom = Math.min(availW / natW, availH / natH, 1);

  const boxW = Math.max(40, ((x2 - x1) / 1000) * natW);
  const boxH = Math.max(40, ((y2 - y1) / 1000) * natH);
  const targetZoom = Math.max(
    state.fitZoom,
    Math.min(2.2, Math.min((availW * 0.82) / boxW, (availH * 0.82) / boxH))
  );
  const centerXFrac = (x1 + x2) / 2000;
  const centerYFrac = (y1 + y2) / 2000;
  state.zoom = targetZoom;
  state.panX = -(centerXFrac - 0.5) * natW * targetZoom;
  state.panY = -(centerYFrac - 0.5) * natH * targetZoom;
  applyImageTransform();
}

function setZoom(nextZoom) {
  state.zoom = Math.max(0.1, Math.min(4, nextZoom));
  applyImageTransform();
}

function renderReaderItem(node, paper, prevDisabled, nextDisabled, box2d = null) {
  state.readerHighlightBox2d = Array.isArray(box2d) && box2d.length === 4 ? box2d : null;
  els.readerSeal.textContent = paper.edition || '第1版';
  els.readerTitle.textContent = `《${paper.paper_name}》 ${paper.edition || '第1版'}`;
  els.readerSubtitle.textContent = `${node.date}${node.minguo_date ? ` · ${node.minguo_date}` : ''} · ${node.event}`;

  const dimLabel = paper.dimensions
    ? `${paper.dimensions.width} × ${paper.dimensions.height} px`
    : '原始扫描分辨率';
  const scrapedTime = paper.scraped_at ? new Date(paper.scraped_at).toLocaleString('zh-CN') : '—';

  els.readerMetaList.innerHTML = `
    <dt>出版日期</dt><dd>${escapeHtml(node.date)}</dd>
    <dt>历史纪年</dt><dd>${escapeHtml(node.minguo_date || '—')}</dd>
    <dt>历史节点</dt><dd>${escapeHtml(node.event)}</dd>
    <dt>馆藏来源</dt><dd>${escapeHtml(paper.source_label)} (${escapeHtml(paper.source)})</dd>
    <dt>采集方式</dt><dd>${escapeHtml(paper.capture_method || '—')}</dd>
    <dt>图像尺寸</dt><dd>${escapeHtml(dimLabel)}</dd>
    <dt>文件体积</dt><dd>${escapeHtml(formatBytes(paper.bytes))}</dd>
    <dt>抓取时间</dt><dd>${escapeHtml(scrapedTime)}</dd>
  `;

  const actionLinks = [];
  if (paper.image_url) {
    actionLinks.push(
      `<a class="drawer-link primary" href="${escapeHtml(paper.image_url)}?download=1" download>下载高清原图</a>`
    );
  }
  if (paper.source_url) {
    actionLinks.push(
      `<a class="drawer-link" href="${escapeHtml(paper.source_url)}" target="_blank" rel="noreferrer">打开原馆藏页 ↗</a>`
    );
  }
  if (paper.manifest_url) {
    actionLinks.push(
      `<a class="drawer-link" href="${escapeHtml(paper.manifest_url)}" target="_blank" rel="noreferrer">IIIF Manifest</a>`
    );
  }
  if (node.meta_url) {
    actionLinks.push(
      `<a class="drawer-link" href="${escapeHtml(node.meta_url)}" target="_blank" rel="noreferrer">当日元数据</a>`
    );
  }
  els.readerLinks.innerHTML = actionLinks.join('');

  if (paper.brief_markdown) {
    els.readerBrief.innerHTML = renderMarkdownSafe(paper.brief_markdown);
  } else {
    els.readerBrief.innerHTML = `
      <div class="brief-placeholder">
        尚未生成该头版的 AI 新闻速览。可在配置好 <code>.env</code> 中的多模态 API 后执行：
        <code class="cmd-block">node src/summarizer.js --date ${escapeHtml(node.date)}</code>
      </div>
    `;
  }

  els.prevItemBtn.disabled = prevDisabled;
  els.nextItemBtn.disabled = nextDisabled;

  els.readerModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';

  els.readerImage.onload = () => applyReaderHighlightAndFocus(state.readerHighlightBox2d);
  els.readerImage.src = paper.image_url || '';
  if (els.readerImage.complete && els.readerImage.naturalWidth > 0) {
    applyReaderHighlightAndFocus(state.readerHighlightBox2d);
  }
}

function openReaderAt(index) {
  if (index < 0 || index >= state.flatItems.length) return;
  state.activeIndex = index;
  const { node, paper } = state.flatItems[index];
  renderReaderItem(node, paper, index <= 0, index >= state.flatItems.length - 1, null);
}

function openReaderForPaper(date, paperName, edition, box2d = null) {
  const flatIdx = state.flatItems.findIndex(
    (it) =>
      it.node.date === date &&
      it.paper.paper_name === paperName &&
      (!edition || it.paper.edition === edition)
  );
  if (flatIdx >= 0 && !box2d) {
    openReaderAt(flatIdx);
    return;
  }
  const node = (state.archive?.nodes || []).find((n) => n.date === date);
  if (!node || !Array.isArray(node.papers)) return;
  const paper =
    node.papers.find((p) => p.paper_name === paperName && (!edition || p.edition === edition)) ||
    node.papers.find((p) => p.paper_name === paperName);
  if (!paper) return;
  state.activeIndex = -1;
  renderReaderItem(node, paper, true, true, box2d);
}

function closeReader() {
  els.readerModal.classList.add('hidden');
  document.body.style.overflow = '';
  state.activeIndex = -1;
  state.readerHighlightBox2d = null;
  if (els.readerHighlightBox) els.readerHighlightBox.classList.add('hidden');
}

async function loadArchive() {
  try {
    const res = await fetch('/api/archive', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.archive = await res.json();
    renderStats();
    renderToday100();
    syncCurateDates();
    syncPromptLabDates();
    renderFilterChips();
    renderArchive();
    if (state.activeTab === 'curate') {
      await refreshCurateWorkspace();
    } else if (state.activeTab === 'prompt') {
      await refreshPromptLabSelection({ keepOcrPreview: true });
    }
  } catch (error) {
    els.archiveMain.innerHTML = `<div class="empty-state">加载档案索引失败：${escapeHtml(error.message)}</div>`;
  }
}

function bindEvents() {
  els.refreshBtn.addEventListener('click', () => loadArchive());

  els.searchInput.addEventListener('input', (e) => {
    state.query = e.target.value;
    renderArchive();
  });

  [els.viewTimelineBtn, els.viewGalleryBtn].forEach((btn) => {
    btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.view;
      els.viewTimelineBtn.classList.toggle('active', state.viewMode === 'timeline');
      els.viewGalleryBtn.classList.toggle('active', state.viewMode === 'gallery');
      renderArchive();
    });
  });

  els.paperFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-paper]');
    if (!btn) return;
    state.paperFilter = btn.dataset.paper;
    renderFilterChips();
    renderArchive();
  });

  els.sourceFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-source]');
    if (!btn) return;
    state.sourceFilter = btn.dataset.source;
    renderFilterChips();
    renderArchive();
  });

  els.timelineRail.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump-date]');
    if (!btn) return;
    const date = btn.dataset.jumpDate;
    els.timelineRail.querySelectorAll('.rail-item').forEach((item) => item.classList.remove('active'));
    btn.classList.add('active');
    const section = document.getElementById(`node-${date}`);
    if (section) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  els.archiveMain.addEventListener('click', (e) => {
    const curateBtn = e.target.closest('[data-curate-date]');
    if (curateBtn) {
      const targetDate = curateBtn.dataset.curateDate;
      if (els.curateDateSelect) els.curateDateSelect.value = targetDate;
      switchWorkbenchTab('curate');
      return;
    }

    const digestBtn = e.target.closest('[data-open-digest]');
    if (digestBtn) {
      const targetDate = digestBtn.dataset.openDigest;
      const node = (state.archive?.nodes || []).find((n) => n.date === targetDate);
      if (node?.digest_markdown) {
        openDigestModal(
          `百年前的今天 · ${node.date}`,
          `${node.minguo_date ? `${node.minguo_date} · ` : ''}${node.event || ''}`,
          node.digest_markdown,
          node.digest_url,
          {
            date: node.date,
            coverUrl: node.xhs_cover_image_url,
            coverPrompt: node.xhs_cover_prompt,
            coverKeywords: node.xhs_cover_keywords,
          }
        );
      }
      return;
    }

    const card = e.target.closest('[data-flat-index]');
    if (!card) return;
    openReaderAt(Number(card.dataset.flatIndex));
  });

  els.archiveMain.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const card = e.target.closest('[data-flat-index]');
      if (!card) return;
      e.preventDefault();
      openReaderAt(Number(card.dataset.flatIndex));
    }
  });

  els.zoomInBtn.addEventListener('click', () => setZoom(state.zoom * 1.25));
  els.zoomOutBtn.addEventListener('click', () => setZoom(state.zoom / 1.25));
  els.zoomFitBtn.addEventListener('click', () => fitImageToViewport());
  els.zoomActualBtn.addEventListener('click', () => {
    state.panX = 0;
    state.panY = 0;
    setZoom(1);
  });

  els.prevItemBtn.addEventListener('click', () => openReaderAt(state.activeIndex - 1));
  els.nextItemBtn.addEventListener('click', () => openReaderAt(state.activeIndex + 1));
  els.closeModalBtn.addEventListener('click', () => closeReader());

  els.toggleDrawerBtn.addEventListener('click', () => {
    state.drawerOpen = !state.drawerOpen;
    els.readerDrawer.classList.toggle('hidden', !state.drawerOpen);
    els.readerBody.classList.toggle('drawer-collapsed', !state.drawerOpen);
    els.toggleDrawerBtn.classList.toggle('active', state.drawerOpen);
    fitImageToViewport();
  });

  els.readerViewport.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoom(state.zoom * factor);
    },
    { passive: false }
  );

  els.readerViewport.addEventListener('dblclick', () => {
    if (Math.abs(state.zoom - state.fitZoom) < 0.05) {
      state.panX = 0;
      state.panY = 0;
      setZoom(Math.max(1, state.fitZoom * 2));
    } else {
      fitImageToViewport();
    }
  });

  els.readerViewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    state.isDragging = true;
    state.dragStartX = e.clientX - state.panX;
    state.dragStartY = e.clientY - state.panY;
    els.readerViewport.classList.add('dragging');
    els.readerViewport.setPointerCapture(e.pointerId);
  });

  els.readerViewport.addEventListener('pointermove', (e) => {
    if (!state.isDragging) return;
    state.panX = e.clientX - state.dragStartX;
    state.panY = e.clientY - state.dragStartY;
    applyImageTransform();
  });

  const endDrag = () => {
    state.isDragging = false;
    els.readerViewport.classList.remove('dragging');
  };
  els.readerViewport.addEventListener('pointerup', endDrag);
  els.readerViewport.addEventListener('pointercancel', endDrag);

  window.addEventListener('keydown', (e) => {
    if (els.readerModal.classList.contains('hidden')) return;
    if (e.key === 'Escape') closeReader();
    if (e.key === 'ArrowLeft') openReaderAt(state.activeIndex - 1);
    if (e.key === 'ArrowRight') openReaderAt(state.activeIndex + 1);
    if (e.key === '+' || e.key === '=') setZoom(state.zoom * 1.25);
    if (e.key === '-') setZoom(state.zoom / 1.25);
    if (e.key === '0') fitImageToViewport();
  });

  window.addEventListener('resize', () => {
    if (!els.readerModal.classList.contains('hidden')) {
      fitImageToViewport();
    }
  });

  bindWorkbenchTabs();
  bindCurateEvents();
  bindScrapeConsoleEvents();
  bindToday100Events();
  bindDigestModalEvents();
  bindPromptLabEvents();
}

function showToday100Msg(msg) {
  if (!msg) {
    els.today100Msg.textContent = '';
    els.today100Msg.classList.add('hidden');
    return;
  }
  els.today100Msg.textContent = msg;
  els.today100Msg.classList.remove('hidden');
}

function renderToday100() {
  const hy = state.archive?.hundred_years_today;
  if (!hy) return;

  els.today100Date.textContent = hy.target_date;
  els.today100Era.textContent = hy.minguo_date || '—';
  els.today100TodayRef.textContent = `对应今日：${hy.today_iso}`;

  if (hy.has_scraped_today) {
    const papersStr = hy.today_paper_names.map((n) => `《${n}》`).join('、');
    els.today100StatusText.textContent =
      `今日档案已入库：${papersStr}（共 ${hy.today_edition_count} 个版面）` +
      (hy.has_digest_today ? ' · 已生成当日汇总稿' : ' · 尚未生成汇总稿');
    els.today100JumpBtn.classList.remove('hidden');
  } else {
    els.today100StatusText.textContent =
      `今日（${hy.target_date}）尚未入库，点击「一键抓今日」自动采集《申报》《大公报》《益世报》第 1–4 版。`;
    els.today100JumpBtn.classList.add('hidden');
  }

  els.today100DigestBtn.textContent = hy.has_digest_today ? '📄 查看今日汇总稿' : '✍️ 生成今日汇总稿';
}

function renderDigestCoverPanel(coverInfo = {}) {
  if (!els.digestCoverPanel) return;
  const prompt = coverInfo.coverPrompt || '';
  const coverUrl = coverInfo.coverUrl || '';
  const keywords = Array.isArray(coverInfo.coverKeywords) ? coverInfo.coverKeywords : [];

  state.activeCoverPrompt = prompt;
  if (!prompt && !coverUrl && !coverInfo.date) {
    els.digestCoverPanel.classList.add('hidden');
    return;
  }

  els.digestCoverPanel.classList.remove('hidden');
  els.digestCoverKeywords.textContent = keywords.length ? keywords.join(' · ') : '小红书 3:4';
  els.digestCoverPromptText.textContent = prompt;
  els.copyCoverPromptBtn.disabled = !prompt;

  if (coverUrl) {
    els.digestCoverImg.src = coverUrl;
    els.digestCoverImg.classList.remove('hidden');
    els.digestCoverEmpty.classList.add('hidden');
    els.downloadCoverLink.href = coverUrl.split('?')[0] + '?download=1';
    els.downloadCoverLink.classList.remove('hidden');
  } else {
    els.digestCoverImg.removeAttribute('src');
    els.digestCoverImg.classList.add('hidden');
    els.digestCoverEmpty.classList.remove('hidden');
    els.downloadCoverLink.classList.add('hidden');
  }
}

function openDigestModal(title, subtitle, markdown, downloadUrl, coverInfo = {}) {
  state.activeDigestMarkdown = markdown || '';
  state.activeDigestDate = coverInfo.date || '';
  els.digestModalTitle.textContent = title;
  els.digestModalSubtitle.textContent = subtitle;
  els.digestModalBody.innerHTML = renderMarkdownSafe(markdown);
  renderDigestCoverPanel(coverInfo);
  if (downloadUrl) {
    els.downloadDigestLink.href = `${downloadUrl}?download=1`;
    els.downloadDigestLink.classList.remove('hidden');
  } else {
    els.downloadDigestLink.classList.add('hidden');
  }
  els.copyDigestBtn.textContent = '一键复制 Markdown';
  els.digestModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeDigestModal() {
  els.digestModal.classList.add('hidden');
  document.body.style.overflow = '';
}

function bindDigestModalEvents() {
  els.closeDigestBtn.addEventListener('click', closeDigestModal);
  els.digestModal.addEventListener('click', (e) => {
    if (e.target === els.digestModal) closeDigestModal();
  });
  els.copyDigestBtn.addEventListener('click', async () => {
    if (!state.activeDigestMarkdown) return;
    try {
      await navigator.clipboard.writeText(state.activeDigestMarkdown);
      els.copyDigestBtn.textContent = '✓ 已复制全文';
      window.setTimeout(() => {
        els.copyDigestBtn.textContent = '一键复制 Markdown';
      }, 2000);
    } catch {
      els.copyDigestBtn.textContent = '复制失败，请手动选中复制';
    }
  });

  if (els.copyCoverPromptBtn) {
    els.copyCoverPromptBtn.addEventListener('click', async () => {
      if (!state.activeCoverPrompt) return;
      try {
        await navigator.clipboard.writeText(state.activeCoverPrompt);
        els.copyCoverPromptBtn.textContent = '✓ 已复制 Prompt';
        window.setTimeout(() => {
          els.copyCoverPromptBtn.textContent = '复制生图 Prompt';
        }, 2000);
      } catch {
        els.copyCoverPromptBtn.textContent = '复制失败';
      }
    });
  }

  if (els.regenCoverBtn) {
    els.regenCoverBtn.addEventListener('click', async () => {
      const date = state.activeDigestDate;
      if (!date) return;
      try {
        els.regenCoverBtn.disabled = true;
        els.regenCoverBtn.textContent = '正在绘制头图…';
        const res = await fetch('/api/digest/cover', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        renderDigestCoverPanel({
          date,
          coverUrl: data.image_url,
          coverPrompt: data.prompt,
          coverKeywords: data.keywords,
        });
        await loadArchive();
      } catch (err) {
        els.digestCoverEmpty.textContent = `生成失败：${err.message}`;
        els.digestCoverEmpty.classList.remove('hidden');
      } finally {
        els.regenCoverBtn.disabled = false;
        els.regenCoverBtn.textContent = '↻ 重新生成头图';
      }
    });
  }
}

/* ==================== 在线抓取控制台与实时状态监控 ==================== */
const JOB_STATUS_LABELS = {
  idle: '空闲',
  running: '运行中',
  cancelling: '中止中',
  completed: '已完成',
  cancelled: '已中止',
  failed: '失败',
};

function computeRangeDays(fromStr, toStr) {
  if (!fromStr || !toStr) return 0;
  const start = new Date(`${fromStr}T00:00:00Z`);
  const end = new Date(`${toStr}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 0;
  return Math.floor((end - start) / 86400000) + 1;
}

function syncConditionalPaperToggles() {
  if (!els.jobPaperToggles) return;
  const fromDate = els.jobFromDate.value;
  const toDate = els.jobToDate.value;
  const rangeEnd = toDate || fromDate;

  els.jobPaperToggles.querySelectorAll('.paper-toggle[data-min-date]').forEach((btn) => {
    const minDate = btn.dataset.minDate;
    const available = Boolean(rangeEnd && rangeEnd >= minDate);
    btn.classList.toggle('hidden', !available);
    if (!available) {
      btn.classList.remove('active');
    }
  });
}

function updateDayCountPreview() {
  const days = computeRangeDays(els.jobFromDate.value, els.jobToDate.value);
  if (days <= 0) {
    els.jobDayCount.textContent = '日期无效';
  } else if (days > 62) {
    els.jobDayCount.textContent = `共 ${days} 天 (超出上限 62 天)`;
  } else {
    els.jobDayCount.textContent = `共 ${days} 天`;
  }
  syncConditionalPaperToggles();
}

function getSelectedJobPapers() {
  const toggled = Array.from(els.jobPaperToggles.querySelectorAll('.paper-toggle.active:not(.hidden)')).map(
    (btn) => btn.dataset.paperName
  );
  const custom = els.customPapersInput.value
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...toggled, ...custom])];
}

function showFormError(msg) {
  if (!msg) {
    els.jobFormError.textContent = '';
    els.jobFormError.classList.add('hidden');
    return;
  }
  els.jobFormError.textContent = msg;
  els.jobFormError.classList.remove('hidden');
}

function formatDuration(startIso, endIso) {
  if (!startIso) return '';
  const start = new Date(startIso).getTime();
  const end = endIso ? new Date(endIso).getTime() : Date.now();
  const sec = Math.max(0, Math.floor((end - start) / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  return `${min} 分 ${sec % 60} 秒`;
}

function renderJobMonitor() {
  const activeJob = state.jobs.find((j) => j.id === state.activeJobId) || null;
  const displayJob =
    state.jobs.find((j) => j.id === state.selectedJobId) || activeJob || state.jobs[0] || null;

  const isRunning = Boolean(activeJob && (activeJob.status === 'running' || activeJob.status === 'cancelling'));
  els.startJobBtn.disabled = isRunning;
  els.startJobBtn.textContent = isRunning ? '任务运行中…' : '▶ 开始抓取';

  if (isRunning) {
    els.cancelJobBtn.classList.remove('hidden');
    els.cancelJobBtn.disabled = activeJob.status === 'cancelling';
  } else {
    els.cancelJobBtn.classList.add('hidden');
  }

  if (els.scrapeTabDot) {
    els.scrapeTabDot.classList.toggle('hidden', !isRunning);
  }
  if (isRunning && state.activeTab !== 'scrape') {
    const p = activeJob.progress;
    els.activeJobBanner.classList.remove('hidden');
    els.activeJobBannerText.textContent =
      `正在抓取 ${activeJob.params.fromDate} ~ ${activeJob.params.toDate}` +
      `（进度 ${p.processed_dates}/${p.total_dates} 天 · 已保存 ${p.saved_count} 份` +
      `${p.current_date ? ` · 当前 ${p.current_date}` : ''}）`;
  } else {
    els.activeJobBanner.classList.add('hidden');
  }

  if (!displayJob) {
    els.jobStatusBadge.className = 'status-badge idle';
    els.jobStatusBadge.textContent = '暂无运行任务';
    els.jobRangeTitle.textContent = '—';
    els.jobElapsed.textContent = '选择日期与报刊后点击「开始抓取」';
    els.jobProgressFill.style.width = '0%';
    els.mCurrentDate.textContent = '—';
    els.mProcessed.textContent = '0 / 0';
    els.mSaved.textContent = '0';
    els.mUnavailable.textContent = '0';
    els.mSkipped.textContent = '0';
    els.mFailed.textContent = '0';
    els.jobLogBox.innerHTML = '<div class="log-empty">等待任务输出日志…</div>';
    els.recentJobsWrap.classList.add('hidden');
    return;
  }

  const p = displayJob.progress;
  const total = Math.max(1, p.total_dates || 1);
  const pct =
    displayJob.status === 'completed'
      ? 100
      : Math.min(100, Math.round(((p.processed_dates || 0) / total) * 100));

  els.jobStatusBadge.className = `status-badge ${displayJob.status}`;
  els.jobStatusBadge.innerHTML =
    displayJob.status === 'running' || displayJob.status === 'cancelling'
      ? `<span class="pulse-dot"></span>${escapeHtml(JOB_STATUS_LABELS[displayJob.status] || displayJob.status)}`
      : escapeHtml(JOB_STATUS_LABELS[displayJob.status] || displayJob.status);

  els.jobRangeTitle.textContent = `${displayJob.params.fromDate} ~ ${displayJob.params.toDate} · ${displayJob.params.papers
    .map((n) => `《${n}》`)
    .join('')}`;

  const durationStr = formatDuration(displayJob.started_at, displayJob.finished_at);
  els.jobElapsed.textContent =
    `任务 ${displayJob.id} · 耗时 ${durationStr}` +
    (displayJob.error ? ` · 错误：${displayJob.error}` : '');

  els.jobProgressFill.style.width = `${pct}%`;
  els.mCurrentDate.textContent = p.current_date || '—';
  els.mProcessed.textContent = `${p.processed_dates} / ${p.total_dates}`;
  els.mSaved.textContent = String(p.saved_count);
  els.mUnavailable.textContent = String(p.unavailable_count);
  els.mSkipped.textContent = String(p.skipped_count);
  els.mFailed.textContent = String(p.failed_count);

  if (!displayJob.logs || displayJob.logs.length === 0) {
    els.jobLogBox.innerHTML = '<div class="log-empty">正在启动抓取进程…</div>';
  } else {
    const wasAtBottom =
      els.jobLogBox.scrollHeight - els.jobLogBox.scrollTop - els.jobLogBox.clientHeight < 40;
    els.jobLogBox.innerHTML = displayJob.logs
      .map(
        (entry) =>
          `<div class="log-line ${escapeHtml(entry.level)}"><span class="log-time">[${escapeHtml(
            entry.time
          )}]</span>${escapeHtml(entry.text)}</div>`
      )
      .join('');
    if (wasAtBottom || displayJob.status === 'running') {
      els.jobLogBox.scrollTop = els.jobLogBox.scrollHeight;
    }
  }

  if (state.jobs.length > 1) {
    els.recentJobsWrap.classList.remove('hidden');
    els.recentJobsList.innerHTML = state.jobs
      .slice(0, 6)
      .map(
        (j) =>
          `<button type="button" class="recent-job-btn ${j.id === displayJob.id ? 'active' : ''}" data-job-id="${escapeHtml(
            j.id
          )}">${escapeHtml(j.params.fromDate)}~${escapeHtml(j.params.toDate.slice(5))} (${escapeHtml(
            JOB_STATUS_LABELS[j.status] || j.status
          )})</button>`
      )
      .join('');
  } else {
    els.recentJobsWrap.classList.add('hidden');
  }
}

function ensureJobPolling(shouldPoll) {
  if (shouldPoll && !state.pollTimer) {
    state.pollTimer = window.setInterval(() => loadJobs(), 1500);
  } else if (!shouldPoll && state.pollTimer) {
    window.clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

async function loadJobs() {
  try {
    const res = await fetch('/api/jobs', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    state.jobs = Array.isArray(data.jobs) ? data.jobs : [];
    state.activeJobId = data.active_job_id || null;

    if (!state.selectedJobId && state.jobs.length > 0) {
      state.selectedJobId = state.activeJobId || state.jobs[0].id;
    }

    const trackedJob =
      state.jobs.find((j) => j.id === state.activeJobId) ||
      state.jobs.find((j) => j.id === state.selectedJobId) ||
      null;

    if (trackedJob) {
      const savedNow = trackedJob.progress?.saved_count || 0;
      const finishedNow =
        state.lastSeenJobStatus === 'running' && trackedJob.status !== 'running' && trackedJob.status !== 'cancelling';
      if (savedNow > state.lastSeenSavedCount || finishedNow) {
        state.lastSeenSavedCount = savedNow;
        loadArchive();
      }
      state.lastSeenJobStatus = trackedJob.status;
    }

    renderJobMonitor();
    ensureJobPolling(Boolean(state.activeJobId));
  } catch {
    // 忽略偶发轮询网络抖动
  }
}

function bindScrapeConsoleEvents() {
  if (els.toggleScrapePanelBtn) {
    els.toggleScrapePanelBtn.addEventListener('click', () => {
      switchWorkbenchTab('scrape');
    });
  }
  if (els.expandScrapePanelBtn) {
    els.expandScrapePanelBtn.addEventListener('click', () => {
      switchWorkbenchTab('scrape');
    });
  }

  els.jobFromDate.addEventListener('change', updateDayCountPreview);
  els.jobFromDate.addEventListener('input', updateDayCountPreview);
  els.jobToDate.addEventListener('change', updateDayCountPreview);
  els.jobToDate.addEventListener('input', updateDayCountPreview);
  updateDayCountPreview();

  els.scrapeForm.addEventListener('click', (e) => {
    const presetBtn = e.target.closest('.preset-btn');
    if (presetBtn) {
      els.jobFromDate.value = presetBtn.dataset.from;
      els.jobToDate.value = presetBtn.dataset.to;
      updateDayCountPreview();
      const presetPapers = new Set((presetBtn.dataset.papers || '').split(','));
      els.jobPaperToggles.querySelectorAll('.paper-toggle').forEach((btn) => {
        btn.classList.toggle(
          'active',
          !btn.classList.contains('hidden') && presetPapers.has(btn.dataset.paperName)
        );
      });
      els.customPapersInput.value = '';
      showFormError('');
      return;
    }

    const toggleBtn = e.target.closest('.paper-toggle');
    if (toggleBtn) {
      toggleBtn.classList.toggle('active');
      showFormError('');
    }
  });

  els.recentJobsList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-job-id]');
    if (!btn) return;
    state.selectedJobId = btn.dataset.jobId;
    renderJobMonitor();
  });

  els.scrapeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError('');

    const fromDate = els.jobFromDate.value;
    const toDate = els.jobToDate.value;
    const days = computeRangeDays(fromDate, toDate);
    if (days <= 0) {
      showFormError('起止日期无效：开始日期不能晚于结束日期。');
      return;
    }
    if (days > 62) {
      showFormError(`单次连续抓取区间最多 62 天，当前为 ${days} 天。`);
      return;
    }

    const papers = getSelectedJobPapers();
    if (papers.length === 0) {
      showFormError('请至少选择一份目标报刊，或在自定义栏填写报刊名称。');
      return;
    }

    try {
      els.startJobBtn.disabled = true;
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromDate,
          toDate,
          papers,
          editions: els.jobEditions.value,
          source: els.jobSource.value,
          force: els.jobForce.checked,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      state.selectedJobId = data.job.id;
      state.activeJobId = data.job.id;
      state.lastSeenSavedCount = 0;
      state.lastSeenJobStatus = 'running';
      await loadJobs();
    } catch (err) {
      showFormError(err.message);
      els.startJobBtn.disabled = false;
    }
  });

  els.cancelJobBtn.addEventListener('click', async () => {
    if (!state.activeJobId) return;
    try {
      els.cancelJobBtn.disabled = true;
      await fetch(`/api/jobs/${encodeURIComponent(state.activeJobId)}/cancel`, {
        method: 'POST',
      });
      await loadJobs();
    } catch (err) {
      showFormError(`中止任务失败：${err.message}`);
    }
  });
}

function bindToday100Events() {
  els.today100ScrapeBtn.addEventListener('click', async () => {
    const hy = state.archive?.hundred_years_today;
    if (!hy) return;
    showToday100Msg('');
    showFormError('');
    switchWorkbenchTab('scrape');

    els.jobFromDate.value = hy.target_date;
    els.jobToDate.value = hy.target_date;
    els.jobEditions.value = '1-4';
    updateDayCountPreview();
    const targetPapers =
      hy.target_date >= '1941-05-16'
        ? ['申报', '大公报', '益世报', '解放日报']
        : ['申报', '大公报', '益世报'];
    const paperSet = new Set(targetPapers);
    els.jobPaperToggles.querySelectorAll('.paper-toggle').forEach((btn) => {
      btn.classList.toggle(
        'active',
        !btn.classList.contains('hidden') && paperSet.has(btn.dataset.paperName)
      );
    });

    try {
      els.today100ScrapeBtn.disabled = true;
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fromDate: hy.target_date,
          toDate: hy.target_date,
          papers: targetPapers,
          editions: '1-4',
          eventLabel: `百年前的今天 (${hy.today_iso})`,
          source: 'auto',
          force: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      state.selectedJobId = data.job.id;
      state.activeJobId = data.job.id;
      state.lastSeenSavedCount = 0;
      state.lastSeenJobStatus = 'running';
      await loadJobs();
    } catch (err) {
      showToday100Msg(err.message);
    } finally {
      els.today100ScrapeBtn.disabled = false;
    }
  });

  els.today100Next7Btn.addEventListener('click', () => {
    const hy = state.archive?.hundred_years_today;
    if (!hy) return;
    showToday100Msg('');
    switchWorkbenchTab('scrape');
    els.jobFromDate.value = hy.target_date;
    els.jobToDate.value = hy.next_7_to;
    els.jobEditions.value = '1-4';
    updateDayCountPreview();
    const next7End = hy.next_7_to || hy.target_date || '';
    const paperSet = new Set(
      next7End >= '1941-05-16' ? ['申报', '大公报', '益世报', '解放日报'] : ['申报', '大公报', '益世报']
    );
    els.jobPaperToggles.querySelectorAll('.paper-toggle').forEach((btn) => {
      btn.classList.toggle(
        'active',
        !btn.classList.contains('hidden') && paperSet.has(btn.dataset.paperName)
      );
    });
    renderJobMonitor();
  });

  if (els.today100CurateBtn) {
    els.today100CurateBtn.addEventListener('click', () => {
      const hy = state.archive?.hundred_years_today;
      if (hy?.target_date && els.curateDateSelect) {
        const hasOpt = Array.from(els.curateDateSelect.options).some((o) => o.value === hy.target_date);
        if (hasOpt) els.curateDateSelect.value = hy.target_date;
      }
      switchWorkbenchTab('curate');
    });
  }

  els.today100JumpBtn.addEventListener('click', () => {
    const hy = state.archive?.hundred_years_today;
    if (!hy) return;
    switchWorkbenchTab('archive');
    window.requestAnimationFrame(() => {
      const section = document.getElementById(`node-${hy.target_date}`);
      if (section) {
        section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  els.today100DigestBtn.addEventListener('click', async () => {
    const hy = state.archive?.hundred_years_today;
    if (!hy) return;
    showToday100Msg('');

    const existingNode = (state.archive?.nodes || []).find((n) => n.date === hy.target_date);
    if (existingNode?.digest_markdown) {
      openDigestModal(
        `百年前的今天 · ${existingNode.date}`,
        `${existingNode.minguo_date || ''} · ${existingNode.event || ''}`,
        existingNode.digest_markdown,
        existingNode.digest_url,
        {
          date: existingNode.date,
          coverUrl: existingNode.xhs_cover_image_url,
          coverPrompt: existingNode.xhs_cover_prompt,
          coverKeywords: existingNode.xhs_cover_keywords,
        }
      );
      return;
    }

    if (!hy.has_scraped_today) {
      showToday100Msg('请先点击「⚡ 一键抓今日 (1–4版)」抓取今日报纸，再生成汇总稿。');
      return;
    }

    if (!state.archive?.llm_configured) {
      showToday100Msg(
        `尚未在 .env 中配置有效 LLM_API_KEY。配置好后可直接点击生成，或运行：node src/summarizer.js --digest ${hy.target_date}`
      );
      return;
    }

    try {
      els.today100DigestBtn.disabled = true;
      els.today100DigestBtn.textContent = '正在 AI 读图汇稿…';
      const res = await fetch('/api/digest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: hy.target_date,
          style: els.curateStyleSelect?.value || els.digestStyleSelect?.value || 'xiaohongshu',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await loadArchive();
      openDigestModal(
        `百年前的今天 · ${hy.target_date}`,
        `${hy.minguo_date || ''} · 采编版面：${(data.used_images || []).join(' / ')}`,
        data.markdown,
        data.digest_url,
        {
          date: hy.target_date,
          coverUrl: data.xhs_cover_image_url,
          coverPrompt: data.xhs_cover_prompt,
          coverKeywords: data.xhs_cover_keywords,
        }
      );
    } catch (err) {
      showToday100Msg(`汇总稿生成失败：${err.message}`);
    } finally {
      els.today100DigestBtn.disabled = false;
      renderToday100();
    }
  });
}

/* ==================== 每日汇总 Prompt 微调与试跑实验室 ==================== */
function showPromptLabMsg(msg) {
  if (!els.plStatusMsg) return;
  if (!msg) {
    els.plStatusMsg.textContent = '';
    els.plStatusMsg.classList.add('hidden');
    return;
  }
  els.plStatusMsg.textContent = msg;
  els.plStatusMsg.classList.remove('hidden');
}

function populateScrapedDateSelect(selectEl) {
  if (!selectEl || !state.archive) return;
  const scraped = (state.archive.nodes || [])
    .filter((n) => Array.isArray(n.papers) && n.papers.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  const targetToday = state.archive?.hundred_years_today?.target_date || '';
  const prevVal = selectEl.value;

  selectEl.innerHTML = scraped
    .map((n) => {
      const tag = n.digest_markdown ? ' · 含汇总' : '';
      return `<option value="${escapeHtml(n.date)}">${escapeHtml(n.date)}（${n.papers.length}版${tag}）</option>`;
    })
    .join('');

  if (prevVal && scraped.some((n) => n.date === prevVal)) {
    selectEl.value = prevVal;
  } else if (targetToday && scraped.some((n) => n.date === targetToday)) {
    selectEl.value = targetToday;
  }
}

function syncCurateDates() {
  populateScrapedDateSelect(els.curateDateSelect);
}

function syncPromptLabDates() {
  populateScrapedDateSelect(els.plDateSelect);
}

function normalizePromptStyle(value) {
  return value === 'x' ? 'x' : 'xiaohongshu';
}

function renderPromptLabConfig(config) {
  state.promptLab.config = config;
  state.promptLab.draftSystemPrompt = config.systemPrompt || '';
  state.promptLab.draftUserPrompts = {
    xiaohongshu: config.userPrompts?.xiaohongshu || '',
    x: config.userPrompts?.x || '',
  };

  els.plSystemPrompt.value = state.promptLab.draftSystemPrompt;
  const style = normalizePromptStyle(els.plStyleSelect.value);
  els.plUserPrompt.value = state.promptLab.draftUserPrompts[style] || '';
  els.plMaxImages.value = String(config.defaultMaxImages ?? 8);
  els.plTemperature.value = String(config.defaultTemperature ?? 0.3);

  els.plConfigBadge.className = `status-badge ${config.isCustomized ? 'completed' : 'idle'}`;
  els.plConfigBadge.textContent = config.isCustomized ? '已保存自定义模板' : '系统默认模板';
}

function formatTranscriptPreviewText(pages) {
  return (pages || [])
    .map((p) => `=== 《${p.paper_name}》 ${p.edition || '第1版'} ===\n${p.text || ''}`)
    .join('\n\n');
}

function updatePromptLabOcrStatus(transcriptInfo) {
  if (!els.plOcrStatus) return;
  if (!transcriptInfo) {
    els.plOcrStatus.textContent = '版面文字缓存状态未知';
    return;
  }
  const cached = Number(transcriptInfo.cached_count) || 0;
  const total = Number(transcriptInfo.total_selected) || 0;
  if (total > 0 && cached >= total) {
    els.plOcrStatus.textContent = `✅ 文字转录已缓存（${cached}/${total} 版，试跑仅送纯文本）`;
  } else {
    const missing = Math.max(0, total - cached);
    els.plOcrStatus.textContent = `⚠️ 尚有 ${missing}/${total} 版未识别（可先点右侧提取，或试跑时自动识图并缓存）`;
  }
}

async function refreshPromptLabSelection(options = {}) {
  const keepOcrPreview = options?.keepOcrPreview === true;
  const date = els.plDateSelect.value;
  if (!date) {
    els.plSelectionPreview.textContent = '暂无已抓取的日期可供测试。';
    if (els.plOcrStatus) els.plOcrStatus.textContent = '请先选择日期';
    return;
  }
  if (!keepOcrPreview) {
    if (els.plOcrPreview) {
      els.plOcrPreview.value = '';
      els.plOcrPreview.classList.add('hidden');
    }
    if (els.plToggleOcrBtn) {
      els.plToggleOcrBtn.textContent = '📄 查看已识别文字';
    }
  }
  const maxImages = Number(els.plMaxImages.value) || 8;
  try {
    const res = await fetch(
      `/api/digest/prompt?date=${encodeURIComponent(date)}&maxImages=${encodeURIComponent(maxImages)}`,
      { cache: 'no-store' }
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (!state.promptLab.loaded && data.config) {
      renderPromptLabConfig(data.config);
      state.promptLab.loaded = true;
    }
    const prev = data.selection_preview;
    if (prev?.error) {
      els.plSelectionPreview.textContent = `选版预览失败：${prev.error}`;
      updatePromptLabOcrStatus(null);
    } else if (prev) {
      const listStr = (prev.selected || []).map((x) => `《${x.paper_name}》${x.edition}`).join(' / ');
      els.plSelectionPreview.textContent = `本次将送入 ${prev.selected.length}/${prev.totalAvailable} 版给大模型：${listStr}`;
      updatePromptLabOcrStatus(prev.transcript || null);
    }
  } catch (err) {
    els.plSelectionPreview.textContent = `加载选版预览失败：${err.message}`;
  }
}

async function runPromptLabTranscribe(force) {
  const date = els.plDateSelect.value;
  if (!date) {
    showPromptLabMsg('请先选择一个已抓取的日期。');
    return;
  }
  if (!state.archive?.llm_configured) {
    showPromptLabMsg('尚未配置有效的 LLM_API_KEY / GEMINI_API_KEY，无法调用视觉模型提取文字。');
    return;
  }
  showPromptLabMsg('');
  try {
    if (els.plExtractOcrBtn) els.plExtractOcrBtn.disabled = true;
    if (els.plForceOcrBtn) els.plForceOcrBtn.disabled = true;
    if (els.plOcrStatus) {
      els.plOcrStatus.textContent = force
        ? `⏳ 正在强制重新识图转录 ${date} 全部版面…`
        : `⏳ 正在提取/补全 ${date} 未缓存版面文字…`;
    }
    const res = await fetch('/api/digest/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        maxImages: Number(els.plMaxImages.value) || 8,
        force: Boolean(force),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const stats = data.ocr_stats || {};
    if (els.plOcrPreview) {
      els.plOcrPreview.value = formatTranscriptPreviewText(data.pages);
      els.plOcrPreview.classList.remove('hidden');
    }
    if (els.plToggleOcrBtn) {
      els.plToggleOcrBtn.textContent = '🙈 收起已识别文字';
    }
    updatePromptLabOcrStatus({
      cached_count: stats.totalPages,
      total_selected: stats.totalPages,
    });
    showPromptLabMsg(
      `阶段一文字档案已更新：共 ${stats.totalPages || 0} 版（新识别 ${stats.freshlyOcrdPages || 0} 版，复用 ${stats.cachedPages || 0} 版）。后续试跑将纯文本秒出。`
    );
  } catch (err) {
    showPromptLabMsg(`文字提取失败：${err.message}`);
    await refreshPromptLabSelection();
  } finally {
    if (els.plExtractOcrBtn) els.plExtractOcrBtn.disabled = false;
    if (els.plForceOcrBtn) els.plForceOcrBtn.disabled = false;
  }
}

function setPromptLabResultView(mode) {
  state.promptLab.resultViewMode = mode;
  const showRaw = mode === 'raw';
  els.plViewRenderedBtn.classList.toggle('active', !showRaw);
  els.plViewRawBtn.classList.toggle('active', showRaw);
  els.plResultRendered.classList.toggle('hidden', showRaw);
  els.plResultRaw.classList.toggle('hidden', !showRaw);
}

function renderPromptLabResult(markdownText) {
  state.promptLab.lastTestMarkdown = markdownText || '';
  els.plResultRaw.value = state.promptLab.lastTestMarkdown;
  els.plResultRendered.innerHTML = markdownText
    ? renderMarkdownSafe(markdownText)
    : '<div class="log-empty">等待试跑测试结果…</div>';
  const hasText = Boolean(String(markdownText || '').trim());
  els.plCopyResultBtn.disabled = !hasText;
  els.plAdoptResultBtn.disabled = !hasText || !state.promptLab.lastTestDate;
}

function bindPromptLabEvents() {
  if (!els.promptLabPanel) return;

  els.plSystemPrompt.addEventListener('input', () => {
    state.promptLab.draftSystemPrompt = els.plSystemPrompt.value;
  });

  els.plUserPrompt.addEventListener('input', () => {
    const style = normalizePromptStyle(els.plStyleSelect.value);
    state.promptLab.draftUserPrompts[style] = els.plUserPrompt.value;
  });

  els.plStyleSelect.addEventListener('change', () => {
    const style = normalizePromptStyle(els.plStyleSelect.value);
    els.plUserPrompt.value = state.promptLab.draftUserPrompts[style] || '';
  });

  els.plDateSelect.addEventListener('change', refreshPromptLabSelection);
  els.plMaxImages.addEventListener('change', refreshPromptLabSelection);

  if (els.plExtractOcrBtn) {
    els.plExtractOcrBtn.addEventListener('click', () => runPromptLabTranscribe(false));
  }
  if (els.plForceOcrBtn) {
    els.plForceOcrBtn.addEventListener('click', () => runPromptLabTranscribe(true));
  }
  if (els.plToggleOcrBtn && els.plOcrPreview) {
    els.plToggleOcrBtn.addEventListener('click', async () => {
      const willShow = els.plOcrPreview.classList.contains('hidden');
      if (!willShow) {
        els.plOcrPreview.classList.add('hidden');
        els.plToggleOcrBtn.textContent = '📄 查看已识别文字';
        return;
      }
      const date = els.plDateSelect.value;
      if (!date) return;
      try {
        const res = await fetch(`/api/digest/transcript?date=${encodeURIComponent(date)}`, {
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (!data.exists || !data.transcript?.pages?.length) {
          showPromptLabMsg('该日期尚未提取版面文字，请先点击「📝 提取/补全版面文字」。');
          return;
        }
        els.plOcrPreview.value = formatTranscriptPreviewText(data.transcript.pages);
        els.plOcrPreview.classList.remove('hidden');
        els.plToggleOcrBtn.textContent = '🙈 收起已识别文字';
      } catch (err) {
        showPromptLabMsg(`读取版面文字失败：${err.message}`);
      }
    });
  }

  els.plViewRenderedBtn.addEventListener('click', () => setPromptLabResultView('rendered'));
  els.plViewRawBtn.addEventListener('click', () => setPromptLabResultView('raw'));
  els.plResultRaw.addEventListener('input', () => {
    state.promptLab.lastTestMarkdown = els.plResultRaw.value;
    els.plResultRendered.innerHTML = renderMarkdownSafe(els.plResultRaw.value);
  });

  els.plSavePromptBtn.addEventListener('click', async () => {
    showPromptLabMsg('');
    try {
      els.plSavePromptBtn.disabled = true;
      const res = await fetch('/api/digest/prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          systemPrompt: els.plSystemPrompt.value,
          userPrompts: state.promptLab.draftUserPrompts,
          defaultMaxImages: Number(els.plMaxImages.value) || 8,
          defaultTemperature: Number(els.plTemperature.value),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      renderPromptLabConfig(data.config);
      showPromptLabMsg('已保存为默认 Prompt：后续正式生成汇总稿将直接套用此模板。');
    } catch (err) {
      showPromptLabMsg(`保存失败：${err.message}`);
    } finally {
      els.plSavePromptBtn.disabled = false;
    }
  });

  els.plResetPromptBtn.addEventListener('click', async () => {
    showPromptLabMsg('');
    try {
      els.plResetPromptBtn.disabled = true;
      const res = await fetch('/api/digest/prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      renderPromptLabConfig(data.config);
      showPromptLabMsg('已恢复系统内置默认 Prompt 模板。');
    } catch (err) {
      showPromptLabMsg(`恢复默认失败：${err.message}`);
    } finally {
      els.plResetPromptBtn.disabled = false;
    }
  });

  els.plTestBtn.addEventListener('click', async () => {
    const date = els.plDateSelect.value;
    if (!date) {
      showPromptLabMsg('请先选择一个已抓取的测试日期。');
      return;
    }
    if (!state.archive?.llm_configured) {
      showPromptLabMsg('尚未配置有效的 LLM_API_KEY / GEMINI_API_KEY，无法调用大模型测试。');
      return;
    }
    showPromptLabMsg('');
    try {
      els.plTestBtn.disabled = true;
      els.plTestBtn.textContent = '⏳ 阶段二纯文本试跑中…';
      els.plResultMeta.textContent = `正在测试 ${date}（若已缓存版面文字将仅走纯文本快速生成）…`;
      const res = await fetch('/api/digest/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date,
          style: els.plStyleSelect.value,
          maxImages: Number(els.plMaxImages.value) || 8,
          temperature: Number(els.plTemperature.value),
          systemPrompt: els.plSystemPrompt.value,
          userPrompt: els.plUserPrompt.value,
          useCuratedItems: els.plUseCuratedItems ? els.plUseCuratedItems.checked : true,
          overwrite: false,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      state.promptLab.lastTestDate = date;
      renderPromptLabResult(data.markdown);
      const sec = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(1);
      const tokens = data.usage?.total_tokens ? ` · Tokens ${data.usage.total_tokens}` : '';
      const ocrStats = data.ocr_stats || {};
      const ocrLabel = ocrStats.reusedCache
        ? ` · 纯文本生成（复用 ${ocrStats.cachedPages || 0}/${ocrStats.totalPages || 0} 版缓存文字）`
        : ocrStats.totalPages
          ? ` · 本次识图 ${ocrStats.freshlyOcrdPages || 0} 版 + 纯文本生成`
          : '';
      els.plResultMeta.textContent = `测试完成 [${date}] · 模型 ${data.model || '-'} · 耗时 ${sec}s${tokens}${ocrLabel} · 仅预览（未覆盖正式稿）`;
      await refreshPromptLabSelection({ keepOcrPreview: true });
    } catch (err) {
      els.plResultMeta.textContent = `试跑失败：${err.message}`;
      showPromptLabMsg(`试跑失败：${err.message}`);
    } finally {
      els.plTestBtn.disabled = false;
      els.plTestBtn.textContent = '🧪 试跑测试（仅预览）';
    }
  });

  els.plCopyResultBtn.addEventListener('click', async () => {
    const text = els.plResultRaw.value;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      els.plCopyResultBtn.textContent = '✓ 已复制';
      window.setTimeout(() => {
        els.plCopyResultBtn.textContent = '复制测试 Markdown';
      }, 2000);
    } catch {
      showPromptLabMsg('复制失败，请切换到「Markdown 原文」手动复制。');
    }
  });

  els.plAdoptResultBtn.addEventListener('click', async () => {
    const date = state.promptLab.lastTestDate || els.plDateSelect.value;
    const markdown = els.plResultRaw.value;
    if (!date || !markdown.trim()) return;
    showPromptLabMsg('');
    try {
      els.plAdoptResultBtn.disabled = true;
      const res = await fetch('/api/digest/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, markdown }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      els.plResultMeta.textContent = `已采纳并覆盖保存为 ${date} 正式汇总稿（${data.digest_filename}）`;
      showPromptLabMsg(`已保存至 ${data.digest_filename}。如需同步到公网，记得执行 npm run cf:deploy。`);
      await loadArchive();
    } catch (err) {
      showPromptLabMsg(`采纳保存失败：${err.message}`);
    } finally {
      els.plAdoptResultBtn.disabled = false;
    }
  });
}

/* ==================== 4-Tab 导航与选题编稿工作台 ==================== */
function switchWorkbenchTab(tabName) {
  const valid = ['curate', 'prompt', 'scrape', 'archive'].includes(tabName) ? tabName : 'curate';
  state.activeTab = valid;

  if (els.workbenchTabs) {
    els.workbenchTabs.querySelectorAll('.workbench-tab').forEach((btn) => {
      const active = btn.dataset.tab === valid;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
  }

  const panelMap = {
    curate: els.tabCurate,
    prompt: els.tabPrompt,
    scrape: els.tabScrape,
    archive: els.tabArchive,
  };
  for (const [key, panel] of Object.entries(panelMap)) {
    if (panel) panel.classList.toggle('hidden', key !== valid);
  }

  if (valid === 'curate') {
    syncCurateDates();
    refreshCurateWorkspace();
  } else if (valid === 'prompt') {
    syncPromptLabDates();
    refreshPromptLabSelection({ keepOcrPreview: true });
  } else if (valid === 'scrape') {
    renderJobMonitor();
  }
}

function bindWorkbenchTabs() {
  if (!els.workbenchTabs) return;
  els.workbenchTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.workbench-tab');
    if (!btn) return;
    switchWorkbenchTab(btn.dataset.tab);
  });
}

function showCurateMsg(msg) {
  if (!els.curateStatusMsg) return;
  if (!msg) {
    els.curateStatusMsg.textContent = '';
    els.curateStatusMsg.classList.add('hidden');
    return;
  }
  els.curateStatusMsg.textContent = msg;
  els.curateStatusMsg.classList.remove('hidden');
}

function setCurateResultView(mode) {
  state.curate.resultViewMode = mode;
  const showRaw = mode === 'raw';
  els.curateViewRenderedBtn.classList.toggle('active', !showRaw);
  els.curateViewRawBtn.classList.toggle('active', showRaw);
  els.curateResultRendered.classList.toggle('hidden', showRaw);
  els.curateResultRaw.classList.toggle('hidden', !showRaw);
}

function renderCurateResult(markdownText) {
  state.curate.lastMarkdown = markdownText || '';
  els.curateResultRaw.value = state.curate.lastMarkdown;
  els.curateResultRendered.innerHTML = markdownText
    ? renderMarkdownSafe(markdownText)
    : '<div class="log-empty">等待根据所选条目生成预览…</div>';
  const hasText = Boolean(String(markdownText || '').trim());
  els.curateCopyBtn.disabled = !hasText;
  els.curateAdoptBtn.disabled = !hasText || !state.curate.lastDate;
}

function updateCurateSelectedCounter() {
  if (!els.curateSelectedCount) return;
  const items = state.curate.itemsData?.items || [];
  const selectedCount = items.filter((it) => it.selected).length;
  els.curateSelectedCount.textContent = `已选 ${selectedCount} / ${items.length} 条`;
}

function renderCurateCategoryFilters() {
  if (!els.curateCategoryFilters) return;
  const items = state.curate.itemsData?.items || [];
  const counts = new Map();
  for (const it of items) {
    counts.set(it.category, (counts.get(it.category) || 0) + 1);
  }
  const chips = [
    `<button type="button" class="filter-chip ${state.curate.categoryFilter === 'all' ? 'active' : ''}" data-cat="all">全部 (${items.length})</button>`,
    ...Array.from(counts.entries()).map(
      ([cat, cnt]) =>
        `<button type="button" class="filter-chip ${state.curate.categoryFilter === cat ? 'active' : ''}" data-cat="${escapeHtml(
          cat
        )}">${escapeHtml(cat)} (${cnt})</button>`
    ),
  ];
  els.curateCategoryFilters.innerHTML = chips.join('');
}

function getVisibleCurateItems() {
  const items = state.curate.itemsData?.items || [];
  const cat = state.curate.categoryFilter;
  const mode = state.curate.modeFilter;
  return items.filter((it) => {
    if (cat !== 'all' && it.category !== cat) return false;
    if (mode === 'gte4' && Number(it.importance) < 4) return false;
    if (mode === 'eq5' && Number(it.importance) < 5) return false;
    if (mode === 'selected' && !it.selected) return false;
    return true;
  });
}

function renderCurateItems() {
  if (!els.curateItemsList) return;
  updateCurateSelectedCounter();
  renderCurateCategoryFilters();

  const itemsData = state.curate.itemsData;
  if (!itemsData || !Array.isArray(itemsData.items) || itemsData.items.length === 0) {
    els.curateItemsList.innerHTML = state.curate.ocrExists
      ? '<div class="log-empty">已完成阶段一文字识别，点击上方「🧩 AI 拆条与重要度评分」即可生成结构化选题清单。</div>'
      : '<div class="log-empty">请先点击「📝 提取/补全版面文字」，或直接点击「🧩 AI 拆条与重要度评分」（会自动补齐识图）。</div>';
    return;
  }

  const allItems = itemsData.items;
  const visible = getVisibleCurateItems();
  if (visible.length === 0) {
    els.curateItemsList.innerHTML = '<div class="log-empty">当前筛选条件下暂无条目。</div>';
    return;
  }

  const stars = (n) => '★'.repeat(Math.max(1, Math.min(5, Number(n) || 3)));
  els.curateItemsList.innerHTML = visible
    .map((it) => {
      const globalIdx = allItems.findIndex((x) => x.id === it.id);
      const isFirst = globalIdx <= 0;
      const isLast = globalIdx === -1 || globalIdx >= allItems.length - 1;
      const currentDate = els.curateDateSelect?.value || '';
      const formatSrcLabel = (src) => {
        const pd = src?.paper_date && src.paper_date !== currentDate ? `${src.paper_date.slice(5)} ` : '';
        return `${pd}《${src.paper_name}》${src.edition || '第1版'}`;
      };
      const srcBtns = (it.sources || [])
        .map((src) => {
          const boxAttr = Array.isArray(src.box_2d)
            ? ` data-box2d="${escapeHtml(JSON.stringify(src.box_2d))}"`
            : '';
          const dateAttr = src.paper_date ? ` data-source-date="${escapeHtml(src.paper_date)}"` : '';
          const label = formatSrcLabel(src);
          return `<button type="button" class="source-pill-btn" data-source-paper="${escapeHtml(
            src.paper_name
          )}" data-source-edition="${escapeHtml(src.edition || '第1版')}"${dateAttr}${boxAttr} title="点击查看${escapeHtml(
            label
          )}原图${src.box_2d ? '（自动红框定位）' : ''}">${escapeHtml(label)}</button>`;
        })
        .join('');
      const clipCards = (it.sources || [])
        .filter((src) => src.clip_url)
        .map((src) => {
          const boxAttr = Array.isArray(src.box_2d)
            ? ` data-box2d="${escapeHtml(JSON.stringify(src.box_2d))}"`
            : '';
          const dateAttr = src.paper_date ? ` data-source-date="${escapeHtml(src.paper_date)}"` : '';
          const label = formatSrcLabel(src);
          return `
            <div class="item-clip-card">
              <button
                type="button"
                class="item-clip-thumb-btn"
                data-source-paper="${escapeHtml(src.paper_name)}"
                data-source-edition="${escapeHtml(src.edition || '第1版')}"${dateAttr}${boxAttr}
                title="点击放大原图并红框定位 ${escapeHtml(label)}"
              >
                <img class="item-clip-thumb" src="${escapeHtml(src.clip_url)}" alt="${escapeHtml(
                  it.title
                )} - ${escapeHtml(label)}" loading="lazy" />
              </button>
              <div class="item-clip-footer">
                <span>${escapeHtml(label)}</span>
                <a class="item-clip-dl" href="${escapeHtml(src.clip_url)}?download=1" download>↓ 下载</a>
              </div>
            </div>
          `;
        })
        .join('');
      const clipsStripHtml = clipCards ? `<div class="item-clips-strip">${clipCards}</div>` : '';
      return `
        <article class="news-item-card ${it.selected ? 'is-selected' : ''}" data-item-id="${escapeHtml(it.id)}">
          <div class="news-item-top">
            <label class="news-item-check">
              <input type="checkbox" class="curate-item-checkbox" ${it.selected ? 'checked' : ''} />
              <span class="news-item-title">${escapeHtml(it.title)}</span>
            </label>
            <div class="news-item-controls">
              <button type="button" class="item-move-btn" data-move="up" ${isFirst ? 'disabled' : ''} title="上移顺序">↑</button>
              <button type="button" class="item-move-btn" data-move="down" ${isLast ? 'disabled' : ''} title="下移顺序">↓</button>
            </div>
          </div>
          <div class="news-item-badges">
            <span class="imp-badge imp-${Number(it.importance) || 3}">${stars(it.importance)} (${Number(it.importance) || 3}/5)</span>
            <span class="cat-badge">${escapeHtml(it.category)}</span>
            ${srcBtns}
          </div>
          <p class="news-item-summary">${escapeHtml(it.summary)}</p>
          ${clipsStripHtml}
          ${it.importance_reason ? `<div class="news-item-reason">评分依据：${escapeHtml(it.importance_reason)}</div>` : ''}
        </article>
      `;
    })
    .join('');
}

function scheduleSaveCurateSelection() {
  const date = els.curateDateSelect?.value;
  const items = state.curate.itemsData?.items;
  if (!date || !Array.isArray(items)) return;

  window.clearTimeout(state.curate.saveTimer);
  state.curate.saveTimer = window.setTimeout(async () => {
    try {
      const selectedIds = items.filter((it) => it.selected).map((it) => it.id);
      const orderedIds = items.map((it) => it.id);
      const res = await fetch('/api/digest/items/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, selectedIds, orderedIds }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || `HTTP ${res.status}`);
      }
    } catch (err) {
      showCurateMsg(`保存勾选状态失败：${err.message}`);
    }
  }, 260);
}

async function refreshCurateWorkspace() {
  if (!els.curateDateSelect) return;
  const date = els.curateDateSelect.value;
  state.curate.date = date;

  if (!date) {
    els.curateOcrBadge.className = 'status-badge idle';
    els.curateOcrBadge.textContent = '暂无已抓日期';
    els.curateItemsBadge.className = 'status-badge idle';
    els.curateItemsBadge.textContent = '条目未解析';
    state.curate.itemsData = null;
    renderCurateItems();
    return;
  }

  if (state.curate.lastDate && state.curate.lastDate !== date) {
    renderCurateResult('');
    els.curateResultMeta.textContent = '勾选左侧新闻条目并可上下调序，点击「基于所选条目生成预览」';
  }

  const node = (state.archive?.nodes || []).find((n) => n.date === date);
  if (els.curateOpenSavedBtn) {
    els.curateOpenSavedBtn.disabled = !node?.digest_markdown;
  }

  try {
    const [promptRes, itemsRes, cardsRes] = await Promise.all([
      fetch(`/api/digest/prompt?date=${encodeURIComponent(date)}`, { cache: 'no-store' }),
      fetch(`/api/digest/items?date=${encodeURIComponent(date)}`, { cache: 'no-store' }),
      fetch(`/api/digest/xhs-cards?date=${encodeURIComponent(date)}`, { cache: 'no-store' }),
    ]);
    const promptData = await promptRes.json();
    const itemsJson = await itemsRes.json();
    const cardsJson = await cardsRes.json().catch(() => ({}));

    const tr = promptData.selection_preview?.transcript;
    const cached = Number(tr?.cached_count) || 0;
    const total = Number(tr?.total_selected) || 0;
    state.curate.ocrExists = total > 0 && cached >= total;

    if (total > 0 && cached >= total) {
      els.curateOcrBadge.className = 'status-badge completed';
      els.curateOcrBadge.textContent = `文字已缓存 ${cached}/${total} 版`;
    } else {
      els.curateOcrBadge.className = 'status-badge idle';
      els.curateOcrBadge.textContent = total ? `待识图 ${Math.max(0, total - cached)}/${total} 版` : '未识图';
    }

    if (itemsJson.exists && itemsJson.items_data?.items?.length) {
      state.curate.itemsData = itemsJson.items_data;
      els.curateItemsBadge.className = 'status-badge completed';
      els.curateItemsBadge.textContent = `已拆 ${itemsJson.items_data.items.length} 条`;
    } else {
      state.curate.itemsData = null;
      els.curateItemsBadge.className = 'status-badge idle';
      els.curateItemsBadge.textContent = '待 AI 拆条';
    }
    renderCurateItems();
    renderCurateXhsCards(cardsJson?.exists ? cardsJson.cards_data : null);
  } catch (err) {
    showCurateMsg(`加载选题状态失败：${err.message}`);
  }
}

async function runCurateOcr() {
  const date = els.curateDateSelect.value;
  if (!date) return;
  showCurateMsg('');
  try {
    els.curateOcrBtn.disabled = true;
    els.curateOcrBadge.textContent = '⏳ 正在识别版面文字…';
    const res = await fetch('/api/digest/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    showCurateMsg(`阶段一版面文字已更新（共 ${data.ocr_stats?.totalPages || 0} 版），可继续 AI 拆条。`);
    await refreshCurateWorkspace();
  } catch (err) {
    showCurateMsg(`提取版面文字失败：${err.message}`);
  } finally {
    els.curateOcrBtn.disabled = false;
  }
}

async function runCurateParse(force) {
  const date = els.curateDateSelect.value;
  if (!date) return;
  showCurateMsg('');
  try {
    els.curateParseBtn.disabled = true;
    els.curateReparseBtn.disabled = true;
    els.curateItemsBadge.textContent = '⏳ AI 拆条与评分中…';
    const res = await fetch('/api/digest/items/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, force: Boolean(force) }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    state.curate.itemsData = data.items_data;
    const total = data.items_data?.items?.length || 0;
    const sec = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(1);
    showCurateMsg(
      data.reused_cache
        ? `已加载缓存的 ${total} 条新闻清单。`
        : `阶段二拆条完成：共解析 ${total} 条新闻与公告（耗时 ${sec}s），已按重要度预选推荐条目。`
    );
    await refreshCurateWorkspace();
  } catch (err) {
    showCurateMsg(`AI 拆条失败：${err.message}`);
  } finally {
    els.curateParseBtn.disabled = false;
    els.curateReparseBtn.disabled = false;
  }
}

async function runCurateClip() {
  const date = els.curateDateSelect.value;
  if (!date) return;
  if (!state.curate.itemsData?.items?.length) {
    showCurateMsg('请先点击「🧩 AI 拆条与重要度评分」解析新闻条目。');
    return;
  }
  showCurateMsg('');
  try {
    els.curateClipBtn.disabled = true;
    els.curateClipBtn.textContent = '⏳ 正在定位裁剪…';
    const res = await fetch('/api/digest/items/clips', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, onlySelected: false }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    state.curate.itemsData = data.items_data;
    renderCurateItems();
    showCurateMsg(
      `新闻块定位裁剪完成：新裁剪 ${data.located_count || 0} 张，复用 ${data.skipped_count || 0} 张。点击缩略图可定位原报，或直接下载切片。`
    );
  } catch (err) {
    showCurateMsg(`新闻块定位裁剪失败：${err.message}`);
  } finally {
    els.curateClipBtn.disabled = false;
    els.curateClipBtn.textContent = '✂️ 定位裁剪新闻块';
  }
}

function renderCurateXhsCards(cardsData) {
  if (!els.curateXhsCardsPanel || !els.curateXhsCardsGrid) return;
  const cards = Array.isArray(cardsData?.cards) ? cardsData.cards : [];
  if (cards.length === 0) {
    els.curateXhsCardsPanel.classList.add('hidden');
    els.curateXhsCardsGrid.innerHTML = '';
    return;
  }

  els.curateXhsCardsPanel.classList.remove('hidden');
  if (els.curateXhsCardsTitle) {
    els.curateXhsCardsTitle.textContent = `🎴 小红书 3:4 报摘切片卡片（${cards.length} 张）`;
  }
  els.curateXhsCardsGrid.innerHTML = cards
    .map(
      (c) => `
      <div class="xhs-card-tile">
        <a href="${escapeHtml(c.card_url)}" target="_blank" rel="noreferrer" title="点击查看大图：${escapeHtml(c.title)}">
          <img class="xhs-card-img" src="${escapeHtml(c.card_url)}?t=${Date.now()}" alt="${escapeHtml(c.title)}" loading="lazy" />
        </a>
        <div class="xhs-card-meta">
          <span title="${escapeHtml(c.title)}">#${c.index} 《${escapeHtml(c.paper_name)}》${escapeHtml(c.edition)}</span>
          <a class="item-clip-dl" href="${escapeHtml(c.card_url)}?download=1" download>↓ 下载</a>
        </div>
      </div>
    `
    )
    .join('');
}

async function runCurateXhsCards() {
  const date = els.curateDateSelect.value;
  if (!date) return;
  if (!state.curate.itemsData?.items?.length) {
    showCurateMsg('请先点击「🧩 AI 拆条与重要度评分」并执行「✂️ 定位裁剪新闻块」。');
    return;
  }
  showCurateMsg('');
  try {
    els.curateXhsCardsBtn.disabled = true;
    els.curateXhsCardsBtn.textContent = '⏳ 正在渲染 3:4 卡片…';
    const res = await fetch('/api/digest/xhs-cards', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, force: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderCurateXhsCards(data.cards_data);
    showCurateMsg(
      `已生成 ${data.cards_data?.count || 0} 张小红书 3:4 报摘切片卡片，可在右侧下方预览或下载。`
    );
  } catch (err) {
    showCurateMsg(`生成小红书 3:4 卡片失败：${err.message}`);
  } finally {
    els.curateXhsCardsBtn.disabled = false;
    els.curateXhsCardsBtn.textContent = '🎴 生成小红书 3:4 卡片';
  }
}

async function runCurateGenerate() {
  const date = els.curateDateSelect.value;
  if (!date) return;
  const items = state.curate.itemsData?.items || [];
  const selectedIds = items.filter((it) => it.selected).map((it) => it.id);
  if (items.length === 0) {
    showCurateMsg('请先点击「🧩 AI 拆条与重要度评分」解析新闻条目。');
    return;
  }
  if (selectedIds.length === 0) {
    showCurateMsg('请至少勾选 1 条新闻后再生成汇总稿。');
    return;
  }

  showCurateMsg('');
  try {
    els.curateGenerateBtn.disabled = true;
    els.curateGenerateBtn.textContent = '⏳ 正在按所选条目生成…';
    els.curateResultMeta.textContent = `正在基于 ${selectedIds.length} 条精选新闻生成 ${date} 预览稿…`;
    const res = await fetch('/api/digest/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        style: els.curateStyleSelect.value,
        selectedItemIds: selectedIds,
        useCuratedItems: true,
        overwrite: false,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    state.curate.lastDate = date;
    renderCurateResult(data.markdown);
    const sec = ((Number(data.elapsed_ms) || 0) / 1000).toFixed(1);
    const tokens = data.usage?.total_tokens ? ` · Tokens ${data.usage.total_tokens}` : '';
    els.curateResultMeta.textContent = `预览完成 [${date}] · 基于 ${data.selected_items_count || selectedIds.length} 条所选新闻 · 模型 ${data.model || '-'} · 耗时 ${sec}s${tokens}`;
  } catch (err) {
    els.curateResultMeta.textContent = `生成失败：${err.message}`;
    showCurateMsg(`生成失败：${err.message}`);
  } finally {
    els.curateGenerateBtn.disabled = false;
    els.curateGenerateBtn.textContent = '✍️ 基于所选条目生成预览';
  }
}

function bindCurateEvents() {
  if (!els.curateDateSelect) return;

  els.curateDateSelect.addEventListener('change', () => {
    state.curate.categoryFilter = 'all';
    refreshCurateWorkspace();
  });
  els.curateFilterMode.addEventListener('change', () => {
    state.curate.modeFilter = els.curateFilterMode.value;
    renderCurateItems();
  });

  els.curateCategoryFilters.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    state.curate.categoryFilter = btn.dataset.cat;
    renderCurateItems();
  });

  els.curateSelectRecommendedBtn.addEventListener('click', () => {
    const items = state.curate.itemsData?.items;
    if (!items?.length) return;
    const maxDefault = Math.min(7, items.length);
    const selectedSet = new Set();
    const commercial = new Set(['金融商业', '社会民生', '广告物价']);
    items
      .filter((it) => commercial.has(it.category) && it.importance >= 3)
      .slice(0, 2)
      .forEach((it) => selectedSet.add(it.id));
    for (const it of items) {
      if (selectedSet.size >= maxDefault) break;
      if (it.importance >= 4) selectedSet.add(it.id);
    }
    for (const it of items) {
      if (selectedSet.size >= Math.min(5, items.length)) break;
      selectedSet.add(it.id);
    }
    items.forEach((it) => {
      it.selected = selectedSet.has(it.id);
    });
    renderCurateItems();
    scheduleSaveCurateSelection();
  });

  els.curateSelectAllBtn.addEventListener('click', () => {
    const items = state.curate.itemsData?.items;
    if (!items?.length) return;
    const visibleIds = new Set(getVisibleCurateItems().map((it) => it.id));
    items.forEach((it) => {
      if (visibleIds.has(it.id)) it.selected = true;
    });
    renderCurateItems();
    scheduleSaveCurateSelection();
  });

  els.curateClearSelectionBtn.addEventListener('click', () => {
    const items = state.curate.itemsData?.items;
    if (!items?.length) return;
    items.forEach((it) => {
      it.selected = false;
    });
    renderCurateItems();
    scheduleSaveCurateSelection();
  });

  els.curateItemsList.addEventListener('change', (e) => {
    const cb = e.target.closest('.curate-item-checkbox');
    if (!cb) return;
    const card = cb.closest('[data-item-id]');
    const item = (state.curate.itemsData?.items || []).find((it) => it.id === card?.dataset.itemId);
    if (!item) return;
    item.selected = cb.checked;
    card.classList.toggle('is-selected', item.selected);
    updateCurateSelectedCounter();
    scheduleSaveCurateSelection();
  });

  els.curateItemsList.addEventListener('click', (e) => {
    if (e.target.closest('.item-clip-dl')) {
      e.stopPropagation();
      return;
    }

    const srcBtn = e.target.closest('[data-source-paper]');
    if (srcBtn) {
      e.stopPropagation();
      let box2d = null;
      if (srcBtn.dataset.box2d) {
        try {
          box2d = JSON.parse(srcBtn.dataset.box2d);
        } catch {
          box2d = null;
        }
      }
      openReaderForPaper(
        srcBtn.dataset.sourceDate || els.curateDateSelect.value,
        srcBtn.dataset.sourcePaper,
        srcBtn.dataset.sourceEdition,
        box2d
      );
      return;
    }

    const moveBtn = e.target.closest('[data-move]');
    if (!moveBtn) return;
    const card = moveBtn.closest('[data-item-id]');
    const items = state.curate.itemsData?.items;
    if (!card || !items) return;
    const idx = items.findIndex((it) => it.id === card.dataset.itemId);
    const delta = moveBtn.dataset.move === 'up' ? -1 : 1;
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= items.length) return;
    const [moved] = items.splice(idx, 1);
    items.splice(nextIdx, 0, moved);
    items.forEach((it, i) => {
      it.order = i;
    });
    renderCurateItems();
    scheduleSaveCurateSelection();
  });

  els.curateOcrBtn.addEventListener('click', runCurateOcr);
  els.curateParseBtn.addEventListener('click', () => runCurateParse(false));
  els.curateReparseBtn.addEventListener('click', () => runCurateParse(true));
  if (els.curateClipBtn) {
    els.curateClipBtn.addEventListener('click', runCurateClip);
  }
  if (els.curateXhsCardsBtn) {
    els.curateXhsCardsBtn.addEventListener('click', runCurateXhsCards);
  }
  els.curateGenerateBtn.addEventListener('click', runCurateGenerate);

  els.curateViewRenderedBtn.addEventListener('click', () => setCurateResultView('rendered'));
  els.curateViewRawBtn.addEventListener('click', () => setCurateResultView('raw'));
  els.curateResultRaw.addEventListener('input', () => {
    state.curate.lastMarkdown = els.curateResultRaw.value;
    els.curateResultRendered.innerHTML = renderMarkdownSafe(els.curateResultRaw.value);
  });

  els.curateJumpPromptBtn.addEventListener('click', () => {
    if (els.plDateSelect && els.curateDateSelect.value) {
      els.plDateSelect.value = els.curateDateSelect.value;
    }
    if (els.plStyleSelect && els.curateStyleSelect.value) {
      els.plStyleSelect.value = els.curateStyleSelect.value;
      els.plStyleSelect.dispatchEvent(new Event('change'));
    }
    switchWorkbenchTab('prompt');
  });

  els.curateCopyBtn.addEventListener('click', async () => {
    const text = els.curateResultRaw.value;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      els.curateCopyBtn.textContent = '✓ 已复制';
      window.setTimeout(() => {
        els.curateCopyBtn.textContent = '复制预览 Markdown';
      }, 2000);
    } catch {
      showCurateMsg('复制失败，请切换到「Markdown 原文」手动复制。');
    }
  });

  els.curateAdoptBtn.addEventListener('click', async () => {
    const date = state.curate.lastDate || els.curateDateSelect.value;
    const markdown = els.curateResultRaw.value;
    if (!date || !markdown.trim()) return;
    showCurateMsg('');
    try {
      els.curateAdoptBtn.disabled = true;
      const res = await fetch('/api/digest/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date, markdown }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      els.curateResultMeta.textContent = `已采纳保存为 ${date} 正式汇总稿（${data.digest_filename}）`;
      showCurateMsg(`已保存正式汇总稿并自动刷新封面：${data.digest_filename}。如需同步公网请执行 npm run cf:deploy。`);
      await loadArchive();
    } catch (err) {
      showCurateMsg(`采纳保存失败：${err.message}`);
    } finally {
      els.curateAdoptBtn.disabled = false;
    }
  });

  els.curateOpenSavedBtn.addEventListener('click', () => {
    const date = els.curateDateSelect.value;
    const node = (state.archive?.nodes || []).find((n) => n.date === date);
    if (!node?.digest_markdown) return;
    openDigestModal(
      `百年前的今天 · ${node.date}`,
      `${node.minguo_date ? `${node.minguo_date} · ` : ''}${node.event || ''}`,
      node.digest_markdown,
      node.digest_url,
      {
        date: node.date,
        coverUrl: node.xhs_cover_image_url,
        coverPrompt: node.xhs_cover_prompt,
        coverKeywords: node.xhs_cover_keywords,
      }
    );
  });
}

bindEvents();
loadArchive();
loadJobs();
