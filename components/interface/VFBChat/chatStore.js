import { chatBaseUrl, sceneForChat, createSseParser, transcriptOf } from './chatClient';
import { parseSceneCommand, aboutSubject, asksForScene, asksForSelection, mentionsSelection, pointsAtSeveral, sceneItems, itemsNamed, imagesForTemplate } from './sceneIntent';
import { findExactTerm, termInfo } from './vfbLookup';

/*
 * The conversation, kept outside React so that closing the Chat tab does not
 * lose it and the search box can show the same answer. One store per page;
 * sessionStorage carries it over a reload of the same browser tab.
 *
 * say(text) decides who answers. Scene commands and "what is in my scene" are
 * answered here from the scene and two VFB lookups, in a second or so. All else
 * goes to the chat service. Nothing the service returns changes the scene:
 * changes come only from what the user typed or clicked, always as one change
 * set through window.vfbScene, so each can be undone.
 *
 * Wherever a term is opened, its image on the open template is preferred to the
 * bare term: the medulla painted on this brain says more than the class does.
 */

const STORAGE_KEY = 'vfb_chat_v1';
const MAX_STORED = 30;
// The service can hang while its model is overloaded; do not wait for ever.
const GIVE_UP_MS = 300000;
const MAX_IMAGES = 50;
const MAX_OTHERS = 6;

export function createChatStore (win) {
  var state = { messages: [], busy: false, steps: [], elapsed: 0 };
  var listeners = [];
  var nextId = 1;
  var context;
  var controller;
  var timer;
  // What each image was added for, so "hide the medulla" finds "ME on JRC2018Unisex".
  var labels = {};

  var set = function (change) {
    state = Object.assign({}, state, change);
    listeners.slice().forEach(listener => listener());
  };

  var save = function () {
    try {
      var kept = state.messages.filter(message => !message.streaming).slice(-MAX_STORED).map(function (message) {
        // Change set ids start again after a reload, so an old one must not be undoable.
        return Object.assign({}, message, { changeSet: undefined, stale: message.changeSet !== undefined || message.stale || undefined });
      });
      win.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ messages: kept, context: context, labels: labels }));
    } catch (e) {
      // Private window or full storage: the conversation just does not survive a reload.
    }
  };

  var restore = function () {
    try {
      var stored = JSON.parse(win.sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (stored && Array.isArray(stored.messages)) {
        state = Object.assign({}, state, { messages: stored.messages });
        context = stored.context;
        labels = stored.labels || {};
        nextId = stored.messages.reduce((most, message) => Math.max(most, message.id || 0), 0) + 1;
      }
    } catch (e) {
      // Unreadable: start afresh.
    }
  };

  var push = function (message) {
    var added = Object.assign({ id: nextId++ }, message);
    set({ messages: state.messages.concat([added]) });
    return added.id;
  };

  var patch = function (id, change) {
    set({ messages: state.messages.map(message => message.id === id ? Object.assign({}, message, change) : message) });
  };

  var bridge = () => win.vfbScene;

  var snapshot = function () {
    try {
      return bridge() ? bridge().snapshot() : undefined;
    } catch (e) {
      return undefined;
    }
  };

  // An answer that is silent for half a minute looks stuck: run a clock.
  var begin = function (step) {
    var started = Date.now();
    clearInterval(timer);
    timer = setInterval(() => set({ elapsed: Math.round((Date.now() - started) / 1000) }), 1000);
    set({ busy: true, steps: [step], elapsed: 0 });
  };

  var end = function () {
    clearInterval(timer);
    controller = undefined;
    set({ busy: false, steps: [], elapsed: 0 });
    save();
  };

  var change = function (actions, label) {
    var result = bridge() ? bridge().apply(actions, { source: 'chat', label: label }) : { ok: false };
    return result.ok ? result.changeSet : undefined;
  };

  var addImages = function (images, label) {
    images.forEach(function (image) {
      labels[image.id] = label;
    });
    return change([{ op: 'add', ids: images.map(image => image.id) }, { op: 'focus', ids: [images[0].id] }], 'add ' + label);
  };

  // Images of a term for the open template, and the template's name.
  var lookUpImages = function (id) {
    var template = (snapshot() || {}).template;
    return Promise.all([termInfo(id), template ? termInfo(template) : undefined]).then(function (infos) {
      var found = imagesForTemplate(infos[0], infos[1], template, MAX_IMAGES);
      return Object.assign(found, { info: infos[0], templateName: (infos[1] && infos[1].Name) || 'the open template' });
    });
  };

  /* Open a term's page in Term Info. Not a scene change worth undoing. */
  var openTerm = function (id) {
    if (bridge()) {
      bridge().apply([{ op: 'focus', id: id }], { source: 'chat-info', label: '' });
    }
  };

  /*
   * Bring a term up as its image on the open template: one that is already in
   * the scene if there is one, else the best one VFB has. Resolves with
   * { status: 'added' | 'shown' | 'present' | 'none', changeSet, image, found }.
   */
  var openImage = function (id, label) {
    return lookUpImages(id).then(function (found) {
      var name = (found.info && found.info.Name) || label || id;
      var loaded = sceneItems(snapshot());
      var image = found.images.find(entry => loaded.some(item => item.id === entry.id));
      if (image !== undefined) {
        var hidden = !loaded.find(item => item.id === image.id).visible;
        bridge().apply([{ op: 'focus', id: image.id }], { source: 'chat-info', label: '' });
        return { status: hidden ? 'shown' : 'present', image: image, name: name, found: found, changeSet: hidden ? change([{ op: 'show', ids: [image.id] }], 'show ' + name) : undefined };
      }
      image = found.images[0];
      return { status: image === undefined ? 'none' : 'added', image: image, name: name, found: found, changeSet: image === undefined ? undefined : addImages([image], name) };
    });
  };

  var othersOf = result => result.found.images.filter(image => image.id !== result.image.id).slice(0, MAX_OTHERS);

  var describeOpened = function (result) {
    return result.status === 'added' ? 'Added ' + result.image.label + ', aligned to ' + result.found.templateName + '.'
      : result.image.label + (result.status === 'shown' ? ' shown again.' : ' is already in the scene.');
  };

  var noImage = function (result) {
    var others = result.found.otherTemplates.length;
    return 'VFB has no image of ' + result.name + ' aligned to ' + result.found.templateName + (others > 0 ? ', though it has some on ' + (others === 1 ? 'another template' : others + ' other templates') : '') + ', so its Term Info was opened instead.';
  };

  /*
   * A term was clicked: open its image, or its Term Info when it has none here.
   * quiet is for links, where falling back to Term Info needs no comment.
   */
  var showTerm = function (id, label, quiet) {
    return openImage(id, label).then(function (result) {
      if (result.status === 'none') {
        openTerm(id);
        if (!quiet) {
          push({ role: 'note', local: true, content: noImage(result) });
        }
      } else if (result.changeSet !== undefined) {
        push({ role: 'action', local: true, content: describeOpened(result), changeSet: result.changeSet });
      }
      save();
    }).catch(function () {
      openTerm(id);
    });
  };

  /* applied | undone | undefined (never applied, or from before a reload). */
  var changeState = function (changeSet) {
    var entry = changeSet !== undefined && bridge() ? bridge().history().find(item => item.id === changeSet) : undefined;
    return entry === undefined ? undefined : (entry.undone ? 'undone' : 'applied');
  };

  var undo = function (changeSet) {
    return bridge() ? bridge().undo(changeSet) : { ok: false };
  };

  var ask = function (question, options) {
    var settings = options || {};
    var userId = settings.userId || push({ role: 'user', content: question, sent: settings.sent });
    var answerId;
    var done = false;
    var errorText;
    var timedOut = false;
    begin('Thinking');

    var answer = function (fields) {
      if (answerId === undefined) {
        answerId = push(Object.assign({ role: 'assistant', content: '' }, fields));
      } else {
        patch(answerId, fields);
      }
    };
    var current = () => (state.messages.find(message => message.id === answerId) || { content: '' }).content;

    var feed = createSseParser(function (name, data) {
      if (name === 'status') {
        var step = String(data.message || '').replace(/[.\u2026\s]+$/, '');
        if (step !== '' && state.steps[state.steps.length - 1] !== step) {
          set({ steps: state.steps.concat([step]) });
        }
      } else if (name === 'delta') {
        if (state.steps.length > 0) {
          set({ steps: [] });
        }
        answer({ content: current() + String(data.text || ''), streaming: true });
      } else if (name === 'draft_discarded') {
        answer({ content: '', streaming: true });
      } else if (name === 'result') {
        done = true;
        context = data.context || context;
        var fields = { content: String(data.response || ''), streaming: false };
        ['images', 'terms', 'followOns', 'graphs', 'tables', 'sources'].forEach(function (key) {
          fields[key] = Array.isArray(data[key]) ? data[key] : [];
        });
        answer(fields);
      } else if (name === 'error') {
        done = true;
        errorText = String(data.message || 'The chat service reported an error.');
      }
    });

    var mine = typeof AbortController === 'function' ? new AbortController() : undefined;
    controller = mine;
    var limit = setTimeout(function () {
      timedOut = true;
      if (mine) {
        mine.abort();
      }
    }, GIVE_UP_MS);

    return win.fetch(chatBaseUrl(win) + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: mine ? mine.signal : undefined,
      body: JSON.stringify({
        messages: transcriptOf(state.messages.filter(message => message.id <= userId)),
        scene: settings.scene || sceneForChat(snapshot()),
        context: context,
        focus: settings.focus && settings.focus.id && settings.focus.query_type ? { id: settings.focus.id, query_type: settings.focus.query_type } : undefined
      })
    }).then(function (response) {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }
      if (!response.body || typeof response.body.getReader !== 'function') {
        return response.text().then(text => feed(text + '\n'));
      }
      var reader = response.body.getReader();
      var decoder = new TextDecoder();
      var pump = () => reader.read().then(function (part) {
        feed(part.done ? decoder.decode() + '\n' : decoder.decode(part.value, { stream: true }));
        return part.done ? undefined : pump();
      });
      return pump();
    }).then(function () {
      if (!done) {
        errorText = 'The answer ended early. Please try again.';
      }
    }).catch(function (error) {
      if (timedOut) {
        errorText = 'The chat service did not answer within five minutes. It may be overloaded; please try again later.';
      } else if (!error || error.name !== 'AbortError') {
        errorText = 'The chat service could not be reached. Please try again in a moment.';
      }
    }).then(function () {
      clearTimeout(limit);
      if (answerId !== undefined && !done) {
        // Stopped part way: keep what arrived, out of the next question's history.
        patch(answerId, { streaming: false, local: true });
      }
      if (errorText !== undefined) {
        push({ role: 'error', local: true, content: errorText });
      }
      end();
    });
  };

  // Answered here: neither side of the exchange is sent to the service later.
  var reply = function (userId, message) {
    patch(userId, { local: true });
    push(Object.assign({ role: 'assistant', local: true }, message));
    save();
  };

  var describeItems = function (items) {
    return items.map(item => '- ' + (item.name || item.id) + (item.visible ? '' : ' (hidden)')).join('\n');
  };

  var askAbout = items => items.slice(0, 12).map(item => ({ id: item.id, label: 'What is ' + (item.name || item.id) + '?' }));

  var runCommand = function (command, text, userId) {
    var scene = snapshot();
    if (command.op === 'undo') {
      var last = bridge() ? bridge().history().filter(entry => !entry.undone && entry.label !== '').pop() : undefined;
      var undone = last !== undefined && undo(last.id).ok;
      reply(userId, { role: 'note', content: undone ? 'Undone: ' + last.label + '.' : 'There is no change to undo.' });
      return undefined;
    }
    var named = itemsNamed(scene, command.subject, labels);
    if (command.op !== 'show') {
      if (named.length === 0) {
        if (command.subject.split(/\s+/).length > 6) {
          return ask(text, { userId: userId });
        }
        reply(userId, { role: 'note', content: 'Nothing in the scene is called \u201c' + command.subject + '\u201d.' });
        return undefined;
      }
      var set1 = change([{ op: command.op, ids: named.map(item => item.id) }], command.op + ' ' + command.subject);
      reply(userId, { role: 'action', content: (command.op === 'hide' ? 'Hid ' : 'Removed ') + named.map(item => item.name || item.id).join(', ') + '.', changeSet: set1 });
      return undefined;
    }
    if (named.length > 0) {
      var hidden = named.filter(item => !item.visible).map(item => item.id);
      var set2 = hidden.length > 0 ? change([{ op: 'show', ids: hidden }], 'show ' + command.subject) : undefined;
      reply(userId, { role: 'action', content: named.map(item => item.name || item.id).join(', ') + (hidden.length > 0 ? ' shown again.' : ' is already in the scene.'), changeSet: set2 });
      return undefined;
    }
    begin('Looking up ' + command.subject + ' in VFB');
    return findExactTerm(command.subject, (scene || {}).template).then(function (term) {
      return term === undefined ? undefined : openImage(term.short_form, term.label).then(result => ({ term: term, result: result }));
    }).catch(() => undefined).then(function (opened) {
      if (opened === undefined) {
        // Not the name of a term, or the lookup failed: the service may do better.
        return ask(text, { userId: userId });
      }
      var result = opened.result;
      var term = { id: opened.term.short_form, label: opened.term.label };
      if (result.status === 'none') {
        openTerm(term.id);
        reply(userId, { role: 'shown', term: term, others: [], content: noImage(result) });
      } else {
        reply(userId, { role: 'shown', term: term, others: othersOf(result), content: describeOpened(result), changeSet: result.changeSet });
      }
      end();
      return undefined;
    });
  };

  /*
   * "What is the medulla?" is answered by the service, but its image can be up
   * at once. Nothing is said when the question names no term or has no image.
   */
  var illustrate = function (text) {
    var subject = aboutSubject(text);
    if (subject === undefined) {
      return;
    }
    findExactTerm(subject, (snapshot() || {}).template).then(function (term) {
      return term === undefined ? undefined : openImage(term.short_form, term.label);
    }).then(function (result) {
      if (result !== undefined && result.changeSet !== undefined) {
        push({ role: 'action', local: true, content: describeOpened(result), changeSet: result.changeSet });
        save();
      }
    }).catch(() => undefined);
  };

  /* Everything typed comes through here. */
  var say = function (raw) {
    var text = String(raw || '').trim();
    if (text === '' || state.busy) {
      return Promise.resolve();
    }
    var userId = push({ role: 'user', content: text });
    var scene = snapshot();
    var command = scene ? parseSceneCommand(text) : undefined;
    if (command !== undefined && !asksForScene(text)) {
      return Promise.resolve(runCommand(command, text, userId));
    }
    if (scene) {
      var items = sceneItems(scene);
      var selected = sceneItems(scene, true);
      if (asksForScene(text)) {
        reply(userId, items.length === 0
          ? { content: 'Only the template is loaded.' }
          : { content: 'Besides the template, the scene holds ' + items.length + (items.length === 1 ? ' item:' : ' items:') + '\n\n' + describeItems(items), about: askAbout(items) });
        return Promise.resolve();
      }
      if (asksForSelection(text) && selected.length !== 1) {
        reply(userId, selected.length === 0
          ? { role: 'note', content: 'Nothing is selected in the viewer.' }
          : { content: selected.length + ' items are selected:\n\n' + describeItems(selected), about: askAbout(selected) });
        return Promise.resolve();
      }
      if (mentionsSelection(text) && selected.length === 0) {
        reply(userId, { role: 'note', content: 'Nothing is selected in the viewer. Select an item first, or name it in your question.' });
        return Promise.resolve();
      }
      var several = selected.length > 1 ? selected : items;
      if (several.length > 1 && (selected.length > 1 && mentionsSelection(text) || pointsAtSeveral(text) && context === undefined)) {
        reply(userId, { role: 'note', content: 'That points at ' + several.length + ' items, and the chat can only answer about one at a time so far. Pick one:', about: askAbout(several) });
        return Promise.resolve();
      }
      illustrate(text);
    }
    return ask(text, { userId: userId });
  };

  if (win.addEventListener) {
    // Undone from the History menu, or by the user elsewhere: redraw the buttons.
    win.addEventListener('vfbscene:changed', () => set({}));
  }
  restore();

  return {
    getState: () => state,
    subscribe: function (listener) {
      listeners.push(listener);
      return function () {
        listeners = listeners.filter(entry => entry !== listener);
      };
    },
    say: say,
    /* A chip: the service gave the wording and the query, so skip the reading. */
    askChip: chip => state.busy ? Promise.resolve() : ask(chip.query || chip.label, { focus: chip }),
    /* About one scene item: shown by name, sent by id. */
    askAboutItem: item => state.busy ? Promise.resolve() : ask(item.label, { sent: 'What is ' + item.id + '?' }),
    stop: function () {
      if (controller) {
        controller.abort();
      }
    },
    clear: function () {
      if (!state.busy) {
        context = undefined;
        set({ messages: [] });
        save();
      }
    },
    openTerm: openTerm,
    showTerm: showTerm,
    changeState: changeState,
    undo: undo
  };
}

var shared;

/** The page's one conversation. */
export function chatStore () {
  if (shared === undefined) {
    shared = createChatStore(window);
  }
  return shared;
}
