// Step timings for one question, kept in memory until the store saves them. Each row has a stable id, so rows that
// come in after the note was first saved (the picture's layers) can be appended once, never twice.
export function createTrace(sessionId) {
  const rows = [];
  const prefix = String(sessionId).replace(/[^a-z0-9]/gi, '').slice(0, 12) || 't';
  const trace = (step, partner, model, ms, status, detail = '') => {
    rows.push({
      id: `${prefix}-${rows.length}`,
      sessionId,
      at: new Date().toISOString(),
      step,
      partner,
      model,
      ms: Math.round(ms),
      status,
      detail: String(detail ?? '').slice(0, 300),
    });
  };
  trace.sessionId = sessionId;
  trace.rows = rows;
  return trace;
}
