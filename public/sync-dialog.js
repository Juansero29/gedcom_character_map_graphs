/**
 * The Sync button. The server cannot call the tablet: it leaves a request that the plugin
 * finds at its next check (about once a minute), and the plugin answers with a full update.
 * This window follows that exchange step by step.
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
    return edit.reason ? `${what} (${t(edit.reason === "missing_person" ? "reasonMissing" : "reasonRefused")})` : what;
  }

  const editList = (title, edits, extra = "") =>
    edits.length
      ? `<div class="sync-edits"><h3>${escapeHtml(title)}</h3><ul>${edits
          .map((edit) => `<li>${escapeHtml(describeEdit(edit))}</li>`)
          .join("")}</ul>${extra}</div>`
      : "";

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
      <ol class="sync-steps">${rows}</ol>
      ${run.result ? `<p class="sync-result is-${run.outcome}" role="status">${escapeHtml(run.result)}</p>` : ""}
      ${editList(t("pendingTitle"), run.pending)}
      ${editList(
        t("rejectedTitle"),
        run.rejected,
        `<button type="button" class="btn-ghost" data-sync-dismiss>${escapeHtml(t("dismiss"))}</button>`
      )}
      <button type="button" class="btn btn-primary" data-sync-close>${escapeHtml(
        t(run.result ? "close" : "hide")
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

  async function follow() {
    step("server");
    const state = (await call("/api/live/state")).state;
    if (!state) return end("warn", t("neverSent"), "server");
    const slug = state.series_slug;
    run.slug = slug;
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
          await call("/api/live/edits/dismiss", { series_slug: run.slug }).catch(() => {});
          run.rejected = [];
          draw();
        }
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") root.hidden = true;
      });
      document.body.appendChild(root);
    }
    root.hidden = false;
  }

  window.syncData = async function syncData() {
    open();
    if (run && !run.result) return draw(); // still going: show it again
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
    if (state.rejected_edits) return { colour: "var(--danger)", text: t("dotRejected", { n: state.rejected_edits }) };
    if (state.pending_edits) return { colour: "var(--warning, #f59e0b)", text: t("dotPending", { n: state.pending_edits }) };
    if (state.snapshot_pending) {
      return { colour: "var(--warning, #f59e0b)", text: t("dotChapter", { chapter: state.chapter_index }) };
    }
    return { colour: "var(--success)", text: t("dotOk") };
  };
})();
