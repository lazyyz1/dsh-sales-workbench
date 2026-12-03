import { dates, departmentFor, iso, localTime, shiftDate } from './db.mjs';

// Advance on the UTC axis. A timezone transition may interrupt the current civil hour.
export function* sliceHours(start, end, zone) {
  for (let t = start; t < end;) {
    const wall = localTime(t, zone);
    let next = Math.min(end, t + (3600 - wall.minute * 60 - wall.second) * 1000 - (((t % 1000) + 1000) % 1000));
    const sameHour = (ms) => {
      const x = localTime(ms, zone);
      return x.date === wall.date && x.hour === wall.hour;
    };
    if (!sameHour(next - 1)) {
      let lo = t + 1,
        hi = next - 1;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (sameHour(mid)) lo = mid + 1;
        else hi = mid;
      }
      next = lo;
    }
    yield { start: t, end: next, date: wall.date, hour: wall.hour };
    t = next;
  }
}
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const buckets = () => Array(24).fill(0);
export function deviceView(d, now) {
  return {
    deviceId: d.device_id,
    deviceName: d.device_name,
    online: !d.revoked_at && Date.parse(d.last_heartbeat_at) > now - 300000,
    paused: !!d.paused,
    l2Enabled: !!d.l2_enabled,
    l2Status: d.l2_status,
    lastHeartbeatAt: d.last_heartbeat_at,
    displays: JSON.parse(d.displays_json),
  };
}

export function createAnalytics({ store, auth, now, salesBridge }) {
  function measure(tenant, person, from, to, { asOf } = {}) {
    const days = dates(from, to).map((date) => ({
      date,
      hours: buckets(),
      activeSeconds: 0,
      idleSeconds: 0,
      entryCount: 0,
    }));
    const byDate = new Map(days.map((d) => [d.date, d]));
    const zone = departmentFor(store, tenant, person).timezone;
    const rows = store.all(
      `SELECT b.*,COALESCE(e.original_start,b.start_at) AS original_start FROM wp_activity_blocks b
      LEFT JOIN wp_received_events e ON e.tenant_id=b.tenant_id AND e.device_id=b.device_id AND e.event_id=substr(b.event_id,1,36)
      WHERE b.tenant_id=? AND person_id=? AND business_date BETWEEN ? AND ?
      AND (? IS NULL OR created_at<=?) ORDER BY start_at,b.device_id,b.event_id`,
      tenant,
      person,
      from,
      to,
      asOf ?? null,
      asOf ?? null,
    );
    const points = [];
    const entries = new Map();
    for (const row of rows) {
      const start = Date.parse(row.start_at),
        end = Math.min(Date.parse(row.end_at), asOf ? Date.parse(asOf) : Infinity);
      if (end <= start) continue;
      const key = JSON.stringify([row.device_id, row.event_id.split('/')[0]]);
      if (!entries.has(row.business_date)) entries.set(row.business_date, new Set());
      entries.get(row.business_date).add(key);
      points.push([start, 1, row], [end, 0, row]);
    }
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const live = new Set(),
      apps = new Map(),
      categories = new Map();
    let lastTime,
      lastActive = '',
      focusMs = 0,
      longest = 0,
      switches = 0;
    // Allocate each instant to one foreground app. Active beats idle, then the most recent start wins.
    for (const [t, open, row] of points) {
      if (t > lastTime) {
        let best;
        for (const r of live) {
          if (!best || r.state < best.state || (r.state === best.state && r.original_start > best.original_start))
            best = r;
        }
        if (best) {
          const sec = (t - lastTime) / 1000;
          const day = byDate.get(best.business_date),
            active = best.state === 'active';
          const field = active ? 'activeSeconds' : 'idleSeconds';
          day[field] += sec;
          const app = apps.get(best.app_id) ?? {
            appId: best.app_id,
            category: best.category,
            activeSeconds: 0,
            idleSeconds: 0,
          };
          apps.set(best.app_id, app);
          app[field] += sec;
          if (active) {
            day.hours[localTime(lastTime, zone).hour] += sec;
            categories.set(best.category, (categories.get(best.category) ?? 0) + sec);
            if (lastActive && lastActive !== best.app_id) switches++;
            focusMs = lastActive === best.app_id ? focusMs + (t - lastTime) : t - lastTime;
            longest = Math.max(longest, focusMs);
            lastActive = best.app_id;
          } else {
            lastActive = '';
            focusMs = 0;
          }
        } else {
          lastActive = '';
          focusMs = 0;
        }
      }
      if (open) live.add(row);
      else live.delete(row);
      lastTime = t;
    }
    for (const day of days) day.entryCount = entries.get(day.date)?.size ?? 0;
    const activeSeconds = sum(days.map((d) => d.activeSeconds)),
      idleSeconds = sum(days.map((d) => d.idleSeconds));
    const table = [...apps.values()].sort(
      (a, b) => b.activeSeconds - a.activeSeconds || a.appId.localeCompare(b.appId),
    );
    const primaryCategory = [...categories].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'other';
    return {
      days,
      table,
      primaryCategory,
      entryCount: sum(days.map((d) => d.entryCount)),
      activeSeconds,
      idleSeconds,
      totalApps: table.length,
      dailyAvgSeconds: activeSeconds / days.length,
      appSwitchCount: switches,
      longestFocusSeconds: longest / 1000,
    };
  }
  function getAppActivity(tenant, person, from, to) {
    const { table, totalApps, activeSeconds, idleSeconds, dailyAvgSeconds, appSwitchCount, longestFocusSeconds } =
      measure(tenant, person, from, to);
    const top10 = table.slice(0, 10);
    return {
      from,
      to,
      kpis: { totalApps, activeSeconds, idleSeconds, dailyAvgSeconds, appSwitchCount, longestFocusSeconds },
      top10,
      bar: top10.map((r) => ({ label: r.appId, value: r.activeSeconds })),
      pie: top10.map((r) => ({ name: r.appId, value: r.activeSeconds })),
      table,
    };
  }
  async function getOverview(tenant, person, date) {
    dates(date, date);
    const window = measure(tenant, person, shiftDate(date, -2), date),
      day = window.days[2];
    const { primaryCategory } = measure(tenant, person, date, date);
    const devices = store
      .all(
        'SELECT * FROM wp_devices WHERE tenant_id=? AND person_id=? AND revoked_at IS NULL ORDER BY device_id',
        tenant,
        person,
      )
      .map((d) => deviceView(d, now()));
    let connected = false;
    if (salesBridge?.capabilities) {
      try {
        connected = !!(await salesBridge.capabilities({ tenantId: tenant, personId: person })).connected;
      } catch {}
    }
    return {
      date,
      person: auth.person(tenant, person),
      summaryText:
        '共记录 ' + day.entryCount + ' 段活动，累计专注 ' + (day.activeSeconds / 3600).toFixed(1) + ' 小时。',
      stats: {
        entryCount: day.entryCount,
        activeSeconds: day.activeSeconds,
        idleSeconds: day.idleSeconds,
        primaryCategory,
      },
      days: window.days.map(({ date, entryCount, activeSeconds, hours }, i) => ({
        date,
        label: ['前天', '昨天', '今天'][i],
        entryCount,
        activeSeconds,
        hours: hours.map((s) => s / 60),
      })),
      devices,
      salesBridgeConnected: connected,
    };
  }
  function getHeatmap(tenant, personIds, from, to, mode = 'personal') {
    const days = dates(from, to).map((date) => ({ date, hours: buckets(), activeSeconds: 0, idleSeconds: 0 }));
    const leaderboard = [],
      yearly = new Map();
    const yearStart = to.slice(0, 4) + '-01-01',
      yearEnd = to.slice(0, 4) + '-12-31';
    for (const id of new Set(personIds)) {
      const result = measure(tenant, id, from, to);
      result.days.forEach((d, i) => {
        d.hours.forEach((s, h) => {
          days[i].hours[h] += s / 60;
        });
        days[i].activeSeconds += d.activeSeconds;
        days[i].idleSeconds += d.idleSeconds;
      });
      for (const d of measure(tenant, id, yearStart, yearEnd).days)
        yearly.set(d.date, (yearly.get(d.date) ?? 0) + d.activeSeconds);
      leaderboard.push({
        personId: id,
        displayName: auth.person(tenant, id)?.displayName,
        activeSeconds: result.activeSeconds,
      });
    }
    leaderboard.sort((a, b) => b.activeSeconds - a.activeSeconds || a.personId.localeCompare(b.personId));
    return {
      from,
      to,
      mode,
      days,
      yearly: dates(yearStart, yearEnd).map((date) => ({ date, activeSeconds: yearly.get(date) ?? 0 })),
      kpis: {
        activeSeconds: sum(days.map((d) => d.activeSeconds)),
        idleSeconds: sum(days.map((d) => d.idleSeconds)),
        activeDays: days.filter((d) => d.activeSeconds > 0).length,
        people: leaderboard.length,
      },
      leaderboard,
    };
  }
  return { measure, getOverview, getHeatmap, getAppActivity };
}
