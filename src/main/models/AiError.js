// One error shape for every AI connector, so routing can decide what to do without reading message text.
//   MISSING     the CLI isn't installed            -> try a fallback, rest this provider
//   SIGNED_OUT  installed but not signed in        -> try a fallback, rest, show "signed out"
//   QUOTA       out of usage or rate-limited       -> try a fallback, rest
//   TIMEOUT     took longer than allowed           -> try a fallback, rest
//   FAILED      any other failure                  -> try a fallback, rest
//   BAD_OUTPUT  answered, but not in the schema    -> try a fallback, no rest (a retry may well work)
//   CANCELLED   you cancelled it                   -> stop, no fallback, no rest
//   UNSUPPORTED this provider can't do that        -> try a fallback, no rest
//   FORBIDDEN   not allowed any more (permission changed while it waited) -> try a fallback, no rest
class AiError extends Error {
  constructor(code, message, { provider } = {}) { super(message); this.code = code; this.provider = provider; }
}

const RESTS = new Set(['MISSING', 'SIGNED_OUT', 'QUOTA', 'TIMEOUT', 'FAILED']);
const FALLS_BACK = new Set([...RESTS, 'BAD_OUTPUT', 'UNSUPPORTED', 'FORBIDDEN']);

const toAiError = (error, provider) => {
  if (error instanceof AiError) { error.provider ||= provider; return error; }
  return new AiError(AiErrors.classify(error?.message), error?.message || String(error), { provider });
};

class AiErrors {
  static AiError = AiError;
  static toAiError = toAiError;
  static rests = (code) => RESTS.has(code);
  // When an out-of-usage message says the limit resets: "resets 3pm", "reset at 17:30", "try again in 2h 13m",
  // "in 45 minutes". Null when it doesn't say.
  static resetAt(text, now = Date.now()) {
    const message = String(text || '');
    const after = message.match(/\bin\s+(?:(\d+)\s*h(?:ours?|rs?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\b/i);
    if (after && (after[1] || after[2])) return now + ((Number(after[1] || 0) * 60) + Number(after[2] || 0)) * 60000;
    const clock = message.match(/\breset[s]?\b(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
    if (clock) {
      let hour = Number(clock[1]) % 12 + (/pm/i.test(clock[3] || '') ? 12 : 0);
      if (!clock[3] && Number(clock[1]) >= 12) hour = Number(clock[1]);
      const at = new Date(now); at.setHours(hour, Number(clock[2] || 0), 0, 0);
      if (at.getTime() <= now) at.setDate(at.getDate() + 1);
      return at.getTime();
    }
    return null;
  }
  static fallsBack = (code) => FALLS_BACK.has(code);

  // CLI output and API errors in words -> a code. Order matters: "401 unauthorized" is a sign-in problem, not a crash.
  static classify(text) {
    const message = String(text || '');
    if (/not (logged|signed) in|log ?in required|please (log|sign) ?in|unauthori[sz]ed|\b401\b|invalid api key|authenticat|expired token|token (has )?expired|re-?authenticate/i.test(message)) return 'SIGNED_OUT';
    if (/quota|rate.?limit|\b429\b|usage limit|too many requests|credit balance|overloaded/i.test(message)) return 'QUOTA';
    return 'FAILED';
  }
}

module.exports = AiErrors;
