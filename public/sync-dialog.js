/**
 * The Sync button. The server cannot call the tablet: it leaves a request that the plugin
 * finds at its next check (about once a minute), and the plugin answers with a full update.
 * This window follows that exchange step by step. It also puts back an earlier version of
 * the series, which sets the tablet's data aside until the reader resumes.
 */
(function () {
  const POLL_MS = 2000;
  const WAIT_MS = 100000;
  // The plugin checks every minute, so a longer silence means KOReader is closed or offline.
  const AWAY_MS = 3 * 60 * 1000;
  const STEPS = ["server", "ask", "tablet", "load"];
  const ICONS = { done: "fa-check", active: "fa-circle-notch fa-spin", failed: "fa-xmark", waiting: "fa-minus" };

  let run = null;

  const t = (key, vars) => window.t(`syncDlg.${key}`, vars);
  const token = () => companionToken();
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const time = (iso) => Date.parse(iso || "") || 0;

  async function call(path, body) {
    const res = await fetch(`${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(token())}`, {
      cache: "no-store",
      ...(body && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return res.json();
  }

  function ago(iso) {
    const seconds = Math.max(0, Math.round((Date.now() - time(iso)) / 1000));
    if (seconds < 60) return t("agoSeconds", { n: seconds });
    if (seconds < 3600) return t("agoMinutes", { n: Math.round(seconds / 60) });
    return formatLiveSyncTime(iso);
  }

  function describeEdit(edit) {
    const names = new Map((window.allNodes || []).map((node) => [barePersonId(node.id), node.name]));
    const who = (id) => names.get(barePersonId(id)) || barePersonId(id);
    const what =
      edit.kind === "relation"
        ? t(edit.action === "add" ? "editLinkAdd" : "editLinkRemove", { a: who(edit.me), b: who(edit.other) })
        : t(edit.kind === "delete" ? "editDelete" : "editPerson", { a: who(edit.person) });
    if (isClash(edit)) return what;
    return edit.reason ? `${what} (${t(edit.reason === "missing_person" ? "reasonMissing" : "reasonRefused")})` : what;
  }

  /** Changed on both sides: the tablet kept its value, the reader decides. */
  function clashHtml(edit) {
    const mine = EditClash.flat(EditClash.pick(edit.fields, edit.refused_fields));
    const theirs = edit.tablet_values || {};
    const rows = Object.keys(mine).map((field) => `<p><strong>${escapeHtml(window.clashFieldName(field))}</strong><br>
      ${escapeHtml(t("clashTablet"))} ${escapeHtml(String(theirs[field] || "") || t("clashEmpty"))}<br>
      ${escapeHtml(t("clashSite"))} ${escapeHtml(mine[field] || t("clashEmpty"))}</p>`).join("");
    const button = (action, label) =>
      `<button type="button" class="btn btn-ghost" ${action}="${escapeHtml(String(edit.id))}" ${run.busy ? "disabled" : ""}>${escapeHtml(t(label))}</button>`;
    return `<li class="sync-clash">${escapeHtml(describeEdit(edit))}${rows}
      <div class="sync-clash-choice">${button("data-sync-keep", "clashKeep")}${button("data-sync-force", "clashForce")}</div></li>`;
  }

  async function settleClash(id, useSite) {
    const edit = run.rejected.find((item) => String(item.id) === String(id));
    if (!edit || run.busy) return;
    run.busy = true;
    draw();
    try {
      if (useSite) {
        const fields = EditClash.pick(edit.fields, edit.refused_fields);
        await call("/api/live/edit", {
          series_slug: run.slug,
          edits: [{ kind: "person", person: edit.person, create: false, fields, force: true }],
        });
      }
      await call("/api/live/edits/dismiss", { series_slug: run.slug, ids: [edit.id] });
      await loadEdits(run.slug);
      if (useSite && window.graphDocument) await window.graphDocument.reload();
    } catch (error) {
      console.error("The choice could not be saved:", error);
      run.outcome = "warn";
      run.result = t("clashFailed");
    }
    run.busy = false;
    draw();
  }

  const isClash = (edit) => edit.reason === "changed_on_tablet" && edit.kind === "person";

  const editList = (title, edits, extra = "") =>
    edits.length
      ? `<div class="sync-edits"><h3>${escapeHtml(title)}</h3><ul>${edits
          .map((edit) => `<li>${escapeHtml(describeEdit(edit))}</li>`)
          .join("")}</ul>${extra}</div>`
      : "";

  const isRestored = () => Boolean(run?.restored);

  function restoredHtml() {
    if (!isRestored()) return "";
    const when = run.restored.saved_at ? formatLiveSyncTime(run.restored.saved_at) : t("unknown");
    return `<div class="sync-restored" role="status"><p>${escapeHtml(t("restoredNow", { when }))}</p>
      <button type="button" class="btn btn-primary" data-sync-resume ${run.busy ? "disabled" : ""}>${escapeHtml(t("resume"))}</button></div>`;
  }

  function versionLink(id) {
    const query = new URLSearchParams({ source: "koreader", live: "1", series: run.slug, version: id });
    return `./?${query}`; // the token is kept by the browser
  }

  /** The family tree at the end of a chapter reached, for other programs. */
  function exportHtml() {
    const state = window.__liveState;
    if (!state?.from_rows) return "";
    const query = new URLSearchParams({ token: companionToken(), series_slug: state.series_slug });
    return `<p class="sync-export"><a class="btn btn-ghost" href="/api/live/export.ged?${escapeHtml(String(query))}" download>${escapeHtml(t("exportTree"))}</a>
      <small>${escapeHtml(t("exportHint"))}</small></p>`;
  }

  function historyHtml() {
    if (!run.versions?.length) return "";
    const rows = run.versions.map((version) => {
      const current = run.restored?.id === version.id;
      return `<li><div><span>${escapeHtml(version.saved_at ? formatLiveSyncTime(version.saved_at) : t("unknown"))}</span>
        <small>${escapeHtml(t("versionLine", { book: version.book_index, chapter: version.chapter_index, n: version.people }))}</small></div>
        ${current
          ? `<em>${escapeHtml(t("versionShown"))}</em>`
          : window.__liveState?.from_rows
            // Not put back: the tablet would send its later rows again. A mistake is corrected instead
            ? `<a class="btn btn-ghost" target="_blank" rel="noopener" href="${escapeHtml(versionLink(version.id))}">${escapeHtml(t("look"))}</a>`
            : `<button type="button" class="btn btn-ghost" data-sync-restore="${escapeHtml(version.id)}" ${run.busy ? "disabled" : ""}>${escapeHtml(t("restore"))}</button>`}</li>`;
    }).join("");
    return `<details class="sync-history" ${run.historyOpen ? "open" : ""}>
      <summary>${escapeHtml(t("historyTitle", { n: run.versions.length }))}</summary><ul>${rows}</ul></details>`;
  }

  function draw() {
    const root = document.getElementById("syncDialog");
    if (!root || !run) return;
    const rows = STEPS.map((id) => {
      const state = run.state[id] || "waiting";
      return `<li class="sync-step is-${state}">
        <i class="fa-solid fa-fw ${ICONS[state]}" aria-hidden="true"></i>
        <div><span>${escapeHtml(t(id))}</span>${
          run.detail[id] ? `<small>${escapeHtml(run.detail[id])}</small>` : ""
        }</div></li>`;
    }).join("");
    root.innerHTML = `<div class="sync-card" role="dialog" aria-modal="true" aria-labelledby="syncTitle">
      <h2 id="syncTitle">${escapeHtml(t("title"))}</h2>
      ${restoredHtml()}
      ${isRestored() ? "" : `<ol class="sync-steps">${rows}</ol>`}
      ${run.result ? `<p class="sync-result is-${run.outcome}" role="status">${escapeHtml(run.result)}</p>` : ""}
      ${editList(t("pendingTitle"), run.pending)}
      ${run.rejected.some(isClash)
        ? `<div class="sync-edits"><h3>${escapeHtml(t("clashTitle"))}</h3><ul>${run.rejected.filter(isClash).map(clashHtml).join("")}</ul></div>` : ""}
      ${editList(
        t("rejectedTitle"),
        run.rejected.filter((edit) => !isClash(edit)),
        `<button type="button" class="btn btn-ghost" data-sync-dismiss>${escapeHtml(t("dismiss"))}</button>`
      )}
      ${exportHtml()}
      ${historyHtml()}
      <button type="button" class="btn ${isRestored() ? "btn-ghost" : "btn-primary"}" data-sync-close>${escapeHtml(
        t(run.result || run.finished ? "close" : "hide")
      )}</button></div>`;
  }

  function step(id, detail) {
    STEPS.slice(0, STEPS.indexOf(id)).forEach((earlier) => {
      run.state[earlier] = "done";
    });
    run.state[id] = "active";
    run.detail[id] = detail || "";
    draw();
  }

  function end(outcome, result, failedStep) {
    const stopped = failedStep ? STEPS.indexOf(failedStep) : STEPS.length;
    STEPS.forEach((id, i) => {
      run.state[id] = i < stopped ? "done" : i === stopped ? "failed" : "waiting";
    });
    run.outcome = outcome;
    run.result = result;
    draw();
  }

  async function loadEdits(slug) {
    try {
      const lists = await call(`/api/live/edits?series_slug=${encodeURIComponent(slug)}`);
      run.pending = lists.pending || [];
      run.rejected = lists.rejected || [];
    } catch (error) {
      console.error("Sync: could not read the edit lists:", error);
    }
  }

  async function loadHistory(slug) {
    try {
      run.versions = (await call(`/api/live/history?series_slug=${encodeURIComponent(slug)}`)).versions || [];
    } catch (error) {
      console.error("Sync: could not read the earlier versions:", error);
    }
  }

  async function restore(id) {
    const version = run.versions.find((item) => item.id === id);
    const when = version?.saved_at ? formatLiveSyncTime(version.saved_at) : t("unknown");
    if (!version || !window.confirm(t("confirmRestore", { when }))) return;
    run.busy = true;
    draw();
    try {
      run.restored = (await call("/api/live/history/restore", { series_slug: run.slug, id })).state.restored;
      run.outcome = "ok";
      run.result = t("restoredDone");
      if (window.graphDocument) await window.graphDocument.reload();
      await loadHistory(run.slug);
    } catch (error) {
      console.error("Restore failed:", error);
      run.outcome = "error";
      run.result = t("restoreFailed");
    }
    run.busy = false;
    draw();
  }

  async function resume() {
    run.busy = true;
    draw();
    try {
      await call("/api/live/history/resume", { series_slug: run.slug });
    } catch (error) {
      console.error("Resume failed:", error);
      run.busy = false;
      run.outcome = "error";
      run.result = t("noServer");
      return draw();
    }
    run = null;
    window.syncData();
  }

  async function follow() {
    step("server");
    const state = (await call("/api/live/state")).state;
    if (!state) return end("warn", t("neverSent"), "server");
    const slug = state.series_slug;
    run.slug = slug;
    run.restored = state.restored || null;
    await loadHistory(slug);
    // A choice between two values need not wait for the tablet
    await loadEdits(slug);
    if (isRestored()) {
      run.finished = true;
      return draw();
    }
    run.detail.server = t("serverHas", { book: state.book_index, chapter: state.snapshot_chapter ?? state.chapter_index });

    step("ask");
    const asked = (await call("/api/live/request-sync", { series_slug: slug })).state;
    run.detail.ask = t("lastSeen", { when: asked.tablet_seen_at ? ago(asked.tablet_seen_at) : t("unknown") });
    const away = Date.now() - time(asked.tablet_seen_at) > AWAY_MS;

    let latest = asked;
    if (!away) {
      const started = Date.now();
      while (latest.sync_requested_at && Date.now() - started < WAIT_MS) {
        step("tablet", t("waiting", { n: Math.round((Date.now() - started) / 1000) }));
        await pause(POLL_MS);
        latest = (await call("/api/live/state")).state || latest;
      }
    }
    const answered = !latest.sync_requested_at;
    if (answered) {
      run.detail.tablet = t("received", { book: latest.snapshot_book, chapter: latest.snapshot_chapter });
    }

    // Even without the tablet, show the newest copy the server has.
    if (answered) step("load", t(latest.revision === state.revision ? "sameContent" : "newContent"));
    if (window.graphDocument) await window.graphDocument.reload();
    await loadEdits(slug);
    if (!answered) return end("warn", t(away ? "away" : "noAnswer"), "tablet");
    if (run.rejected.length) return end("warn", t("doneRejected"));
    end("ok", run.pending.length ? t("doneWaiting", { n: run.pending.length }) : t("done"));
  }

  function open() {
    let root = document.getElementById("syncDialog");
    if (!root) {
      root = document.createElement("div");
      root.id = "syncDialog";
      root.className = "sync-dialog";
      root.addEventListener("click", async (event) => {
        if (event.target === root || event.target.closest("[data-sync-close]")) root.hidden = true;
        if (event.target.closest("[data-sync-dismiss]")) {
          const others = run.rejected.filter((edit) => !isClash(edit));
          await call("/api/live/edits/dismiss", { series_slug: run.slug, ids: others.map((edit) => edit.id) }).catch(() => {});
          run.rejected = run.rejected.filter(isClash);
          draw();
        }
        const keep = event.target.closest("[data-sync-keep]");
        if (keep) settleClash(keep.dataset.syncKeep, false);
        const force = event.target.closest("[data-sync-force]");
        if (force) settleClash(force.dataset.syncForce, true);
        const chosen = event.target.closest("[data-sync-restore]");
        if (chosen) restore(chosen.dataset.syncRestore);
        if (event.target.closest("[data-sync-resume]")) resume();
      });
      // Every step redraws the window: remember that the list was open
      root.addEventListener("toggle", (event) => {
        if (run && event.target.matches?.(".sync-history")) run.historyOpen = event.target.open;
      }, true);
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") root.hidden = true;
      });
      document.body.appendChild(root);
    }
    root.hidden = false;
  }

  window.syncData = async function syncData() {
    open();
    if (run && !run.result && !run.finished) return draw(); // still going: show it again
    run = { state: {}, detail: {}, pending: [], rejected: [] };
    if (!wantsLiveCompanion()) return end("warn", t("notLive"), "server");
    try {
      await follow();
    } catch (error) {
      console.error("Sync failed:", error);
      const active = STEPS.find((id) => run.state[id] === "active");
      end("error", t(error.status === 401 ? "badToken" : "noServer"), active);
    }
    root().querySelector("[data-sync-close]")?.focus();
  };
  const root = () => document.getElementById("syncDialog");

  /** Colour and tooltip of the dot next to the button. */
  window.syncStatus = function syncStatus() {
    const state = window.__liveState;
    if (!wantsLiveCompanion() || !state) return { colour: "var(--slate)", text: t("dotNone") };
    if (state.restored) return { colour: "var(--warning, #f59e0b)", text: t("dotRestored") };
    if (state.rejected_edits) return { colour: "var(--danger)", text: t("dotRejected", { n: state.rejected_edits }) };
    if (state.pending_edits) return { colour: "var(--warning, #f59e0b)", text: t("dotPending", { n: state.pending_edits }) };
    if (state.snapshot_pending) {
      return { colour: "var(--warning, #f59e0b)", text: t("dotChapter", { chapter: state.chapter_index }) };
    }
    return { colour: "var(--success)", text: t("dotOk") };
  };
})();
