// Node 构建与 Worker 均按北京时间换日，不依赖宿主机时区。
export function publicCalendar(now = Date.now()) {
  const date = new Date(now + 8 * 3600_000);
  const todayIso = date.toISOString().slice(0, 10);
  const month = date.getUTCMonth();
  date.setUTCFullYear(date.getUTCFullYear() - 100);
  if (date.getUTCMonth() !== month) date.setUTCDate(0);
  return { todayIso, isoDate: date.toISOString().slice(0, 10) };
}

export function checkedDate(name, value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error(`${name} 必须是有效日期 YYYY-MM-DD`);
  }
  return value;
}

export function publicWindow(env, calendar = publicCalendar()) {
  const since = checkedDate('since', String(env.PUBLIC_SINCE_DATE ?? '1926-11-29').trim());
  const flag = String(env.PUBLIC_UNTIL_TODAY_100 ?? 'true').trim().toLowerCase();
  const until = ['0', 'false', 'no', 'off'].includes(flag) ? '9999-12-31' : calendar.isoDate;
  return { since, until };
}
