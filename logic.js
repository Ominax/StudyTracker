// Dates, timers and statistics. No DOM and no network, so it can be tested alone.
// Days are 'YYYY-MM-DD' strings: a lesson belongs to a calendar day, not a moment.
(function (root) {
  const MAX_SESSION_SEC = 4 * 3600; // Only for older lessons with no planned length. Everything else stops at its planned end.
  const COLORS = 8; // Subject colors in style.css: s1 to s8, and s0 for gray.

  const pad = (n) => String(n).padStart(2, '0');
  const toDay = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const asUTC = (day) => new Date(day + 'T00:00:00Z');

  // The calendar day it is right now in a time zone.
  function dayIn(timeZone, now = Date.now()) {
    const read = (tz) => {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(now));
      const get = (type) => parts.find((p) => p.type === type).value;
      return `${get('year')}-${get('month')}-${get('day')}`;
    };
    try { return read(timeZone || undefined); } catch { return read(undefined); }
  }

  function addDays(day, n) {
    const d = asUTC(day);
    d.setUTCDate(d.getUTCDate() + n);
    return toDay(d);
  }

  // Weeks start on Monday.
  const weekStart = (day) => addDays(day, -((asUTC(day).getUTCDay() + 6) % 7));

  const formatDay = (day, options) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(asUTC(day));

  function relativeDay(day, today) {
    if (day === today) return 'Today';
    if (day === addDays(today, 1)) return 'Tomorrow';
    if (day === addDays(today, -1)) return 'Yesterday';
    return formatDay(day, { weekday: 'long' });
  }

  // ---------- Study blocks ----------
  // A block has startMin and endMin, in minutes after midnight on its day.
  // Lessons saved before time frames existed have neither, only optional minutes.

  const isTimed = (l) => Number.isFinite(l.startMin) && l.endMin > l.startMin;
  const plannedSec = (l) => (isTimed(l) ? l.endMin - l.startMin : l.minutes || 0) * 60;

  // Time studied, including a running timer. A timer never counts past the planned length.
  function spentSec(l, now) {
    const spent = l.spentSec || 0;
    if (l.status !== 'doing' || !l.startedAt) return spent;
    const session = Math.max(0, Math.floor((now - l.startedAt) / 1000));
    const planned = plannedSec(l);
    return planned ? Math.max(spent, Math.min(planned, spent + session)) : spent + Math.min(MAX_SESSION_SEC, session);
  }
  const leftSec = (l, now) => Math.max(0, plannedSec(l) - spentSec(l, now));

  // What a lesson looks like right now: a countdown that has run out is finished,
  // even if the device that started it was closed before it could say so.
  function settle(l, now) {
    if (l.status !== 'doing' || !l.startedAt) return l;
    if (plannedSec(l) ? leftSec(l, now) > 0 : now - l.startedAt < MAX_SESSION_SEC * 1000) return l;
    return { ...l, status: 'done', spentSec: spentSec(l, now), ranOut: true };
  }

  // The timed block that a new time frame would run into, if any.
  const clash = (lessons, startMin, endMin, exceptId) =>
    lessons.find((l) => l.id !== exceptId && isTimed(l) && l.startMin < endMin && startMin < l.endMin);

  // The block to offer next to the timer: the one whose time it is, then the next
  // one, then anything still unfinished from earlier in the day.
  function upNext(lessons, nowMin) {
    const open = lessons.filter((l) => l.status === 'todo');
    const timed = open.filter(isTimed).sort((a, b) => a.startMin - b.startMin);
    return timed.find((l) => l.startMin <= nowMin && nowMin < l.endMin) || timed.find((l) => l.startMin > nowMin) || timed[0] || open[0];
  }

  // The first free hour (or shorter gap of at least 15 minutes) from a given minute.
  function freeSlot(lessons, fromMin, length = 60) {
    const busy = lessons.filter(isTimed).sort((a, b) => a.startMin - b.startMin);
    let start = Math.min(fromMin, 1440 - 15);
    for (const l of busy) {
      if (l.endMin <= start) continue;
      if (l.startMin - start >= 15) return { startMin: start, endMin: Math.min(start + length, l.startMin) };
      start = l.endMin;
    }
    if (start > 1440 - 15) return { startMin: 1380, endMin: 1440 };
    return { startMin: start, endMin: Math.min(start + length, 1440) };
  }

  const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
  const toHHMM = (min) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;
  const timeFormat = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  const formatTime = (min) => timeFormat.format(new Date(min * 60000));
  // "9:00 – 10:30 AM". Midnight at the end of the day stays on the same date, so no dates appear.
  const formatRange = (from, to) => (to < 1440 ? timeFormat.formatRange(new Date(from * 60000), new Date(to * 60000)) : `${formatTime(from)} – ${formatTime(0)}`);
  function minuteIn(timeZone, now = Date.now()) {
    const read = (tz) => {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
      const get = (type) => +parts.find((p) => p.type === type).value;
      return get('hour') * 60 + get('minute');
    };
    try { return read(timeZone || undefined); } catch { return read(undefined); }
  }

  // ---------- Subjects ----------
  // Kept on each person's profile as [{ id, name, color, removed? }].

  const nextColor = (subjects) => {
    const used = subjects.filter((s) => !s.removed).map((s) => s.color);
    for (let c = 1; c <= COLORS; c++) if (!used.includes(c)) return c;
    return 0;
  };
  const sameName = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
  const NO_SUBJECT = { id: '', name: 'No subject', color: 0 };
  function subjectOf(lesson, subjects = []) {
    return subjects.find((s) => s.id === lesson.subjectId)
      || (lesson.topic && (subjects.find((s) => sameName(s.name, lesson.topic)) || { id: 'topic:' + lesson.topic.trim().toLowerCase(), name: lesson.topic, color: 0 }))
      || NO_SUBJECT;
  }

  // Study time per subject, largest first.
  function bySubject(lessons, subjects, now) {
    const sums = new Map();
    for (const l of lessons) {
      const sec = spentSec(l, now);
      if (!sec) continue;
      const subject = subjectOf(l, subjects);
      const row = sums.get(subject.id) || { subject, sec: 0 };
      row.sec += sec;
      sums.set(subject.id, row);
    }
    return [...sums.values()].sort((a, b) => b.sec - a.sec);
  }

  // ---------- Statistics ----------

  // { '2026-01-05': { total, done, sec } } for one person's lessons.
  function byDay(lessons, now) {
    const days = {};
    for (const l of lessons) {
      const d = (days[l.date] ||= { total: 0, done: 0, sec: 0 });
      d.total += 1;
      if (l.status === 'done') d.done += 1;
      d.sec += spentSec(l, now);
    }
    return days;
  }

  // Consecutive planned days with some study on them. Days with nothing
  // planned are rest days and don't break it. Today can add to it, never break it.
  function streak(days, today) {
    let count = 0;
    for (const day of Object.keys(days).filter((d) => d <= today).sort().reverse()) {
      if (days[day].done > 0 || days[day].sec >= 60) count += 1;
      else if (day !== today) break;
    }
    return count;
  }

  function clock(sec) {
    const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function duration(sec) {
    const min = Math.round(sec / 60);
    if (min < 60) return `${min} min`;
    return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
  }
  function ago(ms, now) {
    const min = Math.floor((now - ms) / 60000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    if (min < 1440) return `${Math.floor(min / 60)} h ago`;
    const d = Math.floor(min / 1440);
    return d === 1 ? 'yesterday' : `${d} days ago`;
  }

  const safeLink = (url) => {
    const text = (url || '').trim();
    if (!text) return '';
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : 'https://' + text);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
    } catch { return ''; }
  };

  const api = {
    dayIn, minuteIn, addDays, weekStart, formatDay, relativeDay, isTimed, plannedSec, spentSec, leftSec, settle, clash, upNext, freeSlot,
    toMin, toHHMM, formatTime, formatRange, COLORS, nextColor, sameName, subjectOf, bySubject, byDay, streak, clock, duration, ago, safeLink,
  };
  if (typeof module !== 'undefined') module.exports = api; else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
