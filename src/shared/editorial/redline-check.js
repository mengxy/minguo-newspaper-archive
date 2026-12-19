import { readFileSync } from 'node:fs';
export const sitePolicy = { offlink: false, style: true, currency: true, eraFields: [] };

const rules = JSON.parse(readFileSync(new URL('./redline-rules.json', import.meta.url), 'utf8'));
const era = new RegExp(rules.ERA_RE);
const sensitive = new RegExp(rules.SENSITIVE_RE);
const qualifier = new RegExp(rules.ERA_QUALIFIER_RE);
const compile = patterns => patterns.map(({ source, label }) => ({ re: new RegExp(source, 'i'), label }));
const links = compile(rules.LINK_PATTERNS);
const styles = compile(rules.CONTRAST_PATTERNS);
export const FORBIDDEN_LINK_RE = new RegExp(links.map(({ re }) => re.source).join('|'), 'i');
const currency = rules.CURRENCY;
const modern = new RegExp(currency.modern, 'g');
const bare = new RegExp(currency.bare);

// fields 只收可见文案，键名用于定位错误。素材路径与 X 自回复由调用方分离。
export function checkRedlinePolicy(policy, fields) {
  const errors = [];
  const warnings = [];
  for (const key of policy.eraFields) {
    const value = fields[key] || '';
    if (policy.sensitiveOnly && (!sensitive.test(value) || qualifier.test(value))) continue;
    if (!era.test(value)) errors.push(`[era] ${key} 缺少时代隔离词`);
  }
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const text = value.normalize('NFKC');
    if (policy.offlink) {
      for (const { re, label } of links) {
        if (re.test(text)) errors.push(`[offlink] ${key} 命中${label}`);
      }
    }
    if (policy.style) {
      for (const { re, label } of styles) {
        if (re.test(text)) errors.push(`[style] ${key} 命中${label}`);
      }
    }
    if (policy.currency) {
      const amounts = text.match(modern) || [];
      if (amounts.some(amount => amount.endsWith('银元'))) errors.push(`[currency] ${key} ${currency.wrongUnit}`);
      if (bare.test(text.replace(modern, ''))) warnings.push(`[currency] ${key} ${currency.review}`);
    }
  }
  return { ok: !errors.length, errors, warnings };
}
