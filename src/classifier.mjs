import {
  HOBBY_FILTER_TOKENS,
  SlipdexError,
  findSecretFingerprints,
  foldTurkish,
  normalizeTags,
  normalizeVaultName,
} from './contracts.mjs';

const HOBBY_EXTRA_RE = /\b(?:sillytavern|tavernai|tavern\s+ai|charcard|character_card_v2|roleplay|st\s+card|rp\s+card|waifu-card)\b/i;
const HOBBY_TAGS = new Set(['sillytavern', 'tavernai', 'tavern', 'charcard', 'character_card_v2', 'roleplay', 'roleplay-card', 'waifu-card', 'hobby']);

const TECHNICAL_RULE_RE = /\b(?:always|never|must|avoid|prefer|pragma|sqlite|postgres|postgresql|prisma|drizzle|sql|select|insert|update|delete|create\s+table|api|http|https|webhook|endpoint|schema|index|foreign\s+key|migration|timeout|deploy|docker|git|npm|node|bun|rust|typescript|eslint|cron|server|client|cache|redis|auth|oauth|jwt|csrf|cors|csp|wal|fts5|rollback|transaction|port\s+\d+)\b|```|`/i;
const PROFILE_DOMAINS = new Set(['profile', 'personal-profile', 'routine', 'role']);
const PROFILE_CODE_RE = /`|\b(?:select\s+\S|insert\s+into|delete\s+from|update\s+\S+\s+set|(?:create|alter|drop)\s+(?:table|index|view)|begin\s+(?:immediate|exclusive|transaction)|commit\b|rollback\b|pragma\s+\w+|(?:const|let|var)\s+\w+\s*=|(?:function|def)\s+\w+\s*\()/i;

function capExtractedString(raw, maxLen = 300) {
  const cleaned = String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s:;=-]+|[.,;\s]+$/g, '')
    .trim();
  if (!cleaned) return null;
  return cleaned.length <= maxLen ? cleaned : cleaned.slice(0, maxLen).trim();
}

const PII_EXTRACTORS = [
  {
    field: 'email',
    patterns: [
      /\b(?:my\s+(?:e-?mail|email\s+address)\s+(?:is|=|:)|reach\s+me\s+at)\s*([^\s,;<>]+@[^\s,;<>]+\.[A-Za-z]{2,})/i,
      /\b(?:benim\s+e-?posta(?:m|\s+adresim)|e-?posta(?:m|\s+adresim))\s*(?:is|:|=)?\s*([^\s,;<>]+@[^\s,;<>]+\.[A-Za-z]{2,})/i,
    ],
    parse(match) {
      return match[1].trim().replace(/[.)]+$/, '');
    },
  },
  {
    field: 'timezone',
    patterns: [
      /\b(?:my\s+(?:timezone|time\s+zone)\s+(?:is|=|:)|i\s+am\s+in\s+(?:the\s+)?(?:timezone|time\s+zone))\s*([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)/i,
      /\b(?:benim\s+saat\s+dilimim|saat\s+dilimim)\s*(?::|=)?\s*([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)/i,
    ],
    parse(match) {
      return match[1].trim().replace(/[.,;]+$/, '');
    },
  },
  {
    field: 'age',
    patterns: [
      /\bmy\s+age\s+(?:is|=|:)\s*(\d{1,3})\b/i,
      /\bi\s+am\s+(\d{1,3})\s+years?\s+old\b/i,
      /\b(?:benim\s+)?ya[sş][ıi]m\s*(?::|=)?\s*(\d{1,3})\b/i,
      /\b(\d{1,3})\s+ya[sş][ıi]nday[ıi]m\b/i,
    ],
    parse(match) {
      const value = Number(match[1]);
      if (!Number.isInteger(value) || value < 0 || value > 130) return null;
      return { value, asOf: new Date().toISOString().slice(0, 10) };
    },
  },
  {
    field: 'name',
    patterns: [
      /\bmy\s+(?:full\s+)?name\s+(?:is|=|:)\s*([A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F\s.'-]{1,60})/i,
      /\b(?:benim\s+)?(?:ad[ıi]m|ismim)\s*(?::|=)?\s*([A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F\s.'-]{1,60})/i,
    ],
    parse(match) {
      return match[1].split(/[.;\n]|(?:\band\b)/i)[0].trim();
    },
  },
  {
    field: 'role',
    patterns: [
      /\b(?:my|(?:the\s+)?user(?:['’]s)?)\s+(?:current\s+)?(?:role|occupation|profession|job(?:\s+title)?|major)\s*(?:is|=|:)\s*([^\n.;]{2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
      /\buser\s+(?:works\s+as|majors\s+in)\s+([^\n.;]{2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
      /(?:^|[\s,;:()'"-])(?:benim\s+)?(?:mesle[gğ]im|b[oö]l[uü]m[uü]m|unvan[ıi]m|rol[uü]m)\s*(?:is|:|=)?\s*([^\n.;]{2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
      /\bkullan[ıi]c[ıi]n[ıi]n\s+(?:mesle[gğ]i|b[oö]l[uü]m[uü]|[uü]nvan[ıi]|rol[uü])(?:\s*[:=]\s*|\s+)([^\n.;]{2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
    ],
    parse(match) {
      return capExtractedString(match[1], 300);
    },
  },
  {
    field: 'routine',
    patterns: [
      /\b(?:my|(?:the\s+)?user(?:['’]s)?)\s+(?:daily\s+|weekly\s+)?(?:routine|schedule|class\s+schedule|classes|work\s+hours|study\s+schedule)\s*(?:is|are|=|:)\s*((?:\.(?!\s|$)|[^\n.;]){2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[;\n]|\.(?=\s|$)|$)/i,
      /(?:^|[\s,;:()'"-])(?:benim\s+)?(?:g[uü]nl[uü]k\s+|haftal[ıi]k\s+)?(?:rutinim|ders\s+program[ıi]m|okul\s+program[ıi]m|[cç]al[ıi][sş]ma\s+saatlerim)\s*(?::|=)?\s*([^\n.;]{2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
      /\bkullan[ıi]c[ıi]n[ıi]n\s+(?:g[uü]nl[uü]k\s+|haftal[ıi]k\s+)?(?:rutini|(?:ders|okul)\s+program[ıi]|[cç]al[ıi][sş]ma\s+saatleri)(?:\s*[:=]\s*|\s+)((?:\.(?!\s|$)|[^\n.;]){2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[;\n]|\.(?=\s|$)|$)/i,
      /(\buser\s+(?:has\s+(?:(?:daily|weekly|morning|evening)\s+)?(?:classes|lectures?|school)\b|(?:gets\s+out\s+of|leaves|finishes|starts|attends)\s+(?:school|class(?:es)?|uni(?:versity)?|lectures?)\b)(?:\.(?!\s|$)|[^\n.;]){0,200}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[;\n]|\.(?=\s|$)|$)/i,
      /(\bkullan[ıi]c[ıi]\s+[^\n.;]{0,120}?\b(?:okuldan|dersten|kamp[uü]sten)\s+(?:\.(?!\s|$)|[^\n.;]){0,120}?(?:[cç][ıi]k[ıi]yor|ayr[ıi]l[ıi]yor|d[oö]n[uü]yor)(?:\.(?!\s|$)|[^\n.;]){0,120}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[;\n]|\.(?=\s|$)|$)/i,
      /([^\n.;]{0,200}?(?:^|[\s,;:()'"-])(?:okuldan|dersten|derslerim|kamp[uü]sten)(?=$|[\s.,;:!?()'"-])[^\n.;]{0,200}?(?:^|[\s,;:()'"-])(?:[cç][ıi]k[ıi]yorum|geliyorum|d[oö]n[uü]yorum|bitiyor|ba[sş]l[ıi]yor)(?=$|[\s.,;:!?()'"-])[^\n.;]{0,200}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
      /([^\n.;]{0,200}?\b(?:i\s+(?:get\s+out\s+of|leave|finish|start)\s+(?:school|class(?:es)?|uni(?:versity)?|lectures?)|my\s+classes\s+(?:start|end|finish))\b[^\n.;]{0,200}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
    ],
    parse(match) {
      return capExtractedString(match[1], 300);
    },
  },
  {
    field: 'focus',
    patterns: [
      /\b(?:(?:my|(?:the\s+)?user(?:['’]s)?)\s+(?:current\s+|main\s+|primary\s+)?(?:focus|priority)\s*(?:right\s+now\s*)?(?:is|=|:)|user\s+(?:focuses\s+on|is\s+focused\s+on))\s*((?:\.(?!\s|$)|[^\n.;]){2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[;\n]|\.(?=\s|$)|$)/i,
      /(?:^|[\s,;:()'"-])(?:benim\s+)?(?:[sş]u\s+anki\s+|g[uü]ncel\s+|ana\s+)?(?:oda[gğ][ıi]m|[oö]nceli[gğ]im)\s*(?::|=)?\s*([^\n.;]{2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[.;\n]|$)/i,
      /\bkullan[ıi]c[ıi]n[ıi]n\s+(?:[sş]u\s+anki\s+|g[uü]ncel\s+|ana\s+)?(?:oda[gğ][ıi]|[oö]nceli[gğ]i)(?:\s*[:=]\s*|\s+)((?:\.(?!\s|$)|[^\n.;]){2,600}?)(?=\s+(?:and|ve)\s+(?:always|never|must|avoid|prefer)\b|[;\n]|\.(?=\s|$)|$)/i,
    ],
    parse(match) {
      return capExtractedString(match[1], 300);
    },
  },
  {
    field: 'location',
    patterns: [
      /\b(?:my\s+location\s+(?:is|=|:)|i\s+live\s+in|i\s+am\s+based\s+in)\s*([A-Za-z0-9\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F\s,.'/-]{1,80})/i,
      /\b(?:konumum|ya[sş]ad[ıi][gğ][ıi]m\s+yer)\s*(?::|=)?\s*([A-Za-z0-9\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F\s,.'/-]{1,80})/i,
    ],
    parse(match) {
      return match[1].split(/[.;\n]|(?:\band\b)/i)[0].trim();
    },
  },
  {
    field: 'handles',
    patterns: [
      /\bmy\s+(github|twitter|x|discord|telegram|reddit|linkedin)\s+(?:handle|username|account)\s+(?:is|=|:)\s*@?([A-Za-z0-9._-]{2,64})/i,
      /\b(github|twitter|x|discord|telegram|reddit|linkedin)\s+(?:kullan[ıi]c[ıi]\s+ad[ıi]m|hesab[ıi]m)\s*(?::|=)?\s*@?([A-Za-z0-9._-]{2,64})/i,
    ],
    parse(match) {
      return { [match[1].toLowerCase()]: match[2].trim() };
    },
  },
  {
    field: 'languages',
    patterns: [
      /\b(?:my\s+(?:spoken\s+)?languages?\s+(?:are|is|=|:)|i\s+speak)\s*([A-Za-z\u00C0-\u024F,\s/-]{2,80})/i,
      /\b(?:konu[sş]tu[gğ]um\s+diller|dillerim)\s*(?::|=)?\s*([A-Za-z\u00C0-\u024F,\s/-]{2,80})/i,
    ],
    parse(match) {
      const segment = match[1].split(/[.;\n]/)[0];
      const parts = segment
        .split(/[,/]|\band\b|\bve\b/i)
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s.length >= 2 && s.length <= 24);
      return parts.length > 0 ? [...new Set(parts)] : null;
    },
  },
  {
    field: 'hardware',
    patterns: [
      /\bmy\s+(?:workstation|machine|pc|laptop|hardware)\s+(?:is|has|=|:)\s*([^\n.;]{4,120})/i,
    ],
    parse(match) {
      return { summary: match[1].trim() };
    },
  },
];

/**
 * Block secrets matching BRAIN-001 patterns before DB writes or logging.
 * Never echoes raw secret substrings; emits only SHA-256 prefix fingerprints.
 *
 * @param {string} text
 * @param {{ allowSecret?: boolean }} [opts]
 * @returns {{ ok: true, warnings: string[] }}
 */
export function enforceSecretGuard(text, { allowSecret = false } = {}) {
  const hits = findSecretFingerprints(text);
  if (hits.length === 0) {
    return { ok: true, warnings: [] };
  }
  const summary = hits.map((h) => `${h.rule} (sha256=${h.sha256Prefix}, len=${h.length})`);
  if (allowSecret) {
    return {
      ok: true,
      warnings: summary.map((item) => `Allowed secret fingerprint via --allow-secret: ${item}`),
    };
  }
  throw new SlipdexError(
    'BRAIN_001_SECRET_BLOCKED',
    `BRAIN-001 blocked credential material: ${summary.join(', ')}`,
    {
      status: 422,
      exitCode: 1,
      detail: `Detected ${hits.length} secret pattern(s): ${summary.join('; ')}. Raw secret text is omitted.`,
      hint: 'Remove credentials before storing, or pass --allow-secret only for synthetic fixtures.',
    }
  );
}

const OPEN_TO_CLOSE_DELIM = { '(': ')', '[': ']', '{': '}' };
const CLOSE_DELIMS = new Set([')', ']', '}']);

function findFirstUnclosedDelimiterIndex(str) {
  const stack = [];
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    if (Object.hasOwn(OPEN_TO_CLOSE_DELIM, ch)) {
      stack.push({ close: OPEN_TO_CLOSE_DELIM[ch], index: i });
    } else if (CLOSE_DELIMS.has(ch)) {
      if (stack.length > 0 && stack[stack.length - 1].close === ch) {
        stack.pop();
      }
    }
  }
  return stack.length > 0 ? stack[0].index : -1;
}

function stripTrailingTitleDangling(raw) {
  let out = String(raw || '').trim();
  // Strip dangling operators, connectors, open brackets, and trailing punctuation
  out = out.replace(/(?:\s*(?:->|=>|::|\|\||&&)|[\s,;:\-\u2013\u2014+\/*&|=(\[{`"'<>])+$/g, '').trim();
  // If an odd number of backticks or double quotes remains, strip back before the last unmatched one
  for (const quote of ['`', '"']) {
    const count = (out.match(new RegExp(quote === '`' ? '`' : '"', 'g')) || []).length;
    if (count % 2 === 1) {
      const lastIdx = out.lastIndexOf(quote);
      if (lastIdx >= 12) {
        out = out.slice(0, lastIdx).replace(/[\s,;:\-\u2013\u2014+\/*&|=(\[{<>]+$/g, '').trim();
      } else {
        out = out.replaceAll(quote, '').trim();
      }
    }
  }
  return out;
}

function balanceAndTrimTitleFragment(raw) {
  let cut = String(raw || '').trim();
  let prev = null;
  let steps = 0;
  const maxSteps = Math.max(16, cut.length + 4);
  while (cut && cut !== prev && steps < maxSteps) {
    prev = cut;
    steps += 1;
    const unclosedIdx = findFirstUnclosedDelimiterIndex(cut);
    if (unclosedIdx >= 14) {
      cut = cut.slice(0, unclosedIdx);
    } else if (unclosedIdx >= 0) {
      cut = `${cut.slice(0, unclosedIdx)}${cut.slice(unclosedIdx + 1)}`;
    }
    cut = stripTrailingTitleDangling(cut);
  }
  return cut;
}

function truncateAtWordBoundary(raw, maxLen = 96, { appendEllipsis = false } = {}) {
  const cleaned = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;

  const budget = appendEllipsis ? Math.max(12, maxLen - 3) : maxLen;
  const slice = cleaned.slice(0, budget);
  const lastSpace = slice.lastIndexOf(' ');
  let cut = lastSpace >= Math.floor(budget * 0.45) ? slice.slice(0, lastSpace) : slice;

  cut = balanceAndTrimTitleFragment(cut);
  if (!cut) {
    cut = balanceAndTrimTitleFragment(slice);
  }
  if (!cut) {
    return '';
  }
  if (!appendEllipsis) {
    return cut.slice(0, maxLen).trim();
  }
  const base = cut.length <= budget ? cut : cut.slice(0, budget).trimEnd();
  return `${base.replace(/\.+$/, '')}...`;
}

/**
 * Derive a clean 1..96 character title at a clause or word boundary with balanced delimiters.
 *
 * @param {string} text
 * @param {string} [explicitTitle]
 * @returns {string}
 */
export function synthesizeTitle(text, explicitTitle = '') {
  const manual = truncateAtWordBoundary(explicitTitle, 96, { appendEllipsis: false });
  if (manual.length >= 1) {
    return manual;
  }

  const normalized = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\r\n?/g, '\n')
    .trim();

  if (!normalized) {
    return 'Untitled slip';
  }

  const firstLine = normalized
    .split('\n')
    .map((line) => line.replace(/^[\s#>*\-•\d.)]+/, '').trim())
    .find((line) => line.length > 0) || normalized;

  const collapsed = firstLine.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= 96) {
    return collapsed.replace(/[,;:\-]+$/, '').trim() || 'Untitled slip';
  }

  const clauseMatch = collapsed.match(/^(.{18,93}?)(?:[.!?;](?:\s|$)|:\s)/);
  if (clauseMatch && clauseMatch[1]) {
    const cleanClause = stripTrailingTitleDangling(clauseMatch[1]);
    if (
      cleanClause.length >= 12 &&
      cleanClause.length <= 96 &&
      findFirstUnclosedDelimiterIndex(cleanClause) === -1
    ) {
      return cleanClause;
    }
  }

  return truncateAtWordBoundary(collapsed, 96, { appendEllipsis: true }) || 'Untitled slip';
}

function detectProfilePii(text) {
  const raw = String(text || '');
  for (const extractor of PII_EXTRACTORS) {
    for (const pattern of extractor.patterns) {
      const match = pattern.exec(raw);
      if (!match) continue;
      const proposedValue = extractor.parse(match);
      if (proposedValue === null || proposedValue === '' || (Array.isArray(proposedValue) && proposedValue.length === 0)) {
        continue;
      }
      return {
        field: extractor.field,
        proposedValue,
        matchedText: match[0],
      };
    }
  }
  return null;
}

function isHobbyContent(foldedText, tagList, domain) {
  if (String(domain || '').trim().toLowerCase() === 'hobby') {
    return true;
  }
  for (const tag of tagList) {
    if (HOBBY_TAGS.has(tag)) return true;
  }
  for (const token of HOBBY_FILTER_TOKENS) {
    if (foldedText.includes(token)) return true;
  }
  if (HOBBY_EXTRA_RE.test(foldedText)) {
    return true;
  }
  return false;
}

/**
 * Pre-ingest privacy & vault classifier.
 * Runs before hashing, FTS indexing, or DB mutation.
 *
 * @param {{ text: string, title?: string, domain?: string, tags?: string[] | string, targetVault?: string, skipProfileRouting?: boolean }} input
 * @returns {{ action: 'allow' | 'redirect-vault' | 'route-profile-candidate' | 'reject-mixed', targetVault: string, reason?: string, candidate?: { field: string, proposedValue: any } }}
 */
export function classifyIngest({ text, title = '', domain = '', tags = [], targetVault = 'engineering', skipProfileRouting = false }) {
  const resolvedTarget = normalizeVaultName(targetVault || 'engineering');
  const rawText = String(text || '').trim();
  const combined = [title, rawText].filter(Boolean).join('\n');
  const folded = foldTurkish(combined);
  const tagList = normalizeTags(tags);

  if (resolvedTarget === 'sealed-journal') {
    return { action: 'allow', targetVault: resolvedTarget };
  }

  if (!skipProfileRouting) {
    const pii = detectProfilePii(combined);
    if (pii) {
      const remainder = combined.replace(pii.matchedText, ' ').replace(/\s+/g, ' ').trim();
      const remainderMeaningful = remainder.replace(/^[\s.,;:!?()\-\u2013\u2014]+|[\s.,;:!?()\-\u2013\u2014]+$/g, '');
      const hasTechInRemainder = remainderMeaningful.length >= 16 && TECHNICAL_RULE_RE.test(remainderMeaningful);
      const hasCodeFence = combined.includes('```') || /`[^`]{3,}`/.test(remainderMeaningful);

      if (hasTechInRemainder || hasCodeFence) {
        return {
          action: 'reject-mixed',
          targetVault: 'personal-profile',
          reason: 'PROFILE_REVIEW_REQUIRED',
          candidate: { field: pii.field, proposedValue: pii.proposedValue },
        };
      }

      return {
        action: 'route-profile-candidate',
        targetVault: 'personal-profile',
        reason: /^(?:(?:the )?user|kullanici(?:nin)?)\b/.test(foldTurkish(pii.matchedText)) ? 'third-person-pii' : 'first-person-pii',
        candidate: { field: pii.field, proposedValue: pii.proposedValue },
      };
    }

    const normalizedDomain = foldTurkish(domain).replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    if (PROFILE_DOMAINS.has(normalizedDomain) && !PROFILE_CODE_RE.test(combined)) {
      const proposedValue = capExtractedString(rawText);
      if (proposedValue) {
        return {
          action: 'route-profile-candidate',
          targetVault: 'personal-profile',
          reason: 'profile-domain',
          candidate: { field: normalizedDomain === 'role' ? 'role' : 'routine', proposedValue },
        };
      }
    }
  }

  if (resolvedTarget === 'engineering' && isHobbyContent(folded, tagList, domain)) {
    return {
      action: 'redirect-vault',
      targetVault: 'hobby',
      reason: 'hobby-filter',
    };
  }

  return {
    action: 'allow',
    targetVault: resolvedTarget,
  };
}
