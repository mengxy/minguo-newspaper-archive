import 'dotenv/config';

/**
 * 集中管理双数据源（抗日战争与近代中日关系文献数据平台 modernhistory.org.cn +
 * 中国国家图书馆 read.nlc.cn）的真实接口、页面 DOM 选择器（CSS / XPath）与高清原图拦截规则。
 *
 * 【数据源说明】
 * - sourceMode = 'auto'（默认）：优先匹配馆藏，国图民国报纸库（益世报/华北日报/新华日报/大刚报）
 *   优先走 read.nlc.cn 获取 3630×5185 超高清原图，其余或缺失日期自动路由至 modernhistory.org.cn（收录 1205 种民国报纸）。
 * - sourceMode = 'modernhistory'：强制走 modernhistory.org.cn。
 * - sourceMode = 'nlc'：强制走中国国家图书馆 read.nlc.cn。
 */
const config = {
  sourceMode: (process.env.LIBRARY_SOURCE || 'auto').trim(),

  // ---------------------------------------------------------------------------
  // 1. 基础 URL（向后兼容旧环境变量，已更新为实测可用的真实地址）
  // ---------------------------------------------------------------------------
  urls: {
    baseUrl: process.env.LIBRARY_BASE_URL || 'http://read.nlc.cn',
    loginUrl:
      process.env.LIBRARY_LOGIN_URL ||
      'https://sso1.nlc.cn/sso/jsp/mylib-login.jsp?appId=90037&paramUrl=http%3A%2F%2Fread.nlc.cn%2FallSearch%2FsearchList%3FsearchType%3D60%26showType%3D1%26pageNo%3D1',
    searchUrl:
      process.env.LIBRARY_SEARCH_URL ||
      'http://read.nlc.cn/allSearch/searchList?searchType=60&showType=1&pageNo=1',
  },

  // ---------------------------------------------------------------------------
  // 2. 主数据源：抗日战争与近代中日关系文献数据平台 (modernhistory.org.cn)
  //    共建单位：中国社科院、近代史研究所、国家图书馆、国家档案局（收录 1205 种报纸）
  // ---------------------------------------------------------------------------
  modernhistory: {
    baseUrl: 'https://www.modernhistory.org.cn',
    loginUrl: process.env.MODERNHISTORY_LOGIN_URL || 'https://www.modernhistory.org.cn/#/login',
    searchApi: 'https://www.modernhistory.org.cn/backend-prod/esBook/findByPage',
    directoryApi: 'https://www.modernhistory.org.cn/backend-prod/esBook/findDirectoryByPage',
    yearsApi: 'https://www.modernhistory.org.cn/backend-prod/esBook/findYear',
    detailUrlTemplate:
      'https://www.modernhistory.org.cn/#/DocumentDetails_bz?fileCode={fileCode}&title={title}&flag=false',
    // 常见民国大报的权威 fileCode 优先顺序（命中即按日期检索；未列出的报纸会自动调用 searchApi 检索）
    paperAliases: {
      申报: ['9999_bz_00000202', '9999_bz_00000203', '9999_bz_00000204'],
      大公报: ['9999_bz_00000307', '1905_bz_00000012', '9999_bz_00000302'],
      益世报: ['9999_bz_00000308', '0008_bz_00000094', '1905_bz_00000105'],
      中央日报: ['0005_bz_00050001', '0005_bz_00050002'],
      新华日报: ['9999_bz_00000101', '0010_bz_00000023', '0010_bz_00000018'],
      解放日报: ['9999_bz_00000001'],
      晨报: ['0008_bz_01000018', '9999_bz_00000002'],
      民国日报: ['0008_bz_01000024', '0008_bz_00000209', '0005_bz_00050003'],
      时报: ['9999_bz_00000004', '0008_bz_00000236'],
      顺天时报: ['0008_bz_00000058'],
      世界日报: ['0008_bz_01000013', '0008_bz_00000237'],
    },
  },

  // ---------------------------------------------------------------------------
  // 3. 补充数据源：中国国家图书馆“民国报纸”子库 (read.nlc.cn, searchType=60)
  //    特点：原图分辨率极高（约 3630×5185），目前收录以下 4 种报纸
  // ---------------------------------------------------------------------------
  nlc: {
    baseUrl: 'http://read.nlc.cn',
    loginUrl:
      process.env.LIBRARY_LOGIN_URL ||
      'https://sso1.nlc.cn/sso/jsp/mylib-login.jsp?appId=90037&paramUrl=http%3A%2F%2Fread.nlc.cn%2FallSearch%2FsearchList%3FsearchType%3D60%26showType%3D1%26pageNo%3D1',
    searchUrl:
      process.env.LIBRARY_SEARCH_URL ||
      'http://read.nlc.cn/allSearch/searchList?searchType=60&showType=1&pageNo=1',
    detailUrlTemplate:
      'http://read.nlc.cn/allSearch/searchDetail?searchType=60&showType=1&indexName=data_1080&fid={fid}',
    knownPapers: {
      益世报: '00N000203',
      华北日报: '00N001043',
      新华日报: '00N000846',
      大刚报: '00N001037',
    },
    viewer: {
      iframeSelector: '#myframe',
      mainImageSelector: '#imageFullScreen',
      thumbLinksSelector: '.PG_gun a[onclick*="openThis"]',
      zoomInSelector: '#zoomInButton',
    },
  },

  // ---------------------------------------------------------------------------
  // 4. 登录状态与 Session 过期检测选择器（已对照国图 SSO 与近代史平台实测更新）
  // ---------------------------------------------------------------------------
  auth: {
    loggedInIndicators: [
      '.user-info',
      '.reader-name',
      '.user-name',
      'a[href*="logout"]',
      'a[href*="loginOut"]',
      'a:has-text("退出登录")',
      'a:has-text("个人中心")',
    ],

    loginFormIndicators: [
      '#username',
      '#password',
      '#login_form_btn',
      'input[type="password"]',
      '#loginForm',
      '.login-box',
    ],

    loginUrlPatterns: [
      /sso1\.nlc\.cn/i,
      /mylib-login/i,
      /#\/login/i,
      /\/login/i,
      /passport/i,
    ],
  },

  // ---------------------------------------------------------------------------
  // 5. 通用 DOM 检索/阅览器兜底选择器（保留供自定义其他地方图书馆平台扩展）
  // ---------------------------------------------------------------------------
  search: {
    paperNameInput: ['#words', '#paperName', '#title', 'input[name="words"]', 'input[placeholder*="关键词"]'],
    startDateInput: ['#startDate', 'input[name="startDate"]'],
    endDateInput: ['#endDate', 'input[name="endDate"]'],
    singleDateInput: ['#pubDate', 'input[name="pubDate"]'],
    submitButton: ['input.btn1[value*="检"]', '#searchBtn', 'button[type="submit"]'],
    resultItems: ['.search-result-item', '.list_box li', '.el-table__row'],
    resultTitleLink: ['a[href*="OpenObjectPic"]', 'a[href*="searchDetail"]', 'a'],
    noResultIndicators: ['.no-result', 'text=暂无数据', 'text=没有找到'],
  },

  viewer: {
    container: ['#imageFullScreen', '#reader-container', '.zoomableContainer', 'canvas'],
    firstEditionTriggers: ['a:has-text("第1版")', 'a:has-text("第一版")'],
    pageNumberInput: ['#pageNum', 'input.page-input'],
    zoomOriginalButtons: ['#zoomInButton', 'button[title*="原图"]', 'button[title*="放大"]'],
    loadingSpinners: ['.loading', '.spinner', '.el-loading-mask'],
  },

  // ---------------------------------------------------------------------------
  // 6. 高清扫描原图网络响应拦截规则（page.on('response')）
  // ---------------------------------------------------------------------------
  imageInterception: {
    urlPatterns: [
      /\.(jpe?g|png|jp2|jpx|webp|tiff?)(\?.*)?$/i,
      /\/iiif\/2\//i,
      /\/doc\d+\/data\d+\//i,
      /\/(getImage|readImg|pageImg|newspaper|scan)\b/i,
    ],
    excludeUrlPatterns: [
      /(logo|avatar|icon|favicon|captcha|verify|vcode|banner|sprite|bg[-_]|thumb|small|zoomIn|ZoomOut|position|arrow_)/i,
      /^data:/i,
    ],
    mimeTypes: [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/jp2',
      'image/jpx',
      'image/webp',
      'image/tiff',
      'application/octet-stream',
    ],
    minBytes: Number(process.env.MIN_HD_IMAGE_BYTES) || 81920,
    settleMs: Number(process.env.HD_IMAGE_SETTLE_MS) || 4000,
  },
};

export default config;
