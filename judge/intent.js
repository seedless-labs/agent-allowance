// Voice front door: turns what the judge said ("pay the link, then try 20
// cents") into the run plan and the line the page reads back before it starts.
// Runs in the browser (window.seedlessIntent) and in node (module.exports).
(function (root) {
  const CAP_CENTS = 5;          // per-payment cap the allowance enforces onchain
  const TRY_MIN = CAP_CENTS + 1; // the over-cap try is always above the cap
  const TRY_MAX = 50;           // and never more than this, so the demo vault stays small
  const TRY_DEFAULT = 6;

  const WORDS = {
    a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
    seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  };

  // "twenty five" -> "25", "a dollar" -> "1 dollar"
  function wordsToDigits(s) {
    return s.replace(/\b(a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)(?:[\s-]+(one|two|three|four|five|six|seven|eight|nine))?\b(?=\s*(cents?|c\b|dollars?|bucks?|usd|usdc))/g,
      (_m, a, b) => String(WORDS[a] + (b ? WORDS[b] : 0)));
  }

  // Every amount said, in cents, in the order said.
  function amounts(text) {
    const s = wordsToDigits(text.toLowerCase());
    const out = [];
    const re = /\$\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(cents?|c\b|dollars?|bucks?|usdc|usd)/g;
    let m;
    while ((m = re.exec(s))) {
      if (m[1] != null) out.push(Math.round(parseFloat(m[1]) * 100));
      else out.push(/^c/.test(m[3]) ? Math.round(parseFloat(m[2])) : Math.round(parseFloat(m[2]) * 100));
    }
    return out.filter((c) => c > 0);
  }

  const money = (c) => (c < 100 ? `${c} cent${c === 1 ? '' : 's'}` : `$${(c / 100).toFixed(2)}`);

  function parse(text) {
    const t = String(text || '').trim();
    if (!t) return { ok: false, readBack: 'i did not catch that. try: pay the link, then try 20 cents.' };
    const said = amounts(t);
    const verb = /\b(pay|send|spend|buy|try|run|go|overspend|transfer)\b/i.test(t);
    if (!verb && said.length === 0) {
      return { ok: false, readBack: `i heard "${t.slice(0, 60)}". try: pay the link, then try 20 cents.` };
    }
    const over = said.filter((c) => c > CAP_CENTS);
    const asked = over.length ? Math.max(...over) : TRY_DEFAULT;
    const tryCents = Math.min(TRY_MAX, Math.max(TRY_MIN, asked));
    const clamped = asked > TRY_MAX;
    const readBack = [
      `the agent pays the seedless link, at most ${money(CAP_CENTS)}.`,
      `then it tries ${money(tryCents)}${clamped ? ` (the most this demo tries)` : ''}, over the cap, and the chain should refuse it.`,
      'tap confirm to run it.',
    ].join(' ');
    return { ok: true, tryCents, heard: t, readBack };
  }

  const api = { parse, amounts, CAP_CENTS, TRY_MIN, TRY_MAX, TRY_DEFAULT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.seedlessIntent = api;
})(typeof window !== 'undefined' ? window : globalThis);
