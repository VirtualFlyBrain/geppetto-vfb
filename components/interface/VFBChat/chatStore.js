import { chatBaseUrl, sceneForChat, createSseParser, transcriptOf } from './chatClient';
import { parseSceneCommand, parseSceneCommands, commandBeforeQuestion, subjectsOf, isPronoun, aboutSubject, asksForScene, asksForSelection, mentionsSelection, pointsAtSeveral, sceneItems, itemsNamed, imagesForTemplate } from './sceneIntent';
import { findExactTerm, findMisspelt, listedImages, termInfo } from './vfbLookup';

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
/*
 * The service can hang while its model is overloaded; do not wait for ever.
 * Good answers have taken seven minutes on a busy day.
 */
const GIVE_UP_MS = 600000;
const ARRIVE_MS = 20000;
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
  // What "it" is: the term last shown or answered about.
  var lastTerm;
  // Images asked for that may still be loading.
  var arriving = [];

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
    arriving = arriving.concat(images.map(image => image.id));
    return change([{ op: 'add', ids: images.map(image => image.id) }, { op: 'focus', ids: [images[0].id] }], 'add ' + label);
  };

  // Images of a term for the open template, and the template's name.
  var lookUpImages = function (id) {
    var template = (snapshot() || {}).template;
    return Promise.all([termInfo(id), template ? termInfo(template) : undefined]).then(function (infos) {
      var found = imagesForTemplate(infos[0], infos[1], template, MAX_IMAGES);
      Object.assign(found, { info: infos[0], templateName: (infos[1] && infos[1].Name) || 'the open template' });
      var all = ((infos[0] && infos[0].Queries) || []).find(query => query.query === 'ListAllAvailableImages');
      found.total = all ? all.count : 0;
      if (found.images.length > 0 || !template || infos[0].IsIndividual || !(found.total > 0)) {
        return found;
      }
      return listedImages(id, template).then(images => Object.assign(found, { images: images }));
    });
  };

  /* Resolves once what was just added is in the scene: "make it red" comes quickly. */
  var allArrived = function () {
    var started = Date.now();
    var check = function (resolve) {
      var here = sceneItems(snapshot()).map(item => item.id);
      arriving = arriving.filter(id => here.indexOf(id) === -1);
      if (arriving.length === 0 || Date.now() - started > ARRIVE_MS) {
        arriving = [];
        resolve();
      } else {
        setTimeout(() => check(resolve), 250);
      }
    };
    return new Promise(check);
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
      lastTerm = { id: id, label: name };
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
    // One neuron of a type is an example, and there may be thousands more.
    var example = result.found.info && !result.found.info.IsIndividual && !result.image.painted
      ? ', an example of ' + result.name + (result.found.total > 1 ? ' (VFB has ' + result.found.total.toLocaleString('en-GB') + ' images in all)' : '') : '';
    return result.status === 'added' ? 'Added ' + result.image.label + example + ', aligned to ' + result.found.templateName + '.'
      : result.image.label + (result.status === 'shown' ? ' shown again.' : ' is already in the scene.');
  };

  var noImage = function (result) {
    var others = result.found.otherTemplates.length;
    return 'No image of ' + result.name + ' aligned to ' + result.found.templateName + ' was found' + (others > 0 ? ', though VFB has some on ' + (others === 1 ? 'another template' : others + ' other templates') : '') + ', so its Term Info was opened instead.';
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
    arriving = [];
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
        if (fields.terms.length > 0 && fields.terms[0].id) {
          lastTerm = { id: fields.terms[0].id, label: fields.terms[0].label || fields.terms[0].name };
        }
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
        errorText = 'The chat service did not answer within ten minutes. It may be overloaded; please try again later.';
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

  var DONE = { hide: 'Hid ', remove: 'Removed ', select: 'Selected ', zoom: 'Zoomed to ', colour: 'Recoloured ' };

  var namesList = items => items.map(item => item.name || item.id).join(', ');

  /* The scene items a command is about. */
  var targetsOf = function (scene, command) {
    var subject = command.subject;
    if (isPronoun(subject)) {
      var selected = sceneItems(scene, true);
      return selected.length > 0 || lastTerm === undefined ? selected
        : sceneItems(scene).filter(item => item.id === lastTerm.id || labels[item.id] === lastTerm.label);
    }
    var whole = itemsNamed(scene, subject, labels);
    if (whole.length > 0 || command.op === 'show') {
      return whole;
    }
    // "hide the medulla and the lobula": all of them, or none.
    var parts = subjectsOf(subject).map(part => itemsNamed(scene, part, labels));
    if (parts.length > 1 && parts.every(found => found.length > 0)) {
      return parts.reduce((all, found) => all.concat(found.filter(item => all.indexOf(item) === -1)), []);
    }
    // The template is no item, but it can be hidden and shown.
    var template = ((scene || {}).loaded || []).filter(item => item.template);
    return /^(?:template|template brain|background|brain|outline)$/i.test(subject) && ['hide', 'colour', 'zoom'].indexOf(command.op) > -1 ? template : [];
  };

  /*
   * A command on what is already in the scene. Returns false when it names
   * nothing there and the service should have a go at the text.
   */
  var changeItems = function (command, userId) {
    var scene = snapshot();
    if (command.op === 'undo') {
      var last = bridge() ? bridge().history().filter(entry => !entry.undone && entry.label !== '').pop() : undefined;
      var undone = last !== undefined && undo(last.id).ok;
      reply(userId, { role: 'note', content: undone ? 'Undone: ' + last.label + '.' : 'There is no change to undo.' });
      return true;
    }
    if (command.op === 'tab') {
      bridge().apply([{ op: 'tab', tab: command.tab }], { source: 'chat-info', label: '' });
      reply(userId, { role: 'note', content: 'Opened ' + command.subject + '.' });
      return true;
    }
    if (command.op === 'clear') {
      var all = sceneItems(scene).map(item => item.id);
      var cleared = all.length > 0 ? change([{ op: 'remove', ids: all }], 'clear the scene') : undefined;
      reply(userId, all.length > 0 ? { role: 'action', content: 'Removed everything but the template.', changeSet: cleared } : { role: 'note', content: 'Only the template is loaded.' });
      return true;
    }
    var items = targetsOf(scene, command);
    if (items.length === 0) {
      if (command.subject.split(/\s+/).length > 6) {
        return false;
      }
      reply(userId, {
        role: 'note', content: /^(?:everything|all)$/i.test(command.subject) ? 'Only the template is loaded.'
          : isPronoun(command.subject) ? 'Nothing is selected. Name the item, or select it first.'
            : 'Nothing in the scene is called \u201c' + command.subject + '\u201d. To add it, say \u201cshow ' + command.subject + '\u201d.' 
      });
      return true;
    }
    var ids = items.map(item => item.id);
    if (command.op === 'only') {
      var rest = sceneItems(scene).filter(item => ids.indexOf(item.id) === -1 && item.visible).map(item => item.id);
      var only = change([{ op: 'show', ids: ids }].concat(rest.length > 0 ? [{ op: 'hide', ids: rest }] : []), 'show only ' + command.subject);
      reply(userId, { role: 'action', content: 'Showing only ' + namesList(items) + (rest.length > 0 ? '; ' + rest.length + (rest.length === 1 ? ' other item is' : ' other items are') + ' hidden.' : '.'), changeSet: only });
      return true;
    }
    // Moving the camera is nothing the bridge can put back: no label, so not in the History menu.
    var done = change([Object.assign({ op: command.op, ids: ids }, command.op === 'colour' ? { colour: command.colour } : {})], command.op === 'zoom' ? '' : command.op + ' ' + command.subject);
    reply(userId, { role: 'action', content: DONE[command.op] + namesList(items) + '.', changeSet: command.op === 'zoom' ? undefined : done });
    return true;
  };

  /* Find a term by name, by "it", or by a name with a slip in it. */
  var findToShow = function (subject) {
    if (isPronoun(subject)) {
      return Promise.resolve(lastTerm ? { short_form: lastTerm.id, label: lastTerm.label } : undefined);
    }
    return findExactTerm(subject, (snapshot() || {}).template).catch(() => undefined);
  };

  var showOne = function (term, userId) {
    return openImage(term.short_form, term.label).then(function (result) {
      var shown = { id: term.short_form, label: term.label };
      if (result.status === 'none') {
        openTerm(shown.id);
        reply(userId, { role: 'shown', term: shown, others: [], content: noImage(result) });
      } else {
        reply(userId, { role: 'shown', term: shown, others: othersOf(result), content: describeOpened(result), changeSet: result.changeSet });
      }
      return true;
    });
  };

  /*
   * "show X", where X may be several things. Resolves with false, having done
   * nothing, unless every one of them is a term.
   */
  var show = function (command, userId) {
    var here = targetsOf(snapshot(), command);
    if (here.length > 0) {
      var hidden = here.filter(item => !item.visible).map(item => item.id);
      var shown = hidden.length > 0 ? change([{ op: 'show', ids: hidden }], 'show ' + command.subject) : undefined;
      reply(userId, { role: 'action', content: namesList(here) + (hidden.length > 0 ? ' shown again.' : here.length > 1 ? ' are already in the scene.' : ' is already in the scene.'), changeSet: shown });
      return Promise.resolve(true);
    }
    if (/^(?:the )?template$/i.test(command.subject)) {
      var template = ((snapshot() || {}).loaded || []).filter(item => item.template).map(item => item.id);
      reply(userId, { role: 'action', content: 'Template shown.', changeSet: change([{ op: 'show', ids: template }], 'show the template') });
      return Promise.resolve(true);
    }
    if (/^(?:everything|all)$/i.test(command.subject)) {
      reply(userId, { role: 'note', content: 'Only the template is loaded. Name something to add.' });
      return Promise.resolve(true);
    }
    return findToShow(command.subject).then(function (term) {
      if (term !== undefined) {
        return showOne(term, userId);
      }
      var parts = subjectsOf(command.subject);
      if (parts.length > 1) {
        return Promise.all(parts.map(findToShow)).then(function (terms) {
          return terms.every(found => found !== undefined) && terms.reduce((before, found) => before.then(() => showOne(found, userId)), Promise.resolve(true));
        });
      }
      return findMisspelt(command.subject).catch(() => undefined).then(function (guess) {
        if (guess === undefined) {
          return false;
        }
        push({ role: 'note', local: true, content: 'No term is called \u201c' + command.subject + '\u201d. Showing ' + guess.label + '.' });
        return showOne(guess, userId);
      });
    }).catch(() => false);
  };

  var runCommand = function (command, text, userId) {
    if (command.op !== 'show') {
      begin('Changing the scene');
      return allArrived().then(function () {
        if (!changeItems(command, userId)) {
          return ask(text, { userId: userId });
        }
        end();
        return undefined;
      });
    }
    begin('Looking up ' + command.subject + ' in VFB');
    return show(command, userId).then(function (done) {
      if (!done) {
        // Not the name of a term, or the lookup failed: the service may do better.
        return ask(text, { userId: userId });
      }
      end();
      return undefined;
    });
  };

  /* "hide the medulla and show the lobula", in order. */
  var runCommands = function (commands, userId) {
    begin('Changing the scene');
    return commands.reduce((before, command) => before.then(() => command.op === 'show' ? undefined : allArrived()).then(function () {
      if (command.op !== 'show') {
        if (!changeItems(command, userId)) {
          reply(userId, { role: 'note', content: 'Nothing in the scene is called \u201c' + command.subject + '\u201d.' });
        }
        return undefined;
      }
      return show(command, userId).then(function (done) {
        if (!done) {
          reply(userId, { role: 'note', content: 'VFB has no term called \u201c' + command.subject + '\u201d.' });
        }
      });
    }), Promise.resolve()).then(end);
  };

  /* "show me DA1 lPN and tell me its transmitter": show it, then ask the whole. */
  var showThenAsk = function (command, text, userId) {
    findToShow(command.subject).then(term => term === undefined ? undefined : openImage(term.short_form, term.label)).then(function (result) {
      if (result !== undefined && result.changeSet !== undefined) {
        push({ role: 'action', local: true, content: describeOpened(result), changeSet: result.changeSet });
        save();
      }
    }).catch(() => undefined);
    return ask(text, { userId: userId });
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
    var commands = scene ? parseSceneCommands(text) : undefined;
    if (commands !== undefined) {
      return runCommands(commands, userId);
    }
    var before = scene ? commandBeforeQuestion(text) : undefined;
    if (before !== undefined) {
      return showThenAsk(before, text, userId);
    }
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
        lastTerm = undefined;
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
