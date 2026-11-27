const API = "/clipper/api";
const POLL_MS = 4000;
const SECOND_MS = 1000;
const PRESET_SECONDS = 60;
const MIN_WINDOW_SECONDS = 5;
const DRAG_THRESHOLD_PIXELS = 4;
const SPEAKER_COLORS = ["#2f78b0", "#d9732a", "#7c8560", "#8a6494", "#b08b42"];
const ACTIVE_STATUSES = new Set(["queued", "processing"]);
const $ = (id) => document.getElementById(id);
let recordings = [],
  savedClips = [],
  current = null,
  generation = 0,
  pollTimer = null;
let selectionStart = 0,
  selectionEnd = 0,
  windowStart = 0,
  windowSize = PRESET_SECONDS;
let selectionPlaybackEnd = null,
  drag = null,
  overviewDrag = null,
  saving = false;
const player = $("player");
const overview = $("overview");
let transcriptRows = [],
  activeTranscriptRows = [],
  playback = { audio: player, offset: 0, recordingId: null },
  playbackFrame = null;
const time = (seconds) => {
  const value = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(value / 60)}:${(value % 60).toFixed(1).padStart(4, "0")}`;
};
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const detailPath = (id) => `${API}/recordings/${encodeURIComponent(id)}`;
function fail(error) {
  $("error").textContent = error.message || String(error);
}
async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      data.error || data.detail || `Request failed (${response.status}).`,
    );
  return data;
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function renderRecordings() {
  const list = $("recordings");
  list.replaceChildren();
  if (!recordings.length)
    list.append(element("p", "No recordings yet.", "hint"));
  const query = $("recording-search").value.trim().toLocaleLowerCase();
  for (const record of recordings.filter(
    (record) =>
      !query || String(record.name).toLocaleLowerCase().includes(query),
  )) {
    const button = element("button", null, "recording");
    button.type = "button";
    button.setAttribute("aria-current", String(current?.id === record.id));
    button.append(
      element("strong", record.name),
      element(
        "span",
        `${record.duration == null ? "Duration not loaded" : time(record.duration)} · ${record.status}`,
      ),
    );
    button.addEventListener("click", () => openRecording(record.id));
    list.append(button);
  }
}
async function loadRecordings() {
  recordings = (await request(`${API}/recordings`)).recordings || [];
  renderRecordings();
}
// The generation prevents old requests from replacing a newly selected recording.
async function openRecording(id, clipPlayback = null) {
  const token = ++generation;
  endOverviewDrag();
  clearTimeout(pollTimer);
  stopPlaybackFrames();
  if (playback.audio !== player && playback !== clipPlayback) playback.audio.pause();
  playback = clipPlayback || { audio: player, offset: 0, recordingId: id };
  current = null;
  transcriptRows = [];
  activeTranscriptRows = [];
  player.pause();
  player.removeAttribute("src");
  player.load();
  selectionPlaybackEnd = null;
  $("editor").hidden = true;
  $("empty").hidden = false;
  $("empty").replaceChildren(element("h2", "Loading recording…"));
  $("error").textContent = "";
  try {
    const record = await request(detailPath(id));
    if (token !== generation) return;
    current = record;
    selectionStart = 0;
    selectionEnd = Math.min(PRESET_SECONDS, record.duration);
    windowStart = 0;
    windowSize = Math.min(PRESET_SECONDS, record.duration);
    $("search").value = "";
    $("clip-name").value = "";
    player.src = record.audio_url || `${detailPath(id)}/audio`;
    $("editor").hidden = false;
    $("empty").hidden = true;
    renderDetail();
    schedulePoll(token);
    startPlaybackFrames();
  } catch (error) {
    if (token === generation) {
      fail(error);
      $("empty").replaceChildren(
        element("h2", "Cannot load recording"),
        element("p", "Select a recording to retry."),
      );
    }
  }
}
function schedulePoll(token) {
  if (!current || !ACTIVE_STATUSES.has(current.status)) return;
  pollTimer = setTimeout(async () => {
    try {
      const record = await request(detailPath(current.id));
      if (token !== generation) return;
      current = record;
      renderDetail();
      schedulePoll(token);
    } catch (error) {
      if (token === generation) {
        fail(error);
        schedulePoll(token);
      }
    }
  }, POLL_MS);
}
function renderDetail() {
  $("recording-name").textContent = current.name;
  $("save").textContent = `Save ${current.format.toUpperCase()} clip`;
  $("recording-meta").textContent =
    `${time(current.duration)}${current.model ? ` · ${current.model}` : ""}`;
  $("analysis-state").textContent = current.error
    ? `Analysis failed: ${current.error}`
    : `Analysis: ${current.status}`;
  $("analyze").disabled =
    ACTIVE_STATUSES.has(current.status) ||
    current.status === "completed" ||
    (current.status === "error" && !current.retry_allowed);
  $("analyze").textContent =
    current.status === "completed"
      ? "Analysis complete"
      : current.status === "error"
        ? current.retry_allowed
          ? "Retry analysis"
          : "Analysis failed"
        : "Analyze speakers";
  const index = recordings.findIndex((record) => record.id === current.id);
  if (index >= 0) recordings[index] = current;
  renderRecordings();
  renderTimeline();
  renderTranscript();
  updateSelection();
}
function setSelection(start, end) {
  if (!current) return;
  selectionStart = clamp(start, 0, current.duration);
  selectionEnd = clamp(end, selectionStart, current.duration);
  selectionPlaybackEnd = null;
  updateSelection();
  drawOverview();
}
function updateSelection() {
  $("start").value = selectionStart.toFixed(2);
  $("end").value = selectionEnd.toFixed(2);
  // Match the displayed precision so a full-file selection stays valid.
  $("start").max = $("end").max = current.duration.toFixed(2);
  $("selection-duration").textContent =
    `${(selectionEnd - selectionStart).toFixed(2)} seconds`;
  $("save").disabled = saving || selectionEnd <= selectionStart;
  $("play-selection").disabled = selectionEnd <= selectionStart;
  const left = clamp((selectionStart - windowStart) / windowSize, 0, 1),
    right = clamp((selectionEnd - windowStart) / windowSize, 0, 1);
  $("selection").style.left = `${left * 100}%`;
  $("selection").style.width = `${(right - left) * 100}%`;
}
function setWindow(start, size = windowSize) {
  if (!current || !current.duration) return;
  windowSize = clamp(
    size,
    Math.min(MIN_WINDOW_SECONDS, current.duration),
    current.duration,
  );
  windowStart = clamp(start, 0, current.duration - windowSize);
  renderTimeline();
  updateSelection();
}
function renderTimeline() {
  const lanes = $("lanes");
  lanes.replaceChildren();
  const utterances = current.utterances || [],
    speakers = [
      ...new Set(utterances.map((turn) => String(turn.speaker ?? "?"))),
    ];
  if (!speakers.length) {
    const lane = element("div", null, "lane");
    lane.style.height = "100px";
    lane.append(
      element("span", "Analyze to show speaker spans.", "lane-label"),
    );
    lanes.append(lane);
  }
  for (const [index, speaker] of speakers.entries()) {
    const lane = element("div", null, "lane");
    lane.append(element("span", `Speaker ${speaker}`, "lane-label"));
    for (const turn of utterances) {
      const start = turn.start / SECOND_MS,
        end = turn.end / SECOND_MS;
      if (
        String(turn.speaker ?? "?") !== speaker ||
        end <= windowStart ||
        start >= windowStart + windowSize
      )
        continue;
      const bar = element("button", null, "span");
      bar.type = "button";
      bar.style.background = SPEAKER_COLORS[index % SPEAKER_COLORS.length];
      const left = clamp((start - windowStart) / windowSize, 0, 1),
        right = clamp((end - windowStart) / windowSize, 0, 1);
      bar.style.left = `${left * 100}%`;
      bar.style.width = `${(right - left) * 100}%`;
      bar.title = `${time(start)} – ${time(end)} · ${turn.text}`;
      bar.setAttribute("aria-label", `Speaker ${speaker}, ${bar.title}`);
      bar.addEventListener("click", () => selectTurn(turn));
      lane.append(bar);
    }
    lanes.append(lane);
  }
  $("window-time").textContent =
    `${time(windowStart)} – ${time(windowStart + windowSize)}`;
  $("overview-time").textContent = time(current.duration);
  $("pan").max = Math.max(0, current.duration - windowSize);
  $("pan").value = windowStart;
  $("zoom-in").disabled =
    windowSize <= Math.min(MIN_WINDOW_SECONDS, current.duration);
  $("zoom-out").disabled = windowSize >= current.duration;
  const axis = $("axis");
  axis.replaceChildren();
  for (const fraction of [0, 0.25, 0.5, 0.75, 1])
    axis.append(element("span", time(windowStart + windowSize * fraction)));
  drawOverview();
  updatePlayhead();
}
// Use server peaks to keep long recordings out of browser memory.
function drawOverview() {
  if (!current) return;
  const canvas = $("overview"),
    width = Math.max(1, canvas.clientWidth),
    height = 76,
    scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  context.clearRect(0, 0, width, height);
  const peaks = current.peaks || [];
  context.fillStyle = "#8ab8d5";
  for (let pixel = 0; pixel < width; pixel++) {
    const from = Math.floor((pixel * peaks.length) / width),
      to = Math.max(from + 1, Math.floor(((pixel + 1) * peaks.length) / width));
    let peak = 0;
    for (let index = from; index < to && index < peaks.length; index++)
      peak = Math.max(peak, Math.abs(peaks[index]));
    const amplitude = Math.max(1, clamp(peak, 0, 1) * (height - 12));
    context.fillRect(pixel, (height - amplitude) / 2, 1, amplitude);
  }
  const duration = current.duration || 1;
  context.fillStyle = "#f3c47566";
  context.fillRect(
    (selectionStart / duration) * width,
    0,
    ((selectionEnd - selectionStart) / duration) * width,
    height,
  );
  context.strokeStyle = "#2f78b0";
  context.lineWidth = 2;
  context.strokeRect(
    (windowStart / duration) * width,
    1,
    (windowSize / duration) * width,
    height - 2,
  );
}
function selectTurn(turn) {
  useRecordingPlayback();
  setSelection(turn.start / SECOND_MS, turn.end / SECOND_MS);
  player.currentTime = selectionStart;
  updateTranscript(true);
  setWindow(selectionStart - windowSize / 4);
}
function renderTranscript() {
  const list = $("transcript"),
    query = $("search").value.trim().toLocaleLowerCase();
  list.replaceChildren();
  transcriptRows = [];
  activeTranscriptRows = [];
  const turns = (current.utterances || []).filter(
    (turn) => !query || String(turn.text).toLocaleLowerCase().includes(query),
  );
  if (!turns.length)
    list.append(
      element(
        "p",
        query
          ? "No matching words."
          : "No transcript. Analyze this recording to find words.",
        "hint",
      ),
    );
  for (const turn of turns) {
    const button = element("button", null, "turn");
    button.type = "button";
    button.append(
      element(
        "small",
        `Speaker ${turn.speaker ?? "?"} · ${time(turn.start / SECOND_MS)} – ${time(turn.end / SECOND_MS)}`,
      ),
      element("span", turn.text),
    );
    button.addEventListener("click", () => selectTurn(turn));
    list.append(button);
    transcriptRows.push({
      button,
      start: turn.start / SECOND_MS,
      end: turn.end / SECOND_MS,
    });
  }
  updateTranscript(true);
}
// Mark every active turn, including overlapping speakers.
function updateTranscript(follow = false) {
  const seconds = playback.offset + playback.audio.currentTime;
  const active =
    current?.id === playback.recordingId
      ? transcriptRows.filter((row) => row.start <= seconds && seconds < row.end)
      : [];
  const changed =
    active.length !== activeTranscriptRows.length ||
    active.some((row, index) => row !== activeTranscriptRows[index]);
  if (changed) {
    for (const row of activeTranscriptRows) {
      row.button.classList.remove("active");
      row.button.removeAttribute("aria-current");
    }
    for (const row of active) {
      row.button.classList.add("active");
      row.button.setAttribute("aria-current", "true");
    }
    activeTranscriptRows = active;
  }
  if (
    (!changed && !follow) ||
    !$("follow-transcript").checked ||
    !active.length
  )
    return;
  // Move only this list. Keep the first active row stable if the span is too tall.
  const list = $("transcript"),
    listTop = list.getBoundingClientRect().top + list.clientTop,
    top =
      Math.min(...active.map((row) => row.button.getBoundingClientRect().top)) -
      listTop + list.scrollTop,
    bottom =
      Math.max(...active.map((row) => row.button.getBoundingClientRect().bottom)) -
      listTop + list.scrollTop;
  if (bottom - top > list.clientHeight) {
    if (top < list.scrollTop || top >= list.scrollTop + list.clientHeight)
      list.scrollTop = top;
  } else if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight)
    list.scrollTop = bottom - list.clientHeight;
}
// A source seek or play stops the clip so only one clock controls the rows.
function useRecordingPlayback() {
  if (playback.audio !== player) playback.audio.pause();
  stopPlaybackFrames();
  playback = { audio: player, offset: 0, recordingId: current?.id };
}
function stopPlaybackFrames() {
  if (playbackFrame !== null) cancelAnimationFrame(playbackFrame);
  playbackFrame = null;
}
// Frame updates catch short turns between native audio events.
function startPlaybackFrames() {
  stopPlaybackFrames();
  if (
    playback.audio.paused || playback.audio.ended ||
    current?.id !== playback.recordingId
  )
    return;
  playbackFrame = requestAnimationFrame(() => {
    playbackFrame = null;
    updateTranscript();
    updatePlayhead();
    startPlaybackFrames();
  });
}
function updatePlayhead() {
  if (!current) return;
  const seconds = playback.offset + playback.audio.currentTime;
  const position = (seconds - windowStart) / windowSize;
  $("playhead").hidden = position < 0 || position > 1;
  $("playhead").style.left = `${position * 100}%`;
}
async function loadClips() {
  savedClips = (await request(`${API}/clips`)).clips || [];
  renderClips();
}
function renderClips() {
  const query = $("clip-search").value.trim().toLocaleLowerCase(),
    clips = savedClips.filter(
      (clip) => !query || String(clip.name).toLocaleLowerCase().includes(query),
    ),
    list = $("clips");
  if (playback.audio !== player) {
    const seconds = playback.offset + playback.audio.currentTime;
    useRecordingPlayback();
    if (current) player.currentTime = seconds;
    updateTranscript();
    updatePlayhead();
  }
  list.replaceChildren();
  $("clip-count").textContent = `${clips.length} of ${savedClips.length} clips`;
  if (!clips.length)
    list.append(
      element(
        "p",
        query
          ? "No matching clips."
          : "No saved clips. Select audio and save it here.",
        "hint",
      ),
    );
  for (const clip of clips) {
    const row = element("div", null, "clip"),
      info = element("div");
    info.append(
      element("strong", clip.name),
      element(
        "p",
        `${time(clip.start)} – ${time(clip.end)} · ${Number(clip.duration).toFixed(2)} seconds`,
        "hint",
      ),
    );
    const audio = element("audio");
    audio.controls = true;
    audio.preload = "none";
    audio.src =
      clip.audio_url || `${API}/clips/${encodeURIComponent(clip.id)}/audio`;
    audio.setAttribute("aria-label", clip.name);
    // Clip time starts at zero; transcript time starts at the saved offset.
    audio.addEventListener("play", async () => {
      if (playback.audio !== audio) playback.audio.pause();
      player.pause();
      const source = {
        audio,
        offset: Number(clip.start),
        recordingId: clip.recording_id,
      };
      playback = source;
      if (current?.id !== clip.recording_id)
        await openRecording(clip.recording_id, source);
      if (playback !== source) return;
      updateTranscript(true);
      updatePlayhead();
      startPlaybackFrames();
    });
    for (const eventName of ["timeupdate", "seeking", "seeked", "pause", "ended"])
      audio.addEventListener(eventName, () => {
        if (playback.audio !== audio) return;
        updateTranscript(eventName === "seeking" || eventName === "seeked");
        updatePlayhead();
        if (audio.paused || audio.ended) stopPlaybackFrames();
      });
    // Use the stored file name so old WAV clips keep their download format.
    const filename = clip.filename;
    const format = filename.slice(filename.lastIndexOf(".") + 1).toUpperCase();
    const link = element("a", `Download ${format}`);
    link.href = audio.src;
    link.download = filename;
    row.append(info, audio, link);
    list.append(row);
  }
}
$("import").addEventListener("change", async (event) => {
  const files = [...event.target.files];
  $("import").disabled = true;
  $("error").textContent = "";
  let lastId = null;
  try {
    for (const [index, file] of files.entries()) {
      $("notice").textContent =
        `Importing ${index + 1} of ${files.length}: ${file.name}`;
      const record = await request(
        `${API}/recordings?name=${encodeURIComponent(file.name)}`,
        {
          method: "POST",
          headers: { "Content-Type": file.type || "application/octet-stream" },
          body: file,
        },
      );
      lastId = record.id;
      await loadRecordings();
    }
    $("notice").textContent = `${files.length} recordings imported.`;
    if (lastId) await openRecording(lastId);
  } catch (error) {
    fail(error);
  } finally {
    $("import").disabled = false;
    event.target.value = "";
  }
});
$("analyze").addEventListener("click", async () => {
  const token = generation,
    id = current.id;
  $("analyze").disabled = true;
  $("error").textContent = "";
  try {
    const record = await request(`${detailPath(id)}/transcribe`, {
      method: "POST",
    });
    if (token !== generation) return;
    current = record;
    renderDetail();
    clearTimeout(pollTimer);
    schedulePoll(token);
  } catch (error) {
    if (token === generation) {
      fail(error);
      $("analyze").disabled = false;
    }
  }
});
$("search").addEventListener("input", renderTranscript);
$("follow-transcript").addEventListener("change", () => updateTranscript(true));
player.addEventListener("play", () => {
  useRecordingPlayback();
  updateTranscript(true);
  startPlaybackFrames();
});
for (const eventName of ["pause", "ended", "seeked"])
  player.addEventListener(eventName, () => {
    if (playback.audio !== player) return;
    updateTranscript(eventName === "seeked");
    updatePlayhead();
    if (player.paused || player.ended) stopPlaybackFrames();
  });
$("clip-search").addEventListener("input", renderClips);
$("recording-search").addEventListener("input", renderRecordings);
$("start").addEventListener("change", () => {
  const value = Number($("start").value);
  if (Number.isFinite(value))
    setSelection(value, Math.max(value, selectionEnd));
});
$("end").addEventListener("change", () => {
  const value = Number($("end").value);
  if (Number.isFinite(value))
    setSelection(Math.min(value, selectionStart), value);
});
$("sixty").addEventListener("click", () => {
  setSelection(selectionStart, selectionStart + PRESET_SECONDS);
  setWindow(selectionStart, Math.max(windowSize, PRESET_SECONDS));
});
$("play-selection").addEventListener("click", async () => {
  player.currentTime = selectionStart;
  selectionPlaybackEnd = selectionEnd;
  try {
    await player.play();
  } catch (error) {
    fail(error);
  }
});
player.addEventListener("timeupdate", () => {
  if (playback.audio !== player) return;
  if (
    selectionPlaybackEnd != null &&
    player.currentTime >= selectionPlaybackEnd
  ) {
    player.pause();
    player.currentTime = selectionPlaybackEnd;
    selectionPlaybackEnd = null;
  }
  updatePlayhead();
  updateTranscript();
});
player.addEventListener("seeking", () => {
  if (!current || !player.readyState) return;
  if (playback.audio !== player) useRecordingPlayback();
  updateTranscript(true);
  updatePlayhead();
  startPlaybackFrames();
  if (
    selectionPlaybackEnd != null &&
    (player.currentTime < selectionStart ||
      player.currentTime > selectionPlaybackEnd)
  )
    selectionPlaybackEnd = null;
});
$("save-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!current || saving || selectionEnd <= selectionStart) return;
  saving = true;
  const id = current.id;
  $("save").disabled = true;
  $("error").textContent = "";
  try {
    const clip = await request(`${detailPath(id)}/clips`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: $("clip-name").value.trim(),
        start: selectionStart,
        end: selectionEnd,
      }),
    });
    $("notice").textContent = `Saved: ${clip.name}`;
    await loadClips();
  } catch (error) {
    fail(error);
  } finally {
    saving = false;
    if (current) updateSelection();
  }
});
$("pan").addEventListener("input", () => setWindow(Number($("pan").value)));
$("zoom-in").addEventListener("click", () =>
  setWindow(windowStart + windowSize / 4, windowSize / 2),
);
$("zoom-out").addEventListener("click", () =>
  setWindow(windowStart - windowSize / 2, windowSize * 2),
);
$("show-selection").addEventListener("click", () =>
  setWindow(
    selectionStart - (selectionEnd - selectionStart) / 4,
    Math.max(MIN_WINDOW_SECONDS, (selectionEnd - selectionStart) * 1.5),
  ),
);
function overviewPointerTime(event) {
  const rect = overview.getBoundingClientRect();
  return ((event.clientX - rect.left) / rect.width) * current.duration;
}
function endOverviewDrag() {
  if (!overviewDrag) return;
  const pointer = overviewDrag.pointer;
  overviewDrag = null;
  if (overview.hasPointerCapture(pointer))
    overview.releasePointerCapture(pointer);
}
// Keep the grab position inside the box so dragging does not shift it.
overview.addEventListener("pointerdown", (event) => {
  if (!current?.duration || event.button !== 0 || overviewDrag) return;
  event.preventDefault();
  overview.focus();
  const position = overviewPointerTime(event);
  if (position < windowStart || position > windowStart + windowSize)
    setWindow(position - windowSize / 2);
  overviewDrag = {
    pointer: event.pointerId,
    offset: position - windowStart,
  };
  overview.setPointerCapture(event.pointerId);
});
overview.addEventListener("pointermove", (event) => {
  if (overviewDrag?.pointer !== event.pointerId) return;
  setWindow(overviewPointerTime(event) - overviewDrag.offset);
});
overview.addEventListener("pointerup", (event) => {
  if (overviewDrag?.pointer !== event.pointerId) return;
  setWindow(overviewPointerTime(event) - overviewDrag.offset);
  endOverviewDrag();
});
for (const eventName of ["pointercancel", "lostpointercapture"])
  overview.addEventListener(eventName, (event) => {
    if (overviewDrag?.pointer === event.pointerId) endOverviewDrag();
  });
overview.addEventListener("keydown", (event) => {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    setWindow(
      windowStart + ((event.key === "ArrowLeft" ? -1 : 1) * windowSize) / 4,
    );
  }
});
const timeline = $("timeline");
const pointerTime = (event) => {
  const rect = timeline.getBoundingClientRect();
  return (
    windowStart +
    clamp((event.clientX - rect.left) / rect.width, 0, 1) * windowSize
  );
};
// Keep bar clicks intact; a drag starts only after the pointer moves.
timeline.addEventListener("pointerdown", (event) => {
  if (!current || event.button !== 0) return;
  drag = {
    start: pointerTime(event),
    x: event.clientX,
    moved: false,
    pointer: event.pointerId,
  };
  if (!event.target.closest(".span"))
    timeline.setPointerCapture(event.pointerId);
});
timeline.addEventListener("pointermove", (event) => {
  if (!drag) return;
  if (Math.abs(event.clientX - drag.x) > DRAG_THRESHOLD_PIXELS)
    drag.moved = true;
  if (drag.moved) {
    timeline.setPointerCapture(event.pointerId);
  }
  if (drag.moved)
    setSelection(
      Math.min(drag.start, pointerTime(event)),
      Math.max(drag.start, pointerTime(event)),
    );
});
timeline.addEventListener("pointerup", (event) => {
  if (!drag) return;
  const moved = drag.moved;
  if (!moved && !event.target.closest(".span")) {
    player.currentTime = pointerTime(event);
  }
  drag = null;
  if (timeline.hasPointerCapture(event.pointerId))
    timeline.releasePointerCapture(event.pointerId);
});
timeline.addEventListener("pointercancel", () => {
  drag = null;
});
timeline.addEventListener("keydown", (event) => {
  if (
    !current ||
    event.target !== timeline ||
    !["ArrowLeft", "ArrowRight"].includes(event.key)
  )
    return;
  event.preventDefault();
  const length = selectionEnd - selectionStart,
    shift = (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 10 : 1),
    start = clamp(selectionStart + shift, 0, current.duration - length);
  setSelection(start, start + length);
});
new ResizeObserver(drawOverview).observe($("overview"));
Promise.allSettled([loadRecordings(), loadClips()]).then((results) => {
  for (const result of results)
    if (result.status === "rejected") fail(result.reason);
});
