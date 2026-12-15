export function emptyTextbookLinksState(videoId) {
  return {
    videoId, books: [], items: [], sectionId: "", documentId: "", consent: false,
    loadingBooks: true, loadingHistory: true, busy: false, pending: null,
    booksError: "", historyError: "", writeError: "", notice: "",
  };
}

export function canGenerateTextbookLinks(state, sections) {
  return !state.busy && !state.pending && state.consent &&
    sections.some((section) => section.id === state.sectionId) &&
    state.books.some((book) => book.id === state.documentId);
}

export function canRetryTextbookLinks(state) {
  if (state.busy || !state.pending) return false;
  if (state.pending.kind === "generate") return true;
  return state.items.some((item) => item.id === state.pending.linkId &&
    item.source_status === "current" && item.version === state.pending.body.version);
}

export function textbookLinkTime(seconds) {
  const ticks = Math.round(seconds * 1000), whole = Math.floor(ticks / 1000);
  return (whole >= 3600 ? `${Math.floor(whole / 3600)}:` : "") +
    `${String(Math.floor(whole / 60) % 60).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}` +
    (ticks % 1000 ? `.${String(ticks % 1000).padStart(3, "0")}` : "");
}

/** Each mounted video owns its reads and frozen writes; abort alone cannot reject a late response. */
export function createTextbookLinksSession({
  videoId, sections = [], request, onChange = () => {}, uuid = () => crypto.randomUUID(),
}) {
  const path = `/video-notes/${encodeURIComponent(videoId)}/textbook-links`;
  let state = emptyTextbookLinksState(videoId), live = true;
  let historyToken = 0, booksToken = 0, writeToken = 0;
  let historyController, booksController, writeController;
  const publish = (patch) => {
    if (!live) return;
    state = { ...state, ...patch };
    onChange(state);
  };
  function invalidateHistory() {
    historyToken++;
    historyController?.abort();
  }
  async function loadHistory(recovery = false) {
    if (!live || (state.busy && !recovery)) return;
    invalidateHistory();
    const token = historyToken, controller = new AbortController();
    historyController = controller;
    publish({ loadingHistory: true, historyError: "" });
    try {
      const data = await request(path, "GET", undefined, { signal: controller.signal });
      if (!live || token !== historyToken) return;
      if (data?.video_id !== videoId || !Array.isArray(data.items))
        throw new Error("对照历史格式无效，已有结果仍保留");
      publish({ items: data.items, ...(recovery ? {
        notice: "已重新读取已保存的对照历史。请先核对历史；仍需重试时将复用原请求。",
      } : {}) });
    } catch (error) {
      if (live && token === historyToken && !controller.signal.aborted)
        publish({ historyError: error.message || "读取对照历史失败" });
    } finally {
      if (live && token === historyToken) publish({ loadingHistory: false });
    }
  }
  async function loadBooks() {
    if (!live) return;
    booksController?.abort();
    const token = ++booksToken, controller = new AbortController();
    booksController = controller;
    publish({ loadingBooks: true, booksError: "" });
    try {
      const books = await request("/knowledge", "GET", undefined, { signal: controller.signal });
      if (!live || token !== booksToken) return;
      if (!Array.isArray(books)) throw new Error("教材列表格式无效");
      publish({ books });
    } catch (error) {
      if (live && token === booksToken && !controller.signal.aborted)
        publish({ booksError: error.message || "读取教材列表失败" });
    } finally {
      if (live && token === booksToken) publish({ loadingBooks: false });
    }
  }
  async function send(frozen) {
    if (!live || state.busy) return;
    const token = ++writeToken, controller = new AbortController();
    writeController = controller;
    // A read begun before a mutation must never replace the mutation's newer result.
    invalidateHistory();
    publish({ busy: true, pending: frozen, writeError: "", notice: "", loadingHistory: false });
    try {
      const row = await request(frozen.path, frozen.method, frozen.body, { signal: controller.signal });
      if (!live || token !== writeToken) return;
      if (!row?.id || row.video_id !== videoId || !Number.isInteger(row.version))
        throw new Error("服务器未返回有效的对照结果");
      publish({ items: [row, ...state.items.filter((item) => item.id !== row.id)], pending: null,
        notice: frozen.kind === "generate" ? "对照结果已保存，可在此视频的历史中继续核对。" : "人工核对状态已保存；这不代表内容客观正确。" });
    } catch (error) {
      if (!live || token !== writeToken || controller.signal.aborted) return;
      publish({ writeError: `${error.message || "请求失败"}。本次操作未收到成功确认，选择与已有结果已保留。` });
      // A disconnected POST may already have committed. Recover with GET, never a paid automatic retry.
      await loadHistory(true);
    } finally {
      if (live && token === writeToken) publish({ busy: false });
    }
  }
  function choose(patch) {
    if (!live || state.busy || state.pending) return;
    publish({ ...patch, consent: false, writeError: "", notice: "" });
  }
  return {
    getSnapshot: () => state,
    start: () => Promise.all([loadBooks(), loadHistory()]),
    setSections: (next) => { sections = next; },
    selectSection: (sectionId) => choose({ sectionId }),
    selectDocument: (documentId) => choose({ documentId }),
    setConsent: (consent) => {
      if (live && !state.busy && !state.pending) publish({ consent: !!consent });
    },
    refreshHistory: () => loadHistory(),
    refreshBooks: loadBooks,
    generate: () => {
      if (!live || !canGenerateTextbookLinks(state, sections)) return;
      const section = sections.find((item) => item.id === state.sectionId);
      const book = state.books.find((item) => item.id === state.documentId);
      return send(Object.freeze({ kind: "generate", method: "POST", path,
        sectionHeading: section.heading, documentTitle: book.title,
        body: Object.freeze({ request_id: uuid(), section_id: state.sectionId,
          document_id: state.documentId, ai_consent: true }),
      }));
    },
    review: (linkId, candidateId, review) => {
      if (!live || state.busy || state.pending || !["confirmed", "rejected", "unreviewed"].includes(review)) return;
      const item = state.items.find((row) => row.id === linkId);
      if (!item || item.source_status !== "current" ||
        !item.candidates.some((candidate) => candidate.id === candidateId)) return;
      return send(Object.freeze({ kind: "review", method: "PUT", linkId,
        path: `${path}/${encodeURIComponent(linkId)}/review`,
        body: Object.freeze({ request_id: uuid(), version: item.version, candidate_id: candidateId, review }),
      }));
    },
    retry: () => { if (live && canRetryTextbookLinks(state)) return send(state.pending); },
    abandon: () => {
      if (live && !state.busy) publish({ pending: null, writeError: "", consent: false,
        notice: "已放弃重试，历史记录不会删除。重新选择并同意后可发起新的对照。" });
    },
    dispose: () => {
      live = false;
      invalidateHistory();
      booksToken++;
      writeToken++;
      booksController?.abort();
      writeController?.abort();
      state = { ...state, busy: false, loadingBooks: false, loadingHistory: false };
    },
  };
}
