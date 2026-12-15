// Shared DOM sizing stays bounded even when a retained workspace is hidden.
export function fitComposerInput(input) {
  if (!input || input.clientWidth === 0) return;
  input.style.height = "0px";
  input.style.height = Math.min(112, Math.max(42, input.scrollHeight + 2)) + "px";
}

export function isComposerSendKey(event) {
  return event.key === "Enter" && (event.ctrlKey || event.metaKey) &&
    !event.shiftKey && !event.altKey && !event.isComposing &&
    !event.nativeEvent?.isComposing && event.keyCode !== 229 &&
    event.nativeEvent?.keyCode !== 229;
}
