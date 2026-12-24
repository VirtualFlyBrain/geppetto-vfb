/*
 * Scene bridge: one small, closed API over the scene for anything that needs
 * to read or drive it from outside VFBMain (first user: the chat widget).
 *
 *   window.vfbScene.snapshot()            what is loaded, selected, visible
 *   window.vfbScene.apply(actions, meta)  run a validated list as ONE change set
 *   window.vfbScene.undo(changeSetId)     revert a change set (default: the last)
 *   window.vfbScene.history()             change sets so far
 *
 * Why a bridge rather than more window.* functions: the callers are not
 * trusted to be right. Every action is checked against a fixed vocabulary and
 * the whole list is rejected before anything runs if one entry is bad, so a
 * malformed request can never half-apply. Nothing here evaluates code.
 *
 * Each apply() records the inverse of what it actually changed, so undo puts
 * back only that: an id that was already loaded is not removed by undoing an
 * "add" that named it.
 *
 * Loading is asynchronous (addVfbId goes through the load manager), so apply()
 * returns as soon as the requests are queued; `pending` in the result and in
 * snapshot() says what is still on its way. A "vfbscene:changed" event fires
 * on window after every apply and undo.
 */

export const SCENE_OPS = ['add', 'remove', 'select', 'show', 'hide', 'colour', 'zoom', 'focus', 'tab'];

// FlexLayout component names (configuration/VFBMain/layoutModel.js).
export const SCENE_TABS = ['termInfo', 'canvas', 'sliceViewer', 'treeBrowser', 'vfbGraph', 'vfbListViewer', 'vfbCircuitBrowser'];

// Ids a single change set may load. Each one is a websocket fetch plus geometry.
export const MAX_ADD_PER_CHANGESET = 20;
export const MAX_ACTIONS_PER_CHANGESET = 50;

var ID_PATTERN = /^[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+$/;
var COLOUR_PATTERN = /^(#|0x)[0-9a-fA-F]{6}$/;

var asList = function (value) {
  if (value === undefined || value === null) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
};

/**
 * Check a list of actions. Returns { ok, errors, actions } where actions is a
 * normalised copy ({ op, ids, colour?, tab? }). Pure: touches no scene state.
 */
export function validateSceneActions (actions) {
  var errors = [];
  var clean = [];
  if (!Array.isArray(actions) || actions.length === 0) {
    return { ok: false, errors: ['actions must be a non-empty array'], actions: [] };
  }
  if (actions.length > MAX_ACTIONS_PER_CHANGESET) {
    errors.push('too many actions: ' + actions.length + ' (limit ' + MAX_ACTIONS_PER_CHANGESET + ')');
  }
  var adds = {};
  actions.forEach(function (action, index) {
    var where = 'action ' + index + ': ';
    if (action === null || typeof action !== 'object') {
      errors.push(where + 'not an object');
      return;
    }
    if (SCENE_OPS.indexOf(action.op) === -1) {
      errors.push(where + 'unknown op "' + String(action.op) + '"');
      return;
    }
    var entry = { op: action.op, ids: [] };
    if (action.op === 'tab') {
      if (SCENE_TABS.indexOf(action.tab) === -1) {
        errors.push(where + 'unknown tab "' + String(action.tab) + '"');
        return;
      }
      entry.tab = action.tab;
      clean.push(entry);
      return;
    }
    var ids = asList(action.ids !== undefined ? action.ids : action.id);
    if (ids.length === 0) {
      errors.push(where + action.op + ' needs ids');
      return;
    }
    var bad = ids.filter(function (id) {
      return typeof id !== 'string' || !ID_PATTERN.test(id);
    });
    if (bad.length > 0) {
      errors.push(where + 'invalid id(s): ' + bad.map(String).join(', '));
      return;
    }
    if (action.op === 'focus' && ids.length !== 1) {
      errors.push(where + 'focus takes exactly one id');
      return;
    }
    if (action.op === 'colour') {
      if (typeof action.colour !== 'string' || !COLOUR_PATTERN.test(action.colour)) {
        errors.push(where + 'colour must be #RRGGBB or 0xRRGGBB');
        return;
      }
      entry.colour = action.colour;
    }
    if (action.op === 'add') {
      ids.forEach(function (id) {
        adds[id] = true;
      });
    }
    entry.ids = ids.slice();
    clean.push(entry);
  });
  var addCount = Object.keys(adds).length;
  if (addCount > MAX_ADD_PER_CHANGESET) {
    errors.push('too many ids to add in one change set: ' + addCount + ' (limit ' + MAX_ADD_PER_CHANGESET + ')');
  }
  return { ok: errors.length === 0, errors: errors, actions: errors.length === 0 ? clean : [] };
}

/**
 * Build a bridge over an environment. Everything the bridge touches comes in
 * through `env`, so it can be exercised without Geppetto:
 *   env.listInstances()        root instances in the scene
 *   env.getInstance(path)      instance or undefined (must not throw)
 *   env.sceneController        GEPPETTO.SceneController
 *   env.addIds(ids), env.setFocus(id), env.showTab(name)
 *   env.templateId(), env.pendingIds(), env.focusId(), env.refreshStack()
 *   env.emit(detail)           optional change notification
 */
export function createSceneBridge (env) {
  var changeSets = [];
  var counter = 0;

  var isSelected = function (instance) {
    try {
      return typeof instance.isSelected === 'function' && instance.isSelected() === true;
    } catch (e) {
      return false;
    }
  };

  // A term only has isVisible() once it has geometry in the scene.
  var isVisible = function (instance) {
    try {
      return typeof instance.isVisible === 'function' && env.sceneController.isVisible([instance]) === true;
    } catch (e) {
      return false;
    }
  };

  var colourOf = function (instance) {
    try {
      return typeof instance.getColor === 'function' ? instance.getColor() : undefined;
    } catch (e) {
      return undefined;
    }
  };

  var nameOf = function (instance) {
    try {
      return typeof instance.getName === 'function' ? instance.getName() : undefined;
    } catch (e) {
      return undefined;
    }
  };

  var loadedIds = function () {
    return env.listInstances().map(function (instance) {
      return instance.getId();
    }).filter(function (id) {
      return typeof id === 'string' && ID_PATTERN.test(id);
    });
  };

  var snapshot = function () {
    var template = env.templateId();
    var loaded = [];
    var selected = [];
    env.listInstances().forEach(function (instance) {
      var id = instance.getId();
      if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        return;
      }
      var sel = isSelected(instance);
      if (sel) {
        selected.push(id);
      }
      loaded.push({
        id: id,
        name: nameOf(instance),
        template: id === template,
        hasGeometry: typeof instance.isVisible === 'function',
        visible: isVisible(instance),
        selected: sel,
        colour: colourOf(instance)
      });
    });
    return {
      v: 2,
      template: template,
      focus: env.focusId(),
      selected: selected,
      loaded: loaded,
      pending: env.pendingIds()
    };
  };

  // Runs one normalised action; returns the inverse actions for what it changed.
  var run = function (action) {
    var inverse = [];
    var present = loadedIds();
    var each = function (fn) {
      action.ids.forEach(function (id) {
        var instance = env.getInstance(id);
        if (instance !== undefined && instance !== null) {
          fn(instance, id);
        }
      });
    };
    switch (action.op) {
    case 'add': {
      var fresh = action.ids.filter(function (id) {
        return present.indexOf(id) === -1;
      });
      if (fresh.length > 0) {
        env.addIds(fresh);
        inverse.push({ op: 'remove', ids: fresh });
      }
      break;
    }
    case 'remove': {
      var template = env.templateId();
      var removed = [];
      each(function (instance, id) {
        // The template is the coordinate space: never removed through the bridge.
        if (id !== template && typeof instance.delete === 'function') {
          instance.delete();
          removed.push(id);
        }
      });
      if (removed.length > 0) {
        inverse.push({ op: 'add', ids: removed });
      }
      break;
    }
    case 'select': {
      var before = snapshot().selected;
      env.sceneController.deselectAll();
      each(function (instance) {
        if (typeof instance.select === 'function') {
          instance.select();
        }
      });
      if (before.length > 0) {
        inverse.push({ op: 'select', ids: before });
      }
      break;
    }
    case 'show':
    case 'hide': {
      var want = action.op === 'show';
      var changed = [];
      each(function (instance, id) {
        if (typeof instance.isVisible === 'function' && isVisible(instance) !== want) {
          if (want) {
            instance.show();
          } else {
            instance.hide();
          }
          changed.push(id);
        }
      });
      if (changed.length > 0) {
        env.refreshStack();
        inverse.push({ op: want ? 'hide' : 'show', ids: changed });
      }
      break;
    }
    case 'colour': {
      each(function (instance, id) {
        if (typeof instance.setColor === 'function') {
          var old = colourOf(instance);
          instance.setColor(action.colour);
          if (typeof old === 'string' && COLOUR_PATTERN.test(old)) {
            inverse.push({ op: 'colour', ids: [id], colour: old });
          }
        }
      });
      break;
    }
    case 'zoom': {
      var targets = [];
      each(function (instance) {
        targets.push(instance);
      });
      if (targets.length > 0) {
        env.sceneController.zoomTo(targets);
      }
      break;
    }
    case 'focus': {
      var previous = env.focusId();
      env.setFocus(action.ids[0]);
      if (typeof previous === 'string' && ID_PATTERN.test(previous) && previous !== action.ids[0]) {
        inverse.push({ op: 'focus', ids: [previous] });
      }
      break;
    }
    case 'tab':
      env.showTab(action.tab);
      break;
    default:
      break;
    }
    return inverse;
  };

  var runAll = function (actions) {
    var inverse = [];
    actions.forEach(function (action) {
      // Inverses replay in reverse order.
      inverse = run(action).concat(inverse);
    });
    return inverse;
  };

  var notify = function (kind, changeSet) {
    if (typeof env.emit === 'function') {
      env.emit({ kind: kind, changeSet: changeSet.id, source: changeSet.source, label: changeSet.label });
    }
  };

  var apply = function (actions, meta) {
    var checked = validateSceneActions(actions);
    if (!checked.ok) {
      return { ok: false, errors: checked.errors };
    }
    var info = meta || {};
    var changeSet = {
      id: 'cs' + (++counter),
      source: typeof info.source === 'string' ? info.source : 'api',
      label: typeof info.label === 'string' ? info.label.slice(0, 200) : '',
      at: new Date().toISOString(),
      actions: checked.actions,
      inverse: [],
      undone: false
    };
    changeSet.inverse = runAll(checked.actions);
    changeSets.push(changeSet);
    notify('applied', changeSet);
    return { ok: true, changeSet: changeSet.id, undoable: changeSet.inverse.length > 0, pending: env.pendingIds() };
  };

  var undo = function (changeSetId) {
    var target;
    for (var i = changeSets.length - 1; i >= 0; i--) {
      if (!changeSets[i].undone && (changeSetId === undefined || changeSets[i].id === changeSetId)) {
        target = changeSets[i];
        break;
      }
    }
    if (target === undefined) {
      return { ok: false, errors: ['nothing to undo'] };
    }
    // Focus last: it rewrites the URL, which must no longer list what was removed.
    var isFocus = action => action.op === 'focus';
    runAll(target.inverse.filter(action => !isFocus(action)).concat(target.inverse.filter(isFocus)));
    target.undone = true;
    notify('undone', target);
    return { ok: true, changeSet: target.id };
  };

  var history = function () {
    return changeSets.map(function (cs) {
      return { id: cs.id, source: cs.source, label: cs.label, at: cs.at, undone: cs.undone, actions: cs.actions.length };
    });
  };

  return { snapshot: snapshot, apply: apply, undo: undo, history: history, ops: SCENE_OPS.slice(), tabs: SCENE_TABS.slice() };
}

/**
 * Wire the bridge to the live Geppetto scene and expose it as window.vfbScene.
 * `main` is the VFBMain component.
 */
export function installSceneBridge (main) {
  var getInstance = function (path) {
    try {
      return Instances.getInstance(path);
    } catch (e) {
      return undefined;
    }
  };
  var bridge = createSceneBridge({
    listInstances: function () {
      var list = [];
      for (var i = 0; i < Instances.length; i++) {
        if (Instances[i] && typeof Instances[i].getId === 'function') {
          list.push(Instances[i]);
        }
      }
      return list;
    },
    getInstance: getInstance,
    sceneController: GEPPETTO.SceneController,
    addIds: function (ids) {
      main.addVfbId(ids);
    },
    setFocus: function (id) {
      var meta = getInstance(id + '.' + id + '_meta');
      if (meta !== undefined && meta !== null) {
        window.setTermInfo(meta, id);
      } else {
        // Not loaded yet: loading it makes it the focus term.
        main.addVfbId([id]);
      }
    },
    showTab: function (name) {
      main.setActiveTab(name);
    },
    templateId: function () {
      return window.templateID;
    },
    pendingIds: function () {
      return typeof window.vfbPendingIds === 'function' ? window.vfbPendingIds() : [];
    },
    focusId: function () {
      try {
        return new URLSearchParams(window.location.search).get('id') || undefined;
      } catch (e) {
        return undefined;
      }
    },
    refreshStack: function () {
      if (window.StackViewer1 !== undefined && window.StackViewer1 !== null && typeof window.StackViewer1.updateStackWidget === 'function') {
        window.StackViewer1.updateStackWidget();
      }
    },
    emit: function (detail) {
      try {
        window.dispatchEvent(new CustomEvent('vfbscene:changed', { detail: detail }));
      } catch (e) {
        // A listener must never break a scene change.
      }
    }
  });
  window.vfbScene = bridge;
  return bridge;
}
