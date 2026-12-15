// The endpoint returns newest calls first. Group only the visible window; never
// treat missing upstream usage as zero, or imply this is a complete billing total.
export function groupRecentUsage(calls) {
  const groups = new Map();
  for (const call of calls) {
    if (!groups.has(call.trace_id)) {
      groups.set(call.trace_id, {
        traceId: call.trace_id,
        calls: [],
        inputKnown: 0,
        outputKnown: 0,
        inputUnknown: 0,
        outputUnknown: 0,
      });
    }
    const group = groups.get(call.trace_id);
    group.calls.push(call);
    for (const [field, known, unknown] of [
      ["input_tokens", "inputKnown", "inputUnknown"],
      ["output_tokens", "outputKnown", "outputUnknown"],
    ]) {
      if (Number.isSafeInteger(call[field]) && call[field] >= 0)
        group[known] += call[field];
      else group[unknown]++;
    }
  }
  return [...groups.values()];
}