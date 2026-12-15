// A synchronous gate complements React state: same-tick events cannot double-send,
// and an older navigation response cannot replace a newer conversation.
export function createChatRequestGate() {
  let active = null;
  return {
    begin(kind) {
      if (!["load", "send", "delete"].includes(kind))
        throw new TypeError("Unknown chat operation");
      if (active && (kind !== "load" || active.kind !== "load")) return null;
      const ticket = { kind };
      active = ticket;
      return ticket;
    },
    isCurrent(ticket) {
      return !!ticket && active === ticket;
    },
    finish(ticket) {
      if (!ticket || active !== ticket) return false;
      active = null;
      return true;
    },
    reset() {
      if (active && active.kind !== "load") return false;
      active = null;
      return true;
    },
    dispose() {
      active = null;
    },
  };
}
