// NU GWA Calculator: live GWA, Dean's List check, and "what do I need" for courses still waiting on a grade.
//
// Rules (unchanged from the first version):
//   GWA = sum(grade × units) / sum(units), shown to 2 decimals
//   Dean's List: no grade below 2.5, and GWA ≥ 3.50 (first honors) or ≥ 3.25 (second honors)
//
// Layout of this file:
//   1. Rules and messages   (plain data)
//   2. The math             (pure functions: no page access, easy to check)
//   3. Page                 (rows, scoreboard)
//   4. Sound and confetti
//   5. Events and start-up
'use strict';

(() => {
  /* ================= 1. Rules and messages ================= */

  const GRADES = [4.0, 3.5, 3.0, 2.5, 2.0, 1.5, 1.0, 0.0];
  const FIRST = 3.5;
  const SECOND = 3.25;
  const MIN_GRADE = 2.5;

  const STORE = 'nu-gwa-v1';
  const SOUND_STORE = 'nu-gwa-sound';

  const LEBRON = "Aus lang yan, kahit naman si Lebron James 'di nagcchampion kada taon. Bawi tau niyan next sem!";

  // What the scoreboard says. Returns the line and the honors level (0 none, 1 first, 2 second).
  function verdict(r) {
    if (r.gwa === null && !r.pending) return { text: 'Enter your units and pick a grade to start.', honors: 0 };
    if (!r.eligible) return { text: "A grade below 2.5 takes Dean's List off the table this term. Number lang 'yan, hindi 'yan ang sukatan mo. Bawi tayo next time.", honors: 0 };
    if (r.gwa === null) return { text: 'No grades yet. Pick a grade when one comes in.', honors: 0 };

    // Still waiting on some grades.
    if (r.pending) {
      if (r.gwa >= FIRST) return { text: "On track for Dean's Lister first honors so far.", honors: 0 };
      if (r.gwa >= SECOND) return { text: "On track for Dean's Lister second honors so far.", honors: 0 };
      return { text: 'Below 3.25 so far. See what you need below.', honors: 0 };
    }

    // All grades in. Checked from the top down; gwa is already rounded to 2 decimals.
    const gap = (SECOND - r.gwa).toFixed(2);
    if (r.gwa === 4) return { text: '4.00. Masyado kang malakas para sa mundo ng tao, bro.', honors: 1 };
    if (r.gwa === FIRST) return { text: '3.50 sakto. Bro is locked in. First honors!', honors: 1 };
    if (r.gwa > FIRST) return { text: "Dean's Lister, first honors. Certified aura farmer.", honors: 1 };
    if (r.gwa === SECOND) return { text: '3.25, palo ka idol! Second honors.', honors: 2 };
    if (r.gwa > SECOND) return { text: 'Nice one, idol! DL secured: second honors.', honors: 2 };
    if (r.gwa >= 3.2) return { text: `Sayang! ${gap} na lang sana. Bawi na lang next, G.`, honors: 0 };
    if (r.gwa >= 3) return { text: `Nice run, my G. 3.25 ang need for Dean's List, ${gap} more next sem.`, honors: 0 };
    return { text: LEBRON, honors: 0 };
  }

  /* ================= 2. The math ================= */

  // Units as typed ("3", "1.5", "") → a number; anything unusable counts as 0.
  const unitsOf = (course) => {
    const u = parseFloat(course.units);
    return Number.isFinite(u) && u > 0 ? u : 0;
  };

  // Rows without units are skipped. A row with units but no grade is "waiting".
  function compute(list) {
    const r = { weighted: 0, gradedUnits: 0, pendingUnits: 0, graded: 0, pending: 0, eligible: true, gwa: null };
    for (const c of list) {
      const u = unitsOf(c);
      if (!u) continue;
      if (c.grade === null) {
        r.pending += 1;
        r.pendingUnits += u;
        continue;
      }
      r.graded += 1;
      r.gradedUnits += u;
      r.weighted += c.grade * u;
      if (c.grade < MIN_GRADE) r.eligible = false;
    }
    if (r.gradedUnits) r.gwa = Number((r.weighted / r.gradedUnits).toFixed(2));
    return r;
  }

  // Average needed in the waiting courses so the final GWA rounds up to `target`
  // (never below 2.5, because a lower grade rules out Dean's List anyway).
  // Rounded up to 2 decimals; null when even straight 4.0s aren't enough.
  function needed(r, target) {
    const total = r.gradedUnits + r.pendingUnits;
    const raw = Math.max(((target - 0.005) * total - r.weighted) / r.pendingUnits, MIN_GRADE);
    const avg = Math.ceil(raw * 100 - 1e-9) / 100; // the 1e-9 stops float noise (3.4800000001) rounding up a step
    return avg > 4 ? null : avg;
  }

  // 12 → "12", 1.5 → "1.5", 0.1 + 0.2 → "0.3"
  const fmt = (n) => String(Math.round(n * 100) / 100);

  /* ================= 3. Page ================= */

  const $ = (sel, root = document) => root.querySelector(sel);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const el = {
    list: $('[data-list]'),
    tpl: $('#course-row'),
    gwa: $('[data-gwa]'),
    soFar: $('[data-so-far]'),
    units: $('[data-units]'),
    graded: $('[data-graded]'),
    pending: $('[data-pending]'),
    fill: $('[data-fill]'),
    status: $('[data-status]'),
    target: $('[data-target]'),
    confetti: $('[data-confetti]'),
    add: $('[data-add]'),
    clear: $('[data-clear]'),
    sound: $('[data-sound]'),
  };

  // courses: [{ id, name, units (string, as typed), grade (number, or null = waiting) }]
  let courses = [];
  let nextId = 1;
  const courseOf = new WeakMap(); // <li> → its course, so events find the data without searching

  const blank = () => ({ id: nextId++, name: '', units: '', grade: null });

  /* ----- saving (this device only) ----- */

  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(STORE));
      if (!Array.isArray(data) || !data.length) return null;
      return data.map((c) => ({
        id: nextId++,
        name: typeof c.name === 'string' ? c.name.slice(0, 40) : '',
        units: typeof c.units === 'string' ? cleanUnits(c.units) : '',
        grade: GRADES.includes(c.grade) ? c.grade : null,
      }));
    } catch {
      return null; // nothing saved yet, or storage is blocked
    }
  }

  function saveNow() {
    clearTimeout(saveTimer);
    try {
      localStorage.setItem(STORE, JSON.stringify(courses.map(({ name, units, grade }) => ({ name, units, grade }))));
    } catch { /* private mode: still works, just doesn't remember */ }
  }
  // Typing saves a moment after the last key instead of on every key.
  let saveTimer = 0;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 300); };

  /* ----- rows ----- */

  // Units: digits and one decimal point. A comma counts as a point (some phone keyboards type one).
  function cleanUnits(value) {
    return value.replace(/,/g, '.').replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 4);
  }

  // The grade buttons go into the template once; every row is a copy of it.
  (function buildChips() {
    const fieldset = $('.grades', el.tpl.content);
    for (const g of [null, ...GRADES]) {
      const label = document.createElement('label');
      label.className = 'chip';
      if (g === null) label.classList.add('chip--none');
      else if (g < MIN_GRADE) label.classList.add('chip--low');

      const input = document.createElement('input');
      input.type = 'radio';
      input.value = g === null ? '' : String(g);

      const face = document.createElement('span');
      face.textContent = g === null ? '—' : g.toFixed(1);
      if (g === null) {
        input.setAttribute('aria-label', 'No grade yet');
        face.title = 'No grade yet';
      }
      label.append(input, face);
      fieldset.append(label);
    }
  })();

  function makeRow(course) {
    const li = el.tpl.content.firstElementChild.cloneNode(true);
    courseOf.set(li, course);
    $('.course__name', li).value = course.name;
    $('.course__units input', li).value = course.units;
    for (const radio of li.querySelectorAll('input[type=radio]')) {
      radio.name = `grade-${course.id}`;
      radio.checked = (radio.value === '' ? null : Number(radio.value)) === course.grade;
    }
    return li;
  }

  // Screen-reader labels and placeholders use the course name, or "Course 3" when it has none.
  function labelRow(li, index) {
    const nameInput = $('.course__name', li);
    const name = nameInput.value.trim() || `Course ${index + 1}`;
    nameInput.placeholder = `Course ${index + 1}`;
    $('.course__units input', li).setAttribute('aria-label', `Units for ${name}`);
    $('.course__del', li).setAttribute('aria-label', `Remove ${name}`);
    $('.grades legend', li).textContent = `Grade for ${name}`;
  }
  const labelAll = () => [...el.list.children].forEach(labelRow);

  function renderAll() {
    el.list.replaceChildren(...courses.map(makeRow));
    labelAll();
  }

  /* ----- scoreboard ----- */

  let lastHonors = 0;
  let lastEligible = true;
  let starting = true; // no fanfare for a result saved from last time

  // Write only when the text changes: fewer repaints, and the live region doesn't repeat itself.
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function update() {
    const r = compute(courses);
    const { text, honors } = verdict(r);

    // Big number, stats, meter
    setText(el.gwa, r.gwa === null ? '–.––' : r.gwa.toFixed(2));
    el.gwa.classList.toggle('is-empty', r.gwa === null);
    setText(el.units, fmt(r.gradedUnits + r.pendingUnits));
    setText(el.graded, String(r.graded));
    setText(el.pending, String(r.pending));
    el.soFar.hidden = !(r.pending && r.graded);
    el.fill.style.transform = `translateX(${r.gwa === null ? -100 : (r.gwa / 4) * 100 - 100}%)`;

    // Status line. Screen readers also hear the GWA here (the big number is hidden from them).
    // (Skipped when the line already starts with the number, like "3.50 sakto.")
    const shown = r.gwa === null ? '' : r.gwa.toFixed(2);
    const spoken = !shown || text.startsWith(shown) ? '' : `${r.pending ? 'GWA so far' : 'GWA'} ${shown}. `;
    if (el.status.dataset.text !== spoken + text) {
      el.status.dataset.text = spoken + text;
      const sr = document.createElement('span');
      sr.className = 'sr-only';
      sr.textContent = spoken;
      el.status.replaceChildren(sr, text);
    }
    el.status.classList.toggle('is-honors', honors > 0);

    // Rows with a grade but no units don't count yet: say so on the row.
    for (const li of el.list.children) {
      const c = courseOf.get(li);
      const missing = c.grade !== null && !unitsOf(c);
      li.classList.toggle('needs-units', missing);
      $('.course__hint', li).hidden = !missing;
    }

    renderTargets(r);

    // Moments: fanfare when a final result reaches honors, a soft "aww" when Dean's List slips away.
    if (!starting) {
      if (honors && honors !== lastHonors) { celebrate(); sfx.honors(honors === 1); }
      if (!r.eligible && lastEligible) sfx.oops();
    }
    lastHonors = honors;
    lastEligible = r.eligible;
  }

  // "What do I need": only while some grades are still waiting and Dean's List is still possible.
  function renderTargets(r) {
    const show = r.pending > 0 && r.eligible;
    el.target.hidden = !show;
    if (!show) return;

    const unitsLeft = `${fmt(r.pendingUnits)} unit${r.pendingUnits === 1 ? '' : 's'}`;
    const lines = [['Second honors', SECOND], ['First honors', FIRST]].map(([label, goal]) => {
      const p = document.createElement('p');
      const avg = needed(r, goal);
      if (avg === null) {
        p.textContent = `${label}: out of reach, even with 4.0 in everything left.`;
      } else {
        const strong = document.createElement('strong');
        strong.textContent = avg.toFixed(2);
        p.append(`${label}: average at least `, strong, ` in your remaining ${unitsLeft}.`);
      }
      return p;
    });
    const note = document.createElement('p');
    note.className = 'board__note';
    note.textContent = 'And no grade below 2.5 in any of them.';
    el.target.replaceChildren(...lines, note);
  }

  /* ================= 4. Sound and confetti ================= */

  // Every sound is made in code with Web Audio: no files to download.
  let soundOn = true;
  try { soundOn = localStorage.getItem(SOUND_STORE) !== 'off'; } catch { /* default: on */ }
  let audio = null;
  let master = null;

  // The audio engine starts on the first tap (browsers only allow sound after one).
  function audioCtx() {
    if (!soundOn) return null;
    if (!audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audio = new AC();
      master = audio.createGain();
      master.gain.value = 0.8; // headroom so stacked notes don't crackle
      master.connect(audio.destination);
    }
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }

  // One short note: frequency in Hz, optionally sliding to another pitch.
  function tone(freq, { at = 0, dur = 0.12, type = 'sine', vol = 0.12, to = 0 } = {}) {
    const ac = audioCtx();
    if (!ac) return;
    const t = ac.currentTime + at;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  // Each grade has its own note on a pentatonic scale: 0.0 lowest, 4.0 highest.
  const NOTES = [262, 294, 330, 392, 440, 523, 587, 659];

  const sfx = {
    grade(g) {
      if (g === null) return tone(220, { dur: 0.07, type: 'triangle', vol: 0.06 });
      const note = NOTES[GRADES.length - 1 - GRADES.indexOf(g)];
      tone(note, { dur: 0.14, type: g < MIN_GRADE ? 'triangle' : 'sine' });
    },
    add: () => tone(440, { dur: 0.1, to: 700, vol: 0.08 }),
    remove: () => tone(500, { dur: 0.1, to: 260, type: 'triangle', vol: 0.08 }),
    arm() {
      tone(440, { dur: 0.06, type: 'square', vol: 0.04 });
      tone(440, { at: 0.1, dur: 0.06, type: 'square', vol: 0.04 });
    },
    clear: () => tone(600, { dur: 0.35, to: 120, type: 'triangle', vol: 0.1 }),
    // A courtside fanfare: three notes for second honors, four for first.
    honors(first) {
      const run = first ? [523, 659, 784, 1047] : [523, 659, 784];
      run.forEach((f, i) => {
        const at = 0.15 + i * 0.11;
        tone(f, { at, dur: 0.18, type: 'square', vol: 0.05 });
        tone(f, { at, dur: 0.22, vol: 0.08 });
      });
      tone(run[run.length - 1], { at: 0.15 + run.length * 0.11, dur: 0.6, vol: 0.1 });
    },
    oops() {
      tone(330, { at: 0.15, dur: 0.18, type: 'triangle', vol: 0.1 });
      tone(247, { at: 0.33, dur: 0.3, type: 'triangle', vol: 0.1 });
    },
  };

  const showSound = () => el.sound.setAttribute('aria-pressed', String(soundOn));

  // Confetti for Dean's Listers. Skipped when the phone asks for less motion.
  const CONFETTI_COLORS = ['#FFD23F', '#FFFFFF', '#6F7BE0', '#E8B800'];
  function celebrate() {
    if (reducedMotion.matches || !Element.prototype.animate) return;
    const pieces = document.createDocumentFragment();
    for (let i = 0; i < 36; i++) {
      const piece = document.createElement('i');
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
      pieces.append(piece);
      const drift = (Math.random() - 0.5) * 120;
      const done = () => piece.remove();
      piece.animate(
        [
          { transform: 'translate(0, 0) rotate(0deg)', opacity: 1 },
          { transform: `translate(${drift}px, 360px) rotate(${360 + Math.random() * 360}deg)`, opacity: 0 },
        ],
        { duration: 1400 + Math.random() * 900, easing: 'cubic-bezier(.2,.6,.4,1)', delay: Math.random() * 200 },
      ).finished.then(done, done);
    }
    el.confetti.append(pieces);
  }

  /* ================= 5. Events and start-up ================= */

  // One listener per kind of event for the whole list, so rows need no listeners of their own.
  el.list.addEventListener('input', (e) => {
    const li = e.target.closest('.course');
    const c = li && courseOf.get(li);
    if (!c) return;

    if (e.target.classList.contains('course__name')) {
      c.name = e.target.value;
      labelRow(li, [...el.list.children].indexOf(li)); // the name doesn't change the math
    } else if (e.target.closest('.course__units')) {
      const clean = cleanUnits(e.target.value);
      if (clean !== e.target.value) e.target.value = clean;
      c.units = clean;
      update();
    }
    save();
  });

  el.list.addEventListener('change', (e) => {
    if (e.target.type !== 'radio') return;
    const c = courseOf.get(e.target.closest('.course'));
    c.grade = e.target.value === '' ? null : Number(e.target.value);
    sfx.grade(c.grade);
    update();
    saveNow();
  });

  el.list.addEventListener('click', (e) => {
    const del = e.target.closest('.course__del');
    if (!del) return;
    const li = del.closest('.course');
    const index = courses.indexOf(courseOf.get(li));
    courses.splice(index, 1);
    li.remove();
    if (!courses.length) {
      courses.push(blank());
      el.list.append(makeRow(courses[0]));
    }
    sfx.remove();
    labelAll();
    // Keep focus nearby: on the row that moved into this spot, or the new last row.
    const next = el.list.children[Math.min(index, courses.length - 1)];
    $('.course__name', next).focus();
    update();
    saveNow();
  });

  el.add.addEventListener('click', () => {
    const course = blank();
    courses.push(course);
    const li = makeRow(course);
    li.classList.add('is-new');
    el.list.append(li);
    labelRow(li, courses.length - 1);
    sfx.add();
    $('.course__name', li).focus();
    li.scrollIntoView({ block: 'nearest', behavior: reducedMotion.matches ? 'auto' : 'smooth' });
    update();
    saveNow();
  });

  // Clear asks twice, so one stray tap can't wipe a whole term.
  let armTimer = 0;
  function disarm() {
    clearTimeout(armTimer);
    el.clear.classList.remove('is-armed');
    el.clear.textContent = 'Clear all';
  }
  el.clear.addEventListener('click', () => {
    if (!el.clear.classList.contains('is-armed')) {
      el.clear.classList.add('is-armed');
      el.clear.textContent = 'Tap again to clear';
      armTimer = setTimeout(disarm, 3000);
      sfx.arm();
      return;
    }
    disarm();
    sfx.clear();
    courses = [blank()];
    renderAll();
    update();
    saveNow();
    $('.course__name', el.list.firstElementChild).focus();
  });

  el.sound.addEventListener('click', () => {
    soundOn = !soundOn;
    try { localStorage.setItem(SOUND_STORE, soundOn ? 'on' : 'off'); } catch { /* fine */ }
    showSound();
    if (soundOn) tone(660, { dur: 0.1, vol: 0.08 });
  });

  // Save anything still waiting when the tab is closed or the phone switches apps.
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
  window.addEventListener('pagehide', saveNow);

  courses = load() || [blank(), blank(), blank()];
  renderAll();
  showSound();
  update();
  starting = false;
})();
