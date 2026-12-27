// Where data lives. Two stores with the same methods:
//   firebaseStore: the real one, synced live between both people
//   previewStore:  sample data in memory, shown at ?preview and until config.js is filled in
// Both call onChange(state) with:
//   { phase, email, me, people, lessons, from, synced, error, preview }
(function () {
  const { dayIn, addDays, weekStart, spentSec, plannedSec } = Logic;
  const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/';
  const HISTORY_WEEKS = 17;
  const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  const firstDay = () => addDays(weekStart(dayIn()), -7 * (HISTORY_WEEKS - 1));

  // Actions shared by both stores, written in terms of write(changes).
  // A change is { id, set } to create or restore, { id, patch } to edit, { id, remove: true }.
  // NOW stands for the server's clock.
  const NOW = Symbol('now');
  function lessonActions(state, write, newId) {
    const mine = () => state.lessons.filter((l) => l.uid === state.me);
    const stopped = (l) => ({ spentSec: spentSec(l, Date.now()), startedAt: null });
    return {
      // One block per day in dates.
      addBlocks: (dates, block) => {
        const order = Date.now();
        return write(dates.map((date, i) => ({
          id: newId(),
          set: {
            uid: state.me, date, ...block, minutes: block.endMin - block.startMin,
            status: 'todo', startedAt: null, doneAt: null, spentSec: 0, order: order + i,
          },
        })));
      },
      // Only one timer runs at a time, so starting one pauses the other.
      start: (lesson) => write([
        ...mine().filter((l) => l.status === 'doing' && l.id !== lesson.id)
          .map((l) => ({ id: l.id, patch: { status: 'todo', ...stopped(l) } })),
        { id: lesson.id, patch: { status: 'doing', startedAt: NOW, doneAt: null } },
      ]),
      pause: (lesson) => write([{ id: lesson.id, patch: { status: 'todo', ...stopped(lesson) } }]),
      finish: (lesson) => write([{ id: lesson.id, patch: { status: 'done', doneAt: NOW, ...stopped(lesson) } }]),
      // For study done away from the app: counts the whole time frame.
      markStudied: (lesson) => write([{ id: lesson.id, patch: { status: 'done', doneAt: NOW, startedAt: null, spentSec: Math.max(lesson.spentSec || 0, plannedSec(lesson)) } }]),
      reopen: (lesson) => write([{ id: lesson.id, patch: { status: 'todo', doneAt: null, startedAt: null } }]),
      edit: (lesson, patch) => write([{ id: lesson.id, patch }]),
      move: (lesson, date) => write([{ id: lesson.id, patch: { date } }]),
      remove: (lesson) => write([{ id: lesson.id, remove: true }]),
      restore: ({ id, ...set }) => write([{ id, set }]),
    };
  }

  async function firebaseStore(config, onChange) {
    const [{ initializeApp }, A, F] = await Promise.all(
      ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js'].map((f) => import(SDK + f)));
    const app = initializeApp(config);
    const auth = A.getAuth(app);
    const db = F.initializeFirestore(app, {
      localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }),
    });
    if (config.emulator) { // Used only by the automated tests.
      A.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      F.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    }

    const state = { phase: 'loading', email: '', me: null, people: [], lessons: [], from: firstDay(), synced: true, error: '' };
    const emit = (patch) => onChange({ ...Object.assign(state, patch) });
    const lessonsCol = F.collection(db, 'lessons');
    const read = (d) => {
      const data = d.data({ serverTimestamps: 'estimate' });
      for (const k in data) if (data[k] instanceof F.Timestamp) data[k] = data[k].toMillis();
      return data;
    };

    let stops = [], stopLessons = null, beat = null;
    let gotPeople = false, gotLessons = false;
    const ready = () => { if (gotPeople && gotLessons) state.phase = 'ready'; emit({}); };
    const fail = (e) => {
      if (!auth.currentUser) return;
      if (e.code === 'permission-denied') emit({ phase: 'denied' });
      else emit({ error: `Sync stopped: ${e.message}` });
    };
    const profile = (patch) => F.setDoc(F.doc(db, 'users', state.me), patch, { merge: true }).catch(fail);
    const seen = () => { if (document.visibilityState === 'visible') profile({ lastSeen: F.serverTimestamp(), tz: zone() }); };

    function watchLessons() {
      stopLessons?.();
      stopLessons = F.onSnapshot(F.query(lessonsCol, F.where('date', '>=', state.from)), { includeMetadataChanges: true }, (snap) => {
        state.lessons = snap.docs.map((d) => ({ id: d.id, ...read(d) }));
        state.synced = !snap.metadata.fromCache && !snap.metadata.hasPendingWrites;
        gotLessons = true;
        ready();
      }, fail);
    }
    function stop() {
      stops.forEach((f) => f()); stops = [];
      stopLessons?.(); stopLessons = null;
      clearInterval(beat);
      gotPeople = gotLessons = false;
    }

    A.onAuthStateChanged(auth, (user) => {
      stop();
      if (!user) return emit({ phase: 'signedout', me: null, email: '', people: [], lessons: [] });
      emit({ phase: 'loading', me: user.uid, email: user.email, error: '' });
      let started = false;
      stops.push(F.onSnapshot(F.collection(db, 'users'), (snap) => {
        state.people = snap.docs.map((d) => ({ uid: d.id, ...read(d) }));
        const exists = state.people.some((p) => p.uid === user.uid);
        if (!exists && snap.metadata.fromCache) return; // Wait for the server before creating a profile.
        if (!started) {
          started = true;
          if (!exists) {
            profile({
              name: (user.displayName || user.email).split(/[\s@]/)[0], subjects: [],
              joinedAt: F.serverTimestamp(), lastSeen: F.serverTimestamp(), tz: zone(),
            });
          } else seen();
          beat = setInterval(seen, 60000);
          document.addEventListener('visibilitychange', seen);
          stops.push(() => document.removeEventListener('visibilitychange', seen));
        }
        if (exists) { gotPeople = true; ready(); }
      }, fail));
      watchLessons();
    });

    const write = (changes) => {
      const batch = F.writeBatch(db);
      for (const c of changes) {
        const ref = F.doc(lessonsCol, c.id);
        const data = Object.fromEntries(Object.entries(c.set || c.patch || {}).map(([k, v]) => [k, v === NOW ? F.serverTimestamp() : v]));
        if (c.remove) batch.delete(ref); else if (c.set) batch.set(ref, data); else batch.update(ref, data);
      }
      return batch.commit().catch((e) => emit({ error: `That change was not saved: ${e.message}` }));
    };

    return {
      ...lessonActions(state, write, () => F.doc(lessonsCol).id),
      signIn: async () => {
        emit({ error: '' });
        const provider = new A.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try { await A.signInWithPopup(auth, provider); } catch (e) {
          if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) return;
          emit({ error: {
            'auth/unauthorized-domain': `Add ${location.hostname} to Authorized domains in Firebase (README, step 3).`,
            'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this page and try again.',
            'auth/operation-not-allowed': 'Turn on Google sign-in in Firebase (README, step 3).',
          }[e.code] || `Sign-in failed: ${e.message}` });
        }
      },
      signOut: () => A.signOut(auth),
      saveProfile: profile,
      clearError: () => emit({ error: '' }),
      loadEarlier: () => { state.from = addDays(state.from, -7 * 26); watchLessons(); },
    };
  }

  function previewStore(onChange) {
    const today = dayIn(), now = Date.now();
    let n = 0;
    const newId = () => 'p' + ++n;
    const subject = (id, name, color) => ({ id, name, color });
    const state = { preview: true, phase: 'ready', email: '', me: 'you', from: firstDay(), synced: true, error: '', lessons: [], people: [
      { uid: 'you', name: 'You', tz: zone(), joinedAt: 1, lastSeen: now, subjects: [subject('es', 'Spanish', 1), subject('ma', 'Maths', 2), subject('bi', 'Biology', 3), subject('hi', 'History', 4)] },
      { uid: 'sam', name: 'Sam', tz: zone(), joinedAt: 2, lastSeen: now + 9e8, subjects: [subject('js', 'JavaScript', 1), subject('de', 'Design', 5), subject('ma', 'Maths', 2)] },
    ] };
    const frames = {
      you: [['es', 540, 600, 'Past tense'], ['ma', 630, 720, 'Integrals'], ['bi', 840, 900, 'Cell division'], ['es', 960, 990, 'Listening'], ['hi', 1140, 1200, '']],
      sam: [['js', 570, 660, 'Promises'], ['de', 690, 750, 'Type and spacing'], ['ma', 870, 930, ''], ['js', 1020, 1110, 'Build a form']],
    };
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const uid of ['you', 'sam']) {
      for (let day = addDays(today, -80); day <= addDays(today, 4); day = addDays(day, 1)) {
        if (day !== today && rand() < 0.15) continue;
        frames[uid].forEach(([subjectId, startMin, endMin, title], j) => {
          if (day !== today && rand() < 0.3) return;
          const done = day < today ? rand() < 0.88 : day === today && j < 2;
          const topic = state.people.find((p) => p.uid === uid).subjects.find((s) => s.id === subjectId).name;
          state.lessons.push({
            id: newId(), uid, date: day, title: title || topic, subjectId, topic, startMin, endMin, minutes: endMin - startMin, link: '', notes: '',
            status: done ? 'done' : 'todo', startedAt: null, doneAt: done ? now : null,
            spentSec: done ? Math.round((endMin - startMin) * (0.7 + rand() * 0.3)) * 60 : 0, order: j,
          });
        });
      }
    }
    const live = state.lessons.find((l) => l.uid === 'sam' && l.date === today && l.status === 'todo');
    Object.assign(live, { status: 'doing', startedAt: now - 754000 });

    const emit = () => onChange({ ...state });
    const write = async (changes) => {
      for (const c of changes) {
        const data = Object.fromEntries(Object.entries(c.set || c.patch || {}).map(([k, v]) => [k, v === NOW ? Date.now() : v]));
        if (c.remove) state.lessons = state.lessons.filter((l) => l.id !== c.id);
        else if (c.set) state.lessons = [...state.lessons, { id: c.id, ...data }];
        else state.lessons = state.lessons.map((l) => (l.id === c.id ? { ...l, ...data } : l));
      }
      emit();
    };
    setTimeout(emit);
    return {
      ...lessonActions(state, write, newId),
      signIn() {}, signOut() {}, clearError() {},
      saveProfile: (patch) => { state.people = state.people.map((p) => (p.uid === 'you' ? { ...p, ...patch } : p)); emit(); },
      loadEarlier: () => { state.from = addDays(state.from, -7 * 26); emit(); },
    };
  }

  window.openStore = (onChange) =>
    window.FIREBASE_CONFIG?.apiKey && !/[?&]preview\b/.test(location.search) ? firebaseStore(window.FIREBASE_CONFIG, onChange) : Promise.resolve(previewStore(onChange));
})();
