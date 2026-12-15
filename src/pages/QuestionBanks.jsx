import { useEffect, useId, useRef, useState } from "react";
import {
  BookOpen,
  Upload,
  Layers,
  Plus,
  Download,
  Check,
  RefreshCw,
  ArrowLeft,
  Search,
  X,
  Play,
  Trash2,
} from "lucide-react";
import { api, apiStream, displayDate } from "../api.js";
import { uploadDocument } from "../components/document-upload.js";
import {
  isQuestionImage,
  validateQuestionImages,
  questionImagesToPdf,
} from "../components/question-bank-images.js";
import {
  QuestionImageList,
  QuestionSourcePreview,
} from "../components/question-bank-ocr.jsx";
import { Button, Empty, Field, Markup, PageTitle } from "../components/ui.jsx";
import {
  filterBankQuestions,
  bankNameForFile,
  mayLeaveReview,
} from "../components/question-bank-utils.js";
import { BankCardSelection } from "../components/question-bank-card-selection.jsx";
import {
  CARD_BANK_LIMIT,
  addBankCards,
  toggleBankCard,
  retainBankCards,
  readCardBankEntry,
  shouldDeferCardEntry,
} from "../components/question-bank-card-selection.js";
import { LongQuestionBankRuns } from "../components/question-bank-long.jsx";
import {
  continueQuestionBankRun,
  longRunError,
} from "../components/question-bank-long.js";
import { useApp } from "../state/AppContext.jsx";
import "../styles/study-insights.css";
import { PracticeWorkspace, readPracticeEntry } from "../components/practice-assistance.jsx";

const types = {
  single: "单选题",
  multiple: "多选题",
  true_false: "判断题",
  short_answer: "简答题",
};
const origins = {
  file: "文件原题",
  generated: "AI 新题 · 待核对",
  reused: "已有题库复用",
};
const toggle = (values, id) =>
  values.includes(id) ? values.filter((x) => x !== id) : [...values, id];
const pause = (signal) =>
  new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 1500);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
export function QuestionBanks({
  active = true,
  entrySearch = "",
  onTaskChange = () => {},
}) {
  const { notify, go } = useApp();
  const [banks, setBanks] = useState([]),
    [documents, setDocuments] = useState([]),
    [cards, setCards] = useState([]),
    [runs, setRuns] = useState([]),
    [longRuns, setLongRuns] = useState([]),
    [activeRunId, setActiveRunId] = useState("");
  const [bank, setBank] = useState(null),
    [mode, setMode] = useState("library"),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [name, setName] = useState(""),
    [file, setFile] = useState(null),
    [imagePages, setImagePages] = useState([]),
    [tier, setTier] = useState("auto"),
    [documentJob, setDocumentJob] = useState(null),
    [format, setFormat] = useState("ai"),
    [documentId, setDocumentId] = useState(""),
    [range, setRange] = useState({ from: "", to: "" });
  const [selectedCards, setSelectedCards] = useState([]),
    [selectedBanks, setSelectedBanks] = useState([]),
    [perCard, setPerCard] = useState(2),
    [fillGaps, setFillGaps] = useState(true),
    [cardQuery, setCardQuery] = useState("");
  const [catalogState, setCatalogState] = useState("loading"),
    [selectionNotice, setSelectionNotice] = useState(""),
    [pendingCardEntry, setPendingCardEntry] = useState(null),
    [pendingBankEntry, setPendingBankEntry] = useState(""),
    [failedBankId, setFailedBankId] = useState("");
  const [consent, setConsent] = useState(false),
    [modelConsent, setModelConsent] = useState(false),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState("");
  const [selectedQuestion, setSelectedQuestion] = useState(""),
    [filter, setFilter] = useState("all"),
    [query, setQuery] = useState(""),
    [practice, setPractice] = useState(null),
    [practiceEntry, setPracticeEntry] = useState(null),
    [pendingPracticeEntry, setPendingPracticeEntry] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false),
    [attempts, setAttempts] = useState([]);
  const controller = useRef(null),
    detailTicket = useRef(0),
    refreshTicket = useRef(0),
    request = useRef(null),
    jobRef = useRef(null),
    imagePdfRef = useRef(null),
    mounted = useRef(true),
    handledEntry = useRef(""),
    handledBankEntry = useRef(""),
    openingBankId = useRef(""),
    reviewState = useRef({ dirty: false, saving: false });
  async function refresh() {
    const ticket = ++refreshTicket.current;
    setCatalogState("loading");
    try {
      const [b, d, c, r, long] = await Promise.all([
        api("/question-banks"),
        api("/knowledge"),
        api("/knowledge-cards"),
        api("/question-bank-runs"),
        api("/question-bank-long-runs"),
      ]);
      if (!mounted.current || ticket !== refreshTicket.current) return;
      setBanks(b.banks);
      setDocuments(d);
      setCards(c.cards);
      setRuns(r);
      setLongRuns(long);
      setCatalogState("ready");
    } catch (e) {
      if (mounted.current && ticket === refreshTicket.current) {
        setCatalogState("error");
        setError(e.message);
      }
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      detailTicket.current++;
      refreshTicket.current++;
    };
  }, []);
  useEffect(() => {
    if (active) refresh();
  }, [active]);
  useEffect(() => {
    if (!active || !entrySearch) {
      handledEntry.current = "";
      if (active && !entrySearch) handledBankEntry.current = "";
      return;
    }
    if (handledEntry.current === entrySearch) return;
    const entry = readCardBankEntry(entrySearch);
    handledEntry.current = entrySearch;
    const directPractice = readPracticeEntry(entrySearch);
    if (directPractice) {
      if (shouldDeferCardEntry(busy, reviewState.current) || practice) setPendingPracticeEntry(directPractice);
      else startPractice(directPractice);
      return;
    }
    const bankEntry = new URLSearchParams(entrySearch).get("bank");
    if (bankEntry) {
      if (handledBankEntry.current === entrySearch && ((loading && openingBankId.current === bankEntry) || bank?.id === bankEntry || pendingBankEntry === bankEntry || failedBankId === bankEntry)) return;
      handledBankEntry.current = entrySearch;
      if (shouldDeferCardEntry(busy, reviewState.current) || practice)
        setPendingBankEntry(bankEntry);
      else openBank(bankEntry);
      return;
    }
    handledBankEntry.current = "";
    if (!entry.ids.length) return;
    // A new route must not silently replace a running task or unsaved review.
    // Deferred selections require an explicit click even after the task finishes.
    if (shouldDeferCardEntry(busy, reviewState.current))
      setPendingCardEntry(entry);
    else applyCardEntry(entry);
  }, [entrySearch, active]);
  useEffect(() => {
    if (catalogState !== "ready" || busy) return;
    const retained = retainBankCards(selectedCards, cards);
    if (retained.length !== selectedCards.length) {
      setSelectedCards(retained);
      setSelectionNotice(
        `有 ${selectedCards.length - retained.length} 张所选卡片已移除或当前不可用，已更新选择；请重新确认。`,
      );
    }
  }, [cards, catalogState, busy, selectedCards]);
  useEffect(() => {
    const before = (event) => {
      if (busy || reviewState.current.dirty || reviewState.current.saving) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [busy]);
  function leaveReview() {
    return mayLeaveReview(reviewState.current, {
      notify,
      confirm: (message) => window.confirm(message),
    });
  }
  async function openBank(id) {
    if (!leaveReview()) return;
    const ticket = ++detailTicket.current;
    openingBankId.current = id;
    setLoading(true);
    setError("");
    setFailedBankId("");
    // Finishing the current practice reopens its bank; keep a different deferred entry.
    setPendingBankEntry((pending) => pending === id ? "" : pending);
    setPractice(null);
    setBank(null);
    setMode("library");
    setConfirmDelete(false);
    setFilter("all");
    setQuery("");
    try {
      const [result, history] = await Promise.all([
        api(`/question-banks/${encodeURIComponent(id)}`),
        api(`/question-banks/${encodeURIComponent(id)}/attempts`),
      ]);
      if (ticket !== detailTicket.current || !mounted.current) return;
      setBank(result);
      setAttempts(history);
      setSelectedQuestion(result.questions[0]?.id || "");
    } catch (e) {
      if (ticket === detailTicket.current && mounted.current) {
        setError(`题库暂未打开（可能已删除或当前账号无权访问）：${e.message}。可重试，或从左侧选择其他题库。`);
        setFailedBankId(id);
      }
    } finally {
      if (ticket === detailTicket.current && mounted.current) {
        openingBankId.current = "";
        setLoading(false);
      }
    }
  }
  function start(mode) {
    if (!leaveReview()) return;
    detailTicket.current++;
    setLoading(false);
    setMode(mode);
    setError("");
    setPractice(null);
    setConfirmDelete(false);
    return true;
  }
  function applyCardEntry(entry) {
    if (busy || !start("cards")) return false;
    setSelectedCards(entry.ids);
    setCardQuery("");
    setModelConsent(false);
    setSelectionNotice(
      entry.omitted
        ? `每次最多选择 ${CARD_BANK_LIMIT} 张卡片，链接中多出的 ${entry.omitted} 张未加入。`
        : "",
    );
    setPendingCardEntry(null);
    return true;
  }
  useEffect(() => {
    if (!documentId) return;
    let active = true;
    api("/document-jobs")
      .then((jobs) => {
        if (active)
          setDocumentJob(jobs.find((job) => job.doc_id === documentId) || null);
      })
      .catch(() => {
        if (active)
          setError(
            "读取来源解析任务失败，请重新选择资料后重试；已保存题库不受影响。",
          );
      });
    return () => {
      active = false;
    };
  }, [documentId]);
  function rememberLongRun(run) {
    if (mounted.current)
      setLongRuns((current) => [
        run,
        ...current.filter((item) => item.id !== run.id),
      ]);
  }
  // Read-only recovery after reload/cancel; polling must never advance a paid job.
  const pollingLongIds = longRuns
    .filter((run) => run.status === "running")
    .map((run) => run.id)
    .join(",");
  useEffect(() => {
    if (!active || busy || !pollingLongIds) return;
    const abort = new AbortController();
    let timer;
    async function poll() {
      try {
        const values = await Promise.all(
          pollingLongIds
            .split(",")
            .map((id) =>
              api(`/question-bank-long-runs/${id}`, "GET", undefined, {
                signal: abort.signal,
              }),
            ),
        );
        if (!abort.signal.aborted && mounted.current) {
          for (const value of values) rememberLongRun(value);
          if (values.some((value) => value.status === "running"))
            timer = setTimeout(poll, 2000);
          if (values.some((value) => value.status === "completed"))
            await refresh();
        }
      } catch (e) {
        if (!abort.signal.aborted && mounted.current)
          setError("读取分段进度失败，请点击刷新任务进度；不会自动重试提取。");
      }
    }
    timer = setTimeout(poll, 1500);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [active, busy, pollingLongIds]);
  async function continueLongRun(run) {
    if (busy || !leaveReview()) return;
    const abort = new AbortController();
    controller.current = abort;
    jobRef.current = null;
    detailTicket.current++;
    setLoading(false);
    setBusy(true);
    setActiveRunId(run.id);
    setMode("library");
    setError("");
    setBank(null);
    setPractice(null);
    reviewState.current = { dirty: false, saving: false };
    const report = (message) => {
      if (mounted.current) {
        setProgress(message);
        onTaskChange({ state: "running", message });
      }
    };
    report("正在核对已保存进度；不会重复提取已完成段");
    try {
      const latest = await api(
        `/question-bank-long-runs/${run.id}`,
        "GET",
        undefined,
        { signal: abort.signal },
      );
      rememberLongRun(latest);
      const result = await continueQuestionBankRun({
        run: latest,
        signal: abort.signal,
        onUpdate: rememberLongRun,
        advance: (id, body, signal) =>
          apiStream(`/question-bank-long-runs/${id}/advance`, body, {
            signal,
            onProgress: report,
          }),
      });
      if (!mounted.current) return;
      setProgress(result.progress);
      onTaskChange({
        state: result.status === "completed" ? "completed" : "idle",
        message: result.progress,
      });
      notify(
        result.status === "completed"
          ? "分段提取完成，请打开结果逐题审核"
          : "已检查所选内容，未识别到完整题目；没有创建空题库",
      );
    } catch (e) {
      if (mounted.current) {
        const message = longRunError(e, abort.signal.aborted);
        setError(message);
        onTaskChange({ state: "failed", message });
      }
    } finally {
      if (mounted.current) {
        await refresh();
        setBusy(false);
        setActiveRunId("");
      }
      if (controller.current === abort) controller.current = null;
    }
  }
  async function removeLongRun(run) {
    if (
      busy ||
      !window.confirm(
        `移除“${run.name}”的任务记录和分段进度？已建立的题库与原文件不会删除。`,
      )
    )
      return;
    try {
      await api(`/question-bank-long-runs/${run.id}`, "DELETE");
      await refresh();
    } catch (e) {
      if (mounted.current) setError(e.message);
    }
  }
  function clearDocumentSource() {
    setDocumentId("");
    setDocumentJob(null);
    setConsent(false);
    setRange({ from: "", to: "" });
    jobRef.current = null;
    imagePdfRef.current = null;
  }
  function chooseFile(values) {
    const files = Array.from(values || []),
      value = files[0] || null;
    try {
      if (files.some(isQuestionImage)) {
        if (!files.every(isQuestionImage))
          throw new Error(
            "图片不能与 PDF、DOCX 或文本文件混选；请只选择图片，或单独导入一个文档。",
          );
        validateQuestionImages(files);
      } else if (files.length > 1)
        throw new Error(
          "多选仅支持 PNG/JPG 图片；PDF、DOCX 或文本文件请每次选择一个。",
        );
      clearDocumentSource();
      setError("");
      setFile(value);
      setImagePages(
        value && isQuestionImage(value)
          ? files.map((file) => ({
              id: crypto.randomUUID(),
              file,
              rotation: 0,
            }))
          : [],
      );
      setTier(value && isQuestionImage(value) ? "ocr" : "auto");
      if (value) {
        setName((current) => bankNameForFile(current, file?.name, value.name));
        setFormat(
          /\.json$/i.test(value.name)
            ? "json"
            : /\.aiken$/i.test(value.name)
              ? "aiken"
              : "ai",
        );
      }
    } catch (e) {
      setError(e.message);
    }
  }
  function changeImages(entries) {
    clearDocumentSource();
    setImagePages(entries);
    setFile(entries[0]?.file || null);
  }
  const pdfSource =
    imagePages.length > 0 ||
    /\.pdf$/i.test(file?.name || documentJob?.filename || "");
  const canRetryOcr =
    pdfSource &&
    documentJob &&
    documentJob.received === documentJob.size &&
    ["ready", "failed", "cancelled"].includes(documentJob.status);
  const needsModel = mode === "cards" ? fillGaps : format === "ai";
  const estimatesLongRun =
    mode === "file" &&
    format === "ai" &&
    (!!documentId ||
      imagePages.length > 0 ||
      /\.(pdf|docx)$/i.test(file?.name || ""));
  const needsImmediateModel = needsModel && !estimatesLongRun;
  async function build(event, forceOcr = false) {
    event.preventDefault();
    if (busy) return;
    if (
      mode === "cards" &&
      (catalogState !== "ready" || !selectedCards.length)
    ) {
      setError("请先读取并选择至少一张知识卡片");
      return;
    }
    if (needsImmediateModel && !modelConsent) {
      setError("请先确认将选定内容发送至个人 AI 服务");
      return;
    }
    if (forceOcr && (!canRetryOcr || !consent)) {
      setError("请等待文件上传/解析结束，并重新确认发送至 MinerU 云端");
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError("");
    function report(message) {
      if (mounted.current) {
        setProgress(message);
        onTaskChange({ state: "running", message });
      }
    }
    let estimating = false;
    try {
      let input = { kind: mode === "cards" ? "cards" : "file", name };
      if (input.kind === "cards")
        input = {
          ...input,
          card_ids: selectedCards,
          bank_ids: selectedBanks,
          per_card: perCard,
          fill_gaps: fillGaps,
        };
      else {
        let docId = documentId;
        if (!docId && !file)
          throw new Error("请先选择含题目的文件或已解析资料");
        async function waitForDocument(job) {
          function track(value) {
            if (!mounted.current) return;
            if (value.id) {
              jobRef.current = value.id;
              setDocumentJob(value);
            }
            report(
              `文件解析：${value.stage || value.status} · ${value.pages_done || 0}页完成`,
            );
          }
          track(job);
          while (!["ready", "failed", "cancelled"].includes(job.status)) {
            await pause(abort.signal);
            job = await api(`/document-jobs/${job.id}`, "GET", undefined, {
              signal: abort.signal,
            });
            track(job);
          }
          jobRef.current = null;
          if (job.status !== "ready" || !job.doc_id)
            throw new Error(
              job.error || "文件解析未完成，可强制 OCR 重试或到个人知识库查看",
            );
          abort.signal.throwIfAborted();
          docId = job.doc_id;
          if (mounted.current) setDocumentId(docId);
        }
        if (forceOcr) {
          const current = await api(
            `/document-jobs/${documentJob.id}`,
            "GET",
            undefined,
            { signal: abort.signal },
          );
          if (!["ready", "failed", "cancelled"].includes(current.status))
            throw new Error(
              "该文件已有解析任务正在进行，请等待结束，勿重复提交",
            );
          report("开始新的 OCR 解析版本；旧题库和已发布资料保持不变");
          const action = current.status === "ready" ? "rebuild" : "retry";
          const job = await api(
            `/document-jobs/${current.id}/${action}`,
            "POST",
            { tier: "ocr", fresh: true, cloudConsent: true },
            { signal: abort.signal },
          );
          setConsent(false);
          setTier("ocr");
          request.current = null;
          await waitForDocument(job);
        } else if (
          !docId &&
          (imagePages.length || /\.(pdf|docx)$/i.test(file.name))
        ) {
          let uploadFile = file;
          if (imagePages.length) {
            if (!consent)
              throw new Error("请先确认将图片合成的 PDF 发送至 MinerU 云端");
            imagePdfRef.current ||= await questionImagesToPdf(imagePages, {
              signal: abort.signal,
              onProgress: (value) => report(value.stage),
            });
            uploadFile = imagePdfRef.current;
          }
          report("正在上传和解析文件，原文件保留在个人知识库");
          let resume = documentJob;
          if (resume?.id)
            resume = await api(
              `/document-jobs/${resume.id}`,
              "GET",
              undefined,
              { signal: abort.signal },
            );
          if (
            resume &&
            ["failed", "cancelled"].includes(resume.status) &&
            resume.received < resume.size
          ) {
            resume = await api(
              `/document-jobs/${resume.id}/retry`,
              "POST",
              { cloudConsent: consent },
              { signal: abort.signal },
            );
          }
          if (
            resume &&
            ["failed", "cancelled"].includes(resume.status) &&
            resume.received === resume.size
          )
            throw new Error(
              "上次解析未完成，请重新勾选云端同意后使用「强制 OCR 重试并预估」，或在知识库重试 DOCX。不要重复上传。",
            );
          const job =
            resume && ["queued", "processing", "ready"].includes(resume.status)
              ? resume
              : await uploadDocument(uploadFile, {
                  jobId: resume?.status === "uploading" ? resume.id : undefined,
                  tier: imagePages.length ? "ocr" : tier,
                  signal: abort.signal,
                  cloudConsent: consent,
                  onProgress: (value) => {
                    if (value.id) {
                      jobRef.current = value.id;
                      if (mounted.current) setDocumentJob(value);
                    }
                    report(
                      `文件解析：${value.stage || value.status} · ${value.pages_done || 0}页完成`,
                    );
                  },
                });
          setConsent(false);
          await waitForDocument(job);
        }
        input.format = format;
        if (docId) {
          input.document_id = docId;
          if (range.from) input.page_from = Number(range.from);
          if (range.to) input.page_to = Number(range.to);
        } else {
          if (file.size > (format === "json" ? 3 * 1024 * 1024 : 500000))
            throw new Error(
              "文件过大：JSON最多3MiB，文本请控制在120000字以内或拆分导入",
            );
          input.text = new TextDecoder("utf-8", { fatal: true }).decode(
            await file.arrayBuffer(),
          );
          input.filename = file.name;
        }
      }
      abort.signal.throwIfAborted();
      const signature = JSON.stringify(input);
      if (!request.current || request.current.signature !== signature)
        request.current = { signature, id: crypto.randomUUID() };
      if (input.document_id && input.format === "ai") {
        estimating = true;
        report("正在预估分段与请求次数；此步骤不调用题目模型");
        const planned = await api(
          "/question-bank-long-runs",
          "POST",
          { ...input, request_id: request.current.id },
          { signal: abort.signal },
        );
        if (!mounted.current) return;
        rememberLongRun(planned);
        request.current = null;
        setModelConsent(false);
        setMode("library");
        setProgress(planned.progress);
        onTaskChange({ state: "idle", message: planned.progress });
        await refresh();
        notify(
          planned.status === "empty"
            ? planned.progress
            : "已预估分段，请在任务卡中确认费用后开始提取",
        );
        return;
      }
      report("准备建立题库；切换页面不会中断，刷新或关闭网页会停止当前提取");
      const result = await apiStream(
        "/question-banks/build",
        { ...input, request_id: request.current.id },
        { signal: abort.signal, onProgress: report },
      );
      if (!mounted.current) return;
      detailTicket.current++;
      setLoading(false);
      reviewState.current = { dirty: false, saving: false };
      setBank(result);
      setSelectedQuestion(result.questions[0]?.id || "");
      setMode("library");
      setPractice(null);
      setAttempts([]);
      setQuery("");
      setFilter("all");
      setProgress(`已生成 ${result.questions.length} 道题，等待逐题审核`);
      onTaskChange({
        state: "completed",
        message: `${result.name} · ${result.questions.length} 道待审核题`,
      });
      await refresh();
      notify("题库已保存，请核对原题和答案后审核");
    } catch (e) {
      if (!mounted.current) return;
      const message = abort.signal.aborted
        ? estimating
          ? "已停止预估，请刷新任务进度；尚未调用题目模型，已解析文件仍保留。"
          : "已停止提取，未完成的任务不保存半成品。若恰好已完成，请从最近记录打开结果；已解析文件保留在个人知识库。"
        : e.message;
      setError(message);
      onTaskChange({ state: "failed", message });
      await refresh();
    } finally {
      if (mounted.current) setBusy(false);
      controller.current = null;
    }
  }
  function cancel() {
    controller.current?.abort();
    if (jobRef.current) {
      api(`/document-jobs/${jobRef.current}/cancel`, "POST", {})
        .then((job) => {
          if (mounted.current) {
            setDocumentJob(job);
            setConsent(false);
          }
        })
        .catch(() => {});
      jobRef.current = null;
    }
  }
  async function startPractice(entry = { bankId: bank.id }) {
    if (!leaveReview()) return;
    const id = entry.bankId,
      ticket = ++detailTicket.current;
    try {
      setError("");
      const result = await api(`/question-banks/${encodeURIComponent(id)}/practice`);
      if (!mounted.current || ticket !== detailTicket.current) return;
      if (!result.questions.length)
        throw new Error("先审核至少一道题，再开始练习");
      if (entry.questionId && !result.questions.some(q => q.id === entry.questionId))
        throw new Error("指定题目已删除、未审核或不属于此题库，未切换到其他题目");
      if (leaveReview()) {
        setBank({ ...result.bank, questions: result.questions.map(q => ({ ...q, status: "approved" })), meta: { warnings: [] } });
        setPracticeEntry({ ...entry, questionId: entry.questionId || result.latest_session?.question_id });
        setPractice(result.questions); setMode("library"); setAttempts([]); setPendingPracticeEntry(null);
      }
    } catch (e) {
      if (mounted.current && ticket === detailTicket.current)
        setError(e.message);
    }
  }
  async function deleteBank() {
    if (!leaveReview()) return;
    const id = bank.id,
      ticket = ++detailTicket.current;
    try {
      await api(`/question-banks/${id}`, "DELETE");
      if (!mounted.current) return;
      if (ticket === detailTicket.current) {
        setBank(null);
        setPractice(null);
        setConfirmDelete(false);
      }
      await refresh();
    } catch (e) {
      if (mounted.current && ticket === detailTicket.current)
        setError(e.message);
    }
  }
  const filtered = filterBankQuestions(bank?.questions || [], query, filter);
  const question =
    filtered.find((q) => q.id === selectedQuestion) || filtered[0];
  function changeView(nextQuery, nextFilter) {
    const visible = filterBankQuestions(
      bank?.questions || [],
      nextQuery,
      nextFilter,
    );
    const next = visible.find((q) => q.id === selectedQuestion) || visible[0];
    if (next?.id !== question?.id && !leaveReview()) return;
    setQuery(nextQuery);
    setFilter(nextFilter);
  }
  const visibleCards = cards.filter((c) =>
    `${c.card.title} ${c.conversation_title}`
      .toLowerCase()
      .includes(cardQuery.toLowerCase()),
  );
  const chosenCards = selectedCards
    .map((id) => cards.find((card) => card.id === id))
    .filter(Boolean);
  const cardCandidates = visibleCards
    .filter((card) => !selectedCards.includes(card.id))
    .slice(0, CARD_BANK_LIMIT - selectedCards.length);
  return (
    <div className="question-bank-page">
      <PageTitle
        title="我的题库"
        subtitle="文件里的题，卡片里的知识。整理成一份真正能练的题库。"
      >
        <Button disabled={busy} onClick={() => start("file")}>
          <Upload size={17} />
          导入题目文件
        </Button>
        <Button tone="primary" disabled={busy} onClick={() => start("cards")}>
          <Layers size={17} />
          用知识卡片组库
        </Button>
      </PageTitle>
      <div className="qb-workflow" aria-label="题库流程">
        <span>01 导入原题</span>
        <i>→</i>
        <span>02 核对与审核</span>
        <i>→</i>
        <span>03 卡片整合</span>
        <i>→</i>
        <span>04 练习与复习</span>
      </div>
      {error && (
        <div role="alert" className="qb-error">
          {error}
          {failedBankId && <Button disabled={busy || loading} onClick={() => openBank(failedBankId)}>重试打开题库</Button>}
          <Button
            tone="subtle"
            onClick={() => setError("")}
            aria-label="关闭题库提示"
          >
            <X size={16} />
          </Button>
        </div>
      )}
      {pendingPracticeEntry && <section className="qb-pending-entry" aria-label="待恢复的练习"><p>收到练习入口；当前任务和草稿不会被替换。</p><Button disabled={busy || !!practice || reviewState.current.saving} onClick={() => startPractice(pendingPracticeEntry)}>打开待恢复练习</Button><Button onClick={() => setPendingPracticeEntry(null)}>忽略本次入口</Button></section>}
      {pendingBankEntry && (
        <section className="qb-pending-entry" aria-label="待打开的题库">
          <div><strong>收到题库详情入口</strong><p>当前任务、练习和未保存审核保持不变。结束练习或任务后，再打开新的题库。</p></div>
          <Button disabled={busy || !!practice || reviewState.current.saving} onClick={() => openBank(pendingBankEntry)}>打开待查看的题库</Button>
          <Button tone="subtle" onClick={() => setPendingBankEntry("")}>忽略本次入口</Button>
        </section>
      )}
      {pendingCardEntry && (
        <section className="qb-pending-entry" aria-label="待接收的组库卡片">
          <div>
            <strong>收到 {pendingCardEntry.ids.length} 张组库卡片</strong>
            <p>
              当前任务和审核内容保持不变。
              {busy
                ? "任务结束后，可继续使用这些卡片。"
                : "准备好后，再切换到新的组库选择。"}
            </p>
          </div>
          <Button
            disabled={busy || catalogState !== "ready"}
            onClick={() => applyCardEntry(pendingCardEntry)}
          >
            继续使用这 {pendingCardEntry.ids.length} 张卡片
          </Button>
          <Button tone="subtle" onClick={() => setPendingCardEntry(null)}>
            忽略本次选择
          </Button>
        </section>
      )}
      {busy && (
        <section className="qb-progress" role="status">
          <RefreshCw size={18} className="spin" />
          <span>{progress}</span>
          <Button onClick={cancel}>停止本次任务</Button>
        </section>
      )}
      <LongQuestionBankRuns
        runs={longRuns}
        banks={banks}
        busy={busy}
        activeRunId={activeRunId}
        onContinue={continueLongRun}
        onRemove={removeLongRun}
        onOpen={openBank}
        onRefresh={refresh}
      />
      {mode !== "library" ? (
        <form className="card qb-builder" onSubmit={build}>
          <header>
            <div>
              <span className="qb-eyebrow">
                {mode === "cards"
                  ? "多张知识卡片 → 一个新题库"
                  : "原始文件 → 待审核题目"}
              </span>
              <h2>
                {mode === "cards"
                  ? "把所选知识点，合成一份练习"
                  : "把手头的题，收进题库"}
              </h2>
            </div>
            <Button
              type="button"
              disabled={busy}
              onClick={() => start("library")}
            >
              <ArrowLeft size={16} />
              返回题库
            </Button>
          </header>
          <fieldset disabled={busy} className="qb-fields">
            <Field label="新题库名称">
              <input
                required
                maxLength={120}
                value={name}
                placeholder="例如：计算机组成原理 · 第二章巩固"
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            {mode === "file" ? (
              <>
                <div className="qb-import-columns">
                  <div>
                    <label className="qb-file">
                      <Upload size={24} />
                      <strong>{file?.name || "选择含题目的文件"}</strong>
                      <span>
                        PDF / DOCX / TXT / Markdown / JSON / Aiken / PNG / JPG
                      </span>
                      <input
                        aria-label="题目文件"
                        type="file"
                        accept=".pdf,.docx,.txt,.md,.json,.aiken,.png,.jpg,.jpeg"
                        multiple
                        onChange={(e) => {
                          chooseFile(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    <p className="fineprint">
                      PDF 200MiB、DOCX
                      5MiB；图片可多选，最多20张、单张12MiB、合计96MiB。图表与公式请对照原页，配图不会自动嵌入题目。DOCX
                      内的扫描图片请转 PDF 再导入。
                    </p>
                    {imagePages.length > 0 && (
                      <QuestionImageList
                        entries={imagePages}
                        onChange={changeImages}
                      />
                    )}
                    {pdfSource && !imagePages.length && !documentId && (
                      <Field label="PDF 识别方式">
                        <select
                          value={tier}
                          onChange={(e) => setTier(e.target.value)}
                        >
                          <option value="auto">
                            自动：文字层不足时启用 OCR
                          </option>
                          <option value="ocr">
                            强制 OCR：扫描件、拍照版或识别不全
                          </option>
                        </select>
                        <p className="fineprint">
                          文字层检测只用于选择识别方式；混合页、公式和小字仍可能漏识别，可强制
                          OCR 后对照原页。
                        </p>
                      </Field>
                    )}
                    {pdfSource && (
                      <label className="qb-checkbox">
                        <input
                          type="checkbox"
                          checked={consent}
                          onChange={(e) => setConsent(e.target.checked)}
                        />
                        确认将 PDF / 图片发送到 MinerU
                        云端解析（需在个人知识库配置
                        Token）；重试也会产生新的云端请求。
                      </label>
                    )}
                    {canRetryOcr && (
                      <div className="qb-ocr-retry">
                        <p>
                          上次解析：
                          {documentJob.status === "ready"
                            ? "已完成；若缺字或空白可重新识别"
                            : "未完成"}
                          。重试保留原文件；成功后先预估分段，确认费用再提取，不覆盖旧题库。
                        </p>
                        <Button
                          type="button"
                          disabled={
                            !consent ||
                            !name.trim() ||
                            (needsImmediateModel && !modelConsent)
                          }
                          onClick={(e) => build(e, true)}
                        >
                          强制 OCR 重试并预估
                        </Button>
                      </div>
                    )}
                  </div>
                  <div>
                    <Field label="或使用个人知识库中的已解析文件">
                      <select
                        value={documentId}
                        onChange={(e) => {
                          clearDocumentSource();
                          setDocumentId(e.target.value);
                          setFile(null);
                          setImagePages([]);
                          setTier("auto");
                        }}
                      >
                        <option value="">不使用已有资料</option>
                        {documents.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.title}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <div className="qb-range">
                      <Field label="起始原文页（选填）">
                        <input
                          type="number"
                          min="1"
                          value={range.from}
                          onChange={(e) =>
                            setRange({ ...range, from: e.target.value })
                          }
                        />
                      </Field>
                      <Field label="结束原文页（选填）">
                        <input
                          type="number"
                          min="1"
                          value={range.to}
                          onChange={(e) =>
                            setRange({ ...range, to: e.target.value })
                          }
                        />
                      </Field>
                    </div>
                    <p className="fineprint">
                      已解析 PDF / DOCX /
                      知识库资料支持分段保存与续跑：先预估，确认后逐段提取。选定范围最多120000字、24段，每段最多40题；超限请缩小页码。每卷最多200题且不超过2MiB，自动去重分卷，不会覆盖原库。直接导入
                      TXT / Markdown
                      的同步提取仍最多2段。说明文字和未识别到的题目跳过，不保证零漏题，请人工核对。
                    </p>
                  </div>
                </div>
                <Field label="导入方式">
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value)}
                  >
                    <option value="ai">AI 识别原题（适合普通题目文件）</option>
                    <option value="aiken">
                      Aiken 单选题格式（本地规则，无模型费用）
                    </option>
                    <option value="json">
                      题库 JSON（本地校验，无模型费用）
                    </option>
                  </select>
                </Field>
                <details>
                  <summary>查看无模型导入格式</summary>
                  <p>
                    Aiken：UTF-8
                    文本，题干一行，选项连续，答案大写。两道题间留空行。
                  </p>
                  <pre>
                    {"下列哪项是易失性存储器？\nA. RAM\nB. ROM\nANSWER: A"}
                  </pre>
                  <p>
                    JSON 支持单选、多选、判断、简答；也可以重新导入本系统导出的
                    JSON。
                  </p>
                  <pre>
                    {JSON.stringify(
                      {
                        questions: [
                          {
                            type: "single",
                            stem: "下列哪项是易失性存储器？",
                            options: ["RAM", "ROM"],
                            answer: "A",
                            explanation: "RAM断电后数据丢失。",
                            tags: ["存储器"],
                          },
                        ],
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              </>
            ) : (
              <>
                <div className="qb-import-columns">
                  <section>
                    <h3>
                      选择知识卡片{" "}
                      <small>
                        可多选 · {selectedCards.length} / {CARD_BANK_LIMIT}
                      </small>
                    </h3>
                    <input
                      aria-label="搜索组库卡片"
                      type="search"
                      placeholder="搜索知识点或来源对话"
                      value={cardQuery}
                      onChange={(e) => setCardQuery(e.target.value)}
                    />
                    <div className="qb-card-tools">
                      <Button
                        type="button"
                        disabled={
                          catalogState !== "ready" || !cardCandidates.length
                        }
                        onClick={() =>
                          setSelectedCards((current) =>
                            addBankCards(
                              current,
                              cardCandidates.map((card) => card.id),
                            ),
                          )
                        }
                      >
                        选择当前结果（{cardCandidates.length} 张）
                      </Button>
                      <span>
                        {selectedCards.length === CARD_BANK_LIMIT
                          ? "已达20张上限"
                          : "最多20张，可跨来源对话选择"}
                      </span>
                    </div>
                    {catalogState !== "ready" && (
                      <p role="status">
                        {catalogState === "loading"
                          ? "正在读取知识卡片…"
                          : "卡片读取失败，请重新读取。"}
                        {catalogState === "error" && (
                          <Button type="button" onClick={refresh}>
                            重新读取卡片
                          </Button>
                        )}
                      </p>
                    )}
                    <div className="qb-selection-list">
                      {visibleCards.map((c) => (
                        <label className="qb-checkbox" key={c.id}>
                          <input
                            type="checkbox"
                            aria-label={`选择组库卡片：${c.card.title}`}
                            checked={selectedCards.includes(c.id)}
                            disabled={
                              !selectedCards.includes(c.id) &&
                              selectedCards.length >= CARD_BANK_LIMIT
                            }
                            onChange={() =>
                              setSelectedCards((current) =>
                                toggleBankCard(current, c.id),
                              )
                            }
                          />
                          <span>
                            <strong>{c.card.title}</strong>
                            <small>{c.conversation_title}</small>
                          </span>
                        </label>
                      ))}
                      {catalogState === "ready" && !cards.length && (
                        <p>还没有知识卡片。先在 AI 学伴生成并保存知识卡片。</p>
                      )}
                      {!!cards.length && !visibleCards.length && (
                        <p>没有匹配的卡片，请更换关键词。</p>
                      )}
                    </div>
                  </section>
                  <section>
                    <h3>
                      复用已有题库 <small>选填 · 最多20个</small>
                    </h3>
                    <div className="qb-selection-list">
                      {banks.map((b) => (
                        <label className="qb-checkbox" key={b.id}>
                          <input
                            type="checkbox"
                            checked={selectedBanks.includes(b.id)}
                            disabled={
                              !selectedBanks.includes(b.id) &&
                              selectedBanks.length >= 20
                            }
                            onChange={() =>
                              setSelectedBanks(toggle(selectedBanks, b.id))
                            }
                          />
                          <span>
                            <strong>{b.name}</strong>
                            <small>
                              {b.approved_count || 0} 道已审核题可参与匹配
                            </small>
                          </span>
                        </label>
                      ))}
                      {!banks.length && (
                        <p>可先导入原题，也可直接从卡片生成新题。</p>
                      )}
                    </div>
                    <p className="fineprint">
                      按卡片关联、知识点标签和题干标题匹配。复制匹配题至新库，不移动或覆盖源题库。
                    </p>
                  </section>
                </div>
                <BankCardSelection
                  entries={chosenCards}
                  onRemove={(id) =>
                    setSelectedCards((current) => toggleBankCard(current, id))
                  }
                  onClear={() => setSelectedCards([])}
                  perCard={perCard}
                />
                {selectionNotice && (
                  <p role="status" className="reader-note">
                    {selectionNotice}
                  </p>
                )}
                <div className="qb-range">
                  <Field label="每张卡片目标题数">
                    <select
                      value={perCard}
                      onChange={(e) => setPerCard(Number(e.target.value))}
                    >
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n} 道
                        </option>
                      ))}
                    </select>
                  </Field>
                  <label className="qb-checkbox">
                    <input
                      type="checkbox"
                      checked={fillGaps}
                      onChange={(e) => setFillGaps(e.target.checked)}
                    />
                    匹配题不够时，让 AI 依据卡片补充新题
                  </label>
                </div>
                <p className="fineprint">
                  精确重复题合并并保留来源；答案冲突会清空标准答案、交给你审核。关闭补全则全程不调用模型。
                </p>
              </>
            )}
            {needsImmediateModel && (
              <label className="qb-checkbox qb-model-consent">
                <input
                  type="checkbox"
                  checked={modelConsent}
                  onChange={(e) => setModelConsent(e.target.checked)}
                />
                确认将选定内容发给个人设置中的 AI
                服务；按分段或卡片分次请求，计入现有 AI 额度。
              </label>
            )}
          </fieldset>
          <footer>
            <p>
              自动生成的是<strong>待审核题目</strong>，不是已经确认正确的题库。
            </p>
            <Button
              tone="primary"
              type="submit"
              disabled={
                busy ||
                !name.trim() ||
                (needsImmediateModel && !modelConsent) ||
                (mode === "cards" &&
                  (catalogState !== "ready" || !selectedCards.length)) ||
                (mode === "file" && pdfSource && !documentId && !consent)
              }
            >
              <Plus size={17} />
              {busy
                ? "正在整理…"
                : estimatesLongRun
                  ? "预估分段（不调用题目AI）"
                  : "建立新题库"}
            </Button>
          </footer>
        </form>
      ) : (
        <div className="qb-layout">
          <aside className="card qb-sidebar" aria-label="题库列表">
            <header>
              <h2>
                全部题库 <small>{banks.length}</small>
              </h2>
              <Button aria-label="刷新题库" onClick={refresh}>
                <RefreshCw size={16} />
              </Button>
            </header>
            {banks.map((b) => (
              <div key={b.id}><button
                className={
                  "qb-bank-item" + (bank?.id === b.id ? " selected" : "")
                }
                key={b.id}
                onClick={() => openBank(b.id)}
              >
                <strong>{b.name}</strong>
                <span>
                  {b.question_count} 道题 · {b.approved_count || 0} 道已审核
                </span>
                <small>
                  {b.origin === "cards" ? "知识卡片整合" : "文件导入"} ·{" "}
                  {displayDate(b.created_at)}
                </small>
              </button>{!!b.approved_count && <button className="qb-link qb-bank-practice-link" disabled={busy} onClick={() => startPractice({ bankId: b.id })}>直接练习／恢复（不打开答案）</button>}</div>
            ))}
            {!banks.length && (
              <p className="fineprint">
                还没有题库。导入你的第一份题目文件，或从已有知识卡片开始。
              </p>
            )}
            {!!runs.length && (
              <details className="qb-runs">
                <summary>最近导入／整合记录</summary>
                {runs.slice(0, 8).map((r) => (
                  <div key={r.id}>
                    <strong>
                      {
                        {
                          running: "处理中",
                          completed: "已完成",
                          failed: "未完成",
                          cancelled: "已停止",
                          interrupted: "服务中断",
                        }[r.status]
                      }
                    </strong>
                    <small>{r.error || r.progress}</small>
                    {r.bank_id && (
                      <button
                        type="button"
                        className="qb-link"
                        onClick={() => openBank(r.bank_id)}
                      >
                        打开结果
                      </button>
                    )}
                  </div>
                ))}
              </details>
            )}
          </aside>
          <section className="qb-content" aria-label="题库详情">
            {loading ? (
              <div className="card">
                <Empty title="正在读取题库…" />
              </div>
            ) : !bank ? (
              <div className="card qb-welcome">
                <BookOpen size={40} strokeWidth={1.3} />
                <h2>让每一次复习都有据可循</h2>
                <p>
                  原题保留来源，知识卡片串起知识点。
                  <br />
                  先核对，再练习，不把 AI 草稿当标准答案。
                </p>
                <Button onClick={() => start("file")}>
                  <Upload size={17} />
                  导入题目文件
                </Button>
              </div>
            ) : (
              <>
                <header className="card qb-bank-header">
                  <div>
                    <span className="qb-eyebrow">
                      {bank.origin === "cards" ? "知识卡片整合" : "文件导入"} ·{" "}
                      {bank.questions.length} 道题
                    </span>
                    <h2>{bank.name}</h2>
                    <p>
                      {
                        bank.questions.filter((q) => q.status === "approved")
                          .length
                      }{" "}
                      道已审核 · 合并重复 {bank.meta.duplicates || 0} 道 · 冲突{" "}
                      {bank.meta.conflicts || 0} 处（导入时）
                    </p>
                  </div>
                  <div className="qb-actions">
                    <Button disabled={!!practice} onClick={() => startPractice()}>
                      <Play size={16} />
                      开始练习
                    </Button>
                    <a
                      className="button"
                      href={`/api/question-banks/${bank.id}/export`}
                      download
                    >
                      <Download size={16} />
                      导出 JSON
                    </a>
                    <Button
                      aria-label="删除此题库"
                      onClick={() => setConfirmDelete(!confirmDelete)}
                    >
                      <Trash2 size={16} />
                    </Button>
                  </div>
                  {confirmDelete && (
                    <div className="qb-delete" role="alert">
                      删除此题库及其作答记录？原文件、知识卡片和其他题库不受影响。
                      <Button onClick={deleteBank}>确认删除</Button>
                      <Button onClick={() => setConfirmDelete(false)}>
                        保留
                      </Button>
                    </div>
                  )}
                  <details>
                    <summary>来源、整合范围与审核提醒</summary>
                    {bank.meta.source && (
                      <p>
                        来源：{bank.meta.source.title}{" "}
                        {bank.meta.source.page_from
                          ? `第${bank.meta.source.page_from}–${bank.meta.source.page_to}页`
                          : ""}{" "}
                        · {bank.meta.processed_characters}字 · {bank.meta.parts}
                        段
                      </p>
                    )}
                    {bank.meta.cards?.map((c) => (
                      <p key={c.id}>
                        {c.title}：复用{c.reused}道，新建{c.generated}道，缺
                        {c.unfilled}道；最终关联
                        {c.covered ?? c.reused + c.generated}道
                      </p>
                    ))}
                    {bank.meta.warnings.map((w, i) => (
                      <p key={i}>{w}</p>
                    ))}
                    <p>
                      实际模型请求：{bank.meta.model_calls || 0}{" "}
                      次。最终题数以去重结果为准。
                    </p>
                  </details>
                </header>
                {practice ? (
                  <PracticeWorkspace
                    key={`${bank.id}:${practiceEntry?.questionId || ""}:${practiceEntry?.sessionId || ""}`}
                    bankId={bank.id}
                    questions={practice}
                    active={active}
                    initialQuestionId={practiceEntry?.questionId}
                    initialSessionId={practiceEntry?.sessionId}
                    onStateChange={value => { reviewState.current = value; }}
                    onClose={() => {
                      reviewState.current = { dirty: false, saving: false };
                      window.history.replaceState(null, "", `/question-banks?bank=${encodeURIComponent(bank.id)}`);
                      setPractice(null);
                      openBank(bank.id);
                    }}
                  />
                ) : (
                  <>
                    <div className="qb-filter">
                      <Search size={17} />
                      <input
                        aria-label="搜索题目"
                        value={query}
                        placeholder="搜索题干 / 知识点"
                        onChange={(e) => {
                          changeView(e.target.value, filter);
                        }}
                      />
                      <select
                        aria-label="审核状态筛选"
                        value={filter}
                        onChange={(e) => {
                          changeView(query, e.target.value);
                        }}
                      >
                        <option value="all">全部题目</option>
                        <option value="draft">待审核</option>
                        <option value="approved">已审核</option>
                      </select>
                    </div>
                    <div className="qb-review-layout">
                      <div
                        className="card qb-question-list"
                        aria-label="题目列表"
                      >
                        {filtered.map((q) => (
                          <button
                            key={q.id}
                            className={q.id === question?.id ? "selected" : ""}
                            onClick={() => {
                              if (q.id === question?.id || leaveReview())
                                setSelectedQuestion(q.id);
                            }}
                          >
                            <small>
                              {String(q.ordinal).padStart(2, "0")} ·{" "}
                              {types[q.type]} ·{" "}
                              {q.status === "approved" ? "已审核" : "待审核"}
                            </small>
                            <strong>{q.stem}</strong>
                          </button>
                        ))}
                        {!filtered.length && <p>当前筛选下没有题目。</p>}
                      </div>
                      {question && (
                        <QuestionReview
                          key={`${question.id}:${question.revision}`}
                          question={question}
                          onStateChange={(value) => {
                            reviewState.current = value;
                          }}
                          onSaved={(q) => {
                            if (!mounted.current) return;
                            reviewState.current = {
                              dirty: false,
                              saving: false,
                            };
                            setBank((previous) =>
                              previous?.id === q.bank_id
                                ? {
                                    ...previous,
                                    questions: previous.questions.map((old) =>
                                      old.id === q.id ? q : old,
                                    ),
                                  }
                                : previous,
                            );
                            refresh();
                          }}
                          onOpenSource={(source) =>
                            go(
                              source.kind === "card"
                                ? `/ai?conversation=${encodeURIComponent(source.conversation_id)}`
                                : "/knowledge",
                            )
                          }
                        />
                      )}
                    </div>
                    {!!attempts.length && (
                      <details className="card qb-history">
                        <summary>最近20条练习记录</summary>
                        {attempts.map((a) => (
                          <p key={a.id}>
                            <strong>
                              {
                                {
                                  correct: "正确",
                                  incorrect: "需复习",
                                  self_review: "自行核对",
                                }[a.outcome]
                              }
                            </strong>{" "}
                            · {a.snapshot.stem} · 作答：{a.answer}{" "}
                            <small>{displayDate(a.created_at)}</small>
                          </p>
                        ))}
                      </details>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export function QuestionReview({
  question,
  onSaved,
  onOpenSource,
  onStateChange = () => {},
}) {
  const [draft, setDraft] = useState({
      ...question,
      options: question.options.join("\n"),
      tags: question.tags.join("，"),
    }),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const mounted = useRef(true),
    dirty = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onStateChange({ dirty: false, saving: false });
    };
  }, []);
  const update = (key, value) => {
    dirty.current = true;
    onStateChange({ dirty: true, saving: false });
    setDraft({ ...draft, [key]: value });
  };
  async function save(status) {
    setSaving(true);
    setError("");
    onStateChange({ dirty: dirty.current, saving: true });
    try {
      const payload = {
        ...draft,
        options: ["single", "multiple"].includes(draft.type)
          ? draft.options.split("\n").filter((x) => x.trim())
          : [],
        tags: draft.tags
          .split(/[，,]/)
          .map((x) => x.trim())
          .filter(Boolean),
        status,
      };
      const saved = await api(
        `/question-banks/${question.bank_id}/questions/${question.id}`,
        "PUT",
        payload,
      );
      if (mounted.current) {
        dirty.current = false;
        onSaved(saved);
      }
    } catch (e) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) {
        setSaving(false);
        onStateChange({ dirty: dirty.current, saving: false });
      }
    }
  }
  return (
    <article className="card qb-review" aria-label="题目审核">
      <div className="qb-review-heading">
        <span className="qb-badge">{origins[question.origin]}</span>
        <span>{question.status === "approved" ? "已审核" : "待审核"}</span>
      </div>
      <Markup>{question.stem}</Markup>
      {question.conflicts?.length > 0 && (
        <details open className="qb-conflict">
          <summary>答案冲突：请核对后重新填写答案</summary>
          {question.conflicts.map((c, i) => (
            <p key={i}>
              版本{i + 1}：{c.answer || "未给出答案"}；选项：
              {c.options?.join(" / ")}；{c.explanation}
            </p>
          ))}
        </details>
      )}
      <fieldset disabled={saving} className="qb-fields">
        <Field label="题型">
          <select
            value={draft.type}
            onChange={(e) => {
              update("type", e.target.value);
            }}
          >
            <option value="single">单选题</option>
            <option value="multiple">多选题</option>
            <option value="true_false">判断题</option>
            <option value="short_answer">简答题</option>
          </select>
        </Field>
        <Field label="题干">
          <textarea
            rows={4}
            maxLength={4000}
            value={draft.stem}
            onChange={(e) => update("stem", e.target.value)}
          />
        </Field>
        {["single", "multiple"].includes(draft.type) && (
          <Field label="选项（每行一个，顺序对应 A、B、C…）">
            <textarea
              rows={4}
              value={draft.options}
              onChange={(e) => update("options", e.target.value)}
            />
          </Field>
        )}
        <Field
          label={
            draft.type === "true_false"
              ? "确认答案（true / false）"
              : draft.type === "short_answer"
                ? "参考答案（练习时自行核对）"
                : "确认答案（单选 A，多选如 AC）"
          }
        >
          <textarea
            rows={2}
            maxLength={4000}
            value={draft.answer}
            onChange={(e) => update("answer", e.target.value)}
            placeholder="原题没有答案时先留空；审核前需人工补充"
          />
        </Field>
        <Field label="解析">
          <textarea
            rows={3}
            maxLength={6000}
            value={draft.explanation}
            onChange={(e) => update("explanation", e.target.value)}
          />
        </Field>
        <Field label="知识点标签（逗号分隔，用于卡片匹配）">
          <input
            value={draft.tags}
            onChange={(e) => update("tags", e.target.value)}
          />
        </Field>
      </fieldset>
      <details>
        <summary>查看原文依据与来源快照（{question.sources.length}）</summary>
        {question.sources.map((s, i) => (
          <section className="qb-source" key={i}>
            <strong>{s.title || "来源题库"}</strong>
            <p>
              {s.kind === "card"
                ? "知识卡片快照"
                : s.kind === "bank"
                  ? `复用题库 · 第${s.revision}版题目`
                  : `${s.page_from ? `原文${s.page_from}–${s.page_to}页范围` : "文本文件"}${s.line_start ? ` · 第${s.line_start}–${s.line_end}行` : ""}`}
            </p>
            {s.quote && <blockquote>{s.quote}</blockquote>}
            {s.answer_quote && <p>答案引文：{s.answer_quote}</p>}
            {s.snapshot && (
              <Markup>
                {[
                  s.snapshot.definition,
                  s.snapshot.plain_explanation,
                  ...(s.snapshot.key_points || []),
                ]
                  .filter(Boolean)
                  .join("\n\n")}
              </Markup>
            )}
            {s.document_id && (
              <QuestionSourcePreview
                key={`${s.document_id}:${s.edition_id || "legacy"}:${s.page_from || 0}`}
                source={s}
              />
            )}
            {(s.document_id || s.kind === "card") && (
              <Button type="button" onClick={() => onOpenSource(s)}>
                打开来源
              </Button>
            )}
          </section>
        ))}
      </details>
      {error && (
        <p role="alert" className="qb-error">
          {error}
        </p>
      )}
      <footer>
        <Button disabled={saving} onClick={() => save("draft")}>
          保存为待审核
        </Button>
        <Button
          tone="primary"
          disabled={saving || !draft.answer.trim()}
          onClick={() => save("approved")}
        >
          <Check size={16} />
          确认题目与答案，审核通过
        </Button>
      </footer>
    </article>
  );
}

const practiceConfidence = { confident: "有把握", unsure: "不确定", guess: "猜的" };
const practiceAssistance = { independent: "未借助提示", hint: "看过提示", explanation: "接受过讲解", answer: "看过答案" };

export function AttemptEvidenceChoices({ confidence = "", assistance = "", onConfidenceChange = () => {}, onAssistanceChange = () => {}, disabled = false }) {
  const helpId = useId();
  return <div className="si-practice-evidence">
    <p id={helpId}>提交前，请主动选择本次的把握与协助情况。这是自报记录，不是监控；请按实际情况选择，无需追求好看的结果。</p>
    <fieldset disabled={disabled} aria-describedby={helpId}><legend>这次有多大把握？（必选）</legend><div className="si-choice-row">{Object.entries(practiceConfidence).map(([value, label]) => <label key={value}><input type="radio" name={`confidence-${helpId}`} value={value} required checked={confidence === value} onChange={() => onConfidenceChange(value)} />{label}</label>)}</div></fieldset>
    <fieldset disabled={disabled} aria-describedby={helpId}><legend>这次借助了什么？（必选）</legend><div className="si-choice-row">{Object.entries(practiceAssistance).map(([value, label]) => <label key={value}><input type="radio" name={`assistance-${helpId}`} value={value} required checked={assistance === value} onChange={() => onAssistanceChange(value)} />{label}</label>)}</div></fieldset>
    <p>若多种帮助都用过，选择最接近答案的一项：看过答案、接受过讲解、看过提示。同题之前已展示答案时，会按「看过答案」记录。</p>
  </div>;
}

export function AttemptEvidenceFeedback({ result, submittedAssistance, onNavigate }) {
  const confidence = result.learning?.confidence || "unknown";
  const assistance = result.learning?.assistance || "unknown";
  const complete = !!practiceConfidence[confidence] && !!practiceAssistance[assistance];
  const message = !complete || result.outcome === "self_review" ? "尚未核验：缺少完整自报记录，或本题需要自行核对。"
    : result.outcome === "incorrect" ? confidence === "confident" ? "有把握却答错：建议优先检查思路与依据。" : "需要再复习：先梳理不确定的步骤。"
      : result.outcome === "correct" ? assistance === "independent" ? "本次自报独立答对：这只是本次证据，不等于掌握。" : "借助帮助答对：离开帮助后仍需再次验证。"
        : "尚未核验：暂未获得可核对的作答结果。";
  return <div className="si-attempt-feedback"><h4>本次学习证据</h4><p>{message}</p><p>作答把握：{practiceConfidence[confidence] || "未记录"} · 协助情况：{practiceAssistance[assistance] || "未记录"}</p>
    {assistance === "answer" && submittedAssistance !== "answer" && <p>服务端记录为「看过答案」：这道题的历史结果已经展示过答案，因此未按本次选择视作独立作答。</p>}
    <p>重复同题不等于新题迁移；题目修订后，旧证据不会继续作为当前版本依据。</p>
    <a href="/study-insights" onClick={(event) => { if (onNavigate && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); onNavigate("/study-insights"); } }}>查看学习盲区与复习</a>
  </div>;
}

// Keep the historical export for consumers; all practice uses recoverable sessions.
export function QuestionPractice(props) { return <PracticeWorkspace {...props} />; }
