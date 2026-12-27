(function () {
  const { html, render, useState, useEffect, useRef } = UI;
  const L = Logic;
  const ONLINE_MS = 150000; // Profiles check in every minute while the app is open.
  const HOUR_PX = 64;
  const SNAP = 15;

  let store = null;
  let toastId = 0;
  let showToast = () => {};
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
  const range = (l) => L.formatRange(l.startMin, l.endMin);
  const longDay = (day) => L.formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' });
  const nameOf = (lesson, person) => {
    const subject = L.subjectOf(lesson, person.subjects);
    return subject.id ? subject.name : lesson.title;
  };
  // What the block is about, when that says more than the subject does.
  const detailOf = (lesson, person) => (L.sameName(lesson.title, nameOf(lesson, person)) ? '' : lesson.title);

  function useNow(ms) {
    const [now, setNow] = useState(Date.now());
    useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
    return now;
  }
  const Dot = ({ color }) => html`<i class=${`dot s${color}`} aria-hidden="true"></i>`;

  // ---------- Countdown ----------

  const timeShown = (lesson, now) => L.clock(L.plannedSec(lesson) ? L.leftSec(lesson, now) : L.spentSec(lesson, now));
  // Digits keep a fixed width so the time doesn't jitter; the colons stay narrow.
  const Digits = ({ text }) => html`<span class="digits">${text.split(':').map((part, i) => html`${i > 0 && ':'}<span>${part}</span>`)}</span>`;
  const Countdown = ({ lesson }) => html`<${Digits} text=${timeShown(lesson, useNow(1000))} />`;

  // Browsers slow page timers down in background tabs, but not a worker's.
  function alarm(ms, ring) {
    const url = URL.createObjectURL(new Blob(['onmessage = (e) => setTimeout(() => postMessage(0), e.data)']));
    const worker = new Worker(url);
    worker.onmessage = ring;
    worker.postMessage(Math.max(0, ms));
    return () => { worker.terminate(); URL.revokeObjectURL(url); };
  }

  // Sound has to be unlocked by a click, so Start prepares it.
  let audio = null;
  function unlockSound() {
    try { audio ||= new AudioContext(); audio.resume(); } catch { /* The countdown works without sound. */ }
  }
  function chime() {
    if (audio?.state !== 'running') return;
    [0, 0.35, 0.7].forEach((at, i) => {
      const tone = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime + at;
      tone.frequency.value = [659, 784, 988][i];
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
      tone.connect(gain).connect(audio.destination);
      tone.start(t); tone.stop(t + 1);
    });
  }

  const extend = (lesson) => ({
    endMin: Math.min(1440, lesson.endMin + 10),
    minutes: Math.min(1440, lesson.endMin + 10) - lesson.startMin,
  });
  function startBlock(lesson) {
    unlockSound();
    // Starting a block whose time is used up gives it 10 more minutes.
    if (L.isTimed(lesson) && L.leftSec(lesson, Date.now()) === 0) store.edit(lesson, extend(lesson));
    store.start(lesson);
  }

  // Finishes your block when its countdown ends, and keeps the time left in the tab title.
  function useCountdown(raw, me) {
    const doing = raw.find((l) => l.uid === me.uid && l.status === 'doing' && l.startedAt);
    const planned = doing ? L.plannedSec(doing) : 0;
    useEffect(() => {
      if (!doing || !planned) return;
      const name = nameOf(doing, me);
      const left = L.leftSec(doing, Date.now());
      const cancel = alarm(left * 1000 + 50, () => {
        store.finish(doing);
        if (left > 0) chime();
        showToast(`${name} is finished: ${L.duration(planned)}`, L.isTimed(doing) && doing.endMin < 1440
          ? { label: '10 more minutes', run: () => { store.edit(doing, extend(doing)); store.start(doing); } } : null);
      });
      const title = document.title;
      const show = () => { document.title = `${timeShown(doing, Date.now())} ${name}`; };
      show();
      const tick = setInterval(show, 1000);
      return () => { cancel(); clearInterval(tick); document.title = title; };
    }, [doing?.id, doing?.startedAt, doing?.spentSec, planned]);
  }

  function Timer({ me, mine, today, now, onNew, onEdit }) {
    const doing = mine.find((l) => l.status === 'doing');
    const block = doing || L.upNext(mine.filter((l) => l.date === today), L.minuteIn(undefined, now));
    if (!block) {
      return html`<section class="timer" aria-label="Timer">
        <p class="soft">${mine.some((l) => l.date === today) ? 'Everything planned for today is finished.' : 'Nothing planned for today.'}</p>
        <button class="btn main" onClick=${onNew}>Add study time</button>
      </section>`;
    }
    const subject = L.subjectOf(block, me.subjects);
    const detail = detailOf(block, me);
    const left = L.leftSec(block, now);
    const used = L.plannedSec(block) > 0 && left === 0;
    const label = doing ? 'Studying now' : L.isTimed(block) && block.startMin > L.minuteIn(undefined, now) ? 'Up next' : 'Ready to start';
    return html`<section class="timer" aria-label="Timer">
      <p class="soft">${label}</p>
      <h2><button onClick=${() => onEdit(block)}><${Dot} color=${subject.color} />${nameOf(block, me)}</button></h2>
      <p class=${'count' + (doing ? '' : ' idle')} role="timer">${doing ? html`<${Countdown} lesson=${doing} />` : html`<${Digits} text=${timeShown(block, now)} />`}</p>
      <p class="soft">${[detail, doing && L.plannedSec(block)
        ? `ends at ${new Date(now + left * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        : L.isTimed(block) && range(block)].filter(Boolean).join(', ')}</p>
      <div class="actions">
        ${doing
          ? html`<button class="btn main" onClick=${() => store.pause(block)}>Pause</button>
              <button class="btn" onClick=${() => store.finish(block)}>Finish</button>
              ${L.isTimed(block) && block.endMin < 1440 && html`<button class="btn" onClick=${() => store.edit(block, extend(block))}>+10 min</button>`}`
          : html`<button class="btn main" onClick=${() => startBlock(block)}>${used ? 'Start 10 more minutes' : block.spentSec ? 'Resume' : 'Start'}</button>`}
      </div>
    </section>`;
  }

  // ---------- Dialogs ----------

  function Dialog({ title, onClose, children }) {
    const ref = useRef();
    useEffect(() => { ref.current.showModal(); }, []);
    return html`<dialog ref=${ref} onClose=${onClose} aria-label=${title}
      onMouseDown=${(e) => { if (e.target === ref.current) ref.current.close(); }}>
      <div class="sheet"><h2>${title}</h2>${children(() => ref.current.close())}</div>
    </dialog>`;
  }

  const activeSubjects = (me) => (me.subjects || []).filter((s) => !s.removed);
  // Returns the subject with this name, adding it (or bringing it back) if needed.
  function ensureSubject(me, name) {
    const all = me.subjects || [];
    const found = all.find((s) => L.sameName(s.name, name));
    if (found && !found.removed) return found;
    const subject = found
      ? { id: found.id, name: found.name, color: found.color }
      : { id: Math.random().toString(36).slice(2, 10), name: name.trim(), color: L.nextColor(all) };
    store.saveProfile({ subjects: found ? all.map((s) => (s === found ? subject : s)) : [...all, subject] });
    return subject;
  }

  // draft is an existing block, or { date, startMin, endMin } for a new one.
  function EditBlock({ draft, me, mine, onClose }) {
    const isNew = !draft.id;
    const subjects = activeSubjects(me);
    const current = isNew ? null : L.subjectOf(draft, me.subjects);
    const [picked, setPicked] = useState(isNew ? subjects[0]?.id ?? 'new' : current.id);
    const [error, setError] = useState('');
    const [date, setDate] = useState(draft.date);
    const [repeat, setRepeat] = useState([]);
    // A subject that was removed or never set still shows for the block that uses it.
    const choices = current && !subjects.some((s) => s.id === current.id) ? [current, ...subjects] : subjects;
    const week = [0, 1, 2, 3, 4, 5, 6].map((n) => L.addDays(L.weekStart(date), n));
    const nameRef = useRef();
    useEffect(() => { if (picked === 'new') nameRef.current?.focus(); }, [picked]);

    const save = (e, close, then) => {
      e?.preventDefault();
      const form = e.target.closest('form');
      if (!form.reportValidity()) return;
      const f = new FormData(form);
      const text = (k) => (f.get(k) || '').trim();
      const timed = f.get('from') && f.get('to');
      const startMin = timed ? L.toMin(f.get('from')) : null;
      const endMin = timed ? L.toMin(f.get('to')) || 1440 : null; // An end of 00:00 is midnight.
      if (timed && endMin <= startMin) return setError('The end has to be later than the start.');
      const dates = [...new Set([date, ...repeat])];
      // Extra minutes can run a block into the next one, so only check times that were changed here.
      const moved = isNew || date !== draft.date || startMin !== draft.startMin || endMin !== draft.endMin;
      if (timed && moved) {
        for (const d of dates) {
          const hit = L.clash(mine.filter((l) => l.date === d), startMin, endMin, draft.id);
          if (hit) return setError(`${dates.length > 1 ? `${L.formatDay(d, { weekday: 'long' })}: that` : 'That'} overlaps ${nameOf(hit, me)}, ${range(hit)}.`);
        }
      }
      const subject = picked === 'new' ? ensureSubject(me, text('newSubject')) : choices.find((s) => s.id === picked) || { id: '', name: '' };
      const own = me.subjects?.some((s) => s.id === subject.id) || picked === 'new';
      const block = {
        subjectId: own ? subject.id : '', topic: subject.id ? subject.name : '', title: text('title') || subject.name || 'Study',
        link: L.safeLink(f.get('link')), notes: text('notes'),
        ...(timed && { startMin, endMin, minutes: endMin - startMin }),
      };
      if (isNew) store.addBlocks(dates, block);
      else {
        const spent = Math.max(0, Math.round(+f.get('spent') || 0));
        const old = Math.round((draft.spentSec || 0) / 60);
        store.edit(draft, { date, ...block, ...(f.has('spent') && spent !== old && { spentSec: spent * 60 }) });
      }
      if (then) then({ ...draft, date, ...block });
      close();
    };

    return html`<${Dialog} title=${isNew ? 'Add study time' : 'Edit study time'} onClose=${onClose}>${(close) => html`
      <form class="fields" onSubmit=${(e) => save(e, close)}>
        <fieldset class="wide">
          <legend>Subject</legend>
          <div class="picks">
            ${choices.map((s) => html`<label key=${s.id}><input type="radio" name="subject" checked=${picked === s.id} onChange=${() => setPicked(s.id)} /><span><${Dot} color=${s.color} />${s.name}</span></label>`)}
            <label><input type="radio" name="subject" checked=${picked === 'new'} onChange=${() => setPicked('new')} /><span>New subject</span></label>
          </div>
          ${picked === 'new' && html`<input ref=${nameRef} name="newSubject" aria-label="New subject name" placeholder="Subject name" required pattern=".*\\S.*" maxlength="40" />`}
        </fieldset>
        <label>From<input name="from" type="time" required=${isNew || L.isTimed(draft)} defaultValue=${Number.isFinite(draft.startMin) ? L.toHHMM(draft.startMin) : ''} onInput=${() => setError('')} /></label>
        <label>To<input name="to" type="time" required=${isNew || L.isTimed(draft)} defaultValue=${Number.isFinite(draft.endMin) ? L.toHHMM(draft.endMin) : ''} onInput=${() => setError('')} /></label>
        <label class="wide">Lesson or topic (optional)<input name="title" maxlength="200" defaultValue=${isNew ? '' : detailOf(draft, me)} /></label>
        <label>Day<input type="date" required value=${date} onChange=${(e) => { if (e.target.value) { setDate(e.target.value); setRepeat([]); setError(''); } }} /></label>
        ${!isNew && draft.status !== 'doing' && html`<label>Minutes studied<input name="spent" type="number" min="0" max="1440" defaultValue=${Math.round((draft.spentSec || 0) / 60)} /></label>`}
        ${isNew && html`<fieldset>
          <legend>Repeat this week</legend>
          <div class="days">${week.map((d) => html`<label key=${d}><input type="checkbox" aria-label=${longDay(d)} checked=${d === date || repeat.includes(d)} disabled=${d === date}
            onChange=${(e) => { setRepeat(e.target.checked ? [...repeat, d] : repeat.filter((x) => x !== d)); setError(''); }} /><span aria-hidden="true">${L.formatDay(d, { weekday: 'narrow' })}</span></label>`)}</div>
        </fieldset>`}
        <details class="wide" open=${!!(draft.link || draft.notes)}>
          <summary>Link and notes</summary>
          <label>Link<input name="link" inputmode="url" maxlength="1000" defaultValue=${draft.link || ''} /></label>
          <label>Notes<textarea name="notes" rows="3" maxlength="2000" defaultValue=${draft.notes || ''}></textarea></label>
        </details>
        ${error && html`<p class="error wide" role="alert">${error}</p>`}
        <div class="actions wide">
          <button class="btn main">${isNew ? 'Add' : 'Save'}</button>
          ${!isNew && draft.status === 'todo' && html`<button type="button" class="btn" onClick=${(e) => save(e, close, (l) => startBlock(l))}>Start</button>
            <button type="button" class="btn" onClick=${() => { store.markStudied(draft); close(); }}>Mark as studied</button>`}
          ${!isNew && draft.status === 'done' && html`<button type="button" class="btn" onClick=${() => { store.reopen(draft); close(); }}>Not finished</button>`}
          <button type="button" class="btn plain" onClick=${close}>Cancel</button>
          ${!isNew && html`<button type="button" class="btn plain danger" onClick=${() => {
            close();
            store.remove(draft);
            const { ranOut, ...saved } = draft;
            showToast(`Deleted ${nameOf(draft, me)}`, { label: 'Undo', run: () => store.restore(saved) });
          }}>Delete</button>`}
        </div>
      </form>`}<//>`;
  }

  function EditSubject({ subject, me, onClose }) {
    const isNew = !subject.id;
    const [color, setColor] = useState(isNew ? L.nextColor(me.subjects || []) : subject.color);
    const [error, setError] = useState('');
    const all = me.subjects || [];
    return html`<${Dialog} title=${isNew ? 'Add subject' : 'Edit subject'} onClose=${onClose}>${(close) => html`
      <form class="fields" onSubmit=${(e) => {
        e.preventDefault();
        const name = new FormData(e.target).get('name').trim();
        const same = all.find((s) => s.id !== subject.id && L.sameName(s.name, name));
        if (same && !same.removed) return setError(`You already have ${same.name}.`);
        const next = { id: same?.id || subject.id || Math.random().toString(36).slice(2, 10), name, color };
        const rest = all.some((s) => s.id === next.id) ? all.map((s) => (s.id === next.id ? next : s)) : [...all, next];
        store.saveProfile({ subjects: rest });
        close();
      }}>
        <label class="wide">Name<input name="name" required pattern=".*\\S.*" maxlength="40" defaultValue=${subject.name || ''} onInput=${() => setError('')} /></label>
        <fieldset class="wide">
          <legend>Color</legend>
          <div class="colors">${['Gray', 'Blue', 'Orange', 'Teal', 'Yellow', 'Pink', 'Green', 'Violet', 'Red'].map((label, i) => html`<label key=${i}>
            <input type="radio" name="color" aria-label=${label} checked=${color === i} onChange=${() => setColor(i)} /><${Dot} color=${i} /></label>`)}</div>
        </fieldset>
        ${error && html`<p class="error wide" role="alert">${error}</p>`}
        <div class="actions wide">
          <button class="btn main">${isNew ? 'Add' : 'Save'}</button>
          <button type="button" class="btn plain" onClick=${close}>Cancel</button>
          ${!isNew && html`<button type="button" class="btn plain danger" onClick=${() => {
            store.saveProfile({ subjects: all.map((s) => (s.id === subject.id ? { ...s, removed: true } : s)) });
            close();
            showToast(`Removed ${subject.name}. Its study time stays in your history.`, { label: 'Undo', run: () => store.saveProfile({ subjects: all }) });
          }}>Remove</button>`}
        </div>
      </form>`}<//>`;
  }

  function EditProfile({ me, state, onClose }) {
    return html`<${Dialog} title="Your profile" onClose=${onClose}>${(close) => html`
      <form class="fields" onSubmit=${(e) => {
        e.preventDefault();
        store.saveProfile({ name: new FormData(e.target).get('name').trim() });
        close();
      }}>
        <label class="wide">Name<input name="name" required pattern=".*\\S.*" maxlength="30" defaultValue=${me.name} /></label>
        ${state.email && html`<p class="soft wide">Signed in as ${state.email}</p>`}
        <div class="actions wide">
          <button class="btn main">Save</button>
          <button type="button" class="btn plain" onClick=${close}>Cancel</button>
          ${!state.preview && html`<button type="button" class="btn plain danger" onClick=${() => store.signOut()}>Sign out</button>`}
        </div>
      </form>`}<//>`;
  }

  // A partner's block, to read but not change.
  function ViewBlock({ lesson, person, now, onClose }) {
    const link = L.safeLink(lesson.link);
    const spent = L.spentSec(lesson, now);
    return html`<${Dialog} title=${nameOf(lesson, person)} onClose=${onClose}>${(close) => html`
      ${detailOf(lesson, person) && html`<p>${detailOf(lesson, person)}</p>`}
      <p class="soft">${longDay(lesson.date)}${L.isTimed(lesson) && `, ${range(lesson)}`}</p>
      <p class="soft">${lesson.status === 'done' ? 'Finished' : lesson.status === 'doing' ? 'Studying now' : 'Not finished'}${spent >= 30 && `, ${L.duration(spent)} studied`}</p>
      ${lesson.notes && html`<p class="notes">${lesson.notes}</p>`}
      ${link && html`<p><a href=${link} target="_blank" rel="noopener noreferrer">Open link</a></p>`}
      <div class="actions"><button class="btn main" onClick=${close}>Close</button></div>`}<//>`;
  }

  // ---------- Summary ----------

  function Pie({ rows, total, label }) {
    const [tip, setTip] = useState(null);
    const at = (turn) => [50 + 48 * Math.sin(turn * 2 * Math.PI), 50 - 48 * Math.cos(turn * 2 * Math.PI)].map((n) => n.toFixed(3)).join(' ');
    let turn = 0;
    const slices = rows.map((r) => { const from = turn; turn += r.sec / total; return { ...r, from, to: turn }; });
    return html`<div class="pie" onPointerLeave=${() => setTip(null)}>
      <svg viewBox="0 0 100 100" role="img" aria-label=${label}>
        ${!rows.length ? html`<circle class="none" cx="50" cy="50" r="47.5" />`
          : rows.length === 1 ? html`<circle class=${`s${rows[0].subject.color}`} cx="50" cy="50" r="48" />`
            : slices.map((s) => html`<path key=${s.subject.id} class=${`s${s.subject.color}`}
              d=${`M50 50 L${at(s.from)} A48 48 0 ${s.to - s.from > 0.5 ? 1 : 0} 1 ${at(s.to)} Z`}
              onPointerMove=${(e) => { const b = e.currentTarget.ownerSVGElement.getBoundingClientRect(); setTip({ s, x: e.clientX - b.left, y: e.clientY - b.top }); }} />`)}
      </svg>
      ${tip && html`<div class="tip" style=${`left:${tip.x}px;top:${tip.y}px`}><b>${L.duration(tip.s.sec)}</b><span>${tip.s.subject.name}</span></div>`}
    </div>`;
  }

  // Total time, the pie, and the same numbers as a list. onSubject makes the list editable.
  function Summary({ person, lessons, now, heading, onSubject, onAddSubject }) {
    const rows = L.bySubject(lessons, person.subjects, now);
    const total = sum(rows, (r) => r.sec);
    const planned = sum(lessons, L.plannedSec);
    const top = rows.length > 1 && rows[0].sec > rows[1].sec ? rows[0] : null;
    const idle = onSubject ? activeSubjects(person).filter((s) => !rows.some((r) => r.subject.id === s.id)) : [];
    const row = (subject, sec) => {
      const editable = onSubject && person.subjects?.some((s) => s.id === subject.id && !s.removed);
      const body = html`<${Dot} color=${subject.color} /><span>${subject.name}</span><b>${sec ? L.duration(sec) : '–'}</b><small>${sec ? `${Math.round((sec / total) * 100)}%` : ''}</small>`;
      return html`<li key=${subject.id}>${editable ? html`<button aria-label=${`Edit ${subject.name}, ${sec ? L.duration(sec) : 'not studied yet'}`} onClick=${() => onSubject(subject)}>${body}</button>` : html`<div>${body}</div>`}</li>`;
    };
    return html`<section class="summary" aria-label=${heading}>
      <h2>${heading}</h2>
      <p class="total">${L.duration(total)}</p>
      <p class="soft">${planned ? `of ${L.duration(planned)} planned` : 'Nothing planned'}${top && `. Most time on ${top.subject.name}.`}</p>
      <${Pie} rows=${rows} total=${total} label=${rows.length ? `Share of study time: ${rows.map((r) => `${r.subject.name} ${Math.round((r.sec / total) * 100)}%`).join(', ')}` : 'No study time yet'} />
      <ul class="split">${rows.map((r) => row(r.subject, r.sec))}${idle.map((s) => row(s, 0))}</ul>
      ${onAddSubject && html`<button class="btn plain" onClick=${onAddSubject}>Add subject</button>`}
    </section>`;
  }

  // ---------- Day ----------

  function Presence({ person, lessons, now }) {
    const doing = lessons.find((l) => l.uid === person.uid && l.status === 'doing');
    if (doing) return html`<p class="live"><i></i>${nameOf(doing, person)}, <${Countdown} lesson=${doing} /> ${L.plannedSec(doing) ? 'left' : ''}</p>`;
    return html`<p class="soft">${now - person.lastSeen < ONLINE_MS ? 'Online' : person.lastSeen ? `Last here ${L.ago(person.lastSeen, now)}` : ''}</p>`;
  }

  function Block({ lesson, person, own, now, first, onOpen }) {
    const subject = L.subjectOf(lesson, person.subjects);
    const planned = L.plannedSec(lesson);
    const share = lesson.status === 'done' ? 100 : Math.round((L.spentSec(lesson, now) / planned) * 100);
    const px = ((lesson.endMin - lesson.startMin) / 60) * HOUR_PX;
    const word = lesson.status === 'done' ? 'finished' : lesson.status === 'doing' ? 'studying now' : '';
    return html`<button class=${`block s${subject.color} ${lesson.status}${px < 40 ? ' short' : ''}`}
      style=${`top:${(lesson.startMin / 60 - first) * HOUR_PX + 1}px;height:${px - 2}px;--share:${share}%`}
      aria-label=${[nameOf(lesson, person), detailOf(lesson, person), range(lesson), word].filter(Boolean).join(', ')} onClick=${() => onOpen(lesson)}>
      <b>${lesson.status === 'done' && html`<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.5 4.8 9.2 10 3" /></svg>`}${nameOf(lesson, person)}</b>
      <span>${range(lesson)}</span>
      ${detailOf(lesson, person) && px >= 64 && html`<span>${detailOf(lesson, person)}</span>`}
    </button>`;
  }

  // The hours of one person's day. On your own, click or drag to plan.
  function Lane({ person, own, lessons, first, last, nowMin, now, onOpen, onPlan }) {
    const ref = useRef();
    const [drag, setDrag] = useState(null);
    const minuteAt = (e) => first * 60 + ((e.clientY - ref.current.getBoundingClientRect().top) / HOUR_PX) * 60;
    const span = (d) => ({
      startMin: Math.floor(Math.min(d.a, d.b) / SNAP) * SNAP,
      endMin: Math.min(1440, Math.ceil(Math.max(d.a, d.b) / SNAP) * SNAP),
    });
    const dragged = useRef(false);
    const down = (e) => {
      dragged.current = false;
      if (!own || e.target !== ref.current || e.button || e.pointerType !== 'mouse') return;
      ref.current.setPointerCapture(e.pointerId);
      const a = minuteAt(e);
      setDrag({ a, b: a });
    };
    const move = (e) => { if (drag) setDrag({ ...drag, b: Math.max(first * 60, Math.min(1440, minuteAt(e))), moved: drag.moved || Math.abs(minuteAt(e) - drag.a) > 8 }); };
    const up = () => {
      if (drag?.moved) { dragged.current = true; onPlan(span(drag)); }
      setDrag(null);
    };
    const click = (e) => {
      if (dragged.current) { dragged.current = false; return; }
      if (own && e.target === ref.current) onPlan(L.freeSlot(lessons, Math.floor(minuteAt(e) / 30) * 30));
    };
    const ghost = drag?.moved && span(drag);
    return html`<div class=${'lane' + (own ? ' own' : '')} ref=${ref} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${() => setDrag(null)} onClick=${click}>
      ${nowMin !== null && nowMin >= first * 60 && nowMin <= last * 60 && html`<i class="now" style=${`top:${(nowMin / 60 - first) * HOUR_PX}px`}></i>`}
      ${lessons.map((l) => html`<${Block} key=${l.id} lesson=${l} person=${person} own=${own} now=${now} first=${first} onOpen=${onOpen} />`)}
      ${ghost && html`<div class="ghost" style=${`top:${(ghost.startMin / 60 - first) * HOUR_PX}px;height:${((ghost.endMin - ghost.startMin) / 60) * HOUR_PX}px`}>${range(ghost)}</div>`}
    </div>`;
  }

  function Untimed({ lessons, person, onOpen }) {
    if (!lessons.length) return null;
    return html`<ul class="untimed" aria-label="No time set">${lessons.map((l) => html`<li key=${l.id}><button onClick=${() => onOpen(l)}>
      <${Dot} color=${L.subjectOf(l, person.subjects).color} />${l.title} <small>${l.status === 'done' ? 'finished' : 'no time set'}</small></button></li>`)}</ul>`;
  }

  function DayView({ state, me, partner, day, setDay, today, now, openBlock, setSubject }) {
    // If the partner is in another time zone, "today" shows their own calendar day.
    const partnerDay = partner && day === today ? L.dayIn(partner.tz, now) : day;
    const mineAll = state.lessons.filter((l) => l.uid === me.uid);
    const mine = mineAll.filter((l) => l.date === day);
    const theirs = partner ? state.lessons.filter((l) => l.uid === partner.uid && l.date === partnerDay) : [];
    const timed = [...mine, ...theirs].filter(L.isTimed);
    const nowMin = day === today ? L.minuteIn(undefined, now) : null;
    const first = Math.floor(Math.min(7 * 60, nowMin ?? 1440, ...timed.map((l) => l.startMin)) / 60);
    const last = 24;
    const hours = Array.from({ length: last - first }, (_, i) => first + i);
    const plan = (slot) => openBlock({ date: day, ...slot });
    const planNext = () => plan(L.freeSlot(mine, day === today ? Math.ceil(nowMin / SNAP) * SNAP : 9 * 60));
    const [who, setWho] = useState('me');
    const shown = who === 'me' || !partner ? me : partner;
    const when = L.relativeDay(day, today);
    const lane = (person, lessons, own) => html`<${Lane} person=${person} own=${own} lessons=${lessons.filter(L.isTimed)} first=${first} last=${last} now=${now}
      nowMin=${own ? nowMin : partner && day === today ? L.minuteIn(partner.tz, now) : null} onOpen=${openBlock} onPlan=${plan} />`;
    return html`
      <header class="head">
        <h1>${when} <small>${L.formatDay(day, { ...(when !== L.formatDay(day, { weekday: 'long' }) && { weekday: 'short' }), day: 'numeric', month: 'short', ...(day.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }) })}</small></h1>
        <div class="steps">
          ${day !== today && html`<button class="btn plain" onClick=${() => setDay(today)}>Today</button>`}
          <button class="btn icon" aria-label="Previous day" onClick=${() => setDay(L.addDays(day, -1))}>←</button>
          <button class="btn icon" aria-label="Next day" onClick=${() => setDay(L.addDays(day, 1))}>→</button>
        </div>
      </header>
      <div class="daygrid">
        <${Timer} me=${me} mine=${mineAll} today=${today} now=${now} onEdit=${openBlock}
          onNew=${() => openBlock({ date: today, ...L.freeSlot(mineAll.filter((l) => l.date === today), Math.ceil(L.minuteIn(undefined, now) / SNAP) * SNAP) })} />
        <section class="plan" aria-label="Day plan">
          <div class="planhead">
            <h2>Plan</h2>
            <button class="btn" onClick=${planNext}>Add study time</button>
          </div>
          <div class="lanes">
            <div class="who">
              <div><h3>${me.name}</h3><p class="soft">${mine.length ? `${mine.filter((l) => l.status === 'done').length} of ${mine.length} finished` : 'Click the hours to plan'}</p>
                <${Untimed} lessons=${mine.filter((l) => !L.isTimed(l))} person=${me} onOpen=${openBlock} /></div>
              <div>${partner
                ? html`<h3>${partner.name}${partner.tz && L.minuteIn(partner.tz, now) !== L.minuteIn(undefined, now) && html` <small>in their local time</small>`}</h3><${Presence} person=${partner} lessons=${state.lessons} now=${now} />
                  <${Untimed} lessons=${theirs.filter((l) => !L.isTimed(l))} person=${partner} onOpen=${openBlock} />`
                : html`<h3>Your partner</h3><p class="soft">Shows up here once they sign in</p>`}</div>
            </div>
            <div class="hours" aria-hidden="true">${nowMin !== null && html`<i style=${`top:${(nowMin / 60 - first) * HOUR_PX}px`}></i>`}${hours.map((h) => html`<span key=${h}>${L.formatTime(h * 60).replace(':00', '')}</span>`)}</div>
            <div class="track" style=${`height:${(last - first) * HOUR_PX}px;--hour:${HOUR_PX}px`}>
              ${lane(me, mine, true)}
              ${partner ? lane(partner, theirs, false) : html`<div class="lane"></div>`}
            </div>
          </div>
        </section>
        <div class="aside">
          ${partner && html`<div class="switch" role="group" aria-label="Whose summary">
            <button aria-pressed=${shown === me ? 'true' : 'false'} onClick=${() => setWho('me')}>${me.name}</button>
            <button aria-pressed=${shown === partner ? 'true' : 'false'} onClick=${() => setWho('partner')}>${partner.name}</button>
          </div>`}
          <${Summary} person=${shown} lessons=${shown === me ? mine : theirs} now=${now}
            heading=${day === today ? 'Studied today' : `Studied ${L.formatDay(day, { weekday: 'long' })}`}
            onSubject=${shown === me && setSubject} onAddSubject=${shown === me && (() => setSubject({}))} />
        </div>
      </div>`;
  }

  // ---------- Week ----------

  function WeekView({ state, me, partner, week, setWeek, today, setDay, now, openBlock }) {
    const [who, setWho] = useState('me');
    const [over, setOver] = useState(null);
    const person = who === 'me' || !partner ? me : partner;
    const own = person === me;
    const lessons = state.lessons.filter((l) => l.uid === person.uid);
    const current = L.weekStart(today);
    const days = [0, 1, 2, 3, 4, 5, 6].map((n) => L.addDays(week, n));
    const inWeek = lessons.filter((l) => l.date >= week && l.date <= days[6]);
    const drop = (e, day) => {
      e.preventDefault(); setOver(null);
      const lesson = lessons.find((l) => l.id === e.dataTransfer.getData('text/lesson'));
      if (!own || !lesson || lesson.date === day) return;
      const hit = L.isTimed(lesson) && L.clash(lessons.filter((l) => l.date === day), lesson.startMin, lesson.endMin, lesson.id);
      if (hit) return showToast(`Not moved: it overlaps ${nameOf(hit, me)}, ${range(hit)}.`);
      store.move(lesson, day);
    };
    const title = week === current ? 'This week' : week === L.addDays(current, 7) ? 'Next week' : week === L.addDays(current, -7) ? 'Last week' : 'Week';
    return html`
      <header class="head">
        <h1>${title} <small>${L.formatDay(week, { day: 'numeric', month: 'short' })} to ${L.formatDay(days[6], { day: 'numeric', month: 'short' })}</small></h1>
        <div class="steps">
          ${week !== current && html`<button class="btn plain" onClick=${() => setWeek(current)}>This week</button>`}
          <button class="btn icon" aria-label="Previous week" onClick=${() => setWeek(L.addDays(week, -7))}>←</button>
          <button class="btn icon" aria-label="Next week" onClick=${() => setWeek(L.addDays(week, 7))}>→</button>
        </div>
      </header>
      <div class="filter">
        ${partner && html`<div class="switch" role="group" aria-label="Whose week">
          <button aria-pressed=${own ? 'true' : 'false'} onClick=${() => setWho('me')}>${me.name}</button>
          <button aria-pressed=${own ? 'false' : 'true'} onClick=${() => setWho('partner')}>${partner.name}</button>
        </div>`}
        <p class="soft">${L.duration(sum(inWeek, (l) => L.spentSec(l, now)))} studied of ${L.duration(sum(inWeek, L.plannedSec))} planned</p>
      </div>
      <div class="week">
        ${days.map((day) => {
          const list = lessons.filter((l) => l.date === day).sort((a, b) => (a.startMin ?? 1441) - (b.startMin ?? 1441));
          return html`<section key=${day} class=${'day' + (day === today ? ' today' : '') + (over === day ? ' over' : '')}
            onDragOver=${(e) => { if (own) { e.preventDefault(); setOver(day); } }} onDragLeave=${() => setOver(null)} onDrop=${(e) => drop(e, day)}>
            <h2><button onClick=${() => setDay(day)} aria-label=${`Open ${longDay(day)}`}>${L.formatDay(day, { weekday: 'short' })} <b>${+day.slice(8)}</b></button></h2>
            <ul>${list.map((l) => html`<li key=${l.id}><button class=${`chip s${L.subjectOf(l, person.subjects).color} ${l.status}`} draggable=${own}
              onDragStart=${(e) => e.dataTransfer.setData('text/lesson', l.id)} onClick=${() => openBlock(l)}>
              <b>${nameOf(l, person)}</b><span>${L.isTimed(l) ? range(l) : 'No time set'}${l.status === 'done' ? ', finished' : l.status === 'doing' ? ', studying now' : ''}</span></button></li>`)}</ul>
            ${own ? html`<button class="btn plain" aria-label=${`Add study time on ${longDay(day)}`} onClick=${() => openBlock({ date: day, ...L.freeSlot(list, 9 * 60) })}>Add</button>`
              : !list.length && html`<p class="soft">Nothing planned</p>`}
          </section>`;
        })}
      </div>`;
  }

  // ---------- History ----------

  function Heatmap({ person, days, from, today }) {
    const [tip, setTip] = useState(null);
    // The most recent weeks that fit; older days are in the log below.
    const start = L.addDays(L.weekStart(today), -7 * 16) > from ? L.addDays(L.weekStart(today), -7 * 16) : from;
    const cells = [];
    for (let d = start; d <= today; d = L.addDays(d, 1)) cells.push(d);
    const months = cells.filter((d, i) => i % 7 === 0).map((d, i, all) => (i === 0 || d.slice(5, 7) !== all[i - 1].slice(5, 7) ? { i, d } : null)).filter(Boolean)
      .filter((m, i, all) => !all[i + 1] || all[i + 1].i - m.i > 1);
    const level = (x) => {
      if (!x) return 'rest';
      if (x.sec < 60 && !x.done) return 'missed';
      return x.sec < 3600 ? 'l1' : x.sec < 7200 ? 'l2' : x.sec < 14400 ? 'l3' : 'l4';
    };
    return html`<div class="heat" onPointerLeave=${() => setTip(null)}>
      <div class="months" aria-hidden="true">${months.map((m) => html`<span style=${`grid-column:${m.i + 1} / span 3`}>${L.formatDay(m.d, { month: 'short' })}</span>`)}</div>
      <div class="grid" role="img" aria-label=${`${person.name}: study time per day over the last 17 weeks. The daily log below lists the same days.`}>
        ${cells.map((d) => html`<i key=${d} class=${level(days[d])} onPointerEnter=${(e) => {
          const box = e.target.closest('.heat').getBoundingClientRect(), r = e.target.getBoundingClientRect();
          setTip({ d, x: Math.min(Math.max(r.left - box.left + r.width / 2, 80), box.width - 80), y: r.top - box.top });
        }}></i>`)}
      </div>
      ${tip && html`<div class="tip" style=${`left:${tip.x}px;top:${tip.y}px`}><b>${days[tip.d] ? L.duration(days[tip.d].sec) : 'Nothing planned'}</b><span>${L.formatDay(tip.d, { weekday: 'short', day: 'numeric', month: 'short' })}</span></div>`}
    </div>`;
  }

  function HistoryView({ state, me, partner, today, now, setDay }) {
    const [shown, setShown] = useState(14);
    const [length, setLength] = useState(7);
    const people = [me, partner].filter(Boolean).map((person) => {
      const lessons = state.lessons.filter((l) => l.uid === person.uid && l.date <= today);
      const days = L.byDay(lessons, now);
      return { person, lessons, days, streak: L.streak(days, L.dayIn(person.tz, now)), recent: lessons.filter((l) => l.date > L.addDays(today, -length)) };
    });
    const logDays = [...new Set(people.flatMap((p) => Object.keys(p.days)))].sort().reverse();
    return html`
      <header class="head"><h1>History</h1></header>
      <div class="filter">
        <div class="switch" role="group" aria-label="Time range">
          ${[7, 30, 90].map((n) => html`<button key=${n} aria-pressed=${length === n ? 'true' : 'false'} onClick=${() => setLength(n)}>${n} days</button>`)}
        </div>
      </div>
      <div class="pair">
        ${people.map((p) => html`<div key=${p.person.uid}>
          <${Summary} person=${p.person} lessons=${p.recent} now=${now} heading=${p.person.name} />
          <p class="streak">Streak: <b>${plural(p.streak, 'day')}</b></p>
          <${Heatmap} person=${p.person} days=${p.days} from=${state.from} today=${today} />
          <p class="legend">${[['missed', 'None'], ['l1', 'Under 1 h'], ['l2', '1 to 2 h'], ['l3', '2 to 4 h'], ['l4', 'Over 4 h']].map(([c, label]) => html`<span><i class=${c}></i>${label}</span>`)}</p>
        </div>`)}
      </div>
      <p class="soft under">A streak counts planned days in a row with some study. Days with nothing planned don’t break it.</p>
      <section class="log" aria-label="Daily log">
        <h2>Daily log</h2>
        ${!logDays.length && html`<p class="soft">Your study time will be listed here, day by day.</p>`}
        ${logDays.slice(0, shown).map((d) => html`<article key=${d}>
          <h3><button onClick=${() => setDay(d)}>${L.formatDay(d, { weekday: 'short', day: 'numeric', month: 'short', ...(d.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }) })}</button></h3>
          ${people.map((p) => {
            const list = p.lessons.filter((l) => l.date === d).sort((a, b) => (a.startMin ?? 1441) - (b.startMin ?? 1441));
            return html`<div>
              <p>${p.person.name} <span class="soft">${list.length ? L.duration(p.days[d].sec) : 'nothing planned'}</span></p>
              <ul>${list.map((l) => html`<li key=${l.id}><${Dot} color=${L.subjectOf(l, p.person.subjects).color} /><span>${nameOf(l, p.person)}${detailOf(l, p.person) && `: ${detailOf(l, p.person)}`} <small>${
                L.spentSec(l, now) >= 30 ? L.duration(L.spentSec(l, now)) : l.status === 'done' ? 'finished' : 'not studied'}</small></span></li>`)}</ul>
            </div>`;
          })}
        </article>`)}
        <div class="more">
          ${logDays.length > shown
            ? html`<button class="btn" onClick=${() => setShown(shown + 28)}>Show more days</button>`
            : html`<button class="btn" onClick=${() => { store.loadEarlier(); setShown(shown + 28); }}>Look further back than ${L.formatDay(state.from, { day: 'numeric', month: 'short', year: 'numeric' })}</button>`}
        </div>
      </section>`;
  }

  // ---------- Shell ----------

  function Toast() {
    const [toast, setToast] = useState(null);
    showToast = (text, action) => setToast({ text, action, id: ++toastId });
    useEffect(() => {
      if (!toast) return;
      const t = setTimeout(() => setToast(null), toast.action ? 10000 : 5000);
      return () => clearTimeout(t);
    }, [toast?.id]);
    return html`<div class="toasts" role="status">${toast && html`<div class="toast" key=${toast.id}>
      <span>${toast.text}</span>
      ${toast.action && html`<button onClick=${() => { toast.action.run(); setToast(null); }}>${toast.action.label}</button>`}
    </div>`}</div>`;
  }

  // Tells you when your partner starts or finishes something while you have the app open.
  function usePartnerNews(lessons, partner) {
    const before = useRef(null);
    useEffect(() => {
      if (!partner) return;
      const next = new Map(lessons.filter((l) => l.uid === partner.uid).map((l) => [l.id, l]));
      for (const [id, l] of next) {
        const old = before.current?.get(id);
        if (!old || old.status === l.status) continue;
        if (l.status === 'done') showToast(`${partner.name} finished ${nameOf(l, partner)}`);
        if (l.status === 'doing') showToast(`${partner.name} started ${nameOf(l, partner)}`);
      }
      before.current = next;
    }, [lessons]);
  }

  function Gate({ state }) {
    if (state.phase === 'loading') return html`<main class="gate"><p>${state.error || 'Loading…'}</p></main>`;
    const denied = state.phase === 'denied';
    return html`<main class="gate">
      <h1>TaskTracker</h1>
      ${denied
        ? html`<p>${state.email} isn’t on the list for this tracker.</p>
            <button class="btn main" onClick=${() => store.signOut()}>Use another account</button>`
        : html`<p>Plan your study day.Made With Love</p>
            <button class="btn main" onClick=${() => store.signIn()}>Sign in with Google</button>`}
      ${state.error && html`<p class="error" role="alert">${state.error}</p>`}
    </main>`;
  }

  function Tracker({ state }) {
    const now = useNow(5000);
    const today = L.dayIn(undefined, now);
    const [view, setView] = useState('day');
    const [day, setDayOnly] = useState(null); // null follows the calendar past midnight
    const [week, setWeekOnly] = useState(null);
    const [open, setOpen] = useState(null); // a new block's draft, or { id } of a saved one
    const [subject, setSubject] = useState(null);
    const [profile, setProfile] = useState(false);
    const [offline, setOffline] = useState(!navigator.onLine);
    useEffect(() => {
      const f = () => setOffline(!navigator.onLine);
      addEventListener('online', f); addEventListener('offline', f);
      return () => { removeEventListener('online', f); removeEventListener('offline', f); };
    }, []);

    const me = state.people.find((p) => p.uid === state.me);
    const partner = state.people.find((p) => p.uid !== state.me);
    useCountdown(state.lessons, me);
    usePartnerNews(state.lessons, partner);
    const settled = { ...state, lessons: state.lessons.map((l) => L.settle(l, now)).sort((a, b) => a.order - b.order) };
    const mine = settled.lessons.filter((l) => l.uid === me.uid);

    const setDay = (d) => { setDayOnly(d === today ? null : d); setView('day'); };
    const setWeek = (w) => setWeekOnly(w === L.weekStart(today) ? null : w);
    // Dates before the loaded window need fetching when someone browses that far back.
    const earliest = view === 'day' ? day : view === 'week' ? week : null;
    useEffect(() => { if (earliest && earliest < state.from) store.loadEarlier(); }, [earliest, state.from]);

    const props = { state: settled, me, partner, today, now, setDay, setSubject, openBlock: (l) => setOpen(l.id ? { id: l.id } : l) };
    const block = open && (open.id ? settled.lessons.find((l) => l.id === open.id) : open);
    const close = () => setOpen(null);
    const tab = (id, label) => html`<button aria-current=${view === id ? 'page' : null} onClick=${() => { if (id === 'day') setDayOnly(null); setView(id); scrollTo(0, 0); }}>${label}</button>`;
    return html`
      <div class="top">
        <nav aria-label="Main">${tab('day', 'Day')}${tab('week', 'Week')}${tab('history', 'History')}</nav>
        ${offline && html`<p>Offline. Changes sync when you’re back.</p>`}
        <button class="btn plain" onClick=${() => setProfile(true)}>Profile</button>
      </div>
      ${state.preview && html`<p class="banner">Preview with sample data. Nothing here is saved.</p>`}
      ${state.error && html`<p class="banner error" role="alert">${state.error} <button class="btn plain" onClick=${() => store.clearError()}>Dismiss</button></p>`}
      <main>
        ${view === 'day' && html`<${DayView} ...${props} day=${day || today} />`}
        ${view === 'week' && html`<${WeekView} ...${props} week=${week || L.weekStart(today)} setWeek=${setWeek} />`}
        ${view === 'history' && html`<${HistoryView} ...${props} />`}
      </main>
      ${block && (block.uid && block.uid !== me.uid
        ? html`<${ViewBlock} key=${block.id} lesson=${block} person=${partner} now=${now} onClose=${close} />`
        : html`<${EditBlock} key=${block.id || 'new'} draft=${block} me=${me} mine=${mine} onClose=${close} />`)}
      ${subject && html`<${EditSubject} subject=${subject} me=${me} onClose=${() => setSubject(null)} />`}
      ${profile && html`<${EditProfile} me=${me} state=${state} onClose=${() => setProfile(false)} />`}
      <${Toast} />`;
  }

  const root = document.getElementById('app');
  root.textContent = '';
  const draw = (state) => render(state.phase === 'ready' ? html`<${Tracker} state=${state} />` : html`<${Gate} state=${state} />`, root);
  draw({ phase: 'loading' });
  openStore(draw).then((s) => { store = s; }, (e) => draw({ phase: 'loading', error: `The app could not load. Check your connection and reload. (${e.message})` }));
})();
