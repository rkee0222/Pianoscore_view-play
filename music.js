const steps = ["C", "D", "E", "F", "G", "A", "B"];
const semitones = [0, 2, 4, 5, 7, 9, 11];
const typeLength = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25, "32nd": 0.125 };
const defaultTempo = 96;
const systemsPerPage = 4;
const svgName = "http://www.w3.org/2000/svg";
const child = (node, name) => [...(node?.children ?? [])].find(item => item.localName === name);
const children = (node, name) => [...(node?.children ?? [])].filter(item => item.localName === name);
const text = (node, name, fallback = "") => child(node, name)?.textContent.trim() || fallback;
const numeric = (node, name, fallback = 0) => Number(text(node, name, fallback));
const round = value => Math.round(value * 1000000) / 1000000;

export function readScore(xml) {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const root = document.documentElement;
  if (root.localName !== "score-partwise" || document.querySelector("parsererror")) {
    throw new Error("파트별 MusicXML 악보를 읽을 수 없어요.");
  }
  const names = new Map(children(child(root, "part-list"), "score-part").map(part => [
    part.getAttribute("id"), text(part, "part-name", part.getAttribute("id")),
  ]));
  const parts = children(root, "part").map(part => {
    const id = part.getAttribute("id");
    return readPart(part, names.get(id) || id || "악기");
  }).filter(part => part.measures.length);
  if (!parts.length || !parts.some(part => part.measures.some(bar => bar.notes.length))) {
    throw new Error("악보에서 표시할 음표나 쉼표를 찾지 못했어요.");
  }
  return {
    title: text(child(root, "work"), "work-title") || text(root, "movement-title"),
    composer: children(child(root, "identification"), "creator")
      .find(creator => creator.getAttribute("type") === "composer")?.textContent.trim() ?? "",
    parts,
  };
}

function readPart(part, name) {
  let divisions = 1;
  let staffCount = 1;
  let fifths = 0;
  let meter = { beats: "4", denominator: 4, length: 4 };
  const clefs = new Map();
  const measures = [];
  for (const measureNode of children(part, "measure")) {
    const measure = { number: measureNode.getAttribute("number") || String(measures.length + 1),
      notes: [], tempos: [], startRepeat: false, endRepeat: false, doubleBar: false };
    let cursor = 0;
    let previousStart = 0;
    let used = 0;
    for (const element of measureNode.children) {
      switch (element.localName) {
        case "attributes": {
          divisions = Math.max(1, numeric(element, "divisions", divisions));
          staffCount = Math.max(staffCount, numeric(element, "staves", 1));
          const key = child(element, "key");
          if (key) fifths = Math.min(7, Math.max(-7, numeric(key, "fifths")));
          const time = child(element, "time");
          if (time) {
            const beats = text(time, "beats", "4");
            const denominator = Math.max(1, numeric(time, "beat-type", 4));
            const length = beats.split("+").reduce((total, beat) => total + Number(beat), 0) * 4 / denominator;
            meter = { beats, denominator, length: length > 0 ? length : 4 };
          }
          for (const clef of children(element, "clef")) {
            const sign = text(clef, "sign", "G");
            const staff = Number(clef.getAttribute("number") ?? 1);
            clefs.set(staff, { sign, line: numeric(clef, "line", sign === "F" ? 4 : 2) });
          }
          break;
        }
        case "backup":
          cursor = Math.max(0, round(cursor - numeric(element, "duration") / divisions));
          break;
        case "forward":
          cursor = round(cursor + numeric(element, "duration") / divisions);
          used = Math.max(used, cursor);
          break;
        case "direction": {
          const tempo = readTempo(element);
          if (tempo.bpm) measure.tempos.push({
            at: Math.max(0, round(cursor + numeric(element, "offset") / divisions)), ...tempo,
          });
          break;
        }
        case "sound": {
          const bpm = Number(element.getAttribute("tempo"));
          if (Number.isFinite(bpm) && bpm > 0) measure.tempos.push({ at: cursor, bpm });
          break;
        }
        case "print":
          measure.newPage ||= element.getAttribute("new-page") === "yes";
          measure.newSystem ||= element.getAttribute("new-system") === "yes";
          break;
        case "barline": {
          const repeat = child(element, "repeat")?.getAttribute("direction");
          if (repeat === "forward") measure.startRepeat = true;
          if (repeat === "backward") measure.endRepeat = true;
          const style = text(element, "bar-style");
          if (style === "light-heavy" || style === "light-light") measure.doubleBar = style;
          break;
        }
        case "note": {
          const chord = Boolean(child(element, "chord"));
          const grace = Boolean(child(element, "grace"));
          const durationNode = child(element, "duration");
          const length = grace ? 0 : durationNode
            ? Number(durationNode.textContent) / divisions : 0;
          const at = chord ? previousStart : cursor;
          if (!chord) {
            previousStart = at;
            cursor = round(cursor + length);
          }
          used = Math.max(used, round(at + length));
          const pitch = child(element, "pitch");
          const step = steps.indexOf(text(pitch, "step"));
          const octave = numeric(pitch, "octave", 4);
          const alter = numeric(pitch, "alter");
          const staff = Math.max(1, Math.trunc(numeric(element, "staff", 1)));
          staffCount = Math.max(staffCount, staff);
          const ties = [...children(element, "tie"), ...children(child(element, "notations"), "tied")]
            .map(tie => tie.getAttribute("type"));
          const stem = text(element, "stem");
          const beam = children(element, "beam").find(item => Number(item.getAttribute("number") || 1) === 1);
          if (step >= 0 || child(element, "rest")) {
            measure.notes.push({
              at, length, staff, chord, grace, stem, beam: beam?.textContent.trim(),
              rest: step < 0, diatonic: octave * 7 + step,
              midi: (octave + 1) * 12 + semitones[step] + alter, voice: text(element, "voice", "1"),
              type: text(element, "type") || durationType(length), dots: children(element, "dot").length,
              accidental: text(element, "accidental"), tieStart: ties.includes("start"),
              tieStop: ties.includes("stop"), visible: element.getAttribute("print-object") !== "no",
            });
          }
          break;
        }
      }
    }
    const pickup = measureNode.getAttribute("implicit") === "yes" || (
      measures.length === 0 && used > 0 && used < meter.length - 0.001
    );
    Object.assign(measure, { meter, fifths, clefs: new Map(clefs),
      length: pickup && used ? used : Math.max(used, meter.length) });
    measures.push(measure);
  }
  return { name, measures, staffCount };
}

function readTempo(direction) {
  const sound = Number(child(direction, "sound")?.getAttribute("tempo"));
  const metronome = children(direction, "direction-type").map(type => child(type, "metronome"))
    .find(mark => child(mark, "per-minute"));
  const bpm = numeric(metronome, "per-minute");
  const unit = text(metronome, "beat-unit", "quarter");
  const dots = children(metronome, "beat-unit-dot").length;
  const mark = Number.isFinite(bpm) && bpm > 0
    ? { unit, dots, bpm, factor: (typeLength[unit] || 1) * (2 - 0.5 ** dots) } : null;
  return { bpm: Number.isFinite(sound) && sound > 0 ? sound : (mark ? mark.bpm * mark.factor : 0), mark };
}

export function tempoSetting(part) {
  const first = part.measures[0];
  const opening = first.tempos.filter(tempo => tempo.at === 0);
  const printed = opening.find(tempo => tempo.mark)?.mark;
  const compound = first.meter.denominator === 8 && Number(first.meter.beats) > 3 &&
    Number(first.meter.beats) % 3 === 0;
  const beat = printed || { unit: "quarter", dots: compound ? 1 : 0, factor: compound ? 1.5 : 1 };
  return { ...beat, bpm: (opening[opening.length - 1]?.bpm ?? defaultTempo) / beat.factor,
    hasOpening: opening.length > 0 };
}

export function displayBpm(value) {
  return String(Number(value.toFixed(3)));
}

export function exportTempo(xml, scale, setting) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  for (const sound of doc.getElementsByTagNameNS("*", "sound")) {
    const bpm = Number(sound.getAttribute("tempo"));
    if (Number.isFinite(bpm) && bpm > 0) sound.setAttribute("tempo", displayBpm(bpm * scale));
  }
  for (const value of doc.getElementsByTagNameNS("*", "per-minute")) {
    const bpm = Number(value.textContent);
    if (Number.isFinite(bpm) && bpm > 0) value.textContent = displayBpm(bpm * scale);
  }
  if (!setting.hasOpening) {
    const part = children(doc.documentElement, "part").find(item => child(item, "measure"));
    const measure = child(part, "measure");
    const element = (name, value) => {
      const node = doc.createElementNS(measure.namespaceURI, name);
      if (value !== undefined) node.textContent = value;
      return node;
    };
    const direction = element("direction");
    direction.setAttribute("placement", "above");
    const type = element("direction-type");
    const metronome = element("metronome");
    metronome.append(element("beat-unit", setting.unit));
    for (let index = 0; index < setting.dots; index += 1) metronome.append(element("beat-unit-dot"));
    metronome.append(element("per-minute", displayBpm(setting.bpm * scale)));
    type.append(metronome);
    const sound = element("sound");
    sound.setAttribute("tempo", displayBpm(setting.bpm * setting.factor * scale));
    direction.append(type, sound);
    const content = [...measure.children].find(node => !["print", "attributes"].includes(node.localName));
    measure.insertBefore(direction, content || null);
  }
  return new XMLSerializer().serializeToString(doc);
}

function durationType(length) {
  return Object.keys(typeLength).find(type => length >= typeLength[type]) || "32nd";
}

export function timeline(part, scale = 1, tempoPart = part) {
  const measures = [];
  const tempos = [{ at: 0, bpm: defaultTempo * scale }];
  let quarter = 0;
  for (const [index, measure] of part.measures.entries()) {
    const end = round(quarter + measure.length);
    measures.push({ start: quarter, end });
    for (const tempo of tempoPart.measures[index]?.tempos ?? []) {
      tempos.push({ at: Math.min(end, quarter + tempo.at), bpm: tempo.bpm * scale });
    }
    quarter = end;
  }
  tempos.sort((a, b) => a.at - b.at);
  let seconds = 0;
  for (let index = 0; index < tempos.length; index += 1) {
    const previous = tempos[index - 1];
    if (previous) seconds += (tempos[index].at - previous.at) * 60 / previous.bpm;
    tempos[index].seconds = seconds;
  }
  function activeTempo(position, field) {
    let index = tempos.length - 1;
    while (index > 0 && position < tempos[index][field]) index -= 1;
    return tempos[index];
  }
  function asSeconds(position) {
    const tempo = activeTempo(position, "at");
    return tempo.seconds + (position - tempo.at) * 60 / tempo.bpm;
  }
  function measureProgress(index, elapsed) {
    const tempo = activeTempo(elapsed, "seconds");
    const beat = tempo.at + (elapsed - tempo.seconds) * tempo.bpm / 60;
    const { start, end } = measures[index];
    return Math.max(0, Math.min(1, (beat - start) / (end - start)));
  }
  const sounding = [];
  const ties = new Map();
  for (const [index, measure] of part.measures.entries()) {
    const start = measures[index].start;
    for (const note of measure.notes) {
      if (note.rest || note.length <= 0 || !Number.isFinite(note.midi)) continue;
      const at = asSeconds(start + note.at);
      const end = asSeconds(start + note.at + note.length);
      const key = [note.staff, note.voice, note.midi].join("|");
      const prior = ties.get(key);
      if (note.tieStop && prior && Math.abs(prior.end - at) < 0.03) {
        prior.end = end;
        if (!note.tieStart) ties.delete(key);
      } else {
        const event = { at, end, midi: note.midi };
        sounding.push(event);
        if (note.tieStart) ties.set(key, event);
        else ties.delete(key);
      }
    }
  }
  sounding.sort((a, b) => a.at - b.at);
  return {
    events: sounding, duration: asSeconds(quarter),
    measures: measures.map(({ start, end }) => ({ start: asSeconds(start), end: asSeconds(end) })),
    measureProgress,
  };
}

function svg(parent, tag, properties, value) {
  const element = document.createElementNS(svgName, tag);
  for (const [key, data] of Object.entries(properties)) element.setAttribute(key, data);
  if (value !== undefined) element.textContent = value;
  parent.append(element);
  return element;
}

function line(parent, x1, y1, x2, y2, width = 1) {
  svg(parent, "line", { x1, y1, x2, y2, "stroke-width": width, stroke: "currentColor" });
}

function musicText(parent, x, y, symbol, size = 23) {
  svg(parent, "text", { x, y, "font-size": size, class: "music-symbol" }, symbol);
}

const staffTop = 46;
const staffSpace = 10;
const staffStep = staffSpace / 2;
const staffHeight = 4 * staffSpace;

function staffBottom(staff) {
  return staffTop + staffHeight + (staff - 1) * (staffHeight + 52);
}

function pitchRow(note, clef) {
  const reference = ({ G: 32, F: 24, C: 28 })[clef.sign] ?? 32;
  return note.diatonic - (reference - (clef.line - 1) * 2);
}

function getClef(bar, staff) {
  return bar.clefs.get(staff) || (staff === 1 ? { sign: "G", line: 2 } : { sign: "F", line: 4 });
}

function header(svgRow, bar, staff, x, includeMeter, includeClef = true, includeKey = true) {
  const bottom = staffBottom(staff);
  const clef = getClef(bar, staff);
  if (includeClef) {
    const symbol = ({ F: "𝄢", C: "𝄡" })[clef.sign] || "𝄞";
    musicText(svgRow, x + 5, bottom - (clef.line - 1) * staffSpace + (clef.sign === "F" ? 22.5 : 1), symbol, 37.5);
  }
  let left = x + (includeClef ? 38 : 4);
  if (includeKey && bar.fifths) {
    const isSharp = bar.fifths > 0;
    const heights = clef.sign === "F"
      ? (isSharp ? [6, 3, 7, 4, 1, 5, 2] : [2, 5, 1, 4, 0, 3, -1])
      : (isSharp ? [8, 5, 9, 6, 3, 7, 4] : [4, 7, 3, 6, 2, 5, 1]);
    heights.slice(0, Math.abs(bar.fifths)).forEach((height, index) => {
      musicText(svgRow, left + index * 12, bottom - height * staffStep + 5, isSharp ? "♯" : "♭", 18);
    });
    left += 5 + Math.abs(bar.fifths) * 12;
  }
  if (includeMeter) {
    svg(svgRow, "text", { x: left + 11, y: bottom - 22, class: "meter", "text-anchor": "middle" }, bar.meter.beats);
    svg(svgRow, "text", { x: left + 11, y: bottom - 3, class: "meter", "text-anchor": "middle" }, bar.meter.denominator);
    left += 29;
  }
  return left + 4 - x;
}

const restGlyphs = { whole: "𝄻", half: "𝄼", quarter: "𝄽", eighth: "𝄾", "16th": "𝄿",
  "32nd": "𝅀", "64th": "𝅁" };
const accidentals = { sharp: "♯", flat: "♭", natural: "♮", "double-sharp": "𝄪", "flat-flat": "𝄫" };
const flagLevels = { eighth: 1, "16th": 2, "32nd": 3, "64th": 4, "128th": 5 };

function drawNote(parent, note, x, row, bottom, previousRow) {
  const up = note.stem ? note.stem !== "down" : row < 4;
  if (note.rest) {
    musicText(parent, x - 5.5, bottom - staffHeight / 2, restGlyphs[note.type] || restGlyphs.quarter, 33);
    for (let dot = 0; dot < note.dots; dot += 1) svg(parent, "circle", {
      cx: x + 11 + dot * 4.5, cy: bottom - staffHeight / 2 - 1, r: 1.45, fill: "currentColor",
    });
    return null;
  }
  const headX = x + (note.chord && Math.abs(row - previousRow) === 1 ? (up ? 7.5 : -7.5) : 0)
    - (note.grace ? 12 : 0);
  const y = bottom - row * staffStep;
  const r = note.grace ? 3.8 : note.type === "whole" || note.type === "breve" ? 7.1 : 5.7;
  for (let ledger = 10; ledger <= row; ledger += 2) {
    line(parent, headX - 8.5, bottom - ledger * staffStep, headX + 8.5, bottom - ledger * staffStep, 1.15);
  }
  for (let ledger = -2; ledger >= row; ledger -= 2) {
    line(parent, headX - 8.5, bottom - ledger * staffStep, headX + 8.5, bottom - ledger * staffStep, 1.15);
  }
  if (accidentals[note.accidental]) musicText(parent, headX - 18, y + 5, accidentals[note.accidental], 18);
  const hollow = note.type === "whole" || note.type === "half" || note.type === "breve";
  svg(parent, "ellipse", { cx: headX, cy: y, rx: r, ry: note.grace ? 2.5 : 4.25,
    fill: hollow ? "#fffefd" : "currentColor", stroke: "currentColor", "stroke-width": hollow ? 2.3 : 0.7,
    transform: "rotate(-16 " + headX + " " + y + ")" });
  const side = up ? 1 : -1;
  const stemX = headX + side * (r - 1.1);
  const endY = y - side * (note.grace ? 23 : 35);
  if (note.type !== "whole" && note.type !== "breve" && note.stem !== "none" && !note.chord) {
    line(parent, stemX, y, stemX, endY, 1.35);
  }
  const flags = flagLevels[note.type] || 0;
  if (!note.beam && !note.chord && note.stem !== "none") {
    for (let index = 0; index < flags; index += 1) {
      const flagY = endY + side * index * 5;
      svg(parent, "path", { d: "M " + stemX + " " + flagY + " q 1 " + side * 5 + " 7 " + side * 9 +
          " q 5 " + side * 5 + " 0 " + side * 12, fill: "none", stroke: "currentColor", "stroke-width": 1.5 });
    }
  }
  for (let dot = 0; dot < note.dots; dot += 1) svg(parent, "circle", {
    cx: headX + r + 5 + dot * 4.5, cy: y - (row % 2 === 0 ? staffStep - 1 : 0),
    r: 1.45, fill: "currentColor",
  });
  return { x: stemX, y: endY, up, flags, headX, headY: y };
}

function beamNotes(parent, points) {
  if (points.length < 2) return;
  const first = points[0];
  const last = points[points.length - 1];
  const span = last.x - first.x;
  if (span <= 0) return;
  const slope = Math.max(-0.18, Math.min(0.18, (last.y - first.y) / span));
  const direction = first.up ? 1 : -1;
  const base = points.reduce((value, point) => first.up
    ? Math.min(value, point.y - (point.x - first.x) * slope)
    : Math.max(value, point.y - (point.x - first.x) * slope), first.y);
  const height = x => base + (x - first.x) * slope;
  for (const point of points) line(parent, point.x, point.y, point.x, height(point.x), 1.3);
  line(parent, first.x, height(first.x), last.x, height(last.x), 3.5);
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1];
    const next = points[index];
    for (let extra = 1; extra < Math.min(before.flags, next.flags); extra += 1) {
      const offset = direction * extra * staffStep;
      line(parent, before.x, height(before.x) + offset, next.x, height(next.x) + offset, 2);
    }
  }
}

function meterChanged(before, current) {
  return !before || before.meter.beats !== current.meter.beats ||
    before.meter.denominator !== current.meter.denominator;
}

function clefChanged(before, current) {
  return [...current.clefs].some(([staff, clef]) => {
    const old = getClef(before, staff);
    return old.sign !== clef.sign || old.line !== clef.line;
  });
}

function renderBar(row, part, index, x, width, atStart, selectMeasure) {
  const bar = part.measures[index];
  const prior = part.measures[index - 1];
  const bottom = staffBottom(part.staffCount);
  const includeMeter = meterChanged(prior, bar);
  const includeClef = atStart || Boolean(prior && clefChanged(prior, bar));
  const includeKey = atStart || prior?.fifths !== bar.fifths;
  const measure = svg(row, "g", { class: "measure", "data-measure": index,
    tabindex: "0", role: "button", "aria-label": bar.number + "마디로 이동" });
  svg(measure, "rect", { class: "measure-area", x: x + 0.5, y: staffTop - 8,
    width: width - 1, height: bottom - staffTop + 22, rx: 4 });
  for (let staff = 1; staff <= part.staffCount; staff += 1) {
    const lower = staffBottom(staff);
    for (let staffLine = 0; staffLine < 5; staffLine += 1) {
      const y = lower - staffLine * staffSpace;
      line(measure, x, y, x + width, y, 1.1);
    }
  }
  line(measure, x + width, staffTop, x + width, bottom, bar.doubleBar === "light-heavy" ? 2.8 : 1);
  if (bar.doubleBar) line(measure, x + width - 4, staffTop, x + width - 4, bottom);
  if (atStart) {
    line(measure, x, staffTop, x, bottom, 1.25);
    if (part.staffCount > 1) svg(measure, "path", {
      d: "M " + (x - 3) + " " + staffTop + " C " + (x - 17) + " " + (staffTop + 6) + " " +
         (x - 6) + " " + (bottom / 2 + 12) + " " + (x - 18) + " " + ((bottom + staffTop) / 2) +
         " C " + (x - 6) + " " + (bottom / 2 + 35) +
         " " + (x - 17) + " " + (bottom - 6) + " " + (x - 3) + " " + bottom,
      fill: "none", stroke: "currentColor", "stroke-width": 1.5,
    });
  }
  svg(measure, "text", { class: "measure-number", x: x + 4, y: 25 }, bar.number);
  const tempo = bar.tempos.find(item => item.at === 0 && item.mark)?.mark;
  if (tempo) {
    const symbol = ({ whole: "𝅝", half: "𝅗𝅥", quarter: "𝅘𝅥", eighth: "𝅘𝅥𝅮" })[tempo.unit] || "𝅘𝅥";
    svg(measure, "text", { x: x + 4, y: 12, class: "tempo-mark", "data-tempo": tempo.bpm,
      "data-tempo-symbol": symbol + ".".repeat(tempo.dots) }, symbol + ".".repeat(tempo.dots) + " = " + tempo.bpm);
  }
  let pad = 9;
  if (includeClef || includeKey || includeMeter) {
    for (let staff = 1; staff <= part.staffCount; staff += 1) {
      pad = Math.max(pad, header(measure, bar, staff, x, includeMeter, includeClef, includeKey));
    }
  }
  if (bar.startRepeat || bar.endRepeat) {
    for (let staff = 1; staff <= part.staffCount; staff += 1) {
      const lower = staffBottom(staff);
      for (const side of [bar.startRepeat ? x + pad + 3 : null, bar.endRepeat ? x + width - 4 : null]) {
        if (side === null) continue;
        line(measure, side, lower - staffHeight, side, lower, 2.5);
        const dotsX = side < x + width / 2 ? side + 5 : side - 6;
        for (const offset of [1.5, 2.5]) svg(measure, "circle", {
          cx: dotsX, cy: lower - offset * staffSpace, r: 1.65, fill: "currentColor",
        });
      }
    }
  }
  const firstNote = x + pad + (bar.startRepeat ? 22 : 16);
  const content = Math.max(25, x + width - firstNote - (bar.endRepeat ? 17 : 9));
  const playhead = svg(measure, "line", {
    class: "measure-marker", x1: firstNote, y1: staffTop - 4, x2: firstNote, y2: bottom + 4,
    "vector-effect": "non-scaling-stroke", "aria-hidden": "true",
  });
  const beams = new Map();
  const positions = new Map();
  const chordStems = new Map();
  const pendingTies = new Map();
  for (const note of bar.notes) {
    if (!note.visible) continue;
    const staff = note.staff;
    const pitch = pitchRow(note, getClef(bar, staff));
    const noteX = firstNote + content * note.at / bar.length;
    const group = staff + ":" + note.voice;
    const point = drawNote(measure, note, noteX, pitch, staffBottom(staff), positions.get(group));
    positions.set(group, pitch);
    if (!point) {
      chordStems.delete(group);
      continue;
    }
    if (note.chord) {
      const stem = chordStems.get(group);
      if (stem) line(measure, stem.x, stem.headY, stem.x, point.headY, 1.1);
    } else if (!["whole", "breve"].includes(note.type) && note.stem !== "none") {
      chordStems.set(group, point);
    } else {
      chordStems.delete(group);
    }
    if (note.beam === "begin") beams.set(group, [point]);
    if (note.beam === "continue") beams.get(group)?.push(point);
    if (note.beam === "end" && beams.has(group)) {
      const points = beams.get(group);
      beamNotes(measure, [...points, point]);
      beams.delete(group);
    }
    const tieKey = group + ":" + note.midi;
    const start = pendingTies.get(tieKey);
    if (note.tieStop && start) {
      const y = start.headY + 5;
      const endX = point.headX - 3;
      const fromX = start.headX + 3;
      const center = (fromX + endX) / 2;
      svg(measure, "path", { d: "M " + fromX + " " + y + " Q " + center + " " + (y + 11) +
        " " + endX + " " + y, fill: "none", stroke: "currentColor", "stroke-width": 1 });
      pendingTies.delete(tieKey);
    }
    if (note.tieStart) pendingTies.set(tieKey, point);
  }
  measure.addEventListener("click", () => selectMeasure(index));
  measure.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectMeasure(index);
    }
  });
  return { measure, playhead, travel: content };
}

export function showNotation(container, part, selectMeasure) {
  const fragment = document.createDocumentFragment();
  const width = 870;
  const available = width - 56;
  const pages = [];
  const pageByMeasure = [];
  const markers = [];
  let page = null;
  let rowCount = 0;
  let index = 0;
  while (index < part.measures.length) {
    if (!page || rowCount >= systemsPerPage || part.measures[index].newPage) {
      page = document.createElement("section");
      page.className = "notation-page";
      page.setAttribute("aria-label", "악보 " + (pages.length + 1) + "페이지");
      page.hidden = pages.length > 0;
      fragment.append(page);
      pages.push(page);
      rowCount = 0;
    }
    const boxes = [];
    let required = 0;
    while (index + boxes.length < part.measures.length && boxes.length < 4) {
      const bar = part.measures[index + boxes.length];
      const events = new Set(bar.notes.map(note => note.at)).size;
      const need = Math.max(145, Math.min(520, 60 + events * 18))
        + (boxes.length === 0 ? 57 + Math.abs(bar.fifths) * 10 : 0);
      if (boxes.length && (bar.newSystem || bar.newPage || required + need > available)) break;
      boxes.push(need);
      required += need;
    }
    const height = staffBottom(part.staffCount) + 40;
    const row = svg(page, "svg", { class: "score-system", viewBox: "0 0 " + width + " " + height,
      role: "group", "aria-label": "악보 " + part.measures[index].number + "마디부터" });
    let x = 28;
    const bonus = (available - required) / boxes.length;
    boxes.forEach((box, at) => {
      const barWidth = box + bonus;
      markers[index + at] = renderBar(row, part, index + at, x, barWidth, at === 0, selectMeasure);
      pageByMeasure[index + at] = pages.length - 1;
      x += barWidth;
    });
    index += boxes.length;
    rowCount += 1;
  }
  container.textContent = "";
  container.append(fragment);
  return { pages, pageByMeasure, markers };
}
