// FarmRPG Capture: a library, not a userscript of its own. Any number of
// userscripts @require it, and between them they get one capture of the
// player's mastery and inventory, read off the FarmRPG pages as they are
// visited, rather than each keeping a copy of its own.
//
// Requirements on a script that @requires it:
//   - @grant unsafeWindow (unless the script runs with @grant none). The
//     library lives on the page's own window, which is the one object every
//     script on the page can see: each script's `window` is a sandbox of its
//     own, so anything put there is invisible to the others.
//   - @require this file before the script itself, so the library is there
//     when the script starts.
//
// Whichever script runs first installs it; the rest find it already there and
// use that one, so there is only ever one scanner on the page, one store, and
// one set of listeners. Scripts run one at a time, so there is no race in
// deciding which.
//
// Using it:
//
//   const capture = (typeof unsafeWindow !== "undefined" ? unsafeWindow : window)
//     .farmrpgCapture;
//
//   capture.get()           // the current state (see below), never null
//   capture.subscribe(cb)   // cb(state, kind) now for each kind already held,
//                           // then again whenever a kind changes; returns a
//                           // function that unsubscribes
//   capture.whenAvailable("inventory")  // a promise of the state once that
//                                       // kind is held
//
// The state is
//
//   {
//     mastery:   { items: { "<item>": { progress, max } }, capturedAt } | null,
//     inventory: { items: { "<item>": quantity }, capturedAt } | null,
//   }
//
// with every number a plain number, a max of null for an item with no cap (the
// Mega Mastered list's "∞"), and items in the order the page lists them. A kind
// is null until its page has been visited at least once in this browser.
// capturedAt is when the kind was last read off the page, whether or not
// anything in it had changed; listeners hear only of changes.
//
// The state is kept in FarmRPG's localStorage, so it survives a reload, and is
// shared by every FarmRPG tab: a capture made in one reaches the listeners in
// the others. Treat it as read-only -- it is the same object every script sees.
//
// Off FarmRPG (a script that also matches another site) the library installs
// nothing.

(function () {
  /* globals navigation, unsafeWindow */
  "use strict";

  const VERSION = 1;
  const host = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;

  if (host.farmrpgCapture) {
    // First one in wins: replacing it would leave the earlier copy's scanner
    // running alongside the new one's.
    if (host.farmrpgCapture.version !== VERSION) {
      console.warn(
        `FarmRPG Capture: v${host.farmrpgCapture.version} is already installed ` +
          `and is being used instead of v${VERSION}. Update every script that ` +
          "@requires it to the same copy.",
      );
    }
    return;
  }
  if (!location.hostname.endsWith("farmrpg.com")) return;

  const STORAGE_KEY = "farmrpgCapture.v1";
  const KINDS = ["mastery", "inventory"];

  // --- Reading the page ------------------------------------------------------

  // The one line under an item's name that carries its mastery:
  // "985,416 / 1,000,000 Progress", or "832,681,556 / ∞ Progress" once there is
  // no cap left.
  const PROGRESS_LINE = /^([\d,]+)\s*\/\s*([\d,]+|∞)\s+Progress$/;
  // An inventory quantity is nothing but digits and thousands separators,
  // never a description ("+10% Exploring XP...") or a status line.
  const QUANTITY_LINE = /^[\d,]+$/;

  const toNumber = (text) => Number(text.replace(/,/g, ""));

  function findMasteryTitle() {
    for (const title of document.querySelectorAll(".content-block-title")) {
      if (title.textContent.startsWith("Mastery In-Progress")) return title;
    }
    return null;
  }

  // Every item the mastery title heads: the tiers still in progress, and the
  // Mega Mastered list below them. What sits above the title (Ready to Claim)
  // is left out.
  //
  // Read out of the DOM rather than off the page as text, because the tier
  // headings collapse. A collapsed tier is still in the DOM but not on the
  // page, so selecting the page would silently drop every item inside it --
  // and a capture missing a tier reads as mastery not yet earned.
  function readMastery() {
    const title = findMasteryTitle();
    if (!title) return null;
    const items = {};
    for (let el = title.nextElementSibling; el; el = el.nextElementSibling) {
      for (const item of el.querySelectorAll(".item-title")) {
        const name = item.querySelector("strong")?.textContent.trim();
        // A tier heading has neither, and is skipped by having neither.
        const match = [...item.querySelectorAll("span")]
          .map((span) => PROGRESS_LINE.exec(span.textContent.trim()))
          .find(Boolean);
        if (name && match) {
          items[name] = {
            progress: toNumber(match[1]),
            max: match[2] === "∞" ? null : toNumber(match[2]),
          };
        }
      }
    }
    return items;
  }

  // An element's own text, leaving out whatever is nested inside it. The
  // quantity is the bare text of its row's .item-after, but browser extensions
  // that show mastery in the inventory add the item's progress to that cell in
  // an element of their own, and the cell's textContent runs the two
  // together: 107,949 progress and 22,435 held came out as one count of
  // "107,94922,435", and a Mega Mastered item's non-numeric progress made its
  // quantity unreadable, dropping it entirely.
  function ownText(el) {
    return [...el.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("")
      .trim();
  }

  // Every item the inventory lists, read out of the DOM for the same reason
  // the mastery is: the category headings collapse, and a collapsed category is
  // still in the DOM but not on the page.
  //
  // The category headings and the Inventory Stats card sharing the block have
  // no item row of their own, so they are left out by having nothing to say.
  function readInventory() {
    const block = document.querySelector(".list-block-search.contacts-block");
    if (!block) return null;
    const items = {};
    for (const item of block.querySelectorAll(".item-inner")) {
      const name = item.querySelector(".item-title strong")?.textContent.trim();
      const after = item.querySelector(".item-after");
      const quantity = after && ownText(after);
      if (name && quantity && QUANTITY_LINE.test(quantity)) {
        items[name] = toNumber(quantity);
      }
    }
    return items;
  }

  const READERS = { mastery: readMastery, inventory: readInventory };

  // --- The store -------------------------------------------------------------

  function emptyState() {
    return { mastery: null, inventory: null };
  }

  // localStorage can be unavailable (blocked site data) or hold something that
  // won't parse; either way the capture starts empty rather than failing.
  function loadState() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (stored && typeof stored === "object") return { ...emptyState(), ...stored };
    } catch (err) {
      // Fall through to an empty state.
    }
    return emptyState();
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      console.warn("FarmRPG Capture: couldn't save the capture.", err);
    }
  }

  let state = loadState();
  const listeners = new Set();

  // One listener's mistake shouldn't keep the capture from the others.
  function notify(listener, kind) {
    try {
      listener(state, kind);
    } catch (err) {
      console.error("FarmRPG Capture: a listener failed.", err);
    }
  }

  function notifyAll(kind) {
    for (const listener of [...listeners]) notify(listener, kind);
  }

  // Item order counts as a change too, which is harmless: the page lists items
  // in a stable order, so it only differs when the items themselves do.
  function sameItems(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  // Records what the page shows. The state object is replaced rather than
  // edited, so a listener holding the previous one keeps a consistent view.
  function record(kind, items) {
    const changed = !sameItems(state[kind]?.items, items);
    state = { ...state, [kind]: { items, capturedAt: Date.now() } };
    saveState();
    if (changed) notifyAll(kind);
  }

  // A capture made in another FarmRPG tab arrives as a storage event (which
  // never fires in the tab that wrote it).
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY) return;
    const previous = state;
    state = loadState();
    for (const kind of KINDS) {
      if (!sameItems(previous[kind]?.items, state[kind]?.items)) notifyAll(kind);
    }
  });

  // --- The page scan ---------------------------------------------------------

  // FarmRPG is a SPA, so a page shown by a navigation may still be rendering:
  // poll for it rather than guessing at a single delay. A list that has
  // rendered no items yet counts as not there. Only the latest navigation's
  // poll runs -- quick navigation shouldn't leave earlier ones reading the page
  // behind it.
  let scanTimer = null;

  function scanPage() {
    let found = false;
    for (const kind of KINDS) {
      const items = READERS[kind]();
      if (items && Object.keys(items).length) {
        record(kind, items);
        found = true;
      }
    }
    return found;
  }

  function scanSoon() {
    let attempts = 0;
    clearInterval(scanTimer);
    scanTimer = setInterval(() => {
      if (scanPage() || ++attempts >= 10) clearInterval(scanTimer);
    }, 250);
  }

  // --- The interface ---------------------------------------------------------

  host.farmrpgCapture = {
    version: VERSION,

    get: () => state,

    subscribe(listener) {
      listeners.add(listener);
      // What is already held is delivered at once, so it makes no difference
      // whether a script subscribes before or after the capture it wants.
      for (const kind of KINDS) {
        if (state[kind]) notify(listener, kind);
      }
      return () => listeners.delete(listener);
    },

    whenAvailable(kind) {
      if (!KINDS.includes(kind)) {
        return Promise.reject(new Error(`FarmRPG Capture: no such kind "${kind}"`));
      }
      return new Promise((resolve) => {
        if (state[kind]) {
          resolve(state);
          return;
        }
        const unsubscribe = host.farmrpgCapture.subscribe((current) => {
          if (!current[kind]) return;
          unsubscribe();
          resolve(current);
        });
      });
    },
  };

  navigation.addEventListener("currententrychange", scanSoon);
  scanSoon();
})();
