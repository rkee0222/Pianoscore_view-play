import { displayBpm, exportTempo, readScore, showNotation, tempoSetting, timeline } from "./music.js?v=2";
import { decodeMusicXML, readScoreFile } from "./score-file.js";

const byId = id => document.getElementById(id);
const controls = Object.fromEntries([
  "file-status", "score-file", "drop", "sample",
  "parts", "part-field", "score-title", "score-filename", "composer", "score-hint",
  "notation", "score-scroll", "play", "stop", "seek", "time", "speed", "loop",
  "loop-start", "loop-end", "loop-notice",
  "tempo-form", "tempo-unit", "tempo-bpm", "apply-tempo", "save-tempo", "tempo-status",
  "previous-page", "next-page", "page-indicator", "auto-page", "score-panel", "full-screen",
].map(id => [id, byId(id)]));

let score = null;
let sourceEntry = null;
let sourceXml = null;
let part = null;
let tempoPart = null;
let scoreTempo = null;
let tempoScale = 1;
let track = null;
let busy = false;
let audio = null;
let master = null;
let playing = false;
let speed = 1;
let requested = 0;
let position = 0;
let playAt = 0;
let anchor = 0;
let nextNote = 0;
let frame = 0;
let highlighted = -1;
let loop = null;
let pagination = null;
let shownPage = -1;
let outerScrollTop = 0;
let enteringFullscreen = false;
const activeNotes = new Set();

function timeLabel(seconds) {
  const whole = Math.max(0, Math.floor(seconds || 0));
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

function message(element, value, error = false) {
  element.textContent = value;
  element.hidden = !value;
  element.classList.toggle("error", error);
}

function setBusy(value) {
  busy = value;
  controls["score-file"].disabled = value;
  controls.drop.setAttribute("aria-busy", String(value));
  controls.sample.disabled = value;
}

function replaceOptions(select, values) {
  select.textContent = "";
  select.append(...values.map((label, index) => new Option(label, String(index))));
}

function setEntry(entry) {
  const xml = decodeMusicXML(entry.bytes);
  score = readScore(xml);
  sourceEntry = entry;
  sourceXml = xml;
  tempoScale = 1;
  const title = score.title || entry.name;
  controls["score-title"].textContent = title;
  controls["score-filename"].textContent = entry.name;
  controls["score-filename"].hidden = title === entry.name;
  controls.composer.textContent = score.composer;
  controls.composer.hidden = !score.composer;
  controls["score-hint"].hidden = false;
  replaceOptions(controls.parts, score.parts.map(item => item.name));
  controls["part-field"].hidden = score.parts.length === 1;
  const pianoIndex = score.parts.findIndex(item => /piano|klavier|피아노/i.test(item.name));
  controls.parts.value = String(Math.max(pianoIndex, 0));
  setPart(Number(controls.parts.value));
}

function setPart(index) {
  pause();
  part = score.parts[index];
  const hasTempo = item => item.measures.some(measure => measure.tempos.length);
  tempoPart = hasTempo(part) ? part : (score.parts.find(hasTempo) || part);
  scoreTempo = tempoSetting(tempoPart);
  track = timeline(part, tempoScale, tempoPart);
  position = 0;
  loop = null;
  controls.loop.setAttribute("aria-pressed", "false");
  controls.loop.textContent = "반복 켜기";
  controls["loop-notice"].textContent = "";
  for (const element of [controls["loop-start"], controls["loop-end"]]) {
    element.max = String(part.measures.length);
  }
  controls["loop-start"].value = 1;
  controls["loop-end"].value = Math.min(part.measures.length, 4);
  controls.seek.max = String(track.duration);
  controls.seek.disabled = false;
  controls.play.disabled = !track.events.length;
  controls.stop.disabled = !track.events.length;
  controls.loop.disabled = !track.events.length;
  highlighted = -1;
  pagination = showNotation(controls.notation, part, measure => seek(track.measures[measure].start));
  shownPage = -1;
  showPage(0);
  updateTempoDisplay();
  message(controls["tempo-status"], "");
  updatePosition();
}

function showPage(index) {
  if (!pagination?.pages[index] || index === shownPage) return;
  if (shownPage >= 0) pagination.pages[shownPage].hidden = true;
  pagination.pages[index].hidden = false;
  shownPage = index;
  controls["page-indicator"].textContent = (index + 1) + " / " + pagination.pages.length + "페이지";
  controls["previous-page"].disabled = index === 0;
  controls["next-page"].disabled = index + 1 === pagination.pages.length;
  controls["score-scroll"].scrollTop = 0;
}

function setScoreExpanded(expanded) {
  const root = document.documentElement;
  if (root.classList.contains("score-expanded") === expanded) return;
  root.classList.toggle("score-expanded", expanded);
  const button = controls["full-screen"];
  button.setAttribute("aria-expanded", String(expanded));
  button.textContent = expanded ? "전체화면 닫기" : "전체화면";
  if (!expanded) window.scrollTo(0, outerScrollTop);
  button.focus({ preventScroll: true });
  if (playing && controls["auto-page"].checked && pagination.pageByMeasure[highlighted] === shownPage) {
    keepMeasureVisible(pagination.markers[highlighted].measure);
  }
}

async function toggleScoreFullscreen() {
  if (enteringFullscreen) return;
  const panel = controls["score-panel"];
  if (document.fullscreenElement === panel) {
    try {
      await document.exitFullscreen();
    } catch {
      if (document.fullscreenElement !== panel) setScoreExpanded(false);
    }
    return;
  }
  if (document.documentElement.classList.contains("score-expanded")) {
    setScoreExpanded(false);
    return;
  }
  outerScrollTop = window.scrollY;
  if (document.fullscreenEnabled && panel.requestFullscreen) {
    enteringFullscreen = true;
    try {
      await panel.requestFullscreen();
      return;
    } catch {
      // Keep the score enlarged if the browser does not grant native fullscreen.
    } finally {
      enteringFullscreen = false;
    }
  }
  setScoreExpanded(true);
}

function updateTempoDisplay() {
  const beatNames = { whole: "온음표", half: "2분음표", quarter: "4분음표", eighth: "8분음표",
    "16th": "16분음표", "32nd": "32분음표" };
  const dots = scoreTempo.dots ? "점".repeat(scoreTempo.dots) : "";
  controls["tempo-unit"].textContent = dots + (beatNames[scoreTempo.unit] || "4분음표") + " 기준 BPM";
  controls["tempo-bpm"].value = displayBpm(scoreTempo.bpm * tempoScale);
  controls["tempo-bpm"].disabled = false;
  controls["apply-tempo"].disabled = false;
  controls["save-tempo"].disabled = false;
  for (const mark of controls.notation.querySelectorAll("[data-tempo]")) {
    mark.textContent = mark.dataset.tempoSymbol + " = " + displayBpm(Number(mark.dataset.tempo) * tempoScale);
  }
}

function applyTempo() {
  if (!track) return false;
  const target = controls["tempo-bpm"].valueAsNumber;
  if (!Number.isFinite(target) || target < 1) {
    message(controls["tempo-status"], "BPM을 1 이상의 숫자로 입력해 주세요.", true);
    return false;
  }
  if (displayBpm(target) === displayBpm(scoreTempo.bpm * tempoScale)) {
    if (controls["tempo-status"].classList.contains("error")) message(controls["tempo-status"], "");
    return true;
  }
  const nextScale = target / scoreTempo.bpm;
  const timeRatio = tempoScale / nextScale;
  const nextPosition = Math.max(0, elapsedPosition() * timeRatio);
  tempoScale = nextScale;
  track = timeline(part, tempoScale, tempoPart);
  if (loop) loop = { start: loop.start * timeRatio, end: loop.end * timeRatio };
  controls.seek.max = String(track.duration);
  seek(nextPosition, false);
  updateTempoDisplay();
  message(controls["tempo-status"], "템포를 " + displayBpm(target) + " BPM으로 수정했어요.");
  return true;
}

function saveTempo() {
  if (!sourceEntry || !applyTempo()) return;
  const changed = tempoScale !== 1;
  const bytes = changed ? exportTempo(sourceXml, tempoScale, scoreTempo) : sourceEntry.bytes;
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.recordare.musicxml+xml" }));
  const link = document.createElement("a");
  const name = sourceEntry.name.replace(/\.(musicxml|xml|mxl)$/i, "");
  link.href = url;
  link.download = name + (changed ? "_tempo" : "") + ".musicxml";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function openSample() {
  if (busy) return;
  setBusy(true);
  try {
    const response = await fetch("./sample.musicxml");
    if (!response.ok) throw new Error("샘플 악보를 읽을 수 없어요.");
    setEntry({ name: "Piano_Practice.musicxml", bytes: new Uint8Array(await response.arrayBuffer()) });
    message(controls["file-status"], "");
  } catch (error) {
    message(controls["file-status"], error.message, true);
  } finally {
    setBusy(false);
  }
}

async function openFile(file) {
  if (!file || busy) return;
  setBusy(true);
  pause();
  message(controls["file-status"], "악보를 읽는 중이에요…");
  try {
    setEntry({ name: file.name, bytes: await readScoreFile(file) });
    message(controls["file-status"], "");
  } catch (error) {
    message(controls["file-status"], error.message, true);
  } finally {
    setBusy(false);
    controls["score-file"].value = "";
  }
}

function elapsedPosition() {
  return playing ? anchor + (audio.currentTime - playAt) * speed : position;
}

function playButton() {
  controls.play.textContent = playing ? "일시 정지" : "재생";
}

function clearNotes() {
  for (const playingNote of activeNotes) {
    playingNote.gain.disconnect();
    for (const oscillator of playingNote.oscillators) {
      try { oscillator.stop(); } catch { /* Already stopped. */ }
    }
  }
  activeNotes.clear();
}

function pause() {
  requested += 1;
  if (playing) position = Math.min(loop?.end ?? track.duration, Math.max(0, elapsedPosition()));
  playing = false;
  cancelAnimationFrame(frame);
  clearNotes();
  playButton();
  if (track) updatePosition();
}

function resetAnchor(at, now) {
  anchor = at;
  position = at;
  playAt = now;
  const next = track.events.findIndex(note => note.end > at + 0.005);
  nextNote = next < 0 ? track.events.length : next;
}

function seek(target, syncPage = true) {
  if (!track) return;
  const start = loop?.start ?? 0;
  const end = loop?.end ?? track.duration;
  const bounded = Math.max(start, Math.min(end, target));
  if (playing) {
    clearNotes();
    resetAnchor(bounded, audio.currentTime + 0.02);
  } else {
    position = bounded;
  }
  updatePosition(syncPage, syncPage);
}

function playTone(midi, start, duration) {
  if (duration <= 0.008) return;
  const frequency = 440 * 2 ** ((midi - 69) / 12);
  if (frequency < 15 || frequency > 5000) return;
  const gain = audio.createGain();
  gain.connect(master);
  const release = start + duration;
  const attack = Math.min(0.009, duration * 0.2);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(0.128, start + attack);
  gain.gain.setTargetAtTime(0.038, start + attack, 0.20);
  gain.gain.setTargetAtTime(0.0001, release, 0.045);
  const oscillators = [
    { multiple: 1, level: 0.86, type: "sine" },
    { multiple: 2, level: 0.18, type: "sine" },
    { multiple: 3, level: 0.065, type: "triangle" },
  ].map(({ multiple, level, type }) => {
    const oscillator = audio.createOscillator();
    const overtone = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency * multiple;
    overtone.gain.setValueAtTime(level, start);
    if (multiple > 1) overtone.gain.setTargetAtTime(0.004, start, 0.11);
    oscillator.connect(overtone);
    overtone.connect(gain);
    oscillator.start(start);
    oscillator.stop(release + 0.21);
    return oscillator;
  });
  const handle = { oscillators, gain };
  activeNotes.add(handle);
  oscillators[0].onended = () => {
    gain.disconnect();
    activeNotes.delete(handle);
  };
}

function keepMeasureVisible(measure) {
  const scroll = controls["score-scroll"];
  const target = measure.getBoundingClientRect();
  const viewport = scroll.getBoundingClientRect();
  if (target.bottom > viewport.bottom - 8 || target.top < viewport.top) {
    scroll.scrollTop += target.top - viewport.top - 20;
  }
}

function updatePosition(follow = false, forcePage = false) {
  if (!track) return;
  controls.seek.value = String(position);
  controls.time.textContent = timeLabel(position) + " / " + timeLabel(track.duration);
  const index = track.measures.findIndex(measure => position < measure.end - 0.00001);
  const current = index < 0 ? track.measures.length - 1 : index;
  const page = pagination.pageByMeasure[current];
  const previousPage = shownPage;
  if (controls["auto-page"].checked && (forcePage || (follow && page !== pagination.pageByMeasure[highlighted]))) {
    showPage(page);
  }
  const { measure, playhead, travel } = pagination.markers[current];
  const offset = travel * track.measureProgress(current, position);
  playhead.setAttribute("transform", "translate(" + offset + " 0)");
  if (current === highlighted && previousPage === shownPage) return;
  pagination.markers[highlighted]?.measure.classList.remove("current");
  measure.classList.add("current");
  if (follow && controls["auto-page"].checked && page === shownPage) {
    keepMeasureVisible(measure);
  }
  highlighted = current;
}

function tick() {
  if (!playing) return;
  const now = audio.currentTime;
  const end = loop?.end ?? track.duration;
  position = Math.max(anchor, elapsedPosition());
  if (position >= end) {
    if (!loop) {
      pause();
      return;
    }
    clearNotes();
    resetAnchor(loop.start, now + 0.018);
  }
  const horizon = position + 0.16 * speed;
  while (nextNote < track.events.length && track.events[nextNote].at <= horizon) {
    const note = track.events[nextNote++];
    const noteStart = Math.max(note.at, anchor);
    const noteEnd = Math.min(end, note.end);
    if (noteStart >= end || noteEnd <= position + 0.006) continue;
    const start = Math.max(now + 0.004, playAt + (noteStart - anchor) / speed);
    const duration = playAt + (noteEnd - anchor) / speed - start;
    playTone(note.midi, start, duration);
  }
  updatePosition(true);
  frame = requestAnimationFrame(tick);
}

async function togglePlayback() {
  if (playing) {
    pause();
    return;
  }
  if (!track?.events.length) return;
  const trigger = ++requested;
  try {
    if (!audio) {
      audio = new AudioContext();
      master = audio.createDynamicsCompressor();
      master.connect(audio.destination);
    }
    await audio.resume();
    if (trigger !== requested) return;
    const start = loop?.start ?? 0;
    const end = loop?.end ?? track.duration;
    resetAnchor(position < start || position >= end - 0.01 ? start : position, audio.currentTime + 0.045);
    playing = true;
    playButton();
    updatePosition(true, true);
    tick();
  } catch {
    message(controls["file-status"], "오디오를 시작할 수 없어요. Safari에서 이 페이지를 다시 열어 주세요.", true);
  }
}

function updateLoop(enable) {
  const fields = [controls["loop-start"], controls["loop-end"]];
  const [start, finish] = fields.map(input => input.valueAsNumber);
  if (enable && (!Number.isInteger(start) || !Number.isInteger(finish) ||
      start < 1 || finish > track.measures.length || start > finish)) {
    controls["loop-notice"].textContent = "1부터 " + track.measures.length + " 사이에서 시작과 끝을 확인해 주세요.";
    return;
  }
  const oldPosition = elapsedPosition();
  loop = enable ? { start: track.measures[start - 1].start, end: track.measures[finish - 1].end } : null;
  controls.loop.setAttribute("aria-pressed", String(enable));
  controls.loop.textContent = enable ? "반복 끄기" : "반복 켜기";
  controls["loop-notice"].textContent = enable ? start + "–" + finish + "번째 마디 반복 중" : "";
  for (const [index, measure] of [...controls.notation.querySelectorAll(".measure")].entries()) {
    measure.classList.toggle("in-loop", enable && index >= start - 1 && index < finish);
  }
  seek(enable ? loop.start : oldPosition);
}

controls["score-file"].addEventListener("change", event => openFile(event.target.files[0]));
for (const eventName of ["dragenter", "dragover"]) {
  controls.drop.addEventListener(eventName, event => {
    event.preventDefault();
    if (!busy) controls.drop.classList.add("dragging");
  });
}
controls.drop.addEventListener("dragleave", () => controls.drop.classList.remove("dragging"));
controls.drop.addEventListener("drop", event => {
  event.preventDefault();
  controls.drop.classList.remove("dragging");
  openFile(event.dataTransfer.files[0]);
});
controls.sample.addEventListener("click", openSample);
controls["tempo-form"].addEventListener("submit", event => { event.preventDefault(); applyTempo(); });
controls["save-tempo"].addEventListener("click", saveTempo);
controls["previous-page"].addEventListener("click", () => showPage(shownPage - 1));
controls["next-page"].addEventListener("click", () => showPage(shownPage + 1));
controls["full-screen"].addEventListener("click", toggleScoreFullscreen);
controls["score-panel"].addEventListener("fullscreenchange", () => {
  setScoreExpanded(document.fullscreenElement === controls["score-panel"]);
});
controls["auto-page"].addEventListener("change", () => {
  if (controls["auto-page"].checked && pagination) updatePosition(true, true);
});
controls.parts.addEventListener("change", event => setPart(Number(event.target.value)));
controls.play.addEventListener("click", togglePlayback);
controls.stop.addEventListener("click", () => { pause(); seek(loop?.start ?? 0); });
controls.seek.addEventListener("input", event => seek(Number(event.target.value)));
controls.speed.addEventListener("change", event => {
  const current = elapsedPosition();
  speed = Number(event.target.value);
  if (track) seek(current, false);
});
controls.loop.addEventListener("click", () => updateLoop(!loop));
for (const input of [controls["loop-start"], controls["loop-end"]]) {
  input.addEventListener("change", () => { if (loop) updateLoop(true); });
}
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !document.fullscreenElement &&
      document.documentElement.classList.contains("score-expanded")) {
    event.preventDefault();
    setScoreExpanded(false);
    return;
  }
  if (event.code !== "Space" || event.repeat || event.defaultPrevented ||
      event.target.closest("input, button, select, textarea, a, .measure")) return;
  event.preventDefault();
  togglePlayback();
});
openSample();
