const SNOWFLAKE = /^\d{15,22}$/;

export function newHistoryProof(priorId) {
  const previous = SNOWFLAKE.test(priorId || '') ? priorId : null;
  let lastWindow = null;
  let reached = false;
  let disconnected = false;
  return {
    observe(messages) {
      const ids = new Set(messages.map(item => item.messageId).filter(id => SNOWFLAKE.test(id || '')));
      if (!ids.size) return;
      if (lastWindow && ![...ids].some(id => lastWindow.has(id))) disconnected = true;
      lastWindow = ids;
      if (previous && ids.has(previous)) reached = true;
    },
    result(reason) {
      const complete = !disconnected && (!previous || reached);
      return {complete, anchorReached:reached, reason:disconnected ? 'non_overlapping_windows' :
        previous && !reached ? reason || 'saved_message_not_reached' : null};
    },
    get reached() { return reached; }
  };
}
