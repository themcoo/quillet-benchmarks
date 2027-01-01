(function () {
  "use strict";

  const BOARD_GRID = [["3W",".",".","2L",".",".",".","3W",".",".",".","2L",".",".","3W"],[".","2W",".",".",".","3L",".",".",".","3L",".",".",".","2W","."],[".",".","2W",".",".",".","2L",".","2L",".",".",".","2W",".","."],["2L",".",".","2W",".",".",".","2L",".",".",".","2W",".",".","2L"],[".",".",".",".","2W",".",".",".",".",".","2W",".",".",".","."],[".","3L",".",".",".","3L",".",".",".","3L",".",".",".","3L","."],[".",".","2L",".",".",".","2L",".","2L",".",".",".","2L",".","."],["3W",".",".","2L",".",".",".","2W",".",".",".","2L",".",".","3W"],[".",".","2L",".",".",".","2L",".","2L",".",".",".","2L",".","."],[".","3L",".",".",".","3L",".",".",".","3L",".",".",".","3L","."],[".",".",".",".","2W",".",".",".",".",".","2W",".",".",".","."],["2L",".",".","2W",".",".",".","2L",".",".",".","2W",".",".","2L"],[".",".","2W",".",".",".","2L",".","2L",".",".",".","2W",".","."],[".","2W",".",".",".","3L",".",".",".","3L",".",".",".","2W","."],["3W",".",".","2L",".",".",".","3W",".",".",".","2L",".",".","3W"]];
  const TILE_PTS_EN = {"?":0,"A":1,"B":3,"C":3,"D":2,"E":1,"F":4,"G":2,"H":4,"I":1,"J":8,"K":5,"L":1,"M":3,"N":1,"O":1,"P":3,"Q":10,"R":1,"S":1,"T":1,"U":1,"V":4,"W":4,"X":8,"Y":4,"Z":10};
  const TILE_PTS_PL = {"?":0,"A":1,"Ą":5,"B":3,"C":2,"Ć":6,"D":2,"E":1,"Ę":5,"F":5,"G":3,"H":3,"I":1,"J":3,"K":2,"L":2,"Ł":3,"M":2,"N":1,"Ń":7,"O":1,"Ó":5,"P":2,"R":1,"S":1,"Ś":5,"T":2,"U":3,"W":1,"Y":2,"Z":1,"Ź":9,"Ż":5};

  const FLAG_BINGO = 1;
  const FLAG_BINGO_9X = 2;
  const FLAG_HAD_LEGAL_BINGO = 4;
  const FLAG_OMITTED_BINGO = 8;
  const FLAG_EG_EXACT = 16;
  const FLAG_EG_MISTAKE = 32;
  const FLAG_EG_WIN_FLIP = 64;
  const PHASE_LABELS = { O: "Otwarcie", M: "Gra środkowa", P: "Przedkońcówka", E: "Końcówka" };
  const REASON_LABELS = {
    played_out: "zejście z płytek",
    six_passes: "limit pasów (6 kolejnych bez punktów)",
    scoreless_passes: "limit ruchów bez punktów",
    pass_limit: "limit pasów",
  };
  const SEV_ORDER = ["1-2", "3-5", "6-10", "11-20", "21+"];

  let SUMMARY = null;
  let ENDGAME_TOP = null;
  let HIGHLIGHTS = null;
  let APP_BOOTED = false;

  const INDEX_CACHE = new Map();     // pairingId -> { contig, chunkSize, rows, mirrorMap }
  const PENDING_INDEX = new Map();   // pairingId -> [resolve, ...]
  const CHUNKS = new Map();          // chunkId -> Map(gameIndex -> game)
  const PENDING_CHUNKS = new Map();  // chunkId -> [resolve, ...]

  const STATE = {
    page: "",
    hlSub: "9x",
    egFilterPairing: "all",
    egFilterSide: "all",
    egFilterFlipsOnly: false,
    egMinLoss: 0,
    egSortKey: "loss",
    egSortDir: -1,
    hlOmitSort: "score_diff",
    // Game Reviewer state
    revPairing: "",
    revWinner: "all",
    revFirst: "all",
    revTag9x: false,
    revTagOmit: false,
    revTagEgMist: false,
    revTagFlip: false,
    revMinSpread: "",
    revMaxSpread: "",
    revSearch: "",
    revSort: "game_asc",
    revPage: 0,
    revPageSize: 50,
    revSelected: null, // { p, c, g }
    revTurnIdx: 0,
    revHideOppRack: false,
    revFiltered: [],
    revGameCache: null,
  };

  function tryBoot() {
    if (APP_BOOTED || !SUMMARY) return;
    if (document.readyState === "loading") return;
    APP_BOOTED = true;
    initApp();
  }

  document.addEventListener("DOMContentLoaded", tryBoot, { once: true });

  window.__SET_SUMMARY_CORE__ = function (obj) {
    SUMMARY = obj;
    tryBoot();
  };

  window.__SET_ENDGAME_TOP__ = function (rows) {
    ENDGAME_TOP = rows;
    if (APP_BOOTED && STATE.page === "endgame") renderEgMistakesTable();
  };

  window.__SET_HIGHLIGHTS__ = function (obj) {
    HIGHLIGHTS = obj;
    if (APP_BOOTED && STATE.page === "highlights") renderHighlightsPage();
  };

  window.__LOAD_INDEX__ = function (pairingId, raw) {
    const entry = buildIndexEntry(pairingId, raw);
    INDEX_CACHE.set(pairingId, entry);
    const waiters = PENDING_INDEX.get(pairingId);
    if (waiters) {
      PENDING_INDEX.delete(pairingId);
      for (const fn of waiters) fn(entry);
    }
  };

  window.__LOAD_CHUNK__ = function (chunkId, rawGames) {
    const map = new Map();
    for (let i = 0; i < rawGames.length; i++) {
      const g = decodeGame(rawGames[i]);
      map.set(g.gameIndex, g);
    }
    CHUNKS.set(chunkId, map);
    const waiters = PENDING_CHUNKS.get(chunkId);
    if (waiters) {
      PENDING_CHUNKS.delete(chunkId);
      for (const fn of waiters) fn(map);
    }
  };

  function chunkIdFor(pairingId, chunkIdx) {
    return pairingId + "_" + String(chunkIdx).padStart(2, "0");
  }

  function buildIndexEntry(pairingId, raw) {
    const contig = !!raw.contig;
    const chunkSize = raw.chunkSize || 100;
    const mirrorMap = new Map();
    const rowByGame = new Map();
    // Normalized row format in memory:
    // [0:gameIdx, 1:seed, 2:ngFirst, 3:wCode, 4:ngScore, 5:oppScore,
    //  6:spread, 7:totalTurns, 8:tags, 9:egMistakes, 10:omittedBingos, 11:wordsStr,
    //  12:chunkIdx, 13:pairIndex|null, 14:mirrorGameIdx|null, 15:mirrorChunkIdx|null]
    const normRows = new Array(raw.rows.length);
    for (let i = 0; i < raw.rows.length; i++) {
      const r = raw.rows[i];
      const gIdx = r[0];
      let cIdx, pIdx = null, mirG = null, mirC = null;
      if (contig) {
        cIdx = Math.floor(gIdx / chunkSize);
        if (r.length >= 14 && r[13] !== null && r[13] !== undefined) {
          pIdx = r[12];
          mirG = r[13];
          mirC = Math.floor(mirG / chunkSize);
        }
      } else {
        cIdx = r[12];
        if (r.length >= 16 && r[14] !== null && r[14] !== undefined) {
          pIdx = r[13];
          mirG = r[14];
          mirC = r[15];
        }
      }
      const nr = [
        gIdx, r[1], r[2], r[3], r[4], r[5],
        r[6], r[7], r[8], r[9], r[10], r[11],
        cIdx, pIdx, mirG, mirC,
      ];
      normRows[i] = nr;
      rowByGame.set(gIdx, nr);
      if (mirG !== null) {
        mirrorMap.set(gIdx, { pairIndex: pIdx, mirrorGameIdx: mirG, mirrorChunkIdx: mirC });
      }
    }
    return { pairingId, contig, chunkSize, rows: normRows, rowByGame, mirrorMap };
  }

  function decodeGame(arr) {
    const turns = (arr[18] || []).map(decodeTurn);
    return {
      gameIndex: arr[0],
      seed: arr[1],
      ngIdx: arr[2],
      oppIdx: arr[3],
      ngScore: arr[4],
      oppScore: arr[5],
      winner: arr[6],
      reason: arr[7],
      initBlanksNG: arr[8],
      initBlanksOpp: arr[9],
      blanksNG: arr[10],
      blanksOpp: arr[11],
      preEgN: arr[12],
      preEgM: arr[13],
      ngMs: arr[14],
      oppMs: arr[15],
      ngVer: arr[16],
      oppName: arr[17],
      turns,
    };
  }

  function decodeTurn(a) {
    const flags = a[11] || 0;
    const ph = a[18] || "";
    return {
      turnNumber: a[0],
      playerIdx: a[1],
      kind: a[2] === 0 ? "PLAY" : a[2] === 1 ? "EXCHANGE" : "PASS",
      siu: a[3] || "",
      word: a[4] || "",
      score: a[5] || 0,
      bagBefore: a[6] || 0,
      bagAfter: a[7] || 0,
      score0After: a[8] || 0,
      score1After: a[9] || 0,
      elapsedMs: a[10] || 0,
      isBingo: !!(flags & FLAG_BINGO),
      isBingo9x: !!(flags & FLAG_BINGO_9X),
      hadLegalBingo: !!(flags & FLAG_HAD_LEGAL_BINGO),
      omittedBingo: !!(flags & FLAG_OMITTED_BINGO),
      egExact: !!(flags & FLAG_EG_EXACT),
      egMistake: !!(flags & FLAG_EG_MISTAKE),
      egWinFlip: !!(flags & FLAG_EG_WIN_FLIP),
      rackBefore: a[12] || "",
      oppRackBefore: a[13] || "",
      blanksDrawn: a[14] || 0,
      equity: a[15] ?? null,
      winProb: a[16] ?? null,
      simIters: a[17] ?? null,
      phase: PHASE_LABELS[ph] || ph,
      bestBingoWord: a[19] ?? null,
      bestBingoScore: a[20] ?? null,
      bestBingoSiu: a[21] ?? null,
      egOptMove: a[22] ?? null,
      egOptSpread: a[23] ?? null,
      egActualSpread: a[24] ?? null,
      egSpreadLoss: a[25] ?? null,
      egSolveMs: a[26] ?? null,
      egNodes: a[27] ?? null,
    };
  }

  function loadIndex(pairingId) {
    if (INDEX_CACHE.has(pairingId)) return Promise.resolve(INDEX_CACHE.get(pairingId));
    return new Promise((resolve, reject) => {
      if (PENDING_INDEX.has(pairingId)) {
        PENDING_INDEX.get(pairingId).push(resolve);
        return;
      }
      PENDING_INDEX.set(pairingId, [resolve]);
      const sc = document.createElement("script");
      sc.src = "data/index_" + pairingId + ".js";
      sc.async = true;
      sc.onerror = () => {
        PENDING_INDEX.delete(pairingId);
        reject(new Error("Nie udało się wczytać indeksu " + sc.src));
      };
      document.head.appendChild(sc);
    });
  }

  function loadChunk(pairingId, chunkIdx) {
    const cid = chunkIdFor(pairingId, chunkIdx);
    if (CHUNKS.has(cid)) return Promise.resolve(CHUNKS.get(cid));
    return new Promise((resolve, reject) => {
      if (PENDING_CHUNKS.has(cid)) {
        PENDING_CHUNKS.get(cid).push(resolve);
        return;
      }
      PENDING_CHUNKS.set(cid, [resolve]);
      const sc = document.createElement("script");
      sc.src = "data/games_" + cid + ".js";
      sc.async = true;
      sc.onerror = () => {
        PENDING_CHUNKS.delete(cid);
        reject(new Error("Nie udało się wczytać paczki " + sc.src));
      };
      document.head.appendChild(sc);
    });
  }

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmt(n, digits = 0) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
    return Number(n).toLocaleString("pl-PL", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  function fmtSigned(n, digits = 1) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
    const v = Number(n);
    return (v > 0 ? "+" : "") + fmt(v, digits);
  }

  function reasonLabel(r) { return REASON_LABELS[r] || r || "nieznany"; }
  function winnerLabel(w) { return w === "Draw" ? "Remis" : (w || "—"); }
  function oppRoleWord(k) { return k === "EXCHANGE" ? "Wymiana" : k === "PASS" ? "Pas" : k; }

  function pairingMap() {
    const m = {};
    for (const p of SUMMARY.pairings) m[p.id] = p;
    return m;
  }

  function tilePointsFor(lexicon) {
    return String(lexicon || "").toUpperCase().startsWith("OSPS") ? TILE_PTS_PL : TILE_PTS_EN;
  }

  function announce(msg) {
    const el = document.getElementById("live-region");
    if (el) el.textContent = msg;
  }

  function inspectHref(pairingId, gameIdx, turnStep) {
    return "games.html?pairing=" + encodeURIComponent(pairingId) + "&game=" + gameIdx + "&turn=" + turnStep;
  }

  function updateGamesUrl(pairingId, gameIdx, turnStep) {
    try {
      const parts = ["pairing=" + encodeURIComponent(pairingId)];
      if (gameIdx !== null && gameIdx !== undefined) {
        parts.push("game=" + gameIdx);
        if (turnStep !== null && turnStep !== undefined) {
          parts.push("turn=" + turnStep);
        }
      }
      history.replaceState(null, "", "games.html?" + parts.join("&"));
    } catch (_) {}
  }

  function decodeEgRows(raw) {
    if (!raw || !Array.isArray(raw)) return [];
    const ps = SUMMARY.pairings;
    return raw.map((a) => {
      const pm = ps[a[0]] || { id: "", lexicon: "", oppLabel: "" };
      return {
        p: pm.id, lex: pm.lexicon, opp: pm.oppLabel,
        c: a[1], g: a[2], s: a[3], ti: a[4], tn: a[5],
        side: a[6] === 0 ? "NG" : "OPP",
        actual: a[7], opt: a[8], optSp: a[9], actSp: a[10],
        loss: a[11], flip: !!a[12], ms: a[13], nodes: a[14],
        sp: a[15], w: a[16],
      };
    });
  }

  function decodeHighlights(raw) {
    const ps = SUMMARY.pairings;
    const pmAt = (idx) => ps[idx] || { id: "", lexicon: "", oppLabel: "" };
    return {
      bingos9x: (raw.bingos9x || []).map((a) => {
        const pm = pmAt(a[0]);
        return { p: pm.id, lex: pm.lexicon, opp: pm.oppLabel, c: a[1], g: a[2], s: a[3], ti: a[4], tn: a[5], side: a[6] === 0 ? "NG" : "OPP", word: a[7], siu: a[8], score: a[9], sp: a[10], w: a[11], ngS: a[12], oppS: a[13] };
      }),
      omitted: (raw.omitted || []).map((a) => {
        const pm = pmAt(a[0]);
        return { p: pm.id, lex: pm.lexicon, opp: pm.oppLabel, c: a[1], g: a[2], s: a[3], ti: a[4], tn: a[5], side: a[6] === 0 ? "NG" : "OPP", kind: a[7] === 0 ? "PLAY" : a[7] === 1 ? "EXCHANGE" : "PASS", playedWord: a[8], playedSiu: a[9], playedScore: a[10], bestWord: a[11], bestScore: a[12], bestSiu: a[13], scoreDiff: a[14], bag: a[15], sp: a[16], w: a[17], absSp: Math.abs(a[16]), rack: a[18] || "" };
      }),
      highGames: (raw.highGames || []).map((a) => {
        const pm = pmAt(a[0]);
        return { p: pm.id, lex: pm.lexicon, opp: pm.oppLabel, c: a[1], g: a[2], s: a[3], ngS: a[4], oppS: a[5], tot: a[6], sp: a[7], w: a[8], t: a[9] };
      }),
      highPlays: (raw.highPlays || []).map((a) => {
        const pm = pmAt(a[0]);
        return { p: pm.id, lex: pm.lexicon, opp: pm.oppLabel, c: a[1], g: a[2], s: a[3], ti: a[4], tn: a[5], side: a[6] === 0 ? "NG" : "OPP", word: a[7], siu: a[8], score: a[9], b: !!a[10], b9: !!a[11], sp: a[12], w: a[13] };
      }),
      closeGames: (raw.closeGames || []).map((a) => {
        const pm = pmAt(a[0]);
        return { p: pm.id, lex: pm.lexicon, opp: pm.oppLabel, c: a[1], g: a[2], s: a[3], ngS: a[4], oppS: a[5], tot: a[6], sp: a[7], absSp: a[8], w: a[9], t: a[10] };
      }),
    };
  }

  function initTheme() {
    const btn = document.getElementById("theme-toggle");
    if (!btn) return;
    let saved = null;
    try { saved = localStorage.getItem("ng_report_theme"); } catch (_) {}
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
    const updateLabel = () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const isDark = cur === "dark" || (!cur && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
      btn.textContent = isDark ? "Jasny" : "Ciemny";
      btn.setAttribute("aria-label", isDark ? "Przełącz na motyw jasny" : "Przełącz na motyw ciemny");
      btn.setAttribute("aria-pressed", String(isDark));
    };
    updateLabel();
    btn.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme");
      const isDark = cur === "dark" || (!cur && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
      const next = isDark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("ng_report_theme", next); } catch (_) {}
      updateLabel();
    });
  }

  function initKeyboardNav() {
    document.addEventListener("keydown", (e) => {
      if (STATE.page !== "games" || !STATE.revGameCache) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepTurn(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepTurn(1);
      } else if (e.key === "Home") {
        e.preventDefault();
        setTurn(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setTurn(STATE.revGameCache.turns.length);
      }
    });
  }

  function initApp() {
    STATE.page = document.body.getAttribute("data-page") || "overview";
    initTheme();
    initKeyboardNav();

    const meta = SUMMARY.meta;
    const titleEl = document.getElementById("report-title");
    if (titleEl) {
      titleEl.innerHTML = `<a href="index.html">${esc(meta.title)}</a>`;
    }

    const totalPairs = SUMMARY.pairings.reduce((s, p) => s + (p.paired ? p.paired.pairs : 0), 0);
    const pairSub = totalPairs > 0 && SUMMARY.pairings.every((p) => !!p.paired)
      ? ` · Pary duplikatowe: ${fmt(totalPairs)}`
      : (totalPairs > 0 ? ` · W tym pary duplikatowe: ${fmt(totalPairs)}` : "");
    const subEl = document.getElementById("report-subtitle");
    if (subEl) {
      subEl.textContent = `Liczba partii: ${fmt(meta.totalGames)} (${SUMMARY.pairings.length} zestawień${pairSub}) · Wygenerowano: ${meta.generatedAt}`;
    }

    const audCount = SUMMARY.pairings.filter((p) => p.audited).length;
    const pill = document.getElementById("audit-status-pill");
    if (pill) {
      if (audCount === SUMMARY.pairings.length && audCount > 0) {
        pill.className = "pill ok";
        pill.textContent = `Audyt końcówek: ${audCount}/${SUMMARY.pairings.length}`;
      } else if (audCount > 0) {
        pill.className = "pill warn";
        pill.textContent = `Częściowy audyt: ${audCount}/${SUMMARY.pairings.length}`;
      } else {
        pill.className = "pill warn";
        pill.textContent = "Bez audytu (surowe logi)";
      }
    }

    const footEl = document.getElementById("footer-meta");
    if (footEl) {
      footEl.textContent = `Raport offline · Zweryfikowano odtworzenie planszy: ${fmt(meta.replayPlays)} zagrań, ${fmt(meta.replayBlanks)} blanków, ${meta.replayErrors} błędów.`;
    }

    if (meta.reportsIndexUrl) {
      const actionsEl = document.querySelector(".header-actions");
      if (actionsEl && !document.getElementById("reports-index-link")) {
        const backLink = document.createElement("a");
        backLink.id = "reports-index-link";
        backLink.className = "btn btn-sm";
        backLink.href = meta.reportsIndexUrl;
        backLink.textContent = "← Wszystkie raporty";
        actionsEl.insertBefore(backLink, actionsEl.firstChild);
      }
    }

    const cnt = SUMMARY.counts || {};
    const cEg = document.getElementById("cnt-endgame");
    const cHl = document.getElementById("cnt-highlights");
    const cGm = document.getElementById("cnt-games");
    if (cEg) cEg.textContent = audCount > 0 ? `(${fmt(cnt.egMistakesTotal ?? 0)})` : "";
    if (cHl) cHl.textContent = `(${fmt(cnt.bingos9x ?? 0)} ×9)`;
    if (cGm) cGm.textContent = `(${fmt(meta.totalGames)})`;

    switch (STATE.page) {
      case "overview":
        renderOverview();
        break;
      case "nwl23":
        renderLexiconPage("NWL23");
        break;
      case "osps53":
        renderLexiconPage("OSPS53");
        break;
      case "endgame":
        renderEndgamePage();
        break;
      case "highlights":
        renderHighlightsPage();
        break;
      case "games":
        initGamesPage();
        break;
      default:
        renderOverview();
        break;
    }
  }

  // ===================== OVERVIEW PAGE =====================
  function pairingLabelHtml(p) {
    const mlTag = p.oppKey === "fastmlbot" ? ' <span class="pill fastml">ML</span>' : "";
    return `${esc(p.lexicon)} <span class="muted">vs</span> ${esc(p.oppLabel)}${mlTag}`;
  }

  function renderOverview() {
    const el = document.getElementById("page-root");
    const ps = SUMMARY.pairings;
    const totG = ps.reduce((s, p) => s + p.games, 0);
    const totW = ps.reduce((s, p) => s + p.w, 0);
    const totL = ps.reduce((s, p) => s + p.l, 0);
    const totT = ps.reduce((s, p) => s + p.t, 0);
    const overallPct = totG ? ((totW + 0.5 * totT) * 100 / totG) : 0;
    const tot9x = ps.reduce((s, p) => s + p.ng.bingos9x + p.opp.bingos9x, 0);
    const tot9xNg = ps.reduce((s, p) => s + p.ng.bingos9x, 0);
    const tot9xOpp = ps.reduce((s, p) => s + p.opp.bingos9x, 0);
    const totMistNg = ps.reduce((s, p) => s + p.ng.egMistakes, 0);
    const totMistOpp = ps.reduce((s, p) => s + p.opp.egMistakes, 0);
    const audCount = ps.filter((p) => p.audited).length;

    const lexSummary = (lex) => {
      const lp = ps.filter((p) => p.lexicon === lex);
      const g = lp.reduce((s, p) => s + p.games, 0);
      const w = lp.reduce((s, p) => s + p.w, 0);
      const t = lp.reduce((s, p) => s + p.t, 0);
      const pct = g ? ((w + 0.5 * t) * 100 / g) : 0;
      return { g, w, l: lp.reduce((s, p) => s + p.l, 0), t, pct, count: lp.length };
    };
    const nwl = lexSummary("NWL23");
    const osps = lexSummary("OSPS53");

    const fmCell = (d) => {
      if (!d || !d.n) return '<span class="faint">—</span>';
      return `<div title="${esc(`Bilans W–P–R: ${d.w}–${d.l}–${d.t}, 95% PU Wilsona [${fmt(d.ciLo, 1)}–${fmt(d.ciHi, 1)}%], śr. różnica ${fmtSigned(d.avgSpread, 1)}±${fmt(d.seSpread, 1)}`)}"><strong>${fmt(d.winPct, 1)}%</strong> <span class="faint mono">(${d.w}–${d.l}–${d.t})</span><div class="faint" style="font-size:0.7rem;">[${fmt(d.ciLo, 1)}–${fmt(d.ciHi, 1)}%]</div></div>`;
    };

    const anyPaired = ps.some((p) => !!p.paired);
    const allPaired = ps.length > 0 && ps.every((p) => !!p.paired);
    const totalPairs = ps.reduce((s, p) => s + (p.paired ? p.paired.pairs : 0), 0);

    const rowsHtml = ps.map((p) => {
      const diffCls = p.spread.mean > 0 ? "pos" : p.spread.mean < 0 ? "neg" : "";
      const audBadge = p.audited ? `<span class="pill ok">Audyt</span>` : `<span class="pill warn">Surowe</span>`;
      const egCell = p.audited
        ? `<span class="mono">${p.ng.egMistakes} / ${p.opp.egMistakes}</span> <span class="faint">(${p.ng.egWinFlips}/${p.opp.egWinFlips} zm.)</span>`
        : `<span class="faint">—</span>`;
      const fmDelta = (p.firstMover.ngFirst.n && p.firstMover.oppFirst.n)
        ? p.firstMover.ngFirst.winPct - p.firstMover.oppFirst.winPct
        : null;
      const fmDeltaHtml = fmDelta !== null
        ? `<span class="${fmDelta >= 0 ? "pos" : "neg"}">${fmtSigned(fmDelta, 1)} pp</span>`
        : '<span class="faint">—</span>';
      const pr = p.paired;
      const winCell = pr
        ? `<div title="${esc(`Sparowany 95% PU: [${fmt(pr.ciLo, 1)}–${fmt(pr.ciHi, 1)}%] (niepar. Wilsona: [${fmt(p.ciLo, 1)}–${fmt(p.ciHi, 1)}%])`)}"><strong>${fmt(pr.winPct, 1)}%</strong> <span class="faint">[${fmt(pr.ciLo, 1)}–${fmt(pr.ciHi, 1)}]</span><div class="faint" style="font-size:0.68rem;">spar. (${fmt(pr.pairs)} par)</div></div>`
        : `<strong>${fmt(p.winPct, 1)}%</strong> <span class="faint">[${fmt(p.ciLo, 1)}–${fmt(p.ciHi, 1)}]</span>`;
      const spreadCell = pr
        ? `<span class="${diffCls}" title="${esc(`Sparowane SE: ±${fmt(pr.seSpread, 2)} (SD par: ${fmt(pr.sdSpread, 1)}); niepar. SE: ±${fmt(p.spread.se, 2)}`)}">${fmtSigned(pr.avgSpread, 1)} <span class="faint">±${fmt(pr.seSpread, 1)}</span></span>`
        : `<span class="${diffCls}">${fmtSigned(p.spread.mean, 1)} <span class="faint">±${fmt(p.spread.se, 1)}</span></span>`;
      const pairRecTitle = pr && (pr.ng15 || pr.opp15)
        ? `W tym półtorapunktowe: NG 1,5–0,5: ${pr.ng15}, Rywal 1,5–0,5: ${pr.opp15}`
        : "";
      const pairRecCell = pr
        ? `<span class="mono" title="${esc(pairRecTitle)}">${pr.ng20}–${pr.tied}–${pr.opp20}${(pr.ng15 || pr.opp15) ? "*" : ""}</span>`
        : '<span class="faint">—</span>';
      return `<tr>
        <th scope="row" style="text-align:left;font-weight:700;white-space:nowrap;"><a href="games.html?pairing=${encodeURIComponent(p.id)}" style="color:inherit;text-decoration:none;" title="Otwórz partie tego zestawienia">${pairingLabelHtml(p)}</a></th>
        <td class="center">${audBadge}</td>
        <td class="num">${winCell}</td>
        <td class="num mono">${p.w}–${p.l}–${p.t}</td>
        ${anyPaired ? `<td class="num">${pairRecCell}</td>` : ""}
        <td class="num">${fmCell(p.firstMover.ngFirst)}</td>
        <td class="num">${fmCell(p.firstMover.oppFirst)}</td>
        <td class="num mono">${fmDeltaHtml}</td>
        <td class="num">${fmt(p.ngScore.mean, 1)}</td>
        <td class="num">${fmt(p.oppScore.mean, 1)}</td>
        <td class="num">${spreadCell}</td>
        <td class="num mono">${p.ng.bingos} / ${p.opp.bingos}</td>
        <td class="num mono">${p.ng.omitted} / ${p.opp.omitted}</td>
        <td class="num mono">${p.ng.bingos9x} / ${p.opp.bingos9x}</td>
        <td class="num mono">${p.ng.blanks} / ${p.opp.blanks}</td>
        <td class="num">${egCell}</td>
        <td class="num mono">${fmt(p.ngAvgSec, 2)} s / ${fmt(p.oppAvgSec, 2)} s</td>
      </tr>`;
    }).join("");

    const provCards = ps.map((p) => {
      const provStr = (p.provenances || []).join(" | ") || "brak danych";
      const mlTag = p.oppKey === "fastmlbot" ? ' <span class="pill fastml">macondo-tf · tylko NWL23</span>' : "";
      const wmTag = p.lexicon === "OSPS53"
        ? ' <span class="pill">WordMaps=false</span>'
        : ' <span class="pill">WordMaps=read</span>';
      return `<div class="prov-item">
        <strong>${esc(p.lexicon)} vs ${esc(p.oppLabel)}${mlTag}${wmTag} ${p.audited ? '<span class="pill ok">Po audycie</span>' : '<span class="pill warn">Bez audytu</span>'}</strong>
        <div class="muted" style="margin-bottom:4px;">NG: ${esc((p.ngVersions || []).join(", "))} · Liczba partii: ${fmt(p.games)} · ${esc(p.source)}</div>
        <code>${esc(provStr)}</code>
      </div>`;
    }).join("");

    const bmMeta = SUMMARY.meta || {};
    const bmCardHtml = (bmMeta.benchmarkSummary || bmMeta.benchmarkDetails)
      ? `<div class="card">
        <div class="card-header">
          <div>
            <h2>Zakres benchmarku</h2>
            <div class="card-sub">
              ${bmMeta.benchmarkDate ? `<span class="pill">${esc(bmMeta.benchmarkDate)}</span> ` : ""}
              ${bmMeta.nightingaleCommit ? `<span class="pill mono">NGv3: ${esc(bmMeta.nightingaleCommit)}</span>` : ""}
            </div>
          </div>
        </div>
        ${bmMeta.benchmarkSummary ? `<p style="margin:0 0 8px 0;font-weight:600;line-height:1.5;">${esc(bmMeta.benchmarkSummary)}</p>` : ""}
        ${bmMeta.benchmarkDetails ? `<div class="muted" style="line-height:1.55;">${esc(bmMeta.benchmarkDetails).replace(/\n/g, "<br>")}</div>` : ""}
      </div>`
      : "";

    el.innerHTML = `
      ${bmCardHtml}
      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi-label">Łącznie partii</div>
          <div class="kpi-val">${fmt(totG)}</div>
          <div class="kpi-sub">Zestawienia: ${ps.length} · po audycie: ${audCount}${totalPairs > 0 ? ` · par: ${fmt(totalPairs)}` : ""}</div>
        </div>
        <div class="kpi accent-ng">
          <div class="kpi-label">Ogólny wynik NGv3</div>
          <div class="kpi-val">${fmt(overallPct, 1)}%</div>
          <div class="kpi-sub mono">W–P–R: ${totW}–${totL}–${totT}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">NWL23 (angielski)</div>
          <div class="kpi-val">${fmt(nwl.pct, 1)}%</div>
          <div class="kpi-sub mono">${nwl.w}–${nwl.l}–${nwl.t} (rywali: ${nwl.count}, partii: ${fmt(nwl.g)})</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">OSPS53 (polski)</div>
          <div class="kpi-val">${fmt(osps.pct, 1)}%</div>
          <div class="kpi-sub mono">${osps.w}–${osps.l}–${osps.t} (rywali: ${osps.count}, partii: ${fmt(osps.g)})</div>
        </div>
        <div class="kpi accent-warn">
          <div class="kpi-label">Binga ×9 (3S×3S)</div>
          <div class="kpi-val">${fmt(tot9x)}</div>
          <div class="kpi-sub">NGv3: ${tot9xNg} · Rywale: ${tot9xOpp}</div>
        </div>
        <div class="kpi accent-loss">
          <div class="kpi-label">Błędy końcówki</div>
          <div class="kpi-val">${audCount > 0 ? fmt(totMistNg + totMistOpp) : "—"}</div>
          <div class="kpi-sub">${audCount > 0 ? `NGv3: ${totMistNg} · Rywale: ${totMistOpp} (po audycie)` : "Oczekiwanie na audyt końcówek"}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Zbiorcza tabela wyników (${ps.length} zestawień${allPaired ? " · tryb par duplikatowych" : ""})</h2>
            <div class="card-sub">${anyPaired ? "Dla zestawień sparowanych (identyczny seed, odwrócony start) podano 95% PU i SE liczone <strong>po parach</strong> (redukcja wariancji rozdań), a kolumna <strong>Bilans par</strong> pokazuje wyniki NG 2–0 / Remis 1–1 / Rywal 2–0. " : "Skuteczność = (W + 0,5×R)/N z 95% przedziałem ufności Wilsona. "}Kolumny <strong>NG grał 1. / 2.</strong> pokazują podział według kolejności rozpoczęcia i różnicę 1. − 2. (pp) · Pary podano jako <span class="pill ng">NGv3</span> / <span class="pill opp">Rywal</span>.</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Zestawienie</th>
                <th scope="col" class="center">Audyt</th>
                <th scope="col" class="num">Wygrane % [95% PU]</th>
                <th scope="col" class="num">W–P–R</th>
                ${anyPaired ? '<th scope="col" class="num" title="NG 2–0 / Remis 1–1 / Rywal 2–0">Bilans par</th>' : ""}
                <th scope="col" class="num">NG grał 1.</th>
                <th scope="col" class="num">NG grał 2.</th>
                <th scope="col" class="num">Różn. 1.−2.</th>
                <th scope="col" class="num">Śr. NGv3</th>
                <th scope="col" class="num">Śr. rywal</th>
                <th scope="col" class="num">Różnica ± SE</th>
                <th scope="col" class="num">Binga</th>
                <th scope="col" class="num">Pominięte</th>
                <th scope="col" class="num">×9</th>
                <th scope="col" class="num">Blanki</th>
                <th scope="col" class="num">Bł. końc. (zm.)</th>
                <th scope="col" class="num">Śr. czas/partię</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h2>Odsetek wygranych z 95% przedziałem ufności</h2>
              <div class="card-sub">${anyPaired ? "Dla zestawień sparowanych: sparowany 95% PU (1,96×SE par); dla niesparowanych: przedział Wilsona." : "Przedział Wilsona dla każdego zestawienia;"} przerywana linia oznacza 50% (równowagę).</div>
            </div>
          </div>
          <div class="chart-box">${buildWinCiSvg(ps)}</div>
        </div>
        <div class="card">
          <div class="card-header">
            <div>
              <h2>Średnia różnica punktów (NGv3 − rywal)</h2>
              <div class="card-sub">Punkty na partię z wąsami ±1 SE${anyPaired ? " (SE par dla duplikatów)" : ""}; wartości dodatnie na korzyść NGv3.</div>
            </div>
          </div>
          <div class="chart-box">${buildSpreadSvg(ps)}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Szybka nawigacja po sekcjach</h2>
            <div class="card-sub">Raport został podzielony na lekkie strony offline — każda ładuje wyłącznie potrzebne dane.</div>
          </div>
        </div>
        <div class="quick-links">
          <a class="quick-card" href="nwl23.html"><strong>NWL23 (EN)</strong><span>Szczegółowe porównanie angielskie, rozkłady wyników i pary duplikatowe.</span></a>
          <a class="quick-card" href="osps53.html"><strong>OSPS53 (PL)</strong><span>Szczegółowe porównanie polskie, rozkłady wyników i pary duplikatowe.</span></a>
          <a class="quick-card" href="endgame.html"><strong>Audyt końcówek</strong><span>Dokładna weryfikacja ZeroWindowEndgameSolver i lista największych błędów.</span></a>
          <a class="quick-card" href="highlights.html"><strong>Najciekawsze zagrania</strong><span>Binga ×9, pominięte binga, rekordowe wyniki i najbardziej wyrównane partie.</span></a>
          <a class="quick-card" href="games.html"><strong>Przeglądarka partii</strong><span>Odtwarzacz planszy 15×15 z leniwym ładowaniem indeksów i paczek po 100 partii.</span></a>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Pochodzenie danych i metodologia</h2>
            <div class="card-sub">Nightingale V3 (<code>${esc(SUMMARY.meta.nightingaleCommit)}</code>) · OSPS53 (2 930 759 słów, <code>WordMaps=false</code>) · NWL23 (<code>WordMaps=read</code>) · MacondoZig v1.0.8 (BestBot / HastyBot / FastMlBot) · Quackle Championship Player + wytrenowane <code>superleaves</code> (EN i PL).</div>
          </div>
        </div>
        ${anyPaired ? `<div class="callout-note" style="margin-top:0;margin-bottom:12px;background:var(--ng-soft);border-color:var(--ng);"><strong>Metodologia duplikatów (sparowane rewanże):</strong> ${allPaired ? "1 000 losowych rozdań × 2 partie z odwróconym startem = 2 000 partii na parę (14 000 partii łącznie dla pełnego zestawu 7 par)." : "Wykryto pary duplikatowe (ten sam seed, odwrócony gracz rozpoczynający) dla części zestawień."} Każda para uśrednia wynik punktowy <code>(w₁ + w₂) / 2</code> oraz różnicę punktów <code>(s₁ + s₂) / 2</code>; 95% PU i SE są wyliczane po parach (eliminacja losowości doboru płytek i kolejności startu).</div>` : ""}
        <div class="prov-grid">${provCards}</div>
        <div class="callout-note">
          <strong>Uwaga o FastMlBot (wyłącznie NWL23):</strong> Model <code>FastMlBot</code> (<code>macondo-tf</code>) jest dostępny wyłącznie dla słownika <strong>NWL23</strong>. <code>macondo-zig</code> odrzuca model <code>macondo-tf</code> dla języka polskiego (<code>BadModel</code>: model oczekuje 85 płaszczyzn i 72 skalarów, podczas gdy polskie pozycje mają 103 i 84), a repozytorium <code>domino14/macondo-value-nets</code> zawiera tylko modele angielskie i hiszpańskie.
        </div>
        <div class="callout-note" style="margin-top:8px;">
          <strong>Uwaga o konfiguracji OSPS53 (<code>WordMaps=false</code>):</strong> W benchmarku dla słownika <strong>OSPS53</strong> silnik Nightingale V3 działa z opcją <code>WordMaps=false</code> (dla <strong>NWL23</strong>: <code>WordMaps=read</code>).
        </div>
      </div>
    `;
  }

  function buildWinCiSvg(ps) {
    const W = 580, rowH = 38, padL = 148, padR = 64, padT = 20, padB = 34;
    const H = padT + ps.length * rowH + padB;
    const chartW = W - padL - padR;
    const x = (pct) => padL + (Math.max(0, Math.min(100, pct)) / 100) * chartW;
    const ticks = [0, 25, 50, 75, 100];
    let g = ticks.map((t) => {
      const xx = x(t);
      const dash = t === 50 ? 'stroke-dasharray="4 4" stroke="var(--ink-muted)" stroke-width="1.4"' : 'stroke="var(--border)" stroke-width="1"';
      return `<line x1="${xx}" y1="${padT}" x2="${xx}" y2="${H - padB}" ${dash}/>
              <text x="${xx}" y="${H - padB + 16}" text-anchor="middle" fill="var(--ink-faint)" font-size="11">${t}%</text>`;
    }).join("");

    ps.forEach((p, i) => {
      const cy = padT + i * rowH + rowH / 2;
      const wp = p.paired ? p.paired.winPct : p.winPct;
      const lo = p.paired ? p.paired.ciLo : p.ciLo;
      const hi = p.paired ? p.paired.ciHi : p.ciHi;
      const color = p.oppKey === "fastmlbot" ? "var(--fastml)" : (wp >= 50 ? "var(--win)" : "var(--loss)");
      g += `<text x="${padL - 10}" y="${cy + 4}" text-anchor="end" fill="var(--ink)" font-size="12" font-weight="600">${esc(p.lexicon)} · ${esc(p.oppLabel)}</text>
            <line x1="${x(lo)}" y1="${cy}" x2="${x(hi)}" y2="${cy}" stroke="${color}" stroke-width="3" stroke-linecap="round"/>
            <line x1="${x(lo)}" y1="${cy - 6}" x2="${x(lo)}" y2="${cy + 6}" stroke="${color}" stroke-width="2"/>
            <line x1="${x(hi)}" y1="${cy - 6}" x2="${x(hi)}" y2="${cy + 6}" stroke="${color}" stroke-width="2"/>
            <circle cx="${x(wp)}" cy="${cy}" r="5.5" fill="${color}" stroke="var(--surface)" stroke-width="1.5">
              <title>${esc(p.lexicon)} vs ${esc(p.oppLabel)}: ${fmt(wp, 1)}% [${fmt(lo, 1)}–${fmt(hi, 1)}%]${p.paired ? " (sparowane)" : ""}</title>
            </circle>
            <text x="${W - padR + 8}" y="${cy + 4}" fill="var(--ink-muted)" font-size="11.5" font-weight="600">${fmt(wp, 1)}%</text>`;
    });

    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Odsetek wygranych z 95-procentowym przedziałem ufności dla ${ps.length} zestawień">
      <title>Odsetek wygranych NGv3 z 95% PU</title>
      ${g}
    </svg>`;
  }

  function buildSpreadSvg(ps) {
    const W = 580, rowH = 38, padL = 148, padR = 72, padT = 20, padB = 34;
    const H = padT + ps.length * rowH + padB;
    const chartW = W - padL - padR;
    let maxAbs = 20;
    for (const p of ps) {
      const m = p.paired ? p.paired.avgSpread : p.spread.mean;
      const se = p.paired ? p.paired.seSpread : p.spread.se;
      maxAbs = Math.max(maxAbs, Math.abs(m) + se + 5);
    }
    const bound = Math.ceil(maxAbs / 10) * 10;
    const x = (v) => padL + ((v + bound) / (2 * bound)) * chartW;
    const ticks = [-bound, -bound / 2, 0, bound / 2, bound];
    let g = ticks.map((t) => {
      const xx = x(t);
      const isZero = t === 0;
      return `<line x1="${xx}" y1="${padT}" x2="${xx}" y2="${H - padB}" stroke="${isZero ? "var(--ink-muted)" : "var(--border)"}" stroke-width="${isZero ? 1.5 : 1}"/>
              <text x="${xx}" y="${H - padB + 16}" text-anchor="middle" fill="var(--ink-faint)" font-size="11">${t > 0 ? "+" : ""}${Math.round(t)}</text>`;
    }).join("");

    ps.forEach((p, i) => {
      const cy = padT + i * rowH + rowH / 2;
      const m = p.paired ? p.paired.avgSpread : p.spread.mean;
      const se = p.paired ? p.paired.seSpread : p.spread.se;
      const x0 = x(0);
      const xm = x(m);
      const bx = Math.min(x0, xm);
      const bw = Math.max(2, Math.abs(xm - x0));
      const color = p.oppKey === "fastmlbot" ? "var(--fastml)" : (m >= 0 ? "var(--ng)" : "var(--opp)");
      g += `<text x="${padL - 10}" y="${cy + 4}" text-anchor="end" fill="var(--ink)" font-size="12" font-weight="600">${esc(p.lexicon)} · ${esc(p.oppLabel)}</text>
            <rect x="${bx}" y="${cy - 9}" width="${bw}" height="18" rx="3" fill="${color}" opacity="0.85">
              <title>${esc(p.lexicon)} vs ${esc(p.oppLabel)}: ${fmtSigned(m, 1)} ± ${fmt(se, 1)}${p.paired ? " (sparowane)" : ""}</title>
            </rect>
            <line x1="${x(m - se)}" y1="${cy}" x2="${x(m + se)}" y2="${cy}" stroke="var(--ink)" stroke-width="1.6"/>
            <line x1="${x(m - se)}" y1="${cy - 4}" x2="${x(m - se)}" y2="${cy + 4}" stroke="var(--ink)" stroke-width="1.4"/>
            <line x1="${x(m + se)}" y1="${cy - 4}" x2="${x(m + se)}" y2="${cy + 4}" stroke="var(--ink)" stroke-width="1.4"/>
            <text x="${W - padR + 8}" y="${cy + 4}" fill="${m >= 0 ? "var(--win)" : "var(--loss)"}" font-size="11.5" font-weight="700">${fmtSigned(m, 1)}</text>`;
    });

    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Średnia różnica punktów NGv3 minus rywal z błędem standardowym">
      <title>Średnia różnica punktów (NGv3 − rywal)</title>
      ${g}
    </svg>`;
  }

  // ===================== PER-LEXICON PAGE =====================
  function renderLexiconPage(lexicon) {
    const el = document.getElementById("page-root");
    const lp = SUMMARY.pairings.filter((p) => p.lexicon === lexicon);
    if (lp.length === 0) {
      el.innerHTML = `<div class="card"><div class="empty-state">Brak danych dla słownika ${esc(lexicon)}.</div></div>`;
      return;
    }

    const headCols = lp.map((p) => {
      const mlTag = p.oppKey === "fastmlbot" ? ' <span class="pill fastml">ML</span>' : "";
      return `<th scope="col" colspan="2" class="center">${esc(p.oppLabel)}${mlTag} ${p.audited ? '<span class="pill ok">Audyt</span>' : '<span class="pill warn">Surowe</span>'}</th>`;
    }).join("");
    const subCols = lp.map(() =>
      `<th scope="col" class="num"><span class="pill ng">NGv3</span></th><th scope="col" class="num"><span class="pill opp">Rywal</span></th>`
    ).join("");

    const metricRow = (label, fn, isGroup = false) => {
      if (isGroup) return `<tr class="group-row"><td colspan="${1 + lp.length * 2}">${esc(label)}</td></tr>`;
      const cells = lp.map((p) => {
        const [a, b] = fn(p);
        return `<td class="num">${a}</td><td class="num">${b}</td>`;
      }).join("");
      return `<tr><th scope="row" style="text-align:left;font-weight:600;">${esc(label)}</th>${cells}</tr>`;
    };

    const spanRow = (label, fn) => {
      const cells = lp.map((p) => `<td colspan="2" class="center">${fn(p)}</td>`).join("");
      return `<tr><th scope="row" style="text-align:left;font-weight:600;">${esc(label)}</th>${cells}</tr>`;
    };

    const tableHtml = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col" rowspan="2" style="vertical-align:bottom;">Metryka</th>
              ${headCols}
            </tr>
            <tr>${subCols}</tr>
          </thead>
          <tbody>
            ${metricRow("Wyniki i punktacja", null, true)}
            ${spanRow("Wygrane % [95% PU] · W–P–R", (p) => `<strong>${fmt(p.winPct, 1)}%</strong> <span class="faint">[${fmt(p.ciLo, 1)}–${fmt(p.ciHi, 1)}]</span> · <span class="mono">${p.w}–${p.l}–${p.t}</span>`)}
            ${metricRow("Średni wynik (SD)", (p) => [
              `<strong>${fmt(p.ngScore.mean, 1)}</strong> <span class="faint">(${fmt(p.ngScore.sd, 1)})</span>`,
              `<strong>${fmt(p.oppScore.mean, 1)}</strong> <span class="faint">(${fmt(p.oppScore.sd, 1)})</span>`,
            ])}
            ${spanRow("Różnica średnich (NGv3 − Rywal ± SE)", (p) => `<span class="${p.spread.mean >= 0 ? "pos" : "neg"}">${fmtSigned(p.spread.mean, 1)}</span> <span class="faint">±${fmt(p.spread.se, 1)}</span>`)}
            ${metricRow("Śr. wynik przed końcówką", (p) => [fmt(p.ngPreEgAvg, 1), fmt(p.oppPreEgAvg, 1)])}
            ${metricRow("Śr. przyrost w końcówce (koniec − przed)", (p) => [fmtSigned(p.ngEgDeltaAvg, 1), fmtSigned(p.oppEgDeltaAvg, 1)])}
            ${metricRow("Binga i blanki", null, true)}
            ${metricRow("Zagrane binga (śr./partię)", (p) => [
              `${fmt(p.ng.bingos)} <span class="faint">(${fmt(p.ng.bingosPerGame, 2)})</span>`,
              `${fmt(p.opp.bingos)} <span class="faint">(${fmt(p.opp.bingosPerGame, 2)})</span>`,
            ])}
            ${metricRow("Pominięte binga (śr./partię)", (p) => [
              `${fmt(p.ng.omitted)} <span class="faint">(${fmt(p.ng.omittedPerGame, 2)})</span>`,
              `${fmt(p.opp.omitted)} <span class="faint">(${fmt(p.opp.omittedPerGame, 2)})</span>`,
            ])}
            ${metricRow("% pominiętych okazji do binga", (p) => [
              `${fmt(p.ng.omittedPct, 1)}% <span class="faint">(${p.ng.omitted}/${p.ng.bingoOpps})</span>`,
              `${fmt(p.opp.omittedPct, 1)}% <span class="faint">(${p.opp.omitted}/${p.opp.bingoOpps})</span>`,
            ])}
            ${metricRow("Binga ×9 (podwójna 3S)", (p) => [fmt(p.ng.bingos9x), fmt(p.opp.bingos9x)])}
            ${metricRow("Otrzymane blanki (śr./partię)", (p) => [
              `${fmt(p.ng.blanks)} <span class="faint">(${fmt(p.ng.blanksPerGame, 2)})</span>`,
              `${fmt(p.opp.blanks)} <span class="faint">(${fmt(p.opp.blanksPerGame, 2)})</span>`,
            ])}
            ${metricRow("Wymiany / Pasy", (p) => [
              `<span class="mono">${p.ng.exchanges} / ${p.ng.passes}</span>`,
              `<span class="mono">${p.opp.exchanges} / ${p.opp.passes}</span>`,
            ])}
            ${metricRow("Audyt końcówek (ZeroWindowEndgameSolver)", null, true)}
            ${metricRow("Odsetek dokładnie rozwiązanych (%)", (p) => p.audited ? [
              `${fmt(p.ng.egExactPct, 1)}% <span class="faint">(${p.ng.egExact}/${p.ng.egTurns})</span>`,
              `${fmt(p.opp.egExactPct, 1)}% <span class="faint">(${p.opp.egExact}/${p.opp.egTurns})</span>`,
            ] : ['<span class="faint">—</span>', '<span class="faint">—</span>'])}
            ${metricRow("Tury z błędem (% dokładnych)", (p) => p.audited ? [
              `${fmt(p.ng.egMistakes)} <span class="faint">(${fmt(p.ng.egMistakePct, 1)}%)</span>`,
              `${fmt(p.opp.egMistakes)} <span class="faint">(${fmt(p.opp.egMistakePct, 1)}%)</span>`,
            ] : ['<span class="faint">—</span>', '<span class="faint">—</span>'])}
            ${metricRow("Błędy / partię", (p) => p.audited ? [
              fmt(p.ng.egMistakesPerGame, 2),
              fmt(p.opp.egMistakesPerGame, 2),
            ] : ['<span class="faint">—</span>', '<span class="faint">—</span>'])}
            ${metricRow("Łączna strata pkt (śr./błąd)", (p) => p.audited ? [
              `${fmt(p.ng.egSpreadLost)} <span class="faint">(${fmt(p.ng.egAvgLossPerMistake, 1)})</span>`,
              `${fmt(p.opp.egSpreadLost)} <span class="faint">(${fmt(p.opp.egAvgLossPerMistake, 1)})</span>`,
            ] : ['<span class="faint">—</span>', '<span class="faint">—</span>'])}
            ${metricRow("Przegrane wygranej (zmiana wyniku)", (p) => p.audited ? [
              p.ng.egWinFlips > 0 ? `<span class="neg">${p.ng.egWinFlips}</span>` : "0",
              p.opp.egWinFlips > 0 ? `<span class="neg">${p.opp.egWinFlips}</span>` : "0",
            ] : ['<span class="faint">—</span>', '<span class="faint">—</span>'])}
            ${metricRow("Czas", null, true)}
            ${metricRow("Śr. czas silnika / partię", (p) => [
              `<span class="mono">${fmt(p.ngAvgSec, 2)} s</span>`,
              `<span class="mono">${fmt(p.oppAvgSec, 2)} s</span>`,
            ])}
          </tbody>
        </table>
      </div>`;

    const fmtFmRow = (labelHtml, a, b, isTotal = false) => {
      const delta = (a.n && b.n) ? (a.winPct - b.winPct) : null;
      const dHtml = delta !== null
        ? `<span class="${delta >= 0 ? "pos" : "neg"}">${fmtSigned(delta, 1)} pp</span>`
        : '<span class="faint">—</span>';
      const cell = (s) => {
        if (!s || !s.n) return '<td class="num faint">—</td><td class="num faint">—</td>';
        return `<td class="num"><strong>${fmt(s.winPct, 1)}%</strong> <span class="faint">[${fmt(s.ciLo, 1)}–${fmt(s.ciHi, 1)}]</span><div class="faint mono" style="font-size:0.72rem;">${s.w}–${s.l}–${s.t} (${s.n}g)</div></td>
                <td class="num ${s.avgSpread >= 0 ? "pos" : "neg"}">${fmtSigned(s.avgSpread, 1)} <span class="faint">±${fmt(s.seSpread, 1)}</span></td>`;
      };
      return `<tr${isTotal ? ' class="total-row"' : ""}>
        <th scope="row" style="text-align:left;white-space:nowrap;">${labelHtml}</th>
        ${cell(a)}
        ${cell(b)}
        <td class="num mono">${dHtml}</td>
      </tr>`;
    };
    const lexFm = (SUMMARY.lexiconFirstMover && SUMMARY.lexiconFirstMover[lexicon]) || null;
    const fmRows = lp.map((p) => {
      const mlTag = p.oppKey === "fastmlbot" ? ' <span class="pill fastml">ML</span>' : "";
      return fmtFmRow(`${esc(p.oppLabel)}${mlTag}`, p.firstMover.ngFirst, p.firstMover.oppFirst, false);
    }).join("") + (lexFm ? fmtFmRow(`Łącznie ${esc(lexicon)} (${lp.length} rywali)`, lexFm.ngFirst, lexFm.oppFirst, true) : "");

    const fmAggregateCards = lexFm ? `
      <div class="kpi-grid" style="margin-bottom:12px;">
        <div class="kpi accent-ng">
          <div class="kpi-label">${esc(lexicon)} · NG grał 1.</div>
          <div class="kpi-val">${fmt(lexFm.ngFirst.winPct, 1)}%</div>
          <div class="kpi-sub mono">W–P–R: ${lexFm.ngFirst.w}–${lexFm.ngFirst.l}–${lexFm.ngFirst.t} · 95% PU [${fmt(lexFm.ngFirst.ciLo, 1)}–${fmt(lexFm.ngFirst.ciHi, 1)}%] · Różn. ${fmtSigned(lexFm.ngFirst.avgSpread, 1)}±${fmt(lexFm.ngFirst.seSpread, 1)}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">${esc(lexicon)} · NG grał 2.</div>
          <div class="kpi-val">${fmt(lexFm.oppFirst.winPct, 1)}%</div>
          <div class="kpi-sub mono">W–P–R: ${lexFm.oppFirst.w}–${lexFm.oppFirst.l}–${lexFm.oppFirst.t} · 95% PU [${fmt(lexFm.oppFirst.ciLo, 1)}–${fmt(lexFm.oppFirst.ciHi, 1)}%] · Różn. ${fmtSigned(lexFm.oppFirst.avgSpread, 1)}±${fmt(lexFm.oppFirst.seSpread, 1)}</div>
        </div>
        <div class="kpi">
          <div class="kpi-label">Różnica 1. − 2. (przewaga startu)</div>
          <div class="kpi-val ${lexFm.ngFirst.winPct - lexFm.oppFirst.winPct >= 0 ? "pos" : "neg"}">${fmtSigned(lexFm.ngFirst.winPct - lexFm.oppFirst.winPct, 1)} pp</div>
          <div class="kpi-sub mono">Różnica Δ pkt: ${fmtSigned(lexFm.ngFirst.avgSpread - lexFm.oppFirst.avgSpread, 1)} pkt</div>
        </div>
      </div>` : "";

    const bdRows = [-2, -1, 0, 1, 2].map((d) => {
      const label = d > 0 ? `+${d} ${d === 1 ? "blank" : "blanki"}` : d < 0 ? `${d} ${d === -1 ? "blank" : "blanki"}` : "0 (po równo)";
      const cells = lp.map((p) => {
        const s = p.blankDiff[String(d)];
        if (!s || s.n === 0) return `<td class="num faint">—</td>`;
        return `<td class="num"><strong>${fmt(s.winPct, 0)}%</strong> <span class="faint">(${s.n} partii, ${fmtSigned(s.avgSpread, 0)})</span></td>`;
      }).join("");
      return `<tr><th scope="row" style="text-align:left;">${label}</th>${cells}</tr>`;
    }).join("");

    const histCards = lp.map((p) => `
      <div class="card">
        <h3>${esc(lexicon)} vs ${esc(p.oppLabel)} — Rozkład wyników</h3>
        <div class="chart-box">${buildHistSvg(p.scoreHist)}</div>
        <div class="chart-legend">
          <span class="legend-item"><span class="swatch" style="background:var(--ng);"></span>NGv3 (śr. ${fmt(p.ngScore.mean, 1)})</span>
          <span class="legend-item"><span class="swatch" style="background:var(--opp);"></span>${esc(p.oppLabel)} (śr. ${fmt(p.oppScore.mean, 1)})</span>
        </div>
      </div>`).join("");

    const lexPaired = (SUMMARY.lexiconPaired && SUMMARY.lexiconPaired[lexicon]) || null;
    const anyLexPaired = lp.some((p) => !!p.paired);
    const pairedCardHtml = anyLexPaired ? (() => {
      const prRow = (labelHtml, pr, isTotal = false) => {
        if (!pr) return `<tr><th scope="row" style="text-align:left;">${labelHtml}</th><td colspan="6" class="center faint">Zestawienie niesparowane</td></tr>`;
        const extra = (pr.ng15 || pr.opp15) ? `<div class="faint" style="font-size:0.7rem;">(1,5–0,5: ${pr.ng15} / ${pr.opp15})</div>` : "";
        return `<tr${isTotal ? ' class="total-row"' : ""}>
          <th scope="row" style="text-align:left;white-space:nowrap;">${labelHtml}</th>
          <td class="num mono">${fmt(pr.pairs)}</td>
          <td class="num mono pos">${fmt(pr.ng20)}</td>
          <td class="num mono">${fmt(pr.tied)}${extra}</td>
          <td class="num mono neg">${fmt(pr.opp20)}</td>
          <td class="num"><strong>${fmt(pr.winPct, 1)}%</strong> <span class="faint">[${fmt(pr.ciLo, 1)}–${fmt(pr.ciHi, 1)}]</span></td>
          <td class="num ${pr.avgSpread >= 0 ? "pos" : "neg"}">${fmtSigned(pr.avgSpread, 1)} <span class="faint">±${fmt(pr.seSpread, 1)}</span></td>
        </tr>`;
      };
      const prRows = lp.map((p) => {
        const mlTag = p.oppKey === "fastmlbot" ? ' <span class="pill fastml">ML</span>' : "";
        return prRow(`${esc(p.oppLabel)}${mlTag}`, p.paired, false);
      }).join("") + (lexPaired ? prRow(`Łącznie ${esc(lexicon)} (sparowane pary)`, lexPaired, true) : "");
      return `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>${esc(lexicon)} · Wyniki w parach duplikatowych (odwrócony start)</h2>
            <div class="card-sub">Każde rozdanie (seed) rozgrywane dwukrotnie z zamianą kolejności rozpoczęcia. <strong>Remis 1–1</strong> obejmuje zarówno 1W+1P, jak i 2R; przedział 95% PU i SE liczone po parach (<code>1,96 × SD / √N<sub>par</sub></code>).</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Rywal</th>
                <th scope="col" class="num">Liczba par</th>
                <th scope="col" class="num">NG 2–0</th>
                <th scope="col" class="num">Remis 1–1</th>
                <th scope="col" class="num">Przeciwnik 2–0</th>
                <th scope="col" class="num">Skuteczność % [spar. 95% PU]</th>
                <th scope="col" class="num">Śr. różnica ± spar. SE</th>
              </tr>
            </thead>
            <tbody>${prRows}</tbody>
          </table>
        </div>
      </div>`;
    })() : "";

    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>${esc(lexicon)} — szczegółowe porównanie NGv3 z rywalami</h2>
            <div class="card-sub">Pełne zestawienie dla słownika ${esc(lexicon === "OSPS53" ? "polskiego OSPS53 (WordMaps=false)" : "angielskiego NWL23 (WordMaps=read)")}: binga, strategicznie pominięte binga, binga ×9, blanki oraz dokładny audyt końcówek.</div>
          </div>
        </div>
        ${tableHtml}
      </div>

      ${pairedCardHtml}

      <div class="card">
        <div class="card-header">
          <div>
            <h2>${esc(lexicon)} · Podział skuteczności: NG grał 1. vs NG grał 2.</h2>
            <div class="card-sub">Skuteczność = (W + 0,5×R)/N z 95% PU Wilsona, średnią różnicą punktów (NGv3 − Rywal ± SE) oraz różnicą 1. − 2. (pp) dla każdego rywala i łącznie dla całego słownika ${esc(lexicon)}.</div>
          </div>
        </div>
        ${fmAggregateCards}
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col" rowspan="2">Rywal</th>
                <th scope="col" colspan="2" class="center">NG grał 1. (rozpoczynał)</th>
                <th scope="col" colspan="2" class="center">NG grał 2. (rywal zaczynał)</th>
                <th scope="col" rowspan="2" class="num" style="vertical-align:bottom;">Różn. 1.−2.</th>
              </tr>
              <tr>
                <th scope="col" class="num">Wygr. % [95% PU] / W–P–R</th>
                <th scope="col" class="num">Różnica ± SE</th>
                <th scope="col" class="num">Wygr. % [95% PU] / W–P–R</th>
                <th scope="col" class="num">Różnica ± SE</th>
              </tr>
            </thead>
            <tbody>${fmRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3>Skuteczność według różnicy blanków (NGv3 − rywal)</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Różnica blanków</th>
                ${lp.map((p) => `<th scope="col" class="num">${esc(p.oppLabel)}</th>`).join("")}
              </tr>
            </thead>
            <tbody>${bdRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Rozkład różnicy punktów: przed końcówką vs końcówka</h2>
            <div class="card-sub">Średnia przewaga NGv3 − rywal wypracowana przed opróżnieniem worka oraz w samej końcówce (worek = 0).</div>
          </div>
        </div>
        <div class="chart-box">${buildPhaseDeltaSvg(lp)}</div>
      </div>

      <div class="grid-auto">${histCards}</div>
    `;
  }

  function buildHistSvg(h) {
    const bins = h.ng.length;
    if (bins === 0) return '<div class="empty-state">Brak wyników</div>';
    const W = 400, H = 190, padL = 32, padR = 10, padT = 14, padB = 28;
    const cw = W - padL - padR, ch = H - padT - padB;
    const maxC = Math.max(1, ...h.ng, ...h.opp);
    const bw = cw / bins;
    const y = (v) => padT + ch - (v / maxC) * ch;
    let body = `<line x1="${padL}" y1="${padT + ch}" x2="${W - padR}" y2="${padT + ch}" stroke="var(--border-strong)"/>
                <text x="${padL - 5}" y="${padT + 9}" text-anchor="end" fill="var(--ink-faint)" font-size="10">${maxC}</text>
                <text x="${padL - 5}" y="${padT + ch}" text-anchor="end" fill="var(--ink-faint)" font-size="10">0</text>`;
    for (let i = 0; i < bins; i++) {
      const x0 = padL + i * bw;
      const nh = (h.ng[i] / maxC) * ch;
      const oh = (h.opp[i] / maxC) * ch;
      body += `<rect x="${x0 + 1}" y="${y(h.ng[i])}" width="${Math.max(1, bw * 0.48)}" height="${nh}" fill="var(--ng)" opacity="0.72">
                 <title>NGv3 ${h.min + i * h.step}–${h.min + (i + 1) * h.step - 1}: ${h.ng[i]}</title>
               </rect>
               <rect x="${x0 + bw * 0.5}" y="${y(h.opp[i])}" width="${Math.max(1, bw * 0.48)}" height="${oh}" fill="var(--opp)" opacity="0.72">
                 <title>Rywal ${h.min + i * h.step}–${h.min + (i + 1) * h.step - 1}: ${h.opp[i]}</title>
               </rect>`;
      if (bins <= 10 || i % Math.ceil(bins / 6) === 0 || i === bins - 1) {
        body += `<text x="${x0 + bw / 2}" y="${H - 8}" text-anchor="middle" fill="var(--ink-faint)" font-size="9.5">${h.min + i * h.step}</text>`;
      }
    }
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Histogram rozkładu wyników NGv3 i rywala"><title>Rozkład wyników</title>${body}</svg>`;
  }

  function buildPhaseDeltaSvg(lp) {
    const W = 720, rowH = 44, padL = 120, padR = 90, padT = 18, padB = 34;
    const H = padT + lp.length * rowH + padB;
    const cw = W - padL - padR;
    let maxAbs = 15;
    for (const p of lp) {
      maxAbs = Math.max(maxAbs, Math.abs(p.preEgDiffAvg) + 5, Math.abs(p.egDeltaDiffAvg) + 5);
    }
    const bound = Math.ceil(maxAbs / 10) * 10;
    const x = (v) => padL + ((v + bound) / (2 * bound)) * cw;
    let g = [-bound, -bound / 2, 0, bound / 2, bound].map((t) =>
      `<line x1="${x(t)}" y1="${padT}" x2="${x(t)}" y2="${H - padB}" stroke="${t === 0 ? "var(--ink-muted)" : "var(--border)"}" stroke-width="${t === 0 ? 1.4 : 1}"/>
       <text x="${x(t)}" y="${H - padB + 16}" text-anchor="middle" fill="var(--ink-faint)" font-size="11">${t > 0 ? "+" : ""}${Math.round(t)}</text>`
    ).join("");
    lp.forEach((p, i) => {
      const cy = padT + i * rowH + rowH / 2;
      const bar = (val, dy, color, lbl) => {
        const x0 = x(0), xv = x(val);
        return `<rect x="${Math.min(x0, xv)}" y="${cy + dy}" width="${Math.max(2, Math.abs(xv - x0))}" height="12" rx="2.5" fill="${color}">
                  <title>${esc(p.oppLabel)} ${lbl}: ${fmtSigned(val, 1)} pkt</title>
                </rect>`;
      };
      g += `<text x="${padL - 10}" y="${cy + 4}" text-anchor="end" fill="var(--ink)" font-size="12" font-weight="600">${esc(p.oppLabel)}</text>
            ${bar(p.preEgDiffAvg, -14, "var(--ng)", "Przed końcówką")}
            ${bar(p.egDeltaDiffAvg, 2, "var(--win)", "Końcówka")}
            <text x="${W - padR + 8}" y="${cy - 4}" fill="var(--ng-ink)" font-size="10.5" font-weight="600">Przed: ${fmtSigned(p.preEgDiffAvg, 1)}</text>
            <text x="${W - padR + 8}" y="${cy + 11}" fill="var(--win)" font-size="10.5" font-weight="600">Końc.: ${fmtSigned(p.egDeltaDiffAvg, 1)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Porównanie różnicy punktów przed końcówką i w końcówce">
      <title>Różnica punktów: przed końcówką vs końcówka</title>${g}</svg>
      <div class="chart-legend">
        <span class="legend-item"><span class="swatch" style="background:var(--ng);"></span>Przed końcówką (NGv3 − rywal przy worku &gt; 0)</span>
        <span class="legend-item"><span class="swatch" style="background:var(--win);"></span>Końcówka (NGv3 − rywal przy worku = 0)</span>
      </div>`;
  }

  // ===================== ENDGAME AUDIT PAGE =====================
  function renderEndgamePage() {
    const el = document.getElementById("page-root");
    const ps = SUMMARY.pairings;
    const anyAud = ps.some((p) => p.audited);

    const summaryRows = ps.map((p) => {
      if (!p.audited) {
        return `<tr>
          <th scope="row" style="text-align:left;">${esc(p.lexicon)} vs ${esc(p.oppLabel)}</th>
          <td colspan="9" class="center faint">Jeszcze bez audytu — surowe logi</td>
        </tr>`;
      }
      const mk = (side, d) => `<tr>
        <th scope="row" style="text-align:left;">${esc(p.lexicon)} vs ${esc(p.oppLabel)} · <span class="pill ${side === "NGv3" ? "ng" : "opp"}">${side}</span></th>
        <td class="num">${fmt(d.egExact)} / ${fmt(d.egTurns)}</td>
        <td class="num"><strong>${fmt(d.egExactPct, 1)}%</strong></td>
        <td class="num">${fmt(d.egMistakes)}</td>
        <td class="num">${fmt(d.egMistakePct, 1)}%</td>
        <td class="num">${fmt(d.egAvgLossPerMistake, 1)}</td>
        <td class="num">${fmt(d.egAvgLossPerExact, 2)}</td>
        <td class="num">${fmt(d.egSpreadLost)}</td>
        <td class="num">${d.egWinFlips > 0 ? `<span class="neg">${d.egWinFlips}</span>` : "0"}</td>
        <td class="num mono">${fmt(d.egAvgSolveMs, 0)} ms</td>
      </tr>`;
      return mk("NGv3", p.ng) + mk(p.oppLabel, p.opp);
    }).join("");

    const ngSev = {}, oppSev = {};
    for (const k of SEV_ORDER) { ngSev[k] = 0; oppSev[k] = 0; }
    for (const p of ps) {
      if (!p.audited) continue;
      for (const k of SEV_ORDER) {
        ngSev[k] += p.ng.egSev[k] || 0;
        oppSev[k] += p.opp.egSev[k] || 0;
      }
    }

    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Podsumowanie dokładnego audytu końcówek (ZeroWindowEndgameSolver)</h2>
            <div class="card-sub">${anyAud ? "Dokładna weryfikacja od końca dla wszystkich tur przy pustym worku (worek = 0). Statystyki błędów obejmują wyłącznie pozycje rozwiązane dokładnie." : "W tym uruchomieniu nie wykryto jeszcze plików po audycie."}</div>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Zestawienie · Strona</th>
                <th scope="col" class="num">Dokładne / Tury</th>
                <th scope="col" class="num">Dokładne %</th>
                <th scope="col" class="num">Błędy</th>
                <th scope="col" class="num">Błędy %</th>
                <th scope="col" class="num">Śr. strata/błąd</th>
                <th scope="col" class="num">Śr. strata/dokł.</th>
                <th scope="col" class="num">Łączna strata</th>
                <th scope="col" class="num">Zmiany wyniku</th>
                <th scope="col" class="num">Śr. czas</th>
              </tr>
            </thead>
            <tbody>${summaryRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Rozkład wielkości błędów w końcówce</h2>
            <div class="card-sub">Strata punktów w turach rozwiązanych dokładnie — porównanie NGv3 z wszystkimi rywalami.</div>
          </div>
        </div>
        <div class="chart-box">${buildSeveritySvg(ngSev, oppSev)}</div>
        <div class="chart-legend">
          <span class="legend-item"><span class="swatch" style="background:var(--ng);"></span>NGv3</span>
          <span class="legend-item"><span class="swatch" style="background:var(--opp);"></span>Rywale</span>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2>Największe błędy w końcówce i przegrane wygranej</h2>
            <div class="card-sub">Kliknij <strong>Podgląd ruchu</strong>, aby przejść od razu do dokładnej partii i tury w Przeglądarce partii.</div>
          </div>
        </div>
        <div class="filter-bar">
          <label class="field">Zestawienie
            <select id="eg-f-pairing">
              <option value="all">Wszystkie zestawienia</option>
              ${ps.map((p) => `<option value="${esc(p.id)}">${esc(p.lexicon)} vs ${esc(p.oppLabel)}</option>`).join("")}
            </select>
          </label>
          <label class="field">Strona
            <select id="eg-f-side">
              <option value="all">Obie strony</option>
              <option value="NG">Tylko NGv3</option>
              <option value="OPP">Tylko rywale</option>
            </select>
          </label>
          <label class="field">Min. strata (pkt)
            <input type="number" id="eg-f-minloss" min="0" value="0" style="width:90px;">
          </label>
          <label class="field">Sortuj według
            <select id="eg-f-sort">
              <option value="loss_desc">Strata pkt (największa)</option>
              <option value="loss_asc">Strata pkt (najmniejsza)</option>
              <option value="flip_desc">Najpierw zmiany wyniku</option>
              <option value="ms_desc">Czas obliczeń (najdłuższy)</option>
              <option value="g_asc">Nr partii rosnąco</option>
            </select>
          </label>
          <div class="check-group">
            <label class="check-label"><input type="checkbox" id="eg-f-flips"> Tylko zmiany wyniku</label>
          </div>
        </div>
        <div id="eg-mistakes-wrap"></div>
      </div>
    `;

    document.getElementById("eg-f-pairing").addEventListener("change", (e) => { STATE.egFilterPairing = e.target.value; renderEgMistakesTable(); });
    document.getElementById("eg-f-side").addEventListener("change", (e) => { STATE.egFilterSide = e.target.value; renderEgMistakesTable(); });
    document.getElementById("eg-f-minloss").addEventListener("input", (e) => { STATE.egMinLoss = parseInt(e.target.value || "0", 10) || 0; renderEgMistakesTable(); });
    document.getElementById("eg-f-sort").addEventListener("change", (e) => {
      const [k, dir] = e.target.value.split("_");
      STATE.egSortKey = k;
      STATE.egSortDir = dir === "asc" ? 1 : -1;
      renderEgMistakesTable();
    });
    document.getElementById("eg-f-flips").addEventListener("change", (e) => { STATE.egFilterFlipsOnly = e.target.checked; renderEgMistakesTable(); });
    renderEgMistakesTable();
  }

  function renderEgMistakesTable() {
    const wrap = document.getElementById("eg-mistakes-wrap");
    if (!wrap) return;
    if (!ENDGAME_TOP) {
      wrap.innerHTML = `<div class="loading-bar">Ładowanie listy błędów końcówki…</div>`;
      return;
    }
    let rows = decodeEgRows(ENDGAME_TOP);
    if (STATE.egFilterPairing !== "all") rows = rows.filter((r) => r.p === STATE.egFilterPairing);
    if (STATE.egFilterSide !== "all") rows = rows.filter((r) => r.side === STATE.egFilterSide);
    if (STATE.egFilterFlipsOnly) rows = rows.filter((r) => r.flip);
    if (STATE.egMinLoss > 0) rows = rows.filter((r) => r.loss >= STATE.egMinLoss);

    rows.sort((a, b) => {
      const k = STATE.egSortKey;
      const d = STATE.egSortDir;
      if (k === "loss") return d * (a.loss - b.loss) || ((b.flip ? 1 : 0) - (a.flip ? 1 : 0));
      if (k === "flip") return d * ((a.flip ? 1 : 0) - (b.flip ? 1 : 0)) || (b.loss - a.loss);
      return d * ((a[k] || 0) - (b[k] || 0));
    });

    if (rows.length === 0) {
      wrap.innerHTML = `<div class="empty-state">Brak błędów końcówki spełniających wybrane filtry.</div>`;
      return;
    }

    const body = rows.map((r) => `<tr>
      <td>${esc(r.lex)} vs ${esc(r.opp)}</td>
      <td class="mono">#${r.g} T${r.tn}</td>
      <td><span class="pill ${r.side === "NG" ? "ng" : "opp"}">${r.side === "NG" ? "NGv3" : esc(r.opp)}</span></td>
      <td class="mono">${esc(oppRoleWord(r.actual))}</td>
      <td class="mono" style="color:var(--win);font-weight:700;">${esc(oppRoleWord(r.opt))}</td>
      <td class="num mono">${fmtSigned(r.optSp, 0)} → ${fmtSigned(r.actSp, 0)}</td>
      <td class="num"><strong class="neg">−${r.loss}</strong> ${r.flip ? '<span class="badge badge-fl">ZMIANA WYNIKU</span>' : ""}</td>
      <td class="num mono faint">${fmt(r.ms)} ms</td>
      <td class="center"><a class="btn btn-sm" href="${esc(inspectHref(r.p, r.g, r.ti + 1))}">Podgląd ruchu</a></td>
    </tr>`).join("");

    wrap.innerHTML = `<div class="table-wrap"><table>
      <thead><tr>
        <th scope="col">Zestawienie</th>
        <th scope="col">Partia / Tura</th>
        <th scope="col">Strona</th>
        <th scope="col">Zagrano</th>
        <th scope="col">Optimum solvera</th>
        <th scope="col" class="num">Opt → Rzecz. różn.</th>
        <th scope="col" class="num">Strata</th>
        <th scope="col" class="num">Czas</th>
        <th scope="col" class="center">Akcja</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table></div>`;
  }

  function buildSeveritySvg(ngSev, oppSev) {
    const W = 680, H = 200, padL = 44, padR = 20, padT = 18, padB = 34;
    const cw = W - padL - padR, ch = H - padT - padB;
    const maxV = Math.max(1, ...SEV_ORDER.map((k) => Math.max(ngSev[k], oppSev[k])));
    const gw = cw / SEV_ORDER.length;
    const y = (v) => padT + ch - (v / maxV) * ch;
    let body = `<line x1="${padL}" y1="${padT + ch}" x2="${W - padR}" y2="${padT + ch}" stroke="var(--border-strong)"/>
                <text x="${padL - 8}" y="${padT + 9}" text-anchor="end" fill="var(--ink-faint)" font-size="11">${maxV}</text>
                <text x="${padL - 8}" y="${padT + ch}" text-anchor="end" fill="var(--ink-faint)" font-size="11">0</text>`;
    SEV_ORDER.forEach((k, i) => {
      const gx = padL + i * gw;
      const bw = Math.min(38, gw * 0.34);
      const cx = gx + gw / 2;
      const nh = (ngSev[k] / maxV) * ch;
      const oh = (oppSev[k] / maxV) * ch;
      body += `<rect x="${cx - bw - 2}" y="${y(ngSev[k])}" width="${bw}" height="${nh}" rx="3" fill="var(--ng)"><title>NGv3 ${k} pkt: ${ngSev[k]}</title></rect>
               <text x="${cx - bw / 2 - 2}" y="${Math.max(padT + 10, y(ngSev[k]) - 4)}" text-anchor="middle" fill="var(--ink-muted)" font-size="11">${ngSev[k]}</text>
               <rect x="${cx + 2}" y="${y(oppSev[k])}" width="${bw}" height="${oh}" rx="3" fill="var(--opp)"><title>Rywale ${k} pkt: ${oppSev[k]}</title></rect>
               <text x="${cx + bw / 2 + 2}" y="${Math.max(padT + 10, y(oppSev[k]) - 4)}" text-anchor="middle" fill="var(--ink-muted)" font-size="11">${oppSev[k]}</text>
               <text x="${cx}" y="${H - 10}" text-anchor="middle" fill="var(--ink)" font-size="12" font-weight="600">${k} pkt</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Rozkład wielkości błędów końcówki według straconych punktów"><title>Rozkład błędów końcówki</title>${body}</svg>`;
  }

  // ===================== HIGHLIGHTS PAGE =====================
  function renderHighlightsPage() {
    const el = document.getElementById("page-root");
    if (!HIGHLIGHTS) {
      el.innerHTML = `<div class="card"><div class="loading-bar">Ładowanie najciekawszych zagrań…</div></div>`;
      return;
    }
    const hl = decodeHighlights(HIGHLIGHTS);
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h2>Najciekawsze partie i zagrania</h2>
            <div class="card-sub">Każda pozycja przenosi bezpośrednio do dokładnej partii i tury w Przeglądarce partii.</div>
          </div>
        </div>
        <div class="subtabs" role="group" aria-label="Kategorie najciekawszych zagrań">
          <button class="subtab" type="button" data-hl="9x" aria-pressed="${STATE.hlSub === "9x"}">Wszystkie binga ×9 (${hl.bingos9x.length})</button>
          <button class="subtab" type="button" data-hl="omit" aria-pressed="${STATE.hlSub === "omit"}">Pominięte binga (${hl.omitted.length})</button>
          <button class="subtab" type="button" data-hl="hgames" aria-pressed="${STATE.hlSub === "hgames"}">Najwyższe wyniki partii (${hl.highGames.length})</button>
          <button class="subtab" type="button" data-hl="hplays" aria-pressed="${STATE.hlSub === "hplays"}">Najwyżej punktowane ruchy (${hl.highPlays.length})</button>
          <button class="subtab" type="button" data-hl="close" aria-pressed="${STATE.hlSub === "close"}">Najbardziej wyrównane (${hl.closeGames.length})</button>
        </div>
        <div id="hl-table-wrap"></div>
      </div>
    `;
    el.querySelectorAll(".subtab").forEach((btn) => {
      btn.addEventListener("click", () => {
        STATE.hlSub = btn.getAttribute("data-hl");
        el.querySelectorAll(".subtab").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderHlTable(hl);
      });
    });
    renderHlTable(hl);
  }

  function renderHlTable(hl) {
    const wrap = document.getElementById("hl-table-wrap");
    if (!wrap) return;
    const sub = STATE.hlSub;
    const inspectLink = (r, turnStep) => `<a class="btn btn-sm" href="${esc(inspectHref(r.p, r.g, turnStep))}">Podgląd ruchu</a>`;

    if (sub === "9x") {
      if (!hl.bingos9x.length) { wrap.innerHTML = `<div class="empty-state">W tym uruchomieniu nie padło żadne bingo ×9 (podwójna 3S).</div>`; return; }
      wrap.innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>Zestawienie</th><th>Partia / Tura</th><th>Strona</th><th>Słowo</th><th>SIU</th><th class="num">Punkty</th><th class="num">Wynik</th><th class="center">Akcja</th></tr></thead>
        <tbody>${hl.bingos9x.map((r) => `<tr>
          <td>${esc(r.lex)} vs ${esc(r.opp)}</td>
          <td class="mono">#${r.g} T${r.tn}</td>
          <td><span class="pill ${r.side === "NG" ? "ng" : "opp"}">${r.side === "NG" ? "NGv3" : esc(r.opp)}</span></td>
          <td><strong>${esc(r.word)}</strong> <span class="badge badge-9x">BINGO ×9</span></td>
          <td class="mono">${esc(r.siu)}</td>
          <td class="num"><strong>${r.score}</strong></td>
          <td class="num mono">${r.ngS}–${r.oppS}</td>
          <td class="center">${inspectLink(r, r.ti + 1)}</td>
        </tr>`).join("")}</tbody></table></div>`;
    } else if (sub === "omit") {
      if (!hl.omitted.length) { wrap.innerHTML = `<div class="empty-state">Brak odnotowanych pominiętych bing.</div>`; return; }
      const rows = hl.omitted.slice().sort((a, b) => {
        if (STATE.hlOmitSort === "closest") return a.absSp - b.absSp || (b.scoreDiff || 0) - (a.scoreDiff || 0);
        if (STATE.hlOmitSort === "bag") return a.bag - b.bag || (b.scoreDiff || 0) - (a.scoreDiff || 0);
        return (b.scoreDiff || 0) - (a.scoreDiff || 0) || a.absSp - b.absSp;
      });
      wrap.innerHTML = `<div class="filter-bar" style="margin-bottom:10px;">
        <label class="field">Sortuj pominięte binga według
          <select id="hl-omit-sort">
            <option value="score_diff"${STATE.hlOmitSort === "score_diff" ? " selected" : ""}>Różnica punktów (największa Δ)</option>
            <option value="closest"${STATE.hlOmitSort === "closest" ? " selected" : ""}>Najmniejsza końcowa różnica</option>
            <option value="bag"${STATE.hlOmitSort === "bag" ? " selected" : ""}>Najpóźniejsza tura (najmniej w worku)</option>
          </select>
        </label>
      </div><div class="table-wrap"><table>
        <thead><tr><th>Zestawienie</th><th>Partia / Tura</th><th>Strona</th><th>Zagrano</th><th class="num">Pkt</th><th>Najlepsze dostępne bingo</th><th class="num">Pkt bingo</th><th class="num">Δ</th><th class="num">Worek</th><th class="center">Akcja</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <td>${esc(r.lex)} vs ${esc(r.opp)}</td>
          <td class="mono">#${r.g} T${r.tn}</td>
          <td><span class="pill ${r.side === "NG" ? "ng" : "opp"}">${r.side === "NG" ? "NGv3" : esc(r.opp)}</span></td>
          <td class="mono">${esc(oppRoleWord(r.playedSiu || r.playedWord))}</td>
          <td class="num">${r.playedScore}</td>
          <td><strong>${esc(r.bestWord)}</strong> <span class="mono muted">${esc(r.bestSiu)}</span></td>
          <td class="num">${r.bestScore ?? "—"}</td>
          <td class="num mono neg">${r.scoreDiff !== null ? "−" + r.scoreDiff : "—"}</td>
          <td class="num mono">${r.bag}</td>
          <td class="center">${inspectLink(r, r.ti + 1)}</td>
        </tr>`).join("")}</tbody></table></div>`;
      document.getElementById("hl-omit-sort").addEventListener("change", (e) => {
        STATE.hlOmitSort = e.target.value;
        renderHlTable(hl);
      });
    } else if (sub === "hgames") {
      wrap.innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>Zestawienie</th><th>Partia</th><th>Seed</th><th class="num">NGv3</th><th class="num">Rywal</th><th class="num">Suma pkt</th><th class="num">Różnica</th><th class="center">Akcja</th></tr></thead>
        <tbody>${hl.highGames.map((r) => `<tr>
          <td>${esc(r.lex)} vs ${esc(r.opp)}</td>
          <td class="mono">#${r.g}</td>
          <td class="mono muted">${r.s}</td>
          <td class="num"><strong>${r.ngS}</strong></td>
          <td class="num"><strong>${r.oppS}</strong></td>
          <td class="num"><strong>${r.tot}</strong></td>
          <td class="num ${r.sp >= 0 ? "pos" : "neg"}">${fmtSigned(r.sp, 0)}</td>
          <td class="center">${inspectLink(r, -1)}</td>
        </tr>`).join("")}</tbody></table></div>`;
    } else if (sub === "hplays") {
      wrap.innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>Zestawienie</th><th>Partia / Tura</th><th>Strona</th><th>Słowo</th><th>SIU</th><th class="num">Punkty</th><th class="num">Różnica</th><th class="center">Akcja</th></tr></thead>
        <tbody>${hl.highPlays.map((r) => `<tr>
          <td>${esc(r.lex)} vs ${esc(r.opp)}</td>
          <td class="mono">#${r.g} T${r.tn}</td>
          <td><span class="pill ${r.side === "NG" ? "ng" : "opp"}">${r.side === "NG" ? "NGv3" : esc(r.opp)}</span></td>
          <td><strong>${esc(r.word)}</strong>${r.b ? ' <span class="badge badge-b">BINGO</span>' : ""}${r.b9 ? ' <span class="badge badge-9x">BINGO ×9</span>' : ""}</td>
          <td class="mono">${esc(r.siu)}</td>
          <td class="num"><strong>${r.score}</strong></td>
          <td class="num ${r.sp >= 0 ? "pos" : "neg"}">${fmtSigned(r.sp, 0)}</td>
          <td class="center">${inspectLink(r, r.ti + 1)}</td>
        </tr>`).join("")}</tbody></table></div>`;
    } else if (sub === "close") {
      wrap.innerHTML = `<div class="table-wrap"><table>
        <thead><tr><th>Zestawienie</th><th>Partia</th><th>Seed</th><th class="num">NGv3</th><th class="num">Rywal</th><th class="num">Różnica</th><th class="num">Tury</th><th class="center">Akcja</th></tr></thead>
        <tbody>${hl.closeGames.map((r) => `<tr>
          <td>${esc(r.lex)} vs ${esc(r.opp)}</td>
          <td class="mono">#${r.g}</td>
          <td class="mono muted">${r.s}</td>
          <td class="num">${r.ngS}</td>
          <td class="num">${r.oppS}</td>
          <td class="num ${r.sp > 0 ? "pos" : r.sp < 0 ? "neg" : ""}"><strong>${fmtSigned(r.sp, 0)}</strong></td>
          <td class="num">${r.t}</td>
          <td class="center">${inspectLink(r, -1)}</td>
        </tr>`).join("")}</tbody></table></div>`;
    }
  }

  // ===================== GAMES REVIEWER PAGE =====================
  async function initGamesPage() {
    const ps = SUMMARY.pairings;
    if (!ps.length) {
      document.getElementById("page-root").innerHTML = `<div class="card"><div class="empty-state">Brak zestawień w raporcie.</div></div>`;
      return;
    }

    const params = new URLSearchParams(window.location.search || "");
    const qPairing = params.get("pairing");
    const qGameStr = params.get("game");
    const qTurnStr = params.get("turn");
    const validIds = new Set(ps.map((p) => p.id));

    STATE.revPairing = (qPairing && validIds.has(qPairing)) ? qPairing : ps[0].id;
    renderReviewerShell();

    const qGame = qGameStr !== null ? parseInt(qGameStr, 10) : NaN;
    const qTurn = qTurnStr !== null ? parseInt(qTurnStr, 10) : 0;

    await selectReviewerPairing(STATE.revPairing, !Number.isNaN(qGame) ? qGame : null, !Number.isNaN(qTurn) ? qTurn : 0, false);
  }

  function renderReviewerShell() {
    const el = document.getElementById("page-root");
    const ps = SUMMARY.pairings;
    el.innerHTML = `
      <div id="rev-shell">
        <div class="filter-bar">
          <label class="field">Zestawienie (ładowane na żądanie)
            <select id="rev-f-pairing">
              ${ps.map((p) => `<option value="${esc(p.id)}"${p.id === STATE.revPairing ? " selected" : ""}>${esc(p.lexicon)} vs ${esc(p.oppLabel)} (${fmt(p.games)})</option>`).join("")}
            </select>
          </label>
          <label class="field">Zwycięzca
            <select id="rev-f-winner">
              <option value="all">Dowolny</option>
              <option value="0">Wygrana NGv3</option>
              <option value="1">Wygrana rywala</option>
              <option value="2">Remis</option>
            </select>
          </label>
          <label class="field">Rozpoczynający
            <select id="rev-f-first">
              <option value="all">Obojętnie</option>
              <option value="1">NG grał 1.</option>
              <option value="0">NG grał 2.</option>
            </select>
          </label>
          <label class="field">Różnica min.
            <input type="number" id="rev-f-spmin" placeholder="np. -50" style="width:88px;">
          </label>
          <label class="field">Różnica maks.
            <input type="number" id="rev-f-spmax" placeholder="np. 50" style="width:88px;">
          </label>
          <label class="field" style="flex:1;min-width:170px;">Szukaj (nr partii, seed lub słowo)
            <input type="search" id="rev-f-search" placeholder="np. 42, SOJOURN, 100042">
          </label>
          <label class="field">Sortuj
            <select id="rev-f-sort">
              <option value="game_asc">Nr partii rosnąco</option>
              <option value="abs_sp_desc">|Różnica| największa</option>
              <option value="abs_sp_asc">|Różnica| najmniejsza</option>
              <option value="tot_desc">Suma punktów malejąco</option>
              <option value="eg_desc">Błędy końcówki malejąco</option>
              <option value="omit_desc">Pominięte binga malejąco</option>
            </select>
          </label>
          <div class="check-group" style="width:100%;padding-top:2px;">
            <span class="faint" style="font-size:0.75rem;font-weight:700;">ZNACZNIKI:</span>
            <label class="check-label"><input type="checkbox" id="rev-t-9x"> BINGO ×9</label>
            <label class="check-label"><input type="checkbox" id="rev-t-omit"> POMINIĘTE BINGO</label>
            <label class="check-label"><input type="checkbox" id="rev-t-eg"> BŁĄD KOŃCÓWKI</label>
            <label class="check-label"><input type="checkbox" id="rev-t-flip"> ZMIANA WYNIKU</label>
            <button type="button" class="btn btn-sm" id="rev-reset" style="margin-left:auto;">Wyczyść filtry</button>
          </div>
        </div>

        <div class="reviewer-layout">
          <div class="game-list-panel">
            <div style="padding:8px 12px;border-bottom:1px solid var(--border);background:var(--surface-2);font-size:0.78rem;color:var(--ink-muted);font-weight:600;" id="rev-count-bar">Ładowanie indeksu…</div>
            <div class="game-list-scroll" id="rev-game-list"></div>
            <div class="pager">
              <button type="button" class="btn btn-sm" id="rev-prev-page">Poprzednia</button>
              <span id="rev-page-info">Strona 1 / 1</span>
              <button type="button" class="btn btn-sm" id="rev-next-page">Następna</button>
            </div>
          </div>

          <div id="rev-stage">
            <div class="card"><div class="empty-state">Wybierz partię z listy (lub kliknij <strong>Podgląd ruchu</strong> na stronie Audyt końcówek / Najciekawsze zagrania), aby odtworzyć ją ruch po ruchu na planszy 15×15.</div></div>
          </div>
        </div>
      </div>
    `;

    const bind = (id, fn, ev = "change") => document.getElementById(id).addEventListener(ev, fn);
    bind("rev-f-pairing", (e) => {
      selectReviewerPairing(e.target.value, null, 0, true);
    });
    bind("rev-f-winner", (e) => { STATE.revWinner = e.target.value; STATE.revPage = 0; applyReviewerFilters(); });
    bind("rev-f-first", (e) => { STATE.revFirst = e.target.value; STATE.revPage = 0; applyReviewerFilters(); });
    bind("rev-f-spmin", (e) => { STATE.revMinSpread = e.target.value; STATE.revPage = 0; applyReviewerFilters(); }, "input");
    bind("rev-f-spmax", (e) => { STATE.revMaxSpread = e.target.value; STATE.revPage = 0; applyReviewerFilters(); }, "input");
    bind("rev-f-search", (e) => { STATE.revSearch = e.target.value; STATE.revPage = 0; applyReviewerFilters(); }, "input");
    bind("rev-f-sort", (e) => { STATE.revSort = e.target.value; STATE.revPage = 0; applyReviewerFilters(); });
    bind("rev-t-9x", (e) => { STATE.revTag9x = e.target.checked; STATE.revPage = 0; applyReviewerFilters(); });
    bind("rev-t-omit", (e) => { STATE.revTagOmit = e.target.checked; STATE.revPage = 0; applyReviewerFilters(); });
    bind("rev-t-eg", (e) => { STATE.revTagEgMist = e.target.checked; STATE.revPage = 0; applyReviewerFilters(); });
    bind("rev-t-flip", (e) => { STATE.revTagFlip = e.target.checked; STATE.revPage = 0; applyReviewerFilters(); });

    document.getElementById("rev-reset").addEventListener("click", () => {
      STATE.revWinner = "all"; STATE.revFirst = "all";
      STATE.revTag9x = STATE.revTagOmit = STATE.revTagEgMist = STATE.revTagFlip = false;
      STATE.revMinSpread = ""; STATE.revMaxSpread = ""; STATE.revSearch = ""; STATE.revSort = "game_asc"; STATE.revPage = 0;
      document.getElementById("rev-f-winner").value = "all";
      document.getElementById("rev-f-first").value = "all";
      document.getElementById("rev-f-spmin").value = "";
      document.getElementById("rev-f-spmax").value = "";
      document.getElementById("rev-f-search").value = "";
      document.getElementById("rev-f-sort").value = "game_asc";
      document.getElementById("rev-t-9x").checked = false;
      document.getElementById("rev-t-omit").checked = false;
      document.getElementById("rev-t-eg").checked = false;
      document.getElementById("rev-t-flip").checked = false;
      applyReviewerFilters();
    });

    document.getElementById("rev-prev-page").addEventListener("click", () => {
      if (STATE.revPage > 0) { STATE.revPage--; renderGameList(); }
    });
    document.getElementById("rev-next-page").addEventListener("click", () => {
      const maxP = Math.max(0, Math.ceil(STATE.revFiltered.length / STATE.revPageSize) - 1);
      if (STATE.revPage < maxP) { STATE.revPage++; renderGameList(); }
    });
  }

  async function selectReviewerPairing(pairingId, gameIdx, turnStep, pushUrl) {
    STATE.revPairing = pairingId;
    STATE.revPage = 0;
    STATE.revSelected = null;
    STATE.revGameCache = null;

    const selEl = document.getElementById("rev-f-pairing");
    if (selEl && selEl.value !== pairingId) selEl.value = pairingId;

    const countBar = document.getElementById("rev-count-bar");
    const list = document.getElementById("rev-game-list");
    if (countBar) countBar.textContent = `Wczytywanie indeksu index_${pairingId}.js…`;
    if (list && !INDEX_CACHE.has(pairingId)) {
      list.innerHTML = `<div class="loading-bar">Wczytywanie indeksu zestawienia <code>${esc(pairingId)}</code>…</div>`;
    }
    const stage = document.getElementById("rev-stage");
    if (pushUrl) {
      updateGamesUrl(pairingId, null, null);
      if (stage) {
        stage.innerHTML = `<div class="card"><div class="empty-state">Wybierz partię z listy, aby odtworzyć ją ruch po ruchu na planszy 15×15.</div></div>`;
      }
    }

    try {
      const idxEntry = await loadIndex(pairingId);
      if (STATE.revPairing !== pairingId) return; // superseded by newer selection
      applyReviewerFilters();

      if (gameIdx !== null && gameIdx !== undefined) {
        const row = idxEntry.rowByGame.get(gameIdx);
        const chunkIdx = row ? row[12] : Math.floor(gameIdx / (idxEntry.chunkSize || 100));
        focusPageForGame(gameIdx);
        await openGame(pairingId, chunkIdx, gameIdx, turnStep, false);
      }
    } catch (err) {
      if (list) list.innerHTML = `<div class="empty-state neg">${esc(err.message)}</div>`;
      if (countBar) countBar.textContent = "Błąd wczytywania indeksu";
    }
  }

  function focusPageForGame(gameIdx) {
    const pos = STATE.revFiltered.findIndex((r) => r[0] === gameIdx);
    if (pos >= 0) {
      STATE.revPage = Math.floor(pos / STATE.revPageSize);
    }
  }

  function applyReviewerFilters() {
    const idxEntry = INDEX_CACHE.get(STATE.revPairing);
    if (!idxEntry) return;
    const q = STATE.revSearch.trim().toUpperCase();
    const minSp = STATE.revMinSpread !== "" ? parseInt(STATE.revMinSpread, 10) : null;
    const maxSp = STATE.revMaxSpread !== "" ? parseInt(STATE.revMaxSpread, 10) : null;
    let tagReq = 0;
    if (STATE.revTag9x) tagReq |= 1;
    if (STATE.revTagOmit) tagReq |= 2;
    if (STATE.revTagEgMist) tagReq |= 4;
    if (STATE.revTagFlip) tagReq |= 8;

    const out = idxEntry.rows.filter((r) => {
      if (STATE.revWinner !== "all" && String(r[3]) !== STATE.revWinner) return false;
      if (STATE.revFirst !== "all" && String(r[2]) !== STATE.revFirst) return false;
      if ((r[8] & tagReq) !== tagReq) return false;
      if (minSp !== null && !Number.isNaN(minSp) && r[6] < minSp) return false;
      if (maxSp !== null && !Number.isNaN(maxSp) && r[6] > maxSp) return false;
      if (q) {
        const hitG = String(r[0]) === q || ("#" + r[0]) === q;
        const hitS = String(r[1]).includes(q);
        const hitW = (r[11] || "").includes(q);
        if (!hitG && !hitS && !hitW) return false;
      }
      return true;
    });

    switch (STATE.revSort) {
      case "abs_sp_desc": out.sort((a, b) => Math.abs(b[6]) - Math.abs(a[6]) || a[0] - b[0]); break;
      case "abs_sp_asc": out.sort((a, b) => Math.abs(a[6]) - Math.abs(b[6]) || (b[4] + b[5]) - (a[4] + a[5])); break;
      case "tot_desc": out.sort((a, b) => (b[4] + b[5]) - (a[4] + a[5])); break;
      case "eg_desc": out.sort((a, b) => b[9] - a[9] || Math.abs(a[6]) - Math.abs(b[6])); break;
      case "omit_desc": out.sort((a, b) => b[10] - a[10] || a[0] - b[0]); break;
      default: out.sort((a, b) => a[0] - b[0]); break;
    }

    STATE.revFiltered = out;
    renderGameList();
  }

  function renderGameList() {
    const list = document.getElementById("rev-game-list");
    const countBar = document.getElementById("rev-count-bar");
    const pageInfo = document.getElementById("rev-page-info");
    const prevBtn = document.getElementById("rev-prev-page");
    const nextBtn = document.getElementById("rev-next-page");
    if (!list) return;

    const pm = pairingMap()[STATE.revPairing];
    const total = STATE.revFiltered.length;
    const totalPages = Math.max(1, Math.ceil(total / STATE.revPageSize));
    if (STATE.revPage >= totalPages) STATE.revPage = totalPages - 1;
    const start = STATE.revPage * STATE.revPageSize;
    const slice = STATE.revFiltered.slice(start, start + STATE.revPageSize);

    countBar.textContent = `Pozycje ${total ? start + 1 : 0}–${Math.min(total, start + slice.length)} z ${fmt(total)} pasujących partii`;
    pageInfo.textContent = `Strona ${STATE.revPage + 1} / ${totalPages}`;
    prevBtn.disabled = STATE.revPage <= 0;
    nextBtn.disabled = STATE.revPage >= totalPages - 1;

    if (!slice.length) {
      list.innerHTML = `<div class="empty-state">Brak partii spełniających wybrane filtry.</div>`;
      return;
    }

    list.innerHTML = slice.map((r) => {
      const sel = STATE.revSelected && STATE.revSelected.p === STATE.revPairing && STATE.revSelected.g === r[0];
      const wLabel = r[3] === 0 ? '<span class="pill ok">W</span>' : r[3] === 1 ? '<span class="pill loss">P</span>' : '<span class="pill">R</span>';
      const tags = r[8];
      const badges =
        (tags & 1 ? '<span class="badge badge-9x">×9</span>' : "") +
        (tags & 2 ? '<span class="badge badge-om">POM</span>' : "") +
        (tags & 4 ? `<span class="badge badge-eg">KOŃC${r[9] > 1 ? "×" + r[9] : ""}</span>` : "") +
        (tags & 8 ? '<span class="badge badge-fl">ZMIANA</span>' : "");
      return `<button type="button" class="game-row" ${sel ? 'aria-current="true"' : ""} data-c="${r[12]}" data-g="${r[0]}">
        <div>
          <div class="gr-top">${wLabel} <span>${esc(pm.lexicon)} vs ${esc(pm.oppLabel)}</span> <span class="mono muted">#${r[0]}</span>${r[14] !== null ? ` <span class="pill ng" style="font-size:0.62rem;padding:0 5px;">Para #${r[13]}</span>` : ""}${badges}</div>
          <div class="gr-sub"><span>Seed ${r[1]}</span> · <span>${r[2] ? "NG grał 1." : "NG grał 2."}</span> · <span>${r[7]} tur</span></div>
        </div>
        <div>
          <div class="gr-score">${r[4]}–${r[5]}</div>
          <div class="gr-spread ${r[6] >= 0 ? "pos" : "neg"}">${fmtSigned(r[6], 0)}</div>
        </div>
      </button>`;
    }).join("");

    list.querySelectorAll(".game-row").forEach((btn) => {
      btn.addEventListener("click", () => {
        openGame(STATE.revPairing, parseInt(btn.dataset.c, 10), parseInt(btn.dataset.g, 10), 0, true);
      });
    });
  }

  async function openGame(pairingId, chunkIdx, gameIndex, turnStep = 0, syncUrl = true) {
    STATE.revSelected = { p: pairingId, c: chunkIdx, g: gameIndex };
    STATE.revTurnIdx = Math.max(0, turnStep);
    renderGameList();
    const stage = document.getElementById("rev-stage");
    const cid = chunkIdFor(pairingId, chunkIdx);
    if (!CHUNKS.has(cid)) {
      stage.innerHTML = `<div class="card"><div class="loading-bar">Wczytywanie paczki <code>games_${esc(cid)}.js</code>…</div></div>`;
    }
    try {
      const cmap = await loadChunk(pairingId, chunkIdx);
      const game = cmap.get(gameIndex);
      if (!game) {
        stage.innerHTML = `<div class="card"><div class="empty-state">Nie znaleziono partii #${gameIndex} w paczce ${esc(cid)}.</div></div>`;
        return;
      }
      STATE.revGameCache = { ...game, pairingId };
      const targetTurn = turnStep === -1 ? game.turns.length : turnStep;
      STATE.revTurnIdx = Math.max(0, Math.min(game.turns.length, targetTurn));
      if (syncUrl) {
        updateGamesUrl(pairingId, gameIndex, STATE.revTurnIdx);
      }
      renderBoardStage();
      announce(`Wczytano ${pairingId}, partia ${gameIndex}, tura ${STATE.revTurnIdx} z ${game.turns.length}.`);
    } catch (err) {
      stage.innerHTML = `<div class="card"><div class="empty-state neg">${esc(err.message)}</div></div>`;
    }
  }

  function stepTurn(delta) {
    if (!STATE.revGameCache) return;
    setTurn(STATE.revTurnIdx + delta);
  }

  function setTurn(idx) {
    if (!STATE.revGameCache) return;
    const max = STATE.revGameCache.turns.length;
    STATE.revTurnIdx = Math.max(0, Math.min(max, idx));
    updateGamesUrl(STATE.revGameCache.pairingId, STATE.revGameCache.gameIndex, STATE.revTurnIdx);
    renderBoardStage();
    const activeRow = document.querySelector(".turnlog-scroll tr.current-turn");
    if (activeRow && activeRow.scrollIntoView) {
      activeRow.scrollIntoView({ block: "nearest" });
    }
  }

  function reconstructBoard(game, upToTurnCount) {
    const board = Array.from({ length: 15 }, () => Array(15).fill(null));
    const newSet = new Set();
    const limit = Math.min(upToTurnCount, game.turns.length);
    for (let i = 0; i < limit; i++) {
      const t = game.turns[i];
      if (t.kind !== "PLAY" || !t.siu) continue;
      const isLast = i === limit - 1;
      const dot = t.siu.indexOf(".");
      if (dot <= 0) continue;
      const coord = t.siu.slice(0, dot);
      const word = t.siu.slice(dot + 1);
      let r, c, dr, dc;
      if (coord[0] >= "0" && coord[0] <= "9") {
        let sp = 0;
        while (sp < coord.length && coord[sp] >= "0" && coord[sp] <= "9") sp++;
        r = parseInt(coord.slice(0, sp), 10) - 1;
        c = coord[sp].toUpperCase().charCodeAt(0) - 65;
        dr = 0; dc = 1;
      } else {
        r = parseInt(coord.slice(1), 10) - 1;
        c = coord[0].toUpperCase().charCodeAt(0) - 65;
        dr = 1; dc = 0;
      }
      let inParens = false;
      for (const ch of word) {
        if (ch === "(") { inParens = true; continue; }
        if (ch === ")") { inParens = false; continue; }
        if (r >= 0 && r < 15 && c >= 0 && c < 15) {
          if (!inParens) {
            board[r][c] = { ch: ch.toUpperCase(), isBlank: ch !== ch.toUpperCase() };
            if (isLast) newSet.add(r + "," + c);
          }
        }
        r += dr; c += dc;
      }
    }
    return { board, newSet };
  }

  function renderRackChips(rackStr, ptsTable, hidden) {
    if (hidden) return `<span class="rack-hidden">Ukryty (odznacz powyżej, aby pokazać)</span>`;
    if (!rackStr || rackStr === "-") return `<span class="rack-hidden">Pusty</span>`;
    return Array.from(rackStr).map((ch) => {
      const isBlank = ch === "?";
      const up = isBlank ? "?" : ch.toUpperCase();
      const pt = isBlank ? 0 : (ptsTable[up] ?? 0);
      return `<span class="rack-tile${isBlank ? " is-blank" : ""}">${esc(up)}<span class="rp">${pt}</span></span>`;
    }).join("");
  }

  function renderBoardStage() {
    const stage = document.getElementById("rev-stage");
    const game = STATE.revGameCache;
    if (!game) return;
    const pm = pairingMap()[game.pairingId];
    const ptsTable = tilePointsFor(pm.lexicon);
    const turnIdx = STATE.revTurnIdx;
    const curTurn = turnIdx > 0 ? game.turns[turnIdx - 1] : null;
    const nextTurn = turnIdx < game.turns.length ? game.turns[turnIdx] : null;

    const { board, newSet } = reconstructBoard(game, turnIdx);

    let cells = `<div class="coord"></div>`;
    for (let c = 0; c < 15; c++) cells += `<div class="coord">${String.fromCharCode(65 + c)}</div>`;
    for (let r = 0; r < 15; r++) {
      cells += `<div class="coord">${r + 1}</div>`;
      for (let c = 0; c < 15; c++) {
        const b = BOARD_GRID[r][c];
        const isStar = r === 7 && c === 7;
        const sqCls = isStar ? "b-STAR" : b !== "." ? "b-" + b : "";
        const label = isStar ? "★" : b === "3W" ? "3S" : b === "2W" ? "2S" : b === "3L" ? "3L" : b === "2L" ? "2L" : "";
        const tile = board[r][c];
        let tileHtml = "";
        if (tile) {
          const isNew = newSet.has(r + "," + c);
          const pt = tile.isBlank ? 0 : (ptsTable[tile.ch] ?? 0);
          tileHtml = `<div class="tile${tile.isBlank ? " blank" : ""}${isNew ? " new-tile" : ""}" title="${esc(tile.ch)}${tile.isBlank ? " (blank / mydełko, 0 pkt)" : " (" + pt + " pkt)"}">${esc(tile.isBlank ? tile.ch.toLowerCase() : tile.ch)}<span class="tile-pts">${pt}</span></div>`;
        }
        cells += `<div class="sq ${sqCls}">${label}${tileHtml}</div>`;
      }
    }

    const s0 = curTurn ? curTurn.score0After : 0;
    const s1 = curTurn ? curTurn.score1After : 0;
    const ngCurScore = game.ngIdx === 0 ? s0 : s1;
    const oppCurScore = game.oppIdx === 0 ? s0 : s1;
    const curIsNg = curTurn ? curTurn.playerIdx === game.ngIdx : false;

    const rackTurn = curTurn || nextTurn;
    let ngRack = "", oppRack = "";
    if (rackTurn) {
      if (rackTurn.playerIdx === game.ngIdx) {
        ngRack = rackTurn.rackBefore; oppRack = rackTurn.oppRackBefore;
      } else {
        oppRack = rackTurn.rackBefore; ngRack = rackTurn.oppRackBefore;
      }
    }

    let bannersHtml = "";
    if (curTurn) {
      const sideName = curIsNg ? "NGv3" : pm.oppLabel;
      const moveDesc = curTurn.kind === "PLAY"
        ? `<strong>${esc(curTurn.word)}</strong> <span class="mono muted">${esc(curTurn.siu)}</span> za <strong>+${curTurn.score}</strong>`
        : curTurn.kind === "EXCHANGE"
          ? `Wymiana <span class="mono muted">${esc(curTurn.siu)}</span> (0 pkt)`
          : `Pas (0 pkt)`;
      let metaBits = [`Worek ${curTurn.bagBefore}→${curTurn.bagAfter}`, `${fmt(curTurn.elapsedMs)} ms`, curTurn.phase];
      if (curTurn.blanksDrawn > 0) metaBits.push(`Dobrano blanki: ${curTurn.blanksDrawn}`);
      if (curTurn.equity !== null) metaBits.push(`equity ${fmtSigned(curTurn.equity, 1)}`);
      if (curTurn.winProb !== null) metaBits.push(`WP ${fmt(curTurn.winProb * 100, 1)}%`);
      if (curTurn.simIters !== null) metaBits.push(`${curTurn.simIters} it.`);
      bannersHtml += `<div style="font-size:0.84rem;">
        <span class="pill ${curIsNg ? "ng" : "opp"}">Tura ${curTurn.turnNumber} · ${esc(sideName)}</span>
        ${moveDesc}
        ${curTurn.isBingo ? '<span class="badge badge-b">BINGO</span>' : ""}
        ${curTurn.isBingo9x ? '<span class="badge badge-9x">BINGO ×9</span>' : ""}
        <div class="faint mono" style="margin-top:4px;font-size:0.74rem;">${metaBits.join(" · ")}</div>
      </div>`;

      if (curTurn.omittedBingo) {
        const delta = curTurn.bestBingoScore !== null ? ` (${curTurn.bestBingoScore - curTurn.score >= 0 ? "−" + (curTurn.bestBingoScore - curTurn.score) : "+" + (curTurn.score - curTurn.bestBingoScore)} pkt względem zagranego)` : "";
        bannersHtml += `<div class="banner omit">
          <strong>Pominięte bingo (wybór strategiczny):</strong> Najlepsze dostępne bingo to
          <strong>${esc(curTurn.bestBingoWord || "?")}</strong>
          <span class="mono">${esc(curTurn.bestBingoSiu || "")}</span>
          za <strong>${curTurn.bestBingoScore ?? "?"} pkt</strong>${delta}.
        </div>`;
      }

      if (curTurn.bagBefore === 0 && (curTurn.egExact || curTurn.egSolveMs !== null)) {
        if (!curTurn.egExact) {
          bannersHtml += `<div class="banner eg-info">
            <strong>Audyt końcówki:</strong> Wynik przybliżony (zatrzymano po ${fmt(curTurn.egNodes)} węzłach / ${fmt(curTurn.egSolveMs)} ms).
          </div>`;
        } else if (curTurn.egMistake) {
          bannersHtml += `<div class="banner eg-mistake">
            <strong>BŁĄD KOŃCÓWKI (−${curTurn.egSpreadLoss} pkt)</strong>${curTurn.egWinFlip ? ' <span class="badge badge-fl">ZMIANA WYNIKU</span>' : ""}:
            Optymalny ruch według solvera to <strong class="mono">${esc(oppRoleWord(curTurn.egOptMove))}</strong>
            (różnica <strong>${fmtSigned(curTurn.egOptSpread, 0)}</strong> zamiast <strong>${fmtSigned(curTurn.egActualSpread, 0)}</strong>)
            · <span class="faint mono">${fmt(curTurn.egNodes)} węzłów, ${fmt(curTurn.egSolveMs)} ms</span>
          </div>`;
        } else {
          bannersHtml += `<div class="banner eg-ok">
            <strong>Optymalny ruch w końcówce:</strong> Zgodny z dokładnym solverem (<span class="mono">${esc(oppRoleWord(curTurn.egOptMove || curTurn.siu || curTurn.kind))}</span>, różnica <strong>${fmtSigned(curTurn.egOptSpread, 0)}</strong>)
            · <span class="faint mono">${fmt(curTurn.egNodes)} węzłów, ${fmt(curTurn.egSolveMs)} ms</span>
          </div>`;
        }
      }
    } else {
      bannersHtml = `<div class="faint" style="font-size:0.83rem;">Pusta plansza startowa · Rozpoczyna ${game.ngIdx === 0 ? "NGv3" : esc(pm.oppLabel)} · Seed <span class="mono">${game.seed}</span> · Wynik końcowy <span class="mono">${game.ngScore}–${game.oppScore}</span> (${esc(reasonLabel(game.reason))})</div>`;
    }

    const turnRows = game.turns.map((t, i) => {
      const isNg = t.playerIdx === game.ngIdx;
      const isCur = i === turnIdx - 1;
      const badges =
        (t.isBingo ? '<span class="badge badge-b">BINGO</span>' : "") +
        (t.isBingo9x ? '<span class="badge badge-9x">×9</span>' : "") +
        (t.omittedBingo ? '<span class="badge badge-om">POMINIĘTE BINGO</span>' : "") +
        (t.egMistake ? `<span class="badge badge-eg">BŁĄD −${t.egSpreadLoss}</span>` : "") +
        (t.egWinFlip ? '<span class="badge badge-fl">ZMIANA WYNIKU</span>' : "");
      return `<tr class="${isCur ? "current-turn" : ""}" data-ti="${i + 1}">
        <td class="mono muted">${t.turnNumber}</td>
        <td><span class="badge ${isNg ? "badge-ng" : "badge-op"}">${isNg ? "NG" : "RYW"}</span></td>
        <td class="mono">${esc(oppRoleWord(t.siu || t.kind))}${badges}</td>
        <td class="num"><strong>${t.score}</strong></td>
        <td class="num mono">${t.score0After}–${t.score1After}</td>
        <td class="num mono muted">${t.bagAfter}</td>
        <td class="num mono faint">${fmt(t.elapsedMs)}</td>
        <td class="muted" style="font-size:0.74rem;">${esc(t.phase)}</td>
      </tr>`;
    }).join("");

    const idxEntry = INDEX_CACHE.get(game.pairingId);
    const mirrorInfo = idxEntry ? (idxEntry.mirrorMap.get(game.gameIndex) || null) : null;
    const mirrorBtnHtml = mirrorInfo
      ? ` <button type="button" class="btn btn-sm" id="rev-jump-mirror" title="Przejdź do rewanżu (partia #${mirrorInfo.mirrorGameIdx}, paczka ${String(mirrorInfo.mirrorChunkIdx).padStart(2, "0")}, seed ${game.seed})">Obejrzyj rewanż (odwrócony start)</button>`
      : "";
    const pairPillHtml = mirrorInfo ? ` <span class="pill ng">Para #${mirrorInfo.pairIndex}</span>` : "";

    stage.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <strong style="font-size:1rem;">${esc(pm.lexicon)} vs ${esc(pm.oppLabel)} · Partia #${game.gameIndex}</strong>${pairPillHtml}${mirrorBtnHtml}
          <span class="muted mono" style="font-size:0.78rem;margin-left:4px;">Seed ${game.seed} · Wynik ${game.ngScore}–${game.oppScore} (${fmtSigned(game.ngScore - game.oppScore, 0)}) · Zwycięzca: ${esc(winnerLabel(game.winner))}</span>
        </div>
        <label class="check-label"><input type="checkbox" id="rev-hide-opp" ${STATE.revHideOppRack ? "checked" : ""}> Ukryj stojak przeciwnika</label>
      </div>
      <div class="stage-grid">
        <div class="board-card">
          <div class="board-wrap"><div class="board-grid" role="img" aria-label="Plansza Scrabble 15 na 15, tura ${turnIdx} z ${game.turns.length}">${cells}</div></div>
          <div class="chart-legend" style="justify-content:center;font-size:0.71rem;margin-top:8px;">
            <span class="legend-item"><span class="swatch" style="background:var(--sq-tw);"></span>3S (×3 słowo)</span>
            <span class="legend-item"><span class="swatch" style="background:var(--sq-dw);"></span>2S (×2 słowo)</span>
            <span class="legend-item"><span class="swatch" style="background:var(--sq-tl);"></span>3L (×3 litera)</span>
            <span class="legend-item"><span class="swatch" style="background:var(--sq-dl);"></span>2L (×2 litera)</span>
            <span class="legend-item"><span class="swatch" style="background:var(--tile-blank-bg);border:1px solid var(--tile-blank-border);"></span>Blank (mydełko)</span>
          </div>
          <div class="playback-bar">
            <div class="playback-btns">
              <button type="button" class="btn btn-sm" id="pb-first" title="Początek (Home)" aria-label="Początek partii">|&lt; Początek</button>
              <button type="button" class="btn btn-sm" id="pb-prev" title="Poprzednia tura (←)" aria-label="Poprzednia tura">&lt; Poprzednia</button>
              <button type="button" class="btn btn-sm" id="pb-next" title="Następna tura (→)" aria-label="Następna tura">Następna &gt;</button>
              <button type="button" class="btn btn-sm" id="pb-last" title="Koniec (End)" aria-label="Koniec partii">Koniec &gt;|</button>
            </div>
            <span class="turn-counter">Tura ${turnIdx} / ${game.turns.length}</span>
          </div>
          <div class="inspector-box">
            <div class="scoreboard">
              <div class="sb-side ${curTurn && curIsNg ? "active" : ""}">
                <div class="sb-name"><span>NGv3 ${game.ngIdx === 0 ? "(grał 1.)" : "(grał 2.)"}</span><span class="faint">blank ×${game.blanksNG}</span></div>
                <div class="sb-score">${ngCurScore}</div>
                <div class="rack-row" aria-label="Stojak NGv3">${renderRackChips(ngRack, ptsTable, false)}</div>
              </div>
              <div class="sb-side is-opp ${curTurn && !curIsNg ? "active" : ""}">
                <div class="sb-name"><span>${esc(pm.oppLabel)} ${game.oppIdx === 0 ? "(grał 1.)" : "(grał 2.)"}</span><span class="faint">blank ×${game.blanksOpp}</span></div>
                <div class="sb-score">${oppCurScore}</div>
                <div class="rack-row" aria-label="Stojak przeciwnika">${renderRackChips(oppRack, ptsTable, STATE.revHideOppRack)}</div>
              </div>
            </div>
            ${bannersHtml}
          </div>
        </div>

        <div class="turnlog-panel">
          <div style="padding:9px 12px;border-bottom:1px solid var(--border);background:var(--surface-2);font-size:0.78rem;font-weight:700;display:flex;justify-content:space-between;">
            <span>Przebieg partii (${game.turns.length} tur)</span>
            <span class="faint" style="font-weight:500;">Kliknij wiersz, aby przejść</span>
          </div>
          <div class="turnlog-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  <th scope="col">Strona</th>
                  <th scope="col">Ruch / SIU</th>
                  <th scope="col" class="num">Pkt</th>
                  <th scope="col" class="num">G0–G1</th>
                  <th scope="col" class="num">Worek</th>
                  <th scope="col" class="num">ms</th>
                  <th scope="col">Faza</th>
                </tr>
              </thead>
              <tbody>${turnRows}</tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    document.getElementById("pb-first").disabled = turnIdx <= 0;
    document.getElementById("pb-prev").disabled = turnIdx <= 0;
    document.getElementById("pb-next").disabled = turnIdx >= game.turns.length;
    document.getElementById("pb-last").disabled = turnIdx >= game.turns.length;

    document.getElementById("pb-first").addEventListener("click", () => setTurn(0));
    document.getElementById("pb-prev").addEventListener("click", () => stepTurn(-1));
    document.getElementById("pb-next").addEventListener("click", () => stepTurn(1));
    document.getElementById("pb-last").addEventListener("click", () => setTurn(game.turns.length));
    document.getElementById("rev-hide-opp").addEventListener("change", (e) => {
      STATE.revHideOppRack = e.target.checked;
      renderBoardStage();
    });

    const mirBtn = document.getElementById("rev-jump-mirror");
    if (mirBtn && mirrorInfo) {
      mirBtn.addEventListener("click", () => {
        focusPageForGame(mirrorInfo.mirrorGameIdx);
        openGame(game.pairingId, mirrorInfo.mirrorChunkIdx, mirrorInfo.mirrorGameIdx, 0, true);
      });
    }
    stage.querySelectorAll(".turnlog-scroll tbody tr").forEach((tr) => {
      tr.addEventListener("click", () => setTurn(parseInt(tr.dataset.ti, 10)));
    });
  }
})();
