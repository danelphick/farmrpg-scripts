// ==UserScript==
// @version      0.3
// @name         Action Announcements
// @description  Announce when the cooking/crop actions are ready
// @author       danelphick@
// @match        https://*.farmrpg.com/index.php
// @match        https://*.farmrpg.com/
// @icon         https://www.google.com/s2/favicons?sz=64&domain=farmrpg.com
// @grant        GM_notification
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM.getValue
// @grant        GM.setValue
// @require      http://code.jquery.com/jquery-3.6.0.min.js
// @require      https://openuserjs.org/src/libs/sizzle/GM_config.min.js
// @require      https://moment.github.io/luxon/global/luxon.min.js
// ==/UserScript==

/* globals $, GM_config, luxon */

const DateTime = luxon.DateTime;

const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
function parseTimeInGameTZ(timeString) {
  return DateTime.fromISO(timeString, {
    // Timezone used by FarmRPG for in-game times.
    zone: "America/Chicago",
  }).setZone(localTimeZone);
}

// Diagnostics for tracking down timers that don't update. Set DEBUG to true and filter the console
// on "[Action Announcements" to see them.
const DEBUG = false;

function debugLog(message) {
  if (!DEBUG) {
    return;
  }
  console.log(`[Action Announcements ${DateTime.now().toFormat("HH:mm:ss.SSS")}] ${message}`);
}

const lastDebugMessages = {};
// Like debugLog, but skips a message identical to the last one logged under the same key, so
// frequently repeated checks don't flood the console.
function debugLogChanged(key, message) {
  if (!DEBUG || lastDebugMessages[key] == message) {
    return;
  }
  lastDebugMessages[key] = message;
  debugLog(message);
}

function formatTime(time) {
  if (time == null) {
    return "none";
  }
  if (!Number.isInteger(time)) {
    return `${time} (not a timestamp)`;
  }
  const secondsLeft = Math.round((time - Date.now()) / 1000);
  const relative = secondsLeft >= 0 ? `in ${secondsLeft}s` : `${-secondsLeft}s ago`;
  return `${DateTime.fromMillis(time).toFormat("MM-dd HH:mm:ss")} (${relative})`;
}

function describeAllControls() {
  return Object.entries(actionControls)
    .map(([name, control]) => `${name}=${control.state}@${formatTime(control.finishTime)}`)
    .join(", ");
}

// Gives each page element a stable id so the logs show whether a page was replaced or reused.
let lastPageId = 0;
const pageIds = new WeakMap();
function describePage(page) {
  if (!pageIds.has(page)) {
    pageIds.set(page, ++lastPageId);
  }
  return `${page.getAttribute("data-page")}#${pageIds.get(page)} [${page.className}]`;
}

let myBox = null;

const synth = window.speechSynthesis;
let voice = null;

let speechVolume = 1.0;
let voiceLocale = null;
let voiceName = null;

const announcementOptions = ["None", "Speech", "OS Notification", "Both"];

const gmc = new GM_config({
  id: "actions-announcements",
  title: "Action Announcements Settings",
  fields: {
    enableStirAnnouncements: {
      label: "Announce stir ready",
      type: "select",
      options: announcementOptions,
      default: "speech",
    },
    enableTasteAnnouncements: {
      label: "Announce taste ready",
      type: "select",
      options: announcementOptions,
      default: "speech",
    },
    enableSeasonAnnouncements: {
      label: "Announce season ready",
      type: "select",
      options: announcementOptions,
      default: "speech",
    },
    enableCookAnnouncements: {
      label: "Announce cooking done",
      type: "select",
      options: announcementOptions,
      default: "speech",
    },
    enableCropsAnnouncements: {
      label: "Announce crops ready",
      type: "select",
      options: announcementOptions,
      default: "speech",
    },
    speechVolume: {
      label: "Speech Volume",
      type: "range",
      default: 1.0,
      min: 0.0,
      max: 1.0,
      step: 0.1,
    },
    speechLocale: {
      label: "Speech Locale Filter",
      type: "select",
      options: ["all", "en-GB", "en-US"],
      default: "en-GB",
    },
    speechVoice: {
      label: "Voice",
      type: "select",
      options: ["Google US English"],
    },
    testNotifications: {
      label: "Test Notifications",
      type: "button",
      click: function () {
        GM_notification({
          text: "This is a test notification",
          title: "Test Notification",
          tag: "farmrpg-action-announcements-test",
        });
      },
    },
    testSpeechNotifications: {
      label: "Test Speech Notifications",
      type: "button",
      click: function () {
        const configVoice = gmc.get("speechVoice", true);
        speak(
          "This is a test speech notification",
          parseFloat(gmc.fields.speechVolume.toValue()),
          synth.getVoices().find((v) => v.name == configVoice)
        );
      },
    },
  },
  types: {
    range: {
      default: 1.0,
      toNode: function (configId) {
        const retNode = this.create("div", {
          className: "config_var",
          id: `${configId}_${this.id}_var`,
          title: this.settings.title || "",
        });

        const labelNode = this.create("label", {
          for: "speechVolume",
          className: "field_label",
          innerHTML: this.settings.label,
        });
        retNode.appendChild(labelNode);
        const inputNode = this.create("input", {
          type: "range",
          name: "speechVolume",
          min: this.settings.min,
          max: this.settings.max,
          step: this.settings.step,
          value: this.value,
        });
        retNode.appendChild(labelNode);
        retNode.appendChild(inputNode);
        return retNode;
      },
      toValue: function () {
        if (!this.wrapper) {
          return null;
        }
        const input = this.wrapper.getElementsByTagName("input")[0];
        return input.value;
      },
      reset: function () {
        if (!this.wrapper) {
          return;
        }
        const input = this.wrapper.getElementsByTagName("input")[0];
        input.value = this.settings.default.toString();
      },
    },
  },
  frameStyle: `
     position: fixed;
     left: 50%;
     border: 1px solid rgb(0, 0, 0);
     width: 450px;
     height: 380px;
     opacity: 1;
     overflow: auto;
     padding: 0px;
     z-index: 9999;
     display: block;
    `,
  css: `
    body#actions-announcements {
      background-color: #222;
      color: white;
      padding: 10px;
    }
    a#actions-announcements_resetLink {
      color: #88f;
    }
    a#actions-announcements_resetLink:link {
      color: #88f;
    }
    a#actions-announcements_resetLink:visited {
      color: #c00;
    }
  `,
  events: {
    init: onInitPreferences,
    save: onSavePreferences,
    open: onOpenPreferences,
  },
});

// Taken from:
// https://stackoverflow.com/questions/5525071/how-to-wait-until-an-element-exists
function waitForElm(selector) {
  return new Promise((resolve) => {
    if ((elm = document.querySelector(selector))) {
      return resolve(elm);
    }

    const observer = new MutationObserver((mutations) => {
      if ((elm = document.querySelector(selector))) {
        observer.disconnect();
        resolve(elm);
      }
    });

    // If you get "parameter 1 is not of type 'Node'" error, see:
    // https://stackoverflow.com/a/77855838/492336
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
  });
}

let availableLocales = [];
let availableVoiceNames = [];

function shallowCompareArrays(a, b) {
  if (a.length != b.length) {
    return false;
  }
  return a.every((v, i) => v === b[i]);
}

function setupVoicesAndLanguages(tempFilter) {
  let availableVoices = synth.getVoices();
  if (tempFilter == null) {
    tempFilter = voiceLocale;
  }
  let newAvailableLocales = [...new Set(availableVoices.map((v) => v.lang))];
  let newAvailableVoiceNames = availableVoices
    .filter((v) => tempFilter == "all" || tempFilter == v.lang)
    .map((v) => v.name);

  const localesChanged = !shallowCompareArrays(availableLocales, newAvailableLocales);
  if (!localesChanged && shallowCompareArrays(availableVoiceNames, newAvailableVoiceNames)) {
    return;
  }

  availableLocales = newAvailableLocales;
  availableVoiceNames = newAvailableVoiceNames;
  console.log(`Locales changed: ${localesChanged}`);

  if (availableLocales.length > 0) {
    const fields = {
      speechVoice: {
        label: "Voice",
        type: "select",
        options: availableVoiceNames,
        default: availableVoiceNames[0],
      },
    };

    if (localesChanged) {
      fields["speechLocale"] = {
        label: "Speech Locale Filter",
        type: "select",
        options: ["all", ...availableLocales],
        default: tempFilter,
        value: tempFilter,
      };
    }

    const wasOpen = gmc.frame != null;
    if (wasOpen) {
      gmc.close();
    }
    gmc.init({
      id: gmc.id,
      frameStyle: gmc.frameStyle,
      fields: fields
    });

    if (wasOpen) {
      gmc.open();

      // Restore the speechLocale value to any temporary filter that was passed in.
      const localeNode = gmc.fields["speechLocale"].node;
      if (localeNode) {
        localeNode.value = tempFilter;
      }
    }
  }
}

synth.addEventListener("voiceschanged", () => setupVoicesAndLanguages());
setupVoicesAndLanguages();

const ActionState = Object.freeze({
  // A timer is set, waiting for the action to be ready.
  WAITING: "waiting",
  // The timer has been checked and has expired. A notification has be shown but not acted upon in
  // any way.
  READY: "ready",
  // The timer has been acted upon either by completing the action (but not setting a new timer,
  // e.g. season 25 minutes before cooking is done) or by clicking away the notification.
  CLEARED: "cleared",
  // This is used for cooking actions that are dependent on the main cooking action. Season can't be
  // done if cooking will be finished before the 30 min timer is up.
  NA: "N/A",
  // A meal is cooking and the action could become available before it finishes, but the kitchen
  // page doesn't say when. Visiting the oven page resolves it.
  UNKNOWN: "unknown",
});

class ActionControl {
  constructor(type, finishTimeName, initTime, addTime, speech) {
    this.type = type;
    this.button = null;
    this.span = null;
    this.finishTime = GM_getValue(finishTimeName);
    this.state = "unknown";
    this.initTime = initTime;
    this.addTime = addTime;
    this.speech = speech;
    if (this.finishTime != null) {
      this.state = ActionState.WAITING;
    } else {
      this.state = ActionState.CLEARED;
    }
  }

  setFinishTime(finishTime) {
    if (finishTime == null) {
      throw new Error("finishTime can't be null");
    }
    const oldState = this.state;
    const oldFinishTime = this.finishTime;
    this.finishTime = finishTime;
    // Transition to WAITING for a future timer, or whenever leaving the NA or UNKNOWN states
    // because the action has become available again (e.g. it now shows as ready on the oven page
    // after a new meal started cooking). For already-expired timers in other states, preserve the
    // current state so navigating back to a page doesn't re-trigger announcements.
    if (
      finishTime > Date.now() ||
      this.state == ActionState.NA ||
      this.state == ActionState.UNKNOWN
    ) {
      this.state = ActionState.WAITING;
    }
    this.logChange("setFinishTime", oldState, oldFinishTime, true);
  }

  // This doesn't clear the timer, so if the window is reloaded while the timer is still showing, it
  // will be re-shown.
  setTimerComplete() {
    const oldState = this.state;
    this.state = ActionState.READY;
    this.logChange("setTimerComplete", oldState, this.finishTime);
  }

  setTimerCleared() {
    const oldState = this.state;
    const oldFinishTime = this.finishTime;
    this.finishTime = null;
    this.state = ActionState.CLEARED;
    this.logChange("setTimerCleared", oldState, oldFinishTime);
  }

  setTimerNA() {
    const oldState = this.state;
    const oldFinishTime = this.finishTime;
    this.finishTime = null;
    this.state = ActionState.NA;
    this.logChange("setTimerNA", oldState, oldFinishTime);
  }

  setTimerUnknown() {
    const oldState = this.state;
    const oldFinishTime = this.finishTime;
    this.finishTime = null;
    this.state = ActionState.UNKNOWN;
    this.logChange("setTimerUnknown", oldState, oldFinishTime);
  }

  // Unchanged values are only logged when `always` is set, since some of these methods are called
  // every second by updateTimerSpans.
  logChange(method, oldState, oldFinishTime, always = false) {
    if (always || oldState != this.state || oldFinishTime != this.finishTime) {
      debugLog(
        `${this.name}.${method}: ${oldState}@${formatTime(oldFinishTime)} -> ` +
          `${this.state}@${formatTime(this.finishTime)}`
      );
    }
  }

  couldBeReady() {
    return this.state == ActionState.WAITING || this.state == ActionState.READY;
  }
}

const actionControls = {
  cook: new ActionControl("kitchen", "cook_finish_time", null, null, "Cooking done"),
  stir: new ActionControl("kitchen", "stir_finish_time", 60, 15 * 60, "Time to stir"),
  taste: new ActionControl("kitchen", "taste_finish_time", 3 * 60, 20 * 60, "Time to taste"),
  season: new ActionControl("kitchen", "season_finish_time", 5 * 60, 30 * 60, "Time to season"),
  crop: new ActionControl("farm", "crop_finish_time", null, null, "Crops done"),
};
for (const [name, control] of Object.entries(actionControls)) {
  control.name = name;
}
debugLog(`Loaded stored timers: ${describeAllControls()}`);

let preferencesHaveBeenInitialized = false;
function onInitPreferences() {
  onPreferencesChanged();
  preferencesHaveBeenInitialized = true;
}

function onOpenPreferences() {
  // When locale changes, update options for voice by calling init.
  $(gmc.fields["speechLocale"].node).on("change", (event) => {
    console.log("Locale changed to", event.target.value);
    setupVoicesAndLanguages(event.target.value);
  });
}

function onSavePreferences() {
  onPreferencesChanged();

  voiceName = gmc.get("speechVoice");
  voiceLocale = gmc.get("speechLocale");
  voice = synth.getVoices().find((v) => v.name == voiceName);
  console.log("Voice set to", voiceLocale, voiceName, ":", voice);
}

function onPreferencesChanged() {
  actionControls.stir.announce = gmc.get("enableStirAnnouncements");
  actionControls.taste.announce = gmc.get("enableTasteAnnouncements");
  actionControls.season.announce = gmc.get("enableSeasonAnnouncements");
  actionControls.cook.announce = gmc.get("enableCookAnnouncements");
  actionControls.crop.announce = gmc.get("enableCropsAnnouncements");

  speechVolume = gmc.get("speechVolume");
  voiceLocale = gmc.get("speechLocale");
  voiceName = gmc.get("speechVoice");
}

function addActionEventListener(activityName) {
  const control = actionControls[activityName];
  control.button.off("click.action-announcements").on("click.action-announcements", (_click) => {
    debugLog(`${activityName} button clicked`);
    setTimeout(() => setKitchenTimer(activityName, false), 10);
  });
}

function setKitchenTimer(activityName, initCook) {
  control = actionControls[activityName];
  const timeLeft = initCook ? control.initTime : control.addTime;
  setTimeLeft(activityName, timeLeft);
}

function setTimeLeft(activityName, timeLeft, override=false) {
  control = actionControls[activityName];
  const now = new Date().getTime();
  const newFinishTime = now + timeLeft * 1000;

  if (!override && control.finishTime != null && control.finishTime > now) {
    debugLog(
      `setTimeLeft ${activityName}: keeping existing timer ${formatTime(control.finishTime)} ` +
        `instead of ${formatTime(newFinishTime)}`
    );
    return;
  }
  setFinishTime(activityName, newFinishTime);
}

function setFinishTime(activityName, finishTime) {
  control = actionControls[activityName];
  if (finishTime != null && !Number.isInteger(finishTime)) {
    finishTime = finishTime.getTime();
  }
  control.setFinishTime(finishTime);
  GM_setValue(`${activityName}_finish_time`, control.finishTime);
}

let kitchen = null;

function updateKitchenButtons() {
  let contentBlock = $(kitchen).find("div.content-block");
  let buttons = contentBlock.find("div.buttons-row").children();

  actionControls.stir.button = $(buttons[1]);
  actionControls.taste.button = $(buttons[2]);
  actionControls.season.button = $(buttons[3]);
  actionControls.cook.button = $(contentBlock.find(".cookallbtn")[0]);

  for (const control of ["stir", "taste", "season"]) {
    addActionEventListener(control);
  }

  actionControls.cook.button
    .off("click.action-announcements")
    .on("click.action-announcements", () => {
      debugLog("Cook all button clicked");
      // Set cook to WAITING with a placeholder so updateTimerSpans doesn't NA the sub-timers
      // before the DOM mutation updates us with the real cook finish time.
      if (actionControls.cook.state !== ActionState.WAITING) {
        actionControls.cook.setFinishTime(new Date().getTime() + 24 * 60 * 60 * 1000);
      }
      for (control of ["stir", "taste", "season"]) {
        setKitchenTimer(control, true);
      }
    });

  const finishTimeSpans = contentBlock.find("span[data-countdown-to]");
  const countdowns = finishTimeSpans.get().map((span) => span.getAttribute("data-countdown-to"));
  debugLog(
    `updateKitchenButtons: page ${describePage(kitchen)}, ${contentBlock.length} content ` +
      `block(s), ${buttons.length} button(s), cook button ` +
      `${actionControls.cook.button.length ? "found" : "missing"}, countdowns: ` +
      `${countdowns.join(", ") || "none"}; before: ${describeAllControls()}`
  );
  const finishTimeSpan = finishTimeSpans[0];
  if (finishTimeSpan) {
    const finishTimeString = finishTimeSpan.getAttribute("data-countdown-to");
    const finishTime = parseTimeInGameTZ(finishTimeString).toJSDate();

    setFinishTime("cook", finishTime);

    // Each oven has an icon per action (e.g. <img alt="Ready to stir" data-oven-action="stir"
    // data-available-at="1795859047">), which is hidden until the action is ready. Without this,
    // stir/taste/season are only updated from the oven page, so a meal started elsewhere (e.g. on
    // mobile) leaves them N/A here. Use the earliest oven, since that's when there's something to
    // do.
    const availableTimes = {};
    for (const img of contentBlock.find("img[data-oven-action]").get()) {
      const action = img.getAttribute("data-oven-action").toLowerCase();
      const availableAt = Number(img.getAttribute("data-available-at"));
      let time;
      if (availableAt > 0) {
        time = availableAt * 1000;
      } else if (!img.hidden) {
        time = new Date().getTime();
      } else {
        continue;
      }
      if (!(action in availableTimes) || time < availableTimes[action]) {
        availableTimes[action] = time;
      }
    }
    debugLog(
      `updateKitchenButtons: available times: ` +
        (Object.entries(availableTimes)
          .map(([action, time]) => `${action}=${formatTime(time)}`)
          .join(", ") || "none")
    );
    for (const [action, time] of Object.entries(availableTimes)) {
      // Don't reset it to the same value as that would reset the state to WAITING and cause
      // repeated announcements.
      if (action in actionControls && actionControls[action].finishTime != time) {
        setFinishTime(action, time);
      }
    }

    // An N/A action with no icon could still become available if the meal will cook for longer
    // than the action's cooldown, but the kitchen page doesn't say when.
    const cookTimeLeft = actionControls.cook.finishTime - new Date().getTime();
    for (const action of ["stir", "taste", "season"]) {
      const control = actionControls[action];
      if (
        !(action in availableTimes) &&
        control.state == ActionState.NA &&
        cookTimeLeft > control.addTime * 1000
      ) {
        control.setTimerUnknown();
      }
    }
  } else {
    // If no finish time is available then nothing is cooking so stir/taste/season can't be
    // possible.
    debugLog("updateKitchenButtons: no countdown, marking stir/taste/season N/A");
    for (const control of ["stir", "taste", "season"]) {
      actionControls[control].setTimerNA();
    }
  }
}

let oven = null;

function updateOvenTimers() {
  function getFirstWord(text) {
    const firstSpace = text.indexOf(" ");
    return firstSpace >= 0 ? text.substring(0, firstSpace) : text;
  }

  let contentBlock = $(oven).find("div.content-block");

  const timeSpans = contentBlock.find("span[data-countdown-to]");
  const actionButtons = contentBlock.find("button[data-oven]");
  debugLog(
    `updateOvenTimers: page ${describePage(oven)}, ${contentBlock.length} content block(s), ` +
      `${timeSpans.length} countdown(s), ${actionButtons.length} action button(s); ` +
      `before: ${describeAllControls()}`
  );
  notSeenActions = ["stir", "taste", "season"];
  // The latest countdown on the oven page is the cooking-completion time (all sub-actions
  // complete before the meal is ready). Used below to refresh a stale cook timer.
  let latestCountdownTime = null;
  for (const timeSpan of timeSpans) {
    const actionCountdownTo = timeSpan.getAttribute("data-countdown-to");
    const actionReadyTime = parseTimeInGameTZ(actionCountdownTo).toJSDate().getTime();
    if (latestCountdownTime == null || actionReadyTime > latestCountdownTime) {
      latestCountdownTime = actionReadyTime;
    }
    const actionText = timeSpan.parentElement.previousElementSibling.children[0].textContent;
    const action = getFirstWord(actionText).toLowerCase();
    debugLog(
      `updateOvenTimers: countdown "${actionText.trim()}" to ${actionCountdownTo} = ` +
        `${formatTime(actionReadyTime)}`
    );
    if (action in actionControls) {
      // Don't reset it to the same value as that would reset the state to WAITING and cause
      // repeated announcements.
      if (actionControls[action].finishTime != actionReadyTime) {
        setFinishTime(action, actionReadyTime);
      }
      notSeenActions.splice(notSeenActions.indexOf(action), 1);
    }
  }

  for (const button of actionButtons) {
    const action = getFirstWord(button.textContent).toLowerCase();
    debugLog(`updateOvenTimers: button "${button.textContent.trim()}" available`);
    if (action in actionControls) {
      setFinishTime(action, new Date().getTime());
      notSeenActions.splice(notSeenActions.indexOf(action), 1);
    }
  }

  // A countdown on the oven page means a meal is actively cooking. If our cook timer is stale
  // (e.g. the previous meal's timer expired locally, but the meal was collected and a new one
  // started cooking in another browser), refresh it from the cooking-completion time. Otherwise
  // updateTimerSpans would keep flagging the sub-actions N/A because cook isn't WAITING.
  if (latestCountdownTime != null && actionControls.cook.state != ActionState.WAITING) {
    debugLog(`updateOvenTimers: cook is ${actionControls.cook.state}, refreshing from countdown`);
    setFinishTime("cook", latestCountdownTime);
  } else {
    debugLog(
      `updateOvenTimers: not refreshing cook (latest countdown ` +
        `${formatTime(latestCountdownTime)}, cook ${actionControls.cook.state})`
    );
  }

  // If an action doesn't appears on the oven screen, that it means that action won't be available
  // again before the meal is cooked, so mark it as N/A.
  debugLog(`updateOvenTimers: not on oven page: ${notSeenActions.join(", ") || "none"}`);
  for (const action of notSeenActions) {
    actionControls[action].setTimerNA();
  }
  debugLog(`updateOvenTimers: after: ${describeAllControls()}`);
}

function addListenerToPlantAllButton() {
  const plantAll = $(".plantallbtn");
  if (!plantAll) {
    setTimeout(10, monitorPlantAll);
    return;
  }

  waitForElm("#croparea .concrop").then((crop) => {
    const time = Number(crop.getAttribute("data-seconds"));
    setTimeLeft("crop", time, true);
  });

  plantAll.off("click.action-announcements");
  plantAll.on("click.action-announcements", (event) => {
    // Wait for the new crops to be loaded. Should really watch for mutations.
    setTimeout(() => {
      waitForElm("#croparea .concrop").then((crop) => {
        const time = Number(crop.getAttribute("data-seconds"));
        setTimeLeft("crop", time, true);
      });
    }, 0);
  });
}

function setRemainingTimeOnSpan(timeLeftSpan, timeRemaining) {
  if (timeRemaining <= 0) {
    timeLeftSpan.text("Ready!").css("color", "green");
  } else {
    if (timeRemaining > 3600000) {
      const minutes = Math.round((timeRemaining % 3600000) / 60000);
      if (minutes == 0) {
        timeLeftSpan.text(`${Math.floor(timeRemaining / 3600000)}h`);
      } else {
        timeLeftSpan.text(`${Math.floor(timeRemaining / 3600000)}h ${minutes}m`);
      }
    } else if (timeRemaining > 60000) {
      const seconds = Math.floor((timeRemaining % 60000) / 1000);
      if (seconds == 0 || timeRemaining > 60000 * 10) {
        timeLeftSpan.text(`${Math.round(timeRemaining / 60000)}m`);
      } else {
        timeLeftSpan.text(`${Math.floor(timeRemaining / 60000)}m ${seconds}s`);
      }
    } else {
      timeLeftSpan.text(`${Math.ceil(timeRemaining / 1000)}s`);
    }
    timeLeftSpan.css("color", "white");
  }
}

function setupTimerForControl(name, finishTime) {
  actionControls[name].setFinishTime(finishTime);
  setRemainingTimeOnSpan(actionControls[name].span, "");
}

function shouldSpeak(announceSetting) {
  return announceSetting == "Speech" || announceSetting == "Both";
}

function shouldShowNotification(announceSetting) {
  return announceSetting == "OS Notification" || announceSetting == "Both";
}

let showingKitchenNotification = false;
let lastKitchenNotification = "";
let showingFarmNotification = false;
let lastFarmNotification = "";

function updateTimerSpans() {
  const currentTime = new Date().getTime();
  // Once cooking is done, stir/taste/season can't be done any more. Checking the cook finish time
  // as well as its state matters after a reload, when cook starts out WAITING even if it has
  // already finished, and would otherwise only become READY after the sub-actions announced.
  const cookDone =
    actionControls.cook.state != ActionState.WAITING ||
    actionControls.cook.finishTime <= currentTime;
  for (const control of ["stir", "taste", "season"]) {
    if (cookDone || actionControls[control].finishTime > actionControls.cook.finishTime) {
      if (actionControls[control].state != ActionState.NA) {
        debugLog(
          `updateTimerSpans: ${control} N/A because ` +
            (cookDone
              ? `cook is ${actionControls.cook.state}@${formatTime(actionControls.cook.finishTime)}`
              : `it finishes after cook (${formatTime(actionControls.cook.finishTime)})`)
        );
      }
      actionControls[control].setTimerNA();
    }
  }

  let kitchenNotificationText = "";
  let farmNotificationText = "";
  for (const control of Object.values(actionControls)) {
    if (!control.couldBeReady()) {
      if (control.state == ActionState.NA) {
        control.span.text("N/A").css("color", "gray");
      } else if (control.state == ActionState.UNKNOWN) {
        control.span.text("Unknown").css("color", "gray");
      }
      continue;
    }

    const timeLeft = control.finishTime - currentTime;
    if (timeLeft <= 0) {
      control.span.text("Done!").css("color", "green");
      // Only announce when the timer first expires.
      if (control.state == ActionState.WAITING && shouldSpeak(control.announce)) {
        speak(control.speech);
      }
      if (shouldShowNotification(control.announce)) {
        if (control.type == "kitchen") {
          kitchenNotificationText += (kitchenNotificationText ? "\n" : "") + control.speech;
        } else if (control.type == "farm") {
          farmNotificationText += (farmNotificationText ? "\n" : "") + control.speech;
        } else {
          console.error("Unknown control type:", control.type);
        }
      }
      control.setTimerComplete();
    } else {
      if (Number.isInteger(control.finishTime)) {
        setRemainingTimeOnSpan(control.span, Math.ceil(timeLeft));
      } else {
        control.span.text(control.finishTime);
      }
    }
  }
  if (kitchenNotificationText) {
    if (kitchenNotificationText != lastKitchenNotification) {
      showNotification(
        kitchenNotificationText,
        "Kitchen",
        () => {
          showingKitchenNotification = false;
        },
        function () {
          for (const control of [
            actionControls.stir,
            actionControls.taste,
            actionControls.season,
            actionControls.cook,
          ]) {
            if (control.state == ActionState.READY) {
              control.setTimerCleared();
            }
          }
          window.focus();
          if (window.location.href.indexOf("/kitchen.php") < 0) {
            document.getElementsByClassName("fa-spoon")[0].click();
          }
        }
      );
      showingKitchenNotification = true;
      lastKitchenNotification = kitchenNotificationText;
    }
  } else if (lastKitchenNotification) {
    if (showingKitchenNotification) {
      // Clear any existing notification if there is nothing to show.
      clearNotification("Kitchen");
      showingKitchenNotification = false;
    }
    lastKitchenNotification = "";
  }
  if (farmNotificationText) {
    if (farmNotificationText != lastFarmNotification) {
      showNotification(
        farmNotificationText,
        "Farm",
        () => {
          showingFarmNotification = false;
        },
        function () {
          actionControls.crop.setTimerCleared();
          window.focus();
          if (window.location.href.indexOf("/xfarm.php") < 0) {
            document.getElementsByClassName("fa-farm")[0].click();
          }
        }
      );
      showingFarmNotification = true;
      lastFarmNotification = farmNotificationText;
    }
  } else if (lastFarmNotification) {
    if (showingFarmNotification) {
      // Clear any existing notification if there is nothing to show.
      clearNotification("Farm");
      showingFarmNotification = false;
    }
    lastFarmNotification = "";
  }
}

function showNotification(text, area, ondone, onclick) {
  GM_notification({
    text: text,
    title: "FarmRPG " + area,
    tag: "farmrpg-action-announcements-" + area,
    ondone: ondone,
    onclick: onclick,
  });
}

function clearNotification(area) {
  // There doesn't seem to be a direct way to clear a notification, but creating one (using the same
  // tag) with a short timeout causes one to be created that is never actually shown.
  GM_notification({
    text: "Clearing notification",
    title: "FarmRPG " + area,
    tag: "farmrpg-action-announcements-" + area,
    timeout: 200,
  });
}

function speak(text, volume, alternateVoice) {
  const utterance = new SpeechSynthesisUtterance(text);
  if (volume != null) {
    utterance.volume = volume;
  } else {
    utterance.volume = speechVolume;
  }
  if (alternateVoice != null) {
    utterance.voice = alternateVoice;
  } else {
    utterance.voice = voice;
  }

  if (synth.speaking) {
    // Sometimes the speech gets stuck saying it's speaking and never resets. This prevents any new
    // speech from starting.
    let done = false;
    utterance.onend = function () {
      done = true;
    };
    setTimeout(() => {
      if (!done) {
        synth.cancel();
        console.log("Speech stuck, cancelling");
      }
    }, 10000);
  }
  synth.speak(utterance);
}

function monitorPlantAll() {
  waitForElm("#croparea").then((croparea) => {
    setTimeout(() => {
      addListenerToPlantAllButton();
    }, 300);
  });
}

function monitorKitchen() {
  let polls = 0;
  function mutationCallback(mutationList, observer) {
    const newKitchen = $("#fireworks div.pages div[data-page=kitchen]");

    if (!newKitchen.length) {
      if (polls++ == 0) {
        debugLog("monitorKitchen: waiting for kitchen page");
      }
      setTimeout(() => {
        mutationCallback(mutationList, observer);
      }, 10);
      return;
    }
    const trigger = mutationList ? `${mutationList.length} mutation(s)` : "navigation";
    if (kitchen != newKitchen.get()[0]) {
      debugLog(
        `monitorKitchen: new page after ${polls} poll(s), trigger ${trigger}; matching pages: ` +
          newKitchen.get().map(describePage).join(", ")
      );
      delete lastDebugMessages.kitchen;
      kitchen = newKitchen.get()[0];
      updateKitchenButtons();
      if (observer != null) {
        observer.disconnect();
      }
      observer = new MutationObserver(mutationCallback);
      observer.observe(kitchen, {
        childList: true,
        attributes: false,
        subtree: false,
      });
    } else {
      debugLogChanged(
        "kitchen",
        `monitorKitchen: same page ${describePage(kitchen)}, not re-reading (trigger ${trigger})`
      );
    }
    polls = 0;
  }

  mutationCallback();
}

function monitorOven() {
  let polls = 0;
  function mutationCallback(mutationList, observer) {
    const newOven = $("#fireworks div.pages div[data-page=oven]");

    if (!newOven.length) {
      if (polls++ == 0) {
        debugLog("monitorOven: waiting for oven page");
      }
      setTimeout(() => {
        mutationCallback(mutationList, observer);
      }, 10);
      return;
    }
    const trigger = mutationList ? `${mutationList.length} mutation(s)` : "navigation";
    if (oven != newOven.get()[0]) {
      debugLog(
        `monitorOven: new page after ${polls} poll(s), trigger ${trigger}; matching pages: ` +
          newOven.get().map(describePage).join(", ")
      );
      delete lastDebugMessages.oven;
      oven = newOven.get()[0];
      updateOvenTimers();
      if (observer != null) {
        observer.disconnect();
      }
      observer = new MutationObserver(mutationCallback);
      observer.observe(oven, {
        childList: true,
        attributes: false,
        subtree: false,
      });
    } else {
      debugLogChanged(
        "oven",
        `monitorOven: same page ${describePage(oven)}, not re-reading (trigger ${trigger})`
      );
    }
    polls = 0;
  }

  mutationCallback();
}

function addLocationObserver(callback) {
  const config = { attributes: false, childList: true, subtree: false };
  const observer = new MutationObserver(callback);
  observer.observe(document.body, config);
  // Some navigations (e.g. kitchen to oven) don't change the body's children, but every
  // navigation adds a page here.
  for (const pages of $("#fireworks div.pages").get()) {
    observer.observe(pages, config);
  }
}

function observerCallback() {
  const url = new URL(window.location.href.replace("#!", ""));
  const pathname = url.pathname;
  const pages = $("#fireworks div.pages div[data-page]").get();
  debugLogChanged(
    "location",
    `Location ${window.location.href}; pages: ${pages.map(describePage).join(", ")}`
  );
  if (pathname.endsWith("/xfarm.php")) {
    monitorPlantAll();
  }
  // Kitchen and oven pages are found by their page element rather than the URL, so they're read
  // as soon as they're added even if the URL hasn't been updated yet. The monitors ignore pages
  // they've already read.
  const pageNames = pages.map((page) => page.getAttribute("data-page"));
  if (pageNames.includes("kitchen")) {
    monitorKitchen();
  }
  if (pageNames.includes("oven")) {
    monitorOven();
  }
}

$(document).ready(function () {
  $("div.pages").append(`
  <div id='action-announcements' class='action-announcements-box' style='
    z-index: 1;
    position: fixed;
    left: 0;
    right: 1;
    margin-left: 10px;
    bottom: 10px;
    background-color: rgba(0, 0, 0, 0.3);
    color: white;
    box-sizing: border-box;
    font-size: 0.8em;
    padding: 10px;
  '>
    <div id='crop-time-left' style='margin-bottom: 0.5em'>
      Crop Time Left: <span id="crop-time">Unknown</span>
    </div>
    <div id='cook-time-left'>Cook Time Left: <span id="cook-time">Unknown</span></div>
    <div id='stir-time-left'>Time till stir: <span id="stir-time">Unknown</span></div>
    <div id='taste-time-left'>Time till taste: <span id="taste-time">Unknown</span></div>
    <div id='season-time-left' style='margin-bottom: 0.5em'>
      Time till season: <span id="season-time">Unknown</span>
    </div>
    <button id='open-config'>Open Settings</button>
    <!-- <button id='debug'>Dump Debug</button> -->
  </div>
  `);

  $("#open-config").on("click", () => {
    if (gmc.frame == null) {
      gmc.open();
    } else {
      gmc.close();
    }
  });

  // This is useful for debugging but does nothing if the button is commented out in the HTML above.
  $("#debug").on("click", () => {
    console.log("Action Announcements Debug Info:");
    console.log(actionControls);
  });

  actionControls.stir.span = $("#stir-time-left span");
  actionControls.taste.span = $("#taste-time-left span");
  actionControls.season.span = $("#season-time-left span");
  actionControls.crop.span = $("#crop-time-left span");
  actionControls.cook.span = $("#cook-time-left span");

  addLocationObserver(observerCallback);
  observerCallback();

  setInterval(updateTimerSpans, 1000);
});
