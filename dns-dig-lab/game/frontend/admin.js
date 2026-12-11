"use strict";
// The teacher's page: session, activity switches and the live quiz. The projected board shows none of this.
const API = window.QUEST_API;
const session = new URLSearchParams(location.search).get("session");
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// a tiny Markdown: `code`, **bold** and [text](https://link), on already escaped text
const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
  .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
let quiz = null;   // the latest /quiz/board answer (with the rounds: admin header)
let board = null;  // the latest /leaderboard answer (players, status, activities)
let roster = null; // the latest /admin/session/<code>/players answer (students and lab status)
const openLab = new Set();  // the lab rows the teacher expanded, kept across re-renders
let clock = 0;     // server time minus local time

async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { "content-type": "application/json", "x-admin-token": AdminToken.get() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
  return data;
}

async function act(method, path, body) {
  $("err").textContent = "";
  try { await api(method, path, body); } catch (e) { $("err").textContent = e.message; }
  await loop();
}

// ---- rendering -------------------------------------------------------------------

function renderSession() {
  const open = board.status === "open";
  $("title").textContent = `Dig Quest · ${board.name}`;
  $("meta").textContent = `class code ${board.session} · ${board.players.length} players`;
  $("sessionInfo").innerHTML = open ? "Open: students can join and play." : "Closed: every explanation is unlocked, nobody can join.";
  $("sessionToggle").textContent = open ? "Close the session" : "Reopen the session";
  const a = board.activities;
  $("actDig").checked = a.dig;
  $("actAdvanced").checked = a.advanced;
  $("actAdvAll").checked = a.advancedForAll;
  $("actDigState").textContent = a.dig ? "running" : "paused";
  $("actAdvancedState").textContent = a.advanced ? "running" : "paused";
  $("actAdvAllState").textContent = a.advancedForAll ? "open to all" : "80% rule";
  $("actExam").checked = !!a.exam;
  $("actExamState").textContent = a.exam ? "running" : "off";
}

function renderStudents() {
  const rows = roster.players;
  if (!rows.length) { $("students").innerHTML = '<tr><td class="sub">No student yet.</td></tr>'; return; }
  const adv = (p) => (p.advReady ? '<span class="tag">reached</span>' : p.advUnlocked ? '<span class="tag">opened by you</span>'
    : roster.activities.advancedForAll ? '<span class="tag">open to all</span>' : '<span class="sub">locked</span>');
  $("students").innerHTML = `<tr><th>Nickname</th><th>Lab</th><th>Parts</th><th>Advanced</th><th>Quiz</th><th>Advanced access</th><th></th></tr>`
    + rows.map((p) => `<tr>
      <td>${esc(p.nick)}${p.hasPin ? ' <span title="Has a PIN">🔑</span>' : ""}</td>
      <td class="num">${p.score}</td><td class="num">${p.solved}/${roster.totalParts}</td>
      <td class="num">${p.advScore}</td><td class="num">${p.quizScore}</td><td>${adv(p)}</td>
      <td class="acts">
        ${p.advReady ? "" : `<button class="ghost small" data-act="${p.advUnlocked ? "lockAdvanced" : "unlockAdvanced"}" data-nick="${esc(p.nick)}">${p.advUnlocked ? "Lock advanced" : "Unlock advanced"}</button>`}
        <button class="ghost small" data-act="setPin" data-nick="${esc(p.nick)}" title="Set a PIN so the student can come back with this nickname">Set PIN</button>
        <button class="ghost small" data-act="delete" data-nick="${esc(p.nick)}" title="Remove this student">✕</button>
      </td></tr>`).join("");
}

// Numbered as on the student page: Warm-up 1, Mission 1, Advanced 1.
const STAGES = { warmup: "Warm-up", main: "Mission", advanced: "Advanced" };

function renderLab() {
  const total = roster.players.length;
  const seen = {};
  let stage = null;
  $("lab").innerHTML = roster.lab.map((q) => {
    seen[q.stage] = (seen[q.stage] || 0) + 1;
    const head = q.stage !== stage ? `<p class="lab-stage">${STAGES[q.stage] || q.stage}</p>` : "";
    stage = q.stage;
    const pct = total ? Math.round((100 * q.done.length) / total) : 0;
    const parts = q.parts.map((p) => `<div><b>${esc(p.label)}</b> · ${p.solved.length}: ${p.solved.map(esc).join(", ") || "nobody yet"}</div>`).join("");
    return `${head}<details data-q="${q.id}" ${openLab.has(q.id) ? "open" : ""}>
      <summary class="qbar ${total && q.done.length === total ? "right" : ""}"><span>${STAGES[q.stage] || q.stage} ${seen[q.stage]}: ${esc(q.title)}</span><i style="width:${pct}%"></i><b>${q.done.length}/${total}</b></summary>
      <div class="lab-parts">${parts}</div></details>`;
  }).join("");
}

function bars(q, live) {
  const labels = q.type === "static" ? ["right", "wrong"] : q.options;
  const right = q.type === "static" ? [0] : [].concat(q.answer ?? []);
  return labels.map((label, k) => {
    const n = (live.counts || [])[k] || 0;
    const pct = live.answered ? Math.round((100 * n) / live.answered) : 0;
    return `<div class="qbar ${right.includes(k) ? "right" : ""}"><span>${right.includes(k) ? "✓ " : ""}${md(label)}</span><i style="width:${pct}%"></i><b>${n}</b></div>`;
  }).join("");
}

function renderQuiz() {
  const sel = $("round");
  if (!sel.options.length) {
    sel.innerHTML = quiz.rounds.map((r) => `<option value="${r.id}">${esc(r.title)}</option>`).join("");
    if (quiz.live) sel.value = quiz.live.question.round;
  }
  const round = currentRound();
  const live = quiz.live;
  $("qlist").innerHTML = round.questions.map((q, i) => `<button class="ghost ${live && q.id === live.question.id ? "live" : ""}" data-open="${q.id}" title="${esc(q.text)}">${i + 1}</button>`).join("");
  $("qReveal").disabled = !(live && live.phase === "open");
  $("qClose").disabled = !live;
  if (!live) { $("qPreview").innerHTML = '<p class="sub">No question on screen.</p>'; return; }
  // the presenter sees the right answer and the answers as they arrive, before the reveal too
  const q = live.question;
  const players = board ? board.players.length : 0;
  let body = "";
  if (q.type === "open") {
    body = (live.wall || []).map((w) => `<div class="wall-row"><span>${esc(w.text)}</span><b>▲ ${w.votes}</b><button class="ghost" data-hide="${w.id}" title="Hide this answer">✕</button></div>`).join("") || '<p class="sub">No answers yet.</p>';
    body = `<div class="wall">${body}</div>`;
  } else {
    body = `<div class="qbars ${(q.options || []).length > 8 ? "many" : ""}">${bars(q, live)}</div>`;
  }
  $("qPreview").innerHTML = `<p class="qmeta"><span>${live.answered} of ${players} answered</span><span id="qClock"></span></p>
    <h3>${md(q.text)}</h3>${body}${q.explain ? `<p class="explain">${md(q.explain)}</p>` : ""}${whoHtml(live.players || [])}`;
  clockTick();
}

// Who answered, in order: ✓ right, ◐ partly right (multi), ✗ wrong, • not graded (open, poll).
function whoHtml(rows) {
  if (!rows.length) return "";
  const mark = (p) => (p.correct === true ? ["right", "✓"] : p.correct == null ? ["", "•"] : p.points > 0 ? ["part", "◐"] : ["wrong", "✗"]);
  return `<div class="who">${rows.map((p) => {
    const [cls, sign] = mark(p);
    return `<span class="${cls}">${sign} ${esc(p.nick)}${p.correct == null ? "" : ` <b>${p.points}</b>`}</span>`;
  }).join("")}</div>`;
}

function currentRound() {
  return quiz.rounds.find((r) => String(r.id) === $("round").value) || quiz.rounds[0];
}

function clockTick() {
  const el = $("qClock");
  if (!el || !quiz || !quiz.live) return;
  if (quiz.live.phase !== "open") { el.textContent = "answer revealed"; return; }
  const left = Math.ceil(quiz.live.question.seconds - (Date.now() + clock - quiz.live.openedAt) / 1000);
  el.textContent = left > 0 ? `${left} s` : "time's up";
}

async function load() {
  const [q, b, r] = await Promise.all([
    api("GET", `/quiz/board?session=${encodeURIComponent(session)}`),
    api("GET", `/leaderboard?session=${encodeURIComponent(session)}`),
    // the one call here that needs the token: its 403 is what locks the page
    api("GET", `/admin/session/${encodeURIComponent(session)}/players`).catch((e) => { if (e.status === 403) throw e; return null; }),
  ]);
  clock = q.now - Date.now();
  $("panels").hidden = false;
  const changed = !quiz || JSON.stringify(q.live) !== JSON.stringify(quiz.live) || !board || board.players.length !== b.players.length;
  const rosterChanged = r && JSON.stringify(r) !== JSON.stringify(roster);
  quiz = q;
  board = b;
  renderSession();
  if (changed) renderQuiz();
  if (rosterChanged) {
    roster = r;
    renderStudents();
    renderLab();
  }
}

// ---- actions ---------------------------------------------------------------------

// Points are added at the reveal: leaving a question before it loses them, so ask first.
function leaveUnrevealed(what) {
  if (!quiz.live || quiz.live.phase !== "open") return true;
  return confirm(`The current question has not been revealed: its ${quiz.live.answered} answer(s) will score no points.\n\n${what} anyway?`);
}

function openQuestion(qid) {
  if (leaveUnrevealed("Open the next question")) act("POST", `/admin/quiz/${session}`, { action: "open", qid });
}

function closeQuestion() {
  if (leaveUnrevealed("Close it")) act("POST", `/admin/quiz/${session}`, { action: "close" });
}

function openNext() {
  const ids = currentRound().questions.map((q) => q.id);
  const at = quiz.live ? ids.indexOf(quiz.live.question.id) : -1;
  if (at + 1 < ids.length) openQuestion(ids[at + 1]);
  else $("err").textContent = "End of the round: pick the next one.";
}

// ---- students, export, reset -----------------------------------------------------

function studentAction(action, nick) {
  if (action === "delete" && !confirm(`Remove ${nick}? Their points, quiz answers and first bloods go too; the nickname is free again.`)) return;
  const body = { nick, action };
  if (action === "setPin") {
    body.pin = (prompt(`New PIN for ${nick} (4+ characters, no spaces). Tell it to the student: they rejoin with their nickname and this PIN.`) || "").trim();
    if (!body.pin) return;
  }
  act("POST", `/admin/session/${session}/player`, body);
}

function download(name, type, text) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const csvCell = (v) => (/[",\n;]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// One row per student: the totals, then the points of each lab part (empty when not solved).
function toCsv(dump) {
  const parts = dump.parts.map((p) => `${p.qid}#${p.part}`);
  const head = ["nick", "lab score", "advanced score", "quiz score", "first-blood bonus", "parts solved", "hints used", "joined", ...parts];
  const rows = dump.players.map((p) => {
    const bonus = Object.values(p.bonus || {}).reduce((a, b) => a + b, 0);
    const hints = Object.values(p.hints || {}).reduce((a, b) => a + b, 0);
    return [p.nick, p.score || 0, p.advScore || 0, p.quizScore || 0, bonus, Object.keys(p.solved || {}).length, hints,
      p.joinedAt ? new Date(p.joinedAt * 1000).toISOString() : "", ...parts.map((k) => (p.solved || {})[k] ?? "")];
  });
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

async function exportStats(kind) {
  const dump = await api("GET", `/admin/session/${session}/export`);
  const name = `dig-quest-${dump.session}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  if (kind === "json") download(`${name}.json`, "application/json", JSON.stringify(dump, null, 2));
  else download(`${name}.csv`, "text/csv", toCsv(dump));
}

// One row per student: the answer and the mark of each exam question, then the total per section.
// The mark is empty for open answers (mark them by hand) and "?" when the live DNS check failed.
function marksCsv(data) {
  const sections = [...new Set(data.questions.map((q) => q.section))].sort();
  const head = ["nick", ...data.questions.flatMap((q) => [`${q.id} answer`, `${q.id} /${q.points}`]),
    ...sections.map((s) => `total ${s || "all"} /${data.questions.filter((q) => q.section === s).reduce((a, q) => a + q.points, 0)}`)];
  const rows = data.players.map((p) => [p.nick, ...data.questions.flatMap((q) => {
    const a = p.answers[q.id] || {};
    const value = Array.isArray(a.value) ? JSON.stringify(a.value) : a.value ?? "";
    return [value, a.checkFailed ? "?" : a.mark ?? ""];
  }), ...sections.map((s) => p.totals[s] ?? 0)]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}

async function examMarks() {
  $("err").textContent = "";
  try {
    const data = await api("GET", `/admin/session/${session}/exam`);
    download(`marks-${data.session}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`, "text/csv", marksCsv(data));
  } catch (e) {
    $("err").textContent = `Marks failed: ${e.message}`;
  }
}

async function exportOrSay(kind) {
  $("err").textContent = "";
  try { await exportStats(kind); } catch (e) { $("err").textContent = `Export failed: ${e.message}`; }
}

async function reset() {
  const scope = $("resetScope").value;
  const n = board.players.length;
  const what = { lab: `the lab progress of ${n} student(s): scores, solved parts, hints, first bloods`,
    quiz: "every quiz answer and quiz score", all: `everything: the ${n} student(s) are removed` }[scope];
  if (!confirm(`Reset ${what}?\n\nThis cannot be undone.`)) return;
  if ($("resetExport").checked) {
    try {
      await exportStats("json");
      await exportStats("csv");
    } catch (e) {
      $("err").textContent = `Export failed, nothing was reset: ${e.message}`;
      return;
    }
  }
  act("POST", `/admin/session/${session}/reset`, { scope });
}

$("students").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-act]");
  if (b) studentAction(b.dataset.act, b.dataset.nick);
});
$("lab").addEventListener("toggle", (ev) => {
  const q = ev.target.dataset.q;
  if (q) ev.target.open ? openLab.add(q) : openLab.delete(q);
}, true);
$("exportCsv").onclick = () => exportOrSay("csv");
$("exportJson").onclick = () => exportOrSay("json");
$("resetGo").onclick = reset;
$("defaultPin").onclick = () => {
  if (confirm("Give the PIN 1111 to every student of this session who has none? Tell them: they rejoin with their nickname and 1111, and can change it from the game.")) {
    act("POST", `/admin/session/${session}/default-pin`, { pin: "1111" });
  }
};

// ---- exam grading UI ---------------------------------------------------------------

let examGradingData = null;

async function loadExamGrading() {
  $("err").textContent = "";
  try {
    examGradingData = await api("GET", `/admin/session/${session}/exam`);
  } catch (e) {
    $("err").textContent = `Load failed: ${e.message}`;
    return;
  }
  const sel = $("examQuestion");
  sel.innerHTML = examGradingData.questions.map((q) =>
    `<option value="${q.id}">${q.id} — ${esc(q.text.slice(0, 60))}${q.text.length > 60 ? "…" : ""} (${q.points}pt${q.points > 1 ? "s" : ""})</option>`
  ).join("");
  sel.onchange = () => renderExamQuestion(sel.value);
  $("examGradingSection").style.display = "";
  $("examSaveAll").onclick = saveAllExamMarks;
  renderExamQuestion(sel.value);
  $("examGradingSection").scrollIntoView({ behavior: "smooth" });
}

function renderExamQuestion(qid) {
  const q = examGradingData.questions.find((x) => x.id === qid);
  if (!q) return;
  $("examQuestionInfo").textContent = `${q.type} · ${q.points} pt${q.points > 1 ? "s" : ""} · ${q.section}`;
  $("examGradeKey").innerHTML = `<details><summary>Answer key</summary><p>${md(q.explain || "—")}</p></details>`;
  const tbl = $("examGradeTable");
  const hasHints = examGradingData.players.some((p) => p.answers[qid]?.hints);
  const rows = examGradingData.players.map((p) => {
    const a = p.answers[qid] || {};
    const val = a.value != null ? (Array.isArray(a.value) ? a.value.map((i) => q.options?.[i] ?? i).join(", ") : String(a.value)) : "";
    const autoIcon = a.credit === 1 ? "✓" : a.credit === 0 ? "✗" : a.credit != null ? `~${Math.round(a.credit * 100)}%` : "—";
    const autoClass = a.credit === 1 ? "ok" : a.credit === 0 ? "ko" : "";
    const markVal = a.mark != null ? a.mark : "";
    const manual = a.manual ? " (manual)" : "";
    let hintsHtml = "";
    if (a.hints) {
      const tags = a.hints.matched.map((l) => `<span class="tag ok">${esc(l)}</span>`)
        .concat(a.hints.missed.map((l) => `<span class="tag ko">${esc(l)}</span>`));
      hintsHtml = `<td>${tags.join(" ")}</td>`;
    } else if (hasHints) {
      hintsHtml = "<td></td>";
    }
    return `<tr>
      <td>${esc(p.nick)}</td>
      <td class="answer-cell" title="${esc(val)}">${md(val.length > 120 ? val.slice(0, 120) + "…" : val) || "<em>—</em>"}</td>
      <td class="${autoClass}">${autoIcon}</td>
      ${hintsHtml}
      <td><input type="number" min="0" max="${q.points}" step="0.5" value="${markVal}" class="mark-input" data-nick="${esc(p.nick)}" data-qid="${qid}" data-orig="${markVal}">${manual}</td>
    </tr>`;
  });
  tbl.innerHTML = `<tr><th>Student</th><th>Answer</th><th>Auto</th>${hasHints ? "<th>Keywords</th>" : ""}<th>Mark /${q.points}</th></tr>` + rows.join("");
  $("examSaveStatus").textContent = "";
}

async function saveAllExamMarks() {
  const inputs = [...$("examGradeTable").querySelectorAll(".mark-input")];
  const changed = inputs.filter((i) => i.value !== "" && i.value !== i.dataset.orig);
  if (!changed.length) { $("examSaveStatus").textContent = "No changes."; return; }
  $("examSaveAll").disabled = true;
  $("examSaveStatus").textContent = "Saving…";
  let saved = 0, failed = 0;
  for (const i of changed) {
    try {
      await api("POST", `/admin/session/${session}/exam/mark`, { qid: i.dataset.qid, nick: i.dataset.nick, mark: Number(i.value) });
      i.dataset.orig = i.value;
      saved++;
    } catch (e) { failed++; }
  }
  $("examSaveAll").disabled = false;
  $("examSaveStatus").textContent = failed ? `${saved} saved, ${failed} failed.` : `${saved} mark${saved > 1 ? "s" : ""} saved.`;
  if (saved) loadExamGrading();
}

$("sessionToggle").onclick = () => act("POST", `/admin/session/${session}/status`, { status: board.status === "open" ? "closed" : "open" });
$("actDig").onchange = (ev) => act("POST", `/admin/session/${session}/activities`, { dig: ev.target.checked });
$("actAdvanced").onchange = (ev) => act("POST", `/admin/session/${session}/activities`, { advanced: ev.target.checked });
$("actAdvAll").onchange = (ev) => act("POST", `/admin/session/${session}/activities`, { advancedForAll: ev.target.checked });
$("actExam").onchange = (ev) => act("POST", `/admin/session/${session}/activities`, { exam: ev.target.checked });
$("examMarks").onclick = examMarks;
$("examGrade").onclick = loadExamGrading;
$("round").onchange = () => renderQuiz();
$("qNext").onclick = openNext;
$("qReveal").onclick = () => act("POST", `/admin/quiz/${session}`, { action: "reveal" });
$("qClose").onclick = closeQuestion;
$("qlist").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-open]");
  if (b) openQuestion(b.dataset.open);
});
$("qPreview").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-hide]");
  if (b) act("POST", `/admin/quiz/${session}`, { action: "hide", qid: quiz.live.question.id, id: b.dataset.hide });
});
// a presentation clicker sends arrow or page keys
document.addEventListener("keydown", (ev) => {
  if (!quiz || !quiz.rounds || ev.target.matches("input, select")) return;
  if (ev.key === "ArrowRight" || ev.key === "PageDown") openNext();
  else if (ev.key === "r" || ev.key === "R") act("POST", `/admin/quiz/${session}`, { action: "reveal" });
  else if (ev.key === "Escape") closeQuestion();
});

// ---- all sessions (admin.html without ?session=) -----------------------------------

function renderSessions(list) {
  const day = (t) => (t ? new Date(t * 1000).toLocaleDateString() : "");
  const acts = (a) => (!a ? "all" : ["dig", "advanced", "exam"].filter((k) => a[k]).join(", ") || "none");
  $("sessions").innerHTML = !list.length ? '<tr><td class="sub">No session yet: create one below.</td></tr>'
    : `<tr><th>Code</th><th>Name</th><th>Status</th><th>Players</th><th>Activities</th><th>Created</th><th></th></tr>`
    + list.map((s) => {
      const code = encodeURIComponent(s.code);
      return `<tr>
        <td><a href="admin.html?session=${code}"><b>${esc(s.code)}</b></a></td><td>${esc(s.name)}</td>
        <td><span class="tag ${s.status === "open" ? "" : "off"}">${s.status}</span>${s.quizLive ? ' <span class="tag">quiz live</span>' : ""}</td>
        <td class="num">${s.players}</td><td>${acts(s.activities)}</td><td>${day(s.createdAt)}</td>
        <td class="acts">
          <a class="button" href="admin.html?session=${code}" target="_blank" rel="noopener">Manage</a>
          <a class="button ghost small" href="board.html?session=${code}" target="_blank" rel="noopener">Board</a>
          <button class="ghost small" data-status="${s.status === "open" ? "closed" : "open"}" data-code="${esc(s.code)}">${s.status === "open" ? "Close" : "Reopen"}</button>
        </td></tr>`;
    }).join("");
}

async function loadSessions() {
  const { sessions } = await api("GET", "/admin/sessions");
  $("overview").hidden = false;
  $("meta").textContent = `${sessions.length} session(s), ${sessions.filter((s) => s.status === "open").length} open`;
  renderSessions(sessions);
}

$("sessions").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-status]");
  if (!b) return;
  if (b.dataset.status === "closed" && !confirm(`Close ${b.dataset.code}? Nobody can join, every explanation is unlocked.`)) return;
  act("POST", `/admin/session/${encodeURIComponent(b.dataset.code)}/status`, { status: b.dataset.status });
});

$("newSession").onsubmit = (ev) => {
  ev.preventDefault();
  const code = $("newCode").value.trim().toUpperCase();
  act("POST", "/admin/session", { code, name: $("newName").value.trim() || code });
  $("newSession").reset();
};

// ---- the token: locked until the server accepts one ------------------------------

let locked = true;

function lock(message) {
  locked = true;
  clearTimeout(pending);
  $("panels").hidden = true;
  $("overview").hidden = true;
  $("signOut").hidden = true;
  $("tokenForm").hidden = false;
  $("err").textContent = message || "";
  $("tokenInput").focus();
}

function unlock() {
  locked = false;
  $("tokenForm").hidden = true;
  $("signOut").hidden = false;
  $("err").textContent = "";
  loop();
}

$("tokenForm").onsubmit = async (ev) => {
  ev.preventDefault();
  const t = $("tokenInput").value.trim();
  try {
    // check it before keeping it, so a typo says so at once
    const res = await fetch(API + "/admin/sessions", { headers: { "x-admin-token": t } });
    if (res.status === 403) { $("err").textContent = "Token rejected by the server: check it and try again."; return; }
    if (!res.ok) { $("err").textContent = `The API answered HTTP ${res.status}.`; return; }
  } catch (e) {
    $("err").textContent = `Cannot reach the API: ${e.message}`;
    return;
  }
  $("tokenInput").value = "";
  AdminToken.set(t);  // onChange below unlocks this tab, the storage event the others
};

$("signOut").onclick = () => AdminToken.clear();

AdminToken.onChange((t) => (t ? unlock() : lock("Signed out: enter the admin token to unlock.")));

// ---- start -----------------------------------------------------------------------

if (session) {
  const code = encodeURIComponent(session);
  $("boardFrame").src = `board.html?session=${code}`;
  $("links").innerHTML = `<a href="admin.html">← All sessions</a> · Projector: <a href="board.html?session=${code}" target="_blank" rel="noopener">board</a> · Students: <a href="index.html?session=${code}" target="_blank" rel="noopener">player page</a>`;
} else {
  $("title").textContent = "Dig Quest · all sessions";
}

// Poll fast while a question is on screen (the answer count moves), slowly otherwise; the doorbell
// brings changes at once, so the idle poll is only a safety net when it is up. A locked page does not poll.
let live = { up: false };
let pending = null;

async function loop() {
  clearTimeout(pending);
  if (locked) return;
  try {
    await (session ? load() : loadSessions());
  } catch (e) {
    if (e.status === 403) { lock("Token rejected by the server: enter it again."); return; }
    $("err").textContent = e.status === 404 && session ? `Unknown session ${session.toUpperCase()}.` : `Cannot load: ${e.message}`;
  }
  pending = setTimeout(loop, !session ? 10000 : quiz && quiz.live ? 1500 : live.up ? 10000 : 5000);
}
live = Live.connect(session, () => loop());
if (AdminToken.get()) unlock();
else lock();
setInterval(clockTick, 1000);
