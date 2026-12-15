export function filterBankQuestions(questions, query = "", status = "all") {
  const term = query.trim().toLowerCase();
  return questions.filter(
    (q) =>
      (status === "all" || q.status === status) &&
      (q.stem + " " + q.tags.join(" ")).toLowerCase().includes(term),
  );
}
// Only ask here; clear dirty state on the editor's actual unmount/save, never
// on an async navigation attempt that may fail and leave the editor intact.
export function mayLeaveReview(state, { notify, confirm }) {
  if (state.saving) {
    notify("题目正在保存，请稍候再切换");
    return false;
  }
  return !state.dirty || confirm("这道题有未保存的修改，放弃修改并切换吗？");
}

// Follow the filename only while the title is empty or still auto-generated.
export function bankNameForFile(currentName, previousFilename, nextFilename) {
  const suggested = (filename) => filename.replace(/\.[^.]+$/, "") + " · 题库";
  if (!nextFilename) return currentName;
  if (!currentName.trim() || (previousFilename && currentName === suggested(previousFilename)))
    return suggested(nextFilename);
  return currentName;
}
