/**
 * 1926–1928 民国报刊地名识别、阵营归属与行军/迁徙路线抽取器
 */

const OVERSEAS_PLACES = [
  { name: '东京', lonLat: [139.69, 35.69], region: '日本', isCountry: false, aliases: ['东京', '東京'] },
  { name: '横滨', lonLat: [139.64, 35.44], region: '日本', isCountry: false, aliases: ['横滨', '橫濱'] },
  { name: '大阪', lonLat: [135.5, 34.69], region: '日本', isCountry: false, aliases: ['大阪'] },
  { name: '伦敦', lonLat: [0.12, 51.51], region: '英国', isCountry: false, aliases: ['伦敦', '倫敦', '下议院', '下議院', '英镑'] },
  { name: '巴黎', lonLat: [2.35, 48.86], region: '法国', isCountry: false, aliases: ['巴黎'] },
  { name: '莫斯科', lonLat: [37.62, 55.75], region: '苏俄', isCountry: false, aliases: ['莫斯科'] },
  { name: '华盛顿', lonLat: [-77.04, 38.91], region: '美国', isCountry: false, aliases: ['华盛顿', '華盛頓', '纽约', '紐約'] },
  { name: '柏林', lonLat: [13.4, 52.52], region: '德国', isCountry: false, aliases: ['柏林'] },
  { name: '日内瓦', lonLat: [6.14, 46.2], region: '瑞士', isCountry: false, aliases: ['日内瓦', '国联', '國聯'] },
  { name: '日本', lonLat: [139.69, 35.69], region: '日本', isCountry: true, aliases: ['日本'] },
  { name: '英国', lonLat: [0.12, 51.51], region: '英国', isCountry: true, aliases: ['英国', '英國', '英外相', '英法'] },
  { name: '法国', lonLat: [2.35, 48.86], region: '法国', isCountry: true, aliases: ['法国', '法國'] },
  { name: '苏俄', lonLat: [37.62, 55.75], region: '苏俄', isCountry: true, aliases: ['苏俄', '蘇俄', '苏联', '蘇聯'] },
  { name: '美国', lonLat: [-77.04, 38.91], region: '美国', isCountry: true, aliases: ['美国', '美國'] },
  { name: '德国', lonLat: [13.4, 52.52], region: '德国', isCountry: true, aliases: ['德国', '德國'] },
];

// 国内都市、战地与 1926 报刊常见机构地标（精确名 + 别名）
const DOMESTIC_PLACES = [
  { name: '天津', adcode: '120000', lonLat: [117.2, 39.12], aliases: ['天津', '津门', '津門', '蔡园', '蔡家園', '蔡園', '爱国早报'] },
  { name: '北京', adcode: '110000', lonLat: [116.4, 39.9], aliases: ['北京', '北平', '京兆', '城南游艺园', '大北照像馆', '大北照相馆', '大观园'] },
  { name: '上海', adcode: '310000', lonLat: [121.47, 31.23], aliases: ['上海', '沪上', '滬上', '静安寺路', '四马路', '商务印书馆', '中华书局', '浙江兴业银行', '大生第一纺织', '华商证券交易所', '中西大药房', '上海法政大学'] },
  { name: '南京', adcode: '320000', lonLat: [118.78, 32.06], aliases: ['南京', '江宁', '龙潭'] },
  { name: '浦口', adcode: '320000', lonLat: [118.63, 32.15], aliases: ['浦口'] },
  { name: '徐州', adcode: '320000', lonLat: [117.18, 34.26], aliases: ['徐州', '铜山'] },
  { name: '南通', adcode: '320000', lonLat: [120.89, 31.98], aliases: ['南通'] },
  { name: '镇江', adcode: '320000', lonLat: [119.45, 32.2], aliases: ['镇江'] },
  { name: '苏州', adcode: '320000', lonLat: [120.62, 31.3], aliases: ['苏州'] },
  { name: '无锡', adcode: '320000', lonLat: [120.3, 31.57], aliases: ['无锡'] },
  { name: '蚌埠', adcode: '340000', lonLat: [117.39, 32.94], aliases: ['蚌埠'] },
  { name: '安庆', adcode: '340000', lonLat: [117.05, 30.52], aliases: ['安庆', '皖省', '安徽'] },
  { name: '芜湖', adcode: '340000', lonLat: [118.37, 31.33], aliases: ['芜湖'] },
  { name: '杭州', adcode: '330000', lonLat: [120.15, 30.28], aliases: ['杭州', '浙江', '浙江省', '浙省'] },
  { name: '宁波', adcode: '330000', lonLat: [121.55, 29.87], aliases: ['宁波'] },
  { name: '福州', adcode: '350000', lonLat: [119.3, 26.08], aliases: ['福州', '闽江', '福建', '闽省'] },
  { name: '延平', adcode: '350000', lonLat: [118.18, 26.64], aliases: ['延平', '南平'] },
  { name: '漳州', adcode: '350000', lonLat: [117.65, 24.51], aliases: ['漳州'] },
  { name: '泉州', adcode: '350000', lonLat: [118.68, 24.87], aliases: ['泉州'] },
  { name: '厦门', adcode: '350000', lonLat: [118.08, 24.48], aliases: ['厦门'] },
  { name: '武昌', adcode: '420000', lonLat: [114.31, 30.55], aliases: ['武昌'] },
  { name: '汉口', adcode: '420000', lonLat: [114.28, 30.59], aliases: ['汉口'] },
  { name: '武汉', adcode: '420000', lonLat: [114.3, 30.58], aliases: ['武汉', '湖北', '鄂局'] },
  { name: '岳阳', adcode: '430000', lonLat: [113.13, 29.36], aliases: ['岳阳', '岳州'] },
  { name: '长沙', adcode: '430000', lonLat: [112.94, 28.23], aliases: ['长沙', '湖南'] },
  { name: '南昌', adcode: '360000', lonLat: [115.86, 28.68], aliases: ['南昌', '江西'] },
  { name: '九江', adcode: '360000', lonLat: [116.0, 29.71], aliases: ['九江'] },
  { name: '广州', adcode: '440000', lonLat: [113.26, 23.13], aliases: ['广州', '广东', '粤省'] },
  { name: '汕头', adcode: '440000', lonLat: [116.68, 23.35], aliases: ['汕头'] },
  { name: '南宁', adcode: '450000', lonLat: [108.37, 22.82], aliases: ['南宁', '广西'] },
  { name: '济南', adcode: '370000', lonLat: [117.0, 36.67], aliases: ['济南', '山东'] },
  { name: '德州', adcode: '370000', lonLat: [116.36, 37.45], aliases: ['德州'] },
  { name: '青岛', adcode: '370000', lonLat: [120.38, 36.07], aliases: ['青岛'] },
  { name: '奉天', adcode: '210000', lonLat: [123.43, 41.8], aliases: ['奉天', '沈阳', '瀋陽', '皇姑屯'] },
  { name: '长春', adcode: '220000', lonLat: [125.32, 43.82], aliases: ['长春', '吉林'] },
  { name: '哈尔滨', adcode: '230000', lonLat: [126.53, 45.8], aliases: ['哈尔滨', '黑龙江'] },
  { name: '落垡', adcode: '130000', lonLat: [116.84, 39.42], aliases: ['落垡', '廊坊'] },
  { name: '保定', adcode: '130000', lonLat: [115.47, 38.87], aliases: ['保定', '直隶', '河北'] },
  { name: '石家庄', adcode: '130000', lonLat: [114.51, 38.04], aliases: ['石家庄', '正定'] },
  { name: '山海关', adcode: '130000', lonLat: [119.75, 40.0], aliases: ['山海关', '秦皇岛'] },
  { name: '太原', adcode: '140000', lonLat: [112.55, 37.86], aliases: ['太原', '山西', '晋省'] },
  { name: '张家口', adcode: '130000', lonLat: [114.88, 40.82], aliases: ['张家口', '察哈尔'] },
  { name: '归绥', adcode: '150000', lonLat: [111.75, 40.84], aliases: ['归绥', '绥远', '五原'] },
  { name: '西安', adcode: '610000', lonLat: [108.95, 34.26], aliases: ['西安', '陕西', '陕省'] },
  { name: '潼关', adcode: '610000', lonLat: [110.29, 34.61], aliases: ['潼关', '阌乡', '閿鄉'] },
  { name: '洛阳', adcode: '410000', lonLat: [112.45, 34.62], aliases: ['洛阳', '豫西'] },
  { name: '郑州', adcode: '410000', lonLat: [113.66, 34.76], aliases: ['郑州', '河南', '开封', '豫省'] },
  { name: '信阳', adcode: '410000', lonLat: [114.07, 32.12], aliases: ['信阳'] },
  { name: '兰州', adcode: '620000', lonLat: [103.83, 36.06], aliases: ['兰州', '甘肃'] },
  { name: '重庆', adcode: '500000', lonLat: [106.55, 29.56], aliases: ['重庆', '川东'] },
  { name: '成都', adcode: '510000', lonLat: [104.07, 30.67], aliases: ['成都', '四川'] },
  { name: '贵阳', adcode: '520000', lonLat: [106.63, 26.65], aliases: ['贵阳', '黔东', '贵州'] },
  { name: '昆明', adcode: '530000', lonLat: [102.83, 24.88], aliases: ['昆明', '云南'] },
];

// 仅在固定安全上下文中匹配单字简称（避免“东京”误中“京”、“苏俄”误中“苏”，也不在“津浦路/京汉路”等铁路名中误判城市）
const SAFE_COMPOUNDS = [
  { regex: /(?:赴|抵|在|由|离|回)津(?:门)?/, placeName: '天津', isArmyOrGeneric: false },
  { regex: /(?:抵|离|入|在|回)京/, placeName: '北京', isArmyOrGeneric: false },
  { regex: /(?:迁|赴|抵|来|在|返|回)沪/, placeName: '上海', isArmyOrGeneric: false },
  { regex: /(?:入|赴|抵|在)皖/, placeName: '安庆', isArmyOrGeneric: false },
  { regex: /皖军/, placeName: '安庆', isArmyOrGeneric: true },
  { regex: /(?:入|援|在)苏/, placeName: '徐州', isArmyOrGeneric: false },
  { regex: /(?:入|赴|在)浙|浙闽|浙赣/, placeName: '杭州', isArmyOrGeneric: false },
  { regex: /(?:入|赴|在)闽/, placeName: '福州', isArmyOrGeneric: false },
  { regex: /鲁军/, placeName: '济南', isArmyOrGeneric: true },
  { regex: /粤军/, placeName: '广州', isArmyOrGeneric: true },
  { regex: /(?:回|退|赴)奉/, placeName: '奉天', isArmyOrGeneric: false },
  { regex: /奉军/, placeName: '奉天', isArmyOrGeneric: true },
  { regex: /西北军/, placeName: '西安', isArmyOrGeneric: true },
];

const PAPER_HOME = {
  申报: '上海',
  时报: '上海',
  大公报: '天津',
  益世报: '天津',
  晨报: '北京',
  华北日报: '北京',
  中央日报: '南京',
  国民日报: '广州',
  大刚报: '南京',
  新华日报: '武汉',
};

const PLACE_BY_NAME = new Map(DOMESTIC_PLACES.map((p) => [p.name, p]));

function buildMatchTokenList() {
  const tokens = [];
  for (const ov of OVERSEAS_PLACES) {
    for (const al of ov.aliases) {
      tokens.push({ alias: al, isOverseas: true, place: ov });
    }
  }
  for (const dm of DOMESTIC_PLACES) {
    for (const al of dm.aliases) {
      tokens.push({ alias: al, isOverseas: false, place: dm });
    }
  }
  // 长词优先匹配，避免子串歧义
  tokens.sort((a, b) => b.alias.length - a.alias.length);
  return tokens;
}

const MATCH_TOKENS = buildMatchTokenList();

function findAllMentionedPlaces(text, { includeArmyCompounds = true } = {}) {
  const s = String(text || '');
  if (!s) return { overseas: [], domestic: [], hits: [] };

  let masked = s;
  const hits = [];

  for (const tok of MATCH_TOKENS) {
    let idx = masked.indexOf(tok.alias);
    while (idx !== -1) {
      hits.push({
        idx,
        end: idx + tok.alias.length,
        isOverseas: tok.isOverseas,
        place: tok.place,
        alias: tok.alias,
        isArmyOrGeneric: false,
      });
      const stars = '\u0000'.repeat(tok.alias.length);
      masked = masked.slice(0, idx) + stars + masked.slice(idx + tok.alias.length);
      idx = masked.indexOf(tok.alias, idx + tok.alias.length);
    }
  }

  for (const sc of SAFE_COMPOUNDS) {
    if (!includeArmyCompounds && sc.isArmyOrGeneric) continue;
    const re = new RegExp(sc.regex.source, 'g');
    let m;
    while ((m = re.exec(masked)) !== null) {
      const p = PLACE_BY_NAME.get(sc.placeName);
      if (p) {
        hits.push({
          idx: m.index,
          end: m.index + m[0].length,
          isOverseas: false,
          place: p,
          alias: m[0],
          isArmyOrGeneric: sc.isArmyOrGeneric,
        });
      }
    }
  }

  hits.sort((a, b) => a.idx - b.idx);

  const overseas = [];
  const seenOv = new Set();
  const domestic = [];
  const seenDom = new Set();

  for (const h of hits) {
    if (h.isOverseas) {
      if (!seenOv.has(h.place.name)) {
        seenOv.add(h.place.name);
        overseas.push(h.place);
      }
    } else {
      if (!seenDom.has(h.place.name)) {
        seenDom.add(h.place.name);
        domestic.push(h.place);
      }
    }
  }

  return { overseas, domestic, hits };
}

function inferFaction(text) {
  const s = String(text || '');
  if (/(?:张作霖|张学良|张宗昌|奉军|奉系|鲁军|直鲁|安国军|杨宇霆)/.test(s)) return 'fengtian';
  if (/(?:孙传芳|五省联军|周荫人|陈调元|齐燮元|郑俊彦|孟昭月|白宝山)/.test(s)) return 'sun';
  if (/(?:国民革命军|北伐军|国民政府|党军|何应钦|蒋中正|蒋介石|唐生智|粤军|革命军)/.test(s)) return 'kmt';
  if (/(?:冯玉祥|西北军|国民军|于右任)/.test(s)) return 'guomin';
  if (/(?:吴佩孚|刘镇华|直系)/.test(s)) return 'zhili';
  if (/(?:阎锡山|晋军|晋系)/.test(s)) return 'shanxi';
  return '';
}

function normalizeCategory(rawCat, text) {
  const c = String(rawCat || '').trim();
  if (c === '军事') return '军事';
  if (c === '时政' || c === '外交' || c === '时政外交') return '时政外交';
  if (c === '金融商业' || c === '广告物价' || c === '财经') return '金融商业';
  if (c === '国际') return '时政外交';
  if (c === '社会民生') return '社会民生';
  if (/(?:军事|战事|军队|司令|南下|北伐|退守|溃退|抵抗|克复|兵|师|旅)/.test(text)) return '军事';
  if (/(?:银行|储蓄|保险|公债|资本|廉价|公司|发钞|兑换|交易所)/.test(text)) return '金融商业';
  if (/(?:外长|公使|大使|外交|关税|国民政府|党部|通电|安国军)/.test(text)) return '时政外交';
  return '社会民生';
}

function extractRouteFromText(text) {
  const s = String(text || '');
  if (!s) return null;

  const moveVerb = /(?:由|自|从|离|退出|迁往?|迁移|抵达?|赴|退至|退往|撤退至?|集中于?|移交|进驻|入关入|进入)/;
  const clauses = s.split(/[。；！？\n]/);

  for (const clause of clauses) {
    if (!moveVerb.test(clause)) continue;
    // 跳过仅列举铁路名而无单一迁移动向的语句
    if (/津浦路.*京汉路|京汉路.*京奉路/.test(clause)) continue;

    // 优先使用不含“鲁军/粤军/奉军/西北军”部队泛称的精确城市命中来构线
    const { hits } = findAllMentionedPlaces(clause, { includeArmyCompounds: false });
    const domHits = hits.filter((h) => !h.isOverseas);
    if (domHits.length < 2) continue;

    // 根据起始介词/到达动词判定方向
    for (let i = 0; i < domHits.length - 1; i++) {
      const a = domHits[i];
      const b = domHits[i + 1];
      if (a.place.name === b.place.name) continue;
      const dist = Math.hypot(a.place.lonLat[0] - b.place.lonLat[0], a.place.lonLat[1] - b.place.lonLat[1]);
      if (dist < 0.35) continue;

      const beforeA = clause.slice(Math.max(0, a.idx - 4), a.idx);
      const between = clause.slice(a.end, b.idx);
      const beforeB = clause.slice(Math.max(a.end, b.idx - 5), b.idx);

      const aIsOrigin = /(?:由|自|从|离|退出|原设|发)/.test(beforeA) || /(?:南下|北上|东出|西进|迁|退|撤|移交|进驻|集中|进入|赴|抵)/.test(between);
      const bIsDest = /(?:至|到|往|抵|赴|迁|移交|进驻|集中于?|进入|入)/.test(beforeB) || /(?:南下|北上|东出|西进|退|撤)/.test(between);

      if (aIsOrigin && bIsDest) {
        return {
          fromName: a.place.name,
          fromLonLat: a.place.lonLat,
          toName: b.place.name,
          toLonLat: b.place.lonLat,
        };
      }
    }
  }
  return null;
}

function extractRoute(title, summary) {
  return extractRouteFromText(summary) || extractRouteFromText(title);
}

function parseFallbackItemsFromMarkdown(day) {
  const md = String(day.digest_body_markdown || '');
  if (!md) return [];
  const items = [];
  const seen = new Set();

  const lines = md.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const mBold =
      /^(?:[-*]\s+)?\*\*(\d+\.\s*)?([^*\n]+?)\*\*[：:\s]*(.*)$/.exec(line);
    if (mBold) {
      const title = mBold[2].replace(/[：:]+$/, '').trim();
      if (!title || /^(?:3个备选|卷首导语|时代背景|推荐配图|封面关键词)/.test(title)) continue;
      let body = (mBold[3] || '').trim();
      if (!body && i + 1 < lines.length && lines[i + 1].trim() && !lines[i + 1].trim().startsWith('#') && !lines[i + 1].trim().startsWith('**')) {
        body = lines[i + 1].trim();
      }
      if (!body) continue;
      if (seen.has(title)) continue;
      seen.add(title);

      const srcMatches = [...body.matchAll(/《([^《》]+)》\s*(第\s*\d+\s*版|头版)?/g)];
      const sources = srcMatches.map((sm) => ({
        paper_name: sm[1],
        edition: (sm[2] || '第2版').replace(/\s+/g, ''),
      }));
      items.push({
        id: `md_${items.length + 1}`,
        title,
        summary: body,
        category: '',
        sources,
      });
    }
  }

  return items.slice(0, 8);
}

/**
 * 为单个归档日期提取地图事件与行军/迁徙路线
 * @param {object} day loadPublicArchive 返回的 day 对象
 * @param {Record<string, object>} overridesMap 可选手工校准表（键：YYYY-MM-DD#item_id 或 YYYY-MM-DD#title）
 */
export function extractDayMapEvents(day, overridesMap = {}) {
  const rawItems =
    Array.isArray(day.news_items) && day.news_items.length > 0
      ? day.news_items
      : parseFallbackItemsFromMarkdown(day);

  const clipsByItemId = new Map();
  for (const cl of day.news_clips || []) {
    if (cl.item_id) clipsByItemId.set(cl.item_id, cl);
  }

  const events = [];
  const overseasEvents = [];
  const routes = [];

  for (let idx = 0; idx < rawItems.length; idx++) {
    const it = rawItems[idx];
    const override =
      overridesMap[`${day.date}#${it.id}`] || overridesMap[`${day.date}#${it.title}`] || null;
    if (override?.hidden) continue;

    const titleText = String(it.title || '');
    const summaryText = String(it.summary || '');
    const fullText = `${titleText} ${summaryText}`;

    const titleMatches = findAllMentionedPlaces(titleText, { includeArmyCompounds: false });
    const fullMatches = findAllMentionedPlaces(fullText, { includeArmyCompounds: true });
    const category = normalizeCategory(it.category, fullText);
    const faction = override?.faction || inferFaction(fullText);
    const sources = Array.isArray(it.sources) ? it.sources : [];
    const primaryPaper = sources[0]?.paper_name || day.paper_names?.[0] || '申报';
    const clip = clipsByItemId.get(it.id);
    const clipThumb = clip?.sources?.[0]?.clip_url || '';

    // 优先判断是否为纯境外国际新闻（含境外地名，且未出现明确国内地名）
    const nonArmyDomestic = findAllMentionedPlaces(fullText, { includeArmyCompounds: false }).domestic;
    if (override?.overseas || (fullMatches.overseas.length > 0 && nonArmyDomestic.length === 0)) {
      const cityOv = fullMatches.overseas.find((o) => !o.isCountry) || fullMatches.overseas[0];
      const ov = cityOv || { name: override?.place || '海外', region: '国际', lonLat: [0, 0] };
      overseasEvents.push({
        id: it.id || `ov_${idx}`,
        title: titleText,
        summary: summaryText,
        category,
        place: override?.place || ov.name,
        region: ov.region,
        sources: sources.map((s) => `《${s.paper_name}》${s.edition || ''}`),
        clip_url: clipThumb,
      });
      continue;
    }

    let chosenPlace = null;
    let locationInferred = false;

    let route = override?.route || null;
    if (!route) {
      route = extractRoute(titleText, summaryText);
    }

    if (override?.place && PLACE_BY_NAME.has(override.place)) {
      chosenPlace = PLACE_BY_NAME.get(override.place);
    } else if (route && PLACE_BY_NAME.has(route.toName) && /(?:迁|抵|入|进驻|集中|退)/.test(titleText)) {
      // 迁都/抵津/入福州/集中徐州类新闻，优先落点到事件发生或抵达的目的城市
      chosenPlace = PLACE_BY_NAME.get(route.toName);
    } else if (titleMatches.domestic.length > 0) {
      chosenPlace = titleMatches.domestic[0];
    } else if (nonArmyDomestic.length > 0) {
      chosenPlace = nonArmyDomestic[0];
    } else if (fullMatches.domestic.length > 0) {
      chosenPlace = fullMatches.domestic[0];
    } else {
      const fallbackName = PAPER_HOME[primaryPaper] || '上海';
      chosenPlace = PLACE_BY_NAME.get(fallbackName);
      locationInferred = true;
    }

    const evId = it.id || `ev_${idx}`;
    if (route) {
      routes.push({
        id: `${evId}_route`,
        eventId: evId,
        title: titleText,
        category,
        faction,
        fromName: route.fromName,
        fromLonLat: route.fromLonLat,
        toName: route.toName,
        toLonLat: route.toLonLat,
      });
    }

    events.push({
      id: evId,
      order: idx,
      title: titleText,
      summary: summaryText,
      category,
      faction,
      place: chosenPlace.name,
      adcode: chosenPlace.adcode,
      lonLat: override?.lonLat || chosenPlace.lonLat,
      locationInferred,
      isHeadline: idx === 0,
      sources: sources.map((s) => ({
        paper_name: s.paper_name,
        edition: s.edition || '第1版',
      })),
      clip_url: clipThumb,
      routeFrom: route ? route.fromName : '',
      routeTo: route ? route.toName : '',
    });
  }

  return { events, overseasEvents, routes };
}
