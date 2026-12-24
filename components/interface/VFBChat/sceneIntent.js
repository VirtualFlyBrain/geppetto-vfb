/*
 * What a typed line means to the viewer, decided without a model: a command
 * ("show the medulla"), a question about the scene itself ("what is in my
 * scene"), or something for the chat service. Pure functions, no DOM and no
 * network, so tests/jest/vfb/batch1/chat-unit-tests.js covers them directly.
 *
 * The rule throughout: act only on an exact reading. "show the medulla" is a
 * command because "medulla" is the exact name of a VFB term; "show me neurons
 * that connect to it" is not, and goes to the chat service untouched.
 */

var ID = /^[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+$/;

var POLITE = "^(?:(?:please|can you|could you|now|just)\\s+)*";
var SHOW = new RegExp(POLITE + "(?:show|display|add|load|open|visuali[sz]e)(?:\\s+me)?\\s+(.+)$", "i");
var HIDE = new RegExp(POLITE + "hide\\s+(.+)$", "i");
var REMOVE = new RegExp(POLITE + "(?:remove|delete|unload)\\s+(.+)$", "i");
var UNDO = new RegExp(POLITE + "undo(?:\\s+(?:that|this|it|the last change))?$", "i");
var PLACE = /\s+(?:in|on|to|into|onto|from|of)\s+(?:the|my|this)\s+(?:scene|viewer|view|canvas|3d\s*view(?:er)?|3d)$/i;

var IMAGE_OF = /^(?:(?:the|a|an|some)\s+)?(?:3d\s+)?(?:images?|pictures?|models?|mesh(?:es)?)\s+of\s+/i;
var WHERE_IS = /^where\s+(.+?)\s+(?:is|are)(?:\s+(?:located|found))?$/i;

export function subjectOf (text) {
  return String(text || '').trim().replace(/[.!?]+$/, '').replace(PLACE, '').replace(IMAGE_OF, '').replace(WHERE_IS, '$1').replace(/^(?:the|a|an|my)\s+/i, '').trim();
}

/** { op: 'show' | 'hide' | 'remove' | 'undo', subject } or undefined. */
export function parseSceneCommand (text) {
  var line = String(text || '').trim().replace(/[.!?]+$/, '');
  if (line === '' || line.length > 120) {
    return undefined;
  }
  if (UNDO.test(line)) {
    return { op: 'undo', subject: '' };
  }
  var match;
  var op;
  if ((match = line.match(SHOW)) !== null) {
    op = 'show';
  } else if ((match = line.match(HIDE)) !== null) {
    op = 'hide';
  } else if ((match = line.match(REMOVE)) !== null) {
    op = 'remove';
  } else {
    return undefined;
  }
  var subject = subjectOf(match[1]);
  return subject === '' ? undefined : { op: op, subject: subject };
}

var ABOUT = /^(?:(?:please|can you|could you)\s+)*(?:what(?:'s|\s+is|\s+are|\s+does|\s+do)|where(?:'s|\s+is|\s+are)|tell me (?:more )?about|describe|explain)\s+(.+?)(?:\s+(?:look like|located|found|do))?$/i;

/**
 * What a question is about when it is about one thing: "medulla" for "what is
 * the medulla?" and "where is the medulla?". Only a candidate: the caller looks
 * it up, and "inputs of the medulla" is the name of nothing.
 */
export function aboutSubject (text) {
  var line = String(text || '').trim().replace(/[.!?]+$/, '');
  var match = line.length > 120 ? null : line.match(ABOUT);
  return match === null ? undefined : subjectOf(match[1]) || undefined;
}

var QUESTION_START = /^(?:what|which|who|where|when|why|how|does|do|did|is|are|can|could|list|compare|find|tell|describe|explain|show|give)\b/i;

/** Reads as a question or request, not as the name of a term. */
export function isQuestion (text) {
  var line = String(text || '').trim();
  return /\?$/.test(line) || (QUESTION_START.test(line) && line.split(/\s+/).length >= 3) || parseSceneCommand(line) !== undefined;
}

/** More than one word, so with no match in the search it is worth reading as a question. */
export function isMultiword (text) {
  return String(text || '').trim().split(/\s+/).length > 1;
}

var LINKING = /^(?:in|into|inside|within|to|from|with|without|between|near|through|via|of|on|at|by|for|and|or|that|which|are|is|has|have|upstream|downstream|inputs|outputs|partners|connects?|connected|connecting|projects|projecting|expressing|expressed)$/i;

/**
 * Words that ask rather than name: "neurons in medulla", "DA1 lPN partners".
 * Names use some of them too ("LC14 to medulla"), so the caller has to check
 * that no result has the whole phrase. A last word counts only if it cannot be
 * the start of something still being typed.
 */
export function hasLinkingWord (text) {
  var words = String(text || '').trim().replace(/[?!.,]+$/, '').split(/\s+/);
  return words.some((word, index) => LINKING.test(word) && (index < words.length - 1 || index > 0 && /^(?:upstream|downstream|inputs|outputs|partners)$/i.test(word)));
}

var FILLER = /^(?:a|an|the|of|to|in|on|at|by|for|from|with|and|or|me|my|i|you|it|its|this|that|these|those|what|which|who|where|when|why|how|does|do|did|is|are|was|were|can|could|have|has|there|any|all|list|compare|find|tell|describe|explain|show|give|about|vfb|please)$/i;

/** The words of a question worth searching for. */
export function contentWords (text) {
  return String(text || '').replace(/[?!,;"]/g, ' ').split(/\s+/).filter(function (word) {
    return word !== '' && !FILLER.test(word);
  });
}

var normal = function (text) {
  return ' ' + String(text || '').toLowerCase().replace(/[_\-/]+/g, ' ').replace(/[?!,;:"().]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
};

var variants = function (name) {
  var plain = normal(name).trim();
  if (plain === '') {
    return [];
  }
  return [plain, /s$/.test(plain) ? plain : plain + 's'];
};

var namesOf = function (doc) {
  return [doc.label].concat(Array.isArray(doc.synonym) ? doc.synonym : []).filter(function (name) {
    return typeof name === 'string' && name !== '';
  });
};

/** The whole phrase, as typed so far, is in this name. */
export function nameContains (name, text) {
  return normal(name).indexOf(normal(text).trimEnd()) > -1;
}

/**
 * A search for words that start with what was typed. The site's full search
 * looks inside words as well (*dulla*), which takes the server far longer.
 */
export function quickQuery (text) {
  // Escape what the query parser reads as syntax.
  return String(text || '').replace(/([+\-!(){}[\]^"~*?:\\/&|])/g, ' ').trim().split(/\s+/).filter(word => word !== '')
    .map(word => '(' + word + ' OR ' + word + '*)').join(' AND ');
}

/** Rows of a second list that are new go below the first, which stays as it is. */
export function mergeResults (first, second) {
  var key = row => row.short_form + ' ' + row.label;
  var seen = new Set(first.map(key));
  return first.concat(second.filter(row => !seen.has(key(row))));
}

/** The search hit whose label or synonym is exactly this name (or its plural). */
export function pickExactTerm (docs, name) {
  var wanted = normal(name).trim();
  var byLabel;
  var bySynonym;
  (docs || []).forEach(function (doc) {
    if (typeof doc.short_form !== 'string' || !ID.test(doc.short_form) || wanted === '') {
      return;
    }
    if (byLabel === undefined && variants(doc.label).indexOf(wanted) > -1) {
      byLabel = doc;
    }
    if (bySynonym === undefined && namesOf(doc).some(name => variants(name).indexOf(wanted) > -1)) {
      bySynonym = doc;
    }
  });
  return byLabel || bySynonym;
}

// Names of nearly everything: "neurons in the lobula" is about the lobula.
var GENERIC = /^(?:neurons?|cells?|images?|regions?|neuropils?|glia|brains?|nervous systems?|synapses?|adults?|larvae?|classe?s?)$/i;

/** The search hit with the longest name that appears whole in the question. */
export function pickNamedTerm (docs, question) {
  var text = normal(question);
  var best;
  var bestLength = 0;
  (docs || []).forEach(function (doc) {
    if (typeof doc.short_form !== 'string' || !ID.test(doc.short_form)) {
      return;
    }
    namesOf(doc).forEach(function (name) {
      // One and two letter synonyms ("ME", "AL") match ordinary words.
      variants(name).forEach(function (form) {
        var length = GENERIC.test(form) ? 1 : form.length;
        if (form.length > 2 && !FILLER.test(form) && text.indexOf(' ' + form + ' ') > -1 && length > bestLength) {
          best = doc;
          bestLength = length;
        }
      });
    });
  });
  return best;
}

/**
 * The painted regions of a template as search hits, with the name people use:
 * VFB says "adult lateral horn" and lists no plain "lateral horn", but in an
 * adult brain there is no doubt which one is meant.
 */
export function regionTerms (templateInfo) {
  var domains = (templateInfo && templateInfo.Domains) || {};
  return Object.keys(domains).map(key => domains[key]).filter(domain => domain && domain.type_id && domain.type_label && domain.id !== templateInfo.Id).map(domain => ({
    short_form: domain.type_id,
    label: domain.type_label,
    synonym: [domain.type_label.replace(/^(?:adult|larval|embryonic\/larval) /, '')]
  }));
}

/**
 * Images of a term that belong in the open template, best first.
 * info and templateInfo are get_term_info answers. For a class the template's
 * own painted region comes first, then the example images VFB lists for it.
 * Returns { images: [{ id, label, thumbnail }], otherTemplates: [id] }.
 */
export function imagesForTemplate (info, templateInfo, template, max) {
  var limit = max || 5;
  var images = [];
  var add = function (entry) {
    if (entry && typeof entry.id === 'string' && ID.test(entry.id) && entry.id !== template && images.length < limit
      && !images.some(image => image.id === entry.id)) {
      images.push({ id: entry.id, label: entry.label || entry.id, thumbnail: entry.thumbnail_transparent || entry.thumbnail });
    }
  };
  var byTemplate = (info && (info.IsIndividual ? info.Images : info.Examples)) || {};
  if (info && !info.IsIndividual) {
    var domains = (templateInfo && templateInfo.Domains) || {};
    Object.keys(domains).forEach(function (key) {
      if (domains[key] && domains[key].type_id === info.Id) {
        add(domains[key]);
      }
    });
  }
  (byTemplate[template] || []).forEach(add);
  return {
    // Several neurons often share a name: tell those apart by id.
    images: images.map(image => images.filter(other => other.label === image.label).length > 1
      ? Object.assign({}, image, { label: image.label + ' [' + image.id + ']' })
      : image),
    otherTemplates: Object.keys(byTemplate).filter(id => id !== template && (byTemplate[id] || []).length > 0)
  };
}

/** Queries VFB offers for a term, the ones closest to the question first. */
export function suggestedQueries (info, question, max) {
  var words = contentWords(question).map(word => word.toLowerCase().replace(/s$/, ''));
  return ((info && info.Queries) || []).filter(query => query && query.query && query.label && query.count !== 0).map(function (query, index) {
    var label = query.label.toLowerCase();
    var score = words.filter(word => word.length > 2 && label.indexOf(word.slice(0, 7)) > -1).length;
    // Cells that receive a region's output have their postsynaptic side in it.
    if (/downstream|connects? to|output/i.test(question) && /downstream|postsynaptic/i.test(label)) {
      score += 3;
    }
    if (/upstream|input/i.test(question) && /upstream|presynaptic/i.test(label)) {
      score += 3;
    }
    return { id: info.Id, query: query.query, label: query.label, count: query.count, score: score, index: index };
  }).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, max || 4);
}

var WHOLE_SCENE = /^(?:(?:please\s+)?(?:list|tell me|show me)\s+)?(?:what(?:'s| is| are| do i have| have i(?: got)?)|everything|all)\s*(?:currently |now |the items |the things )?(?:(?:in|on) (?:my|the|this) (?:scene|view|viewer|canvas)|loaded|open|on screen)[?.!\s]*$|^what am i looking at[?.!\s]*$|^(?:list|describe) (?:my|the|this) scene[?.!\s]*$/i;
var SELECTED_LIST = /^what(?:'s| is| are| have i| do i have)\s*(?:currently |the )?(?:selected|(?:my |the )?selection)[?.!\s]*$/i;

/** The whole question is "what is on screen". */
export function asksForScene (text) {
  return WHOLE_SCENE.test(String(text || '').trim());
}

/** The whole question is "what is selected". */
export function asksForSelection (text) {
  return SELECTED_LIST.test(String(text || '').trim());
}

/**
 * True when the wording refers to the viewer's selection ("the selected
 * neuron"), not to selecting in general ("how are cells selected?").
 */
export function mentionsSelection (question) {
  return /(?:^|[^a-z])(?:(?:the|my) (?:currently )?(?:selected|highlighted) [a-z]+|(?:my|the current) selection|i(?:'ve| have)? (?:just |currently )?(?:selected|highlighted|clicked(?: on)?))(?:[^a-z]|$)/i.test(String(question || ''));
}

/** Points at several items at once ("these neurons", "the selected neurons"). */
export function pointsAtSeveral (question) {
  return /(?:^|[^a-z])(?:these|those|the selected|the highlighted|the loaded|all (?:of )?(?:the|these|those)) (?:[a-z]+ )?(?:neurons|cells|terms|images|regions|neuropils|structures|patterns|lines|drivers|clones|tracts|items|things)(?:[^a-z]|$)/i.test(String(question || ''))
    || /(?:^|[^a-z])(?:neurons|cells|images|regions|items|things|everything) (?:that are )?(?:in|on) (?:my|the|this) (?:scene|view|viewer|canvas)(?:[^a-z]|$)/i.test(String(question || ''));
}

/** The images in a snapshot: not the template, and not terms opened only for their info. */
export function sceneItems (snapshot, onlySelected) {
  return ((snapshot && snapshot.loaded) || []).filter(function (item) {
    return !item.template && item.hasGeometry !== false && (!onlySelected || item.selected);
  });
}

/** Scene items whose name, or the term they were added for, is this subject. */
export function itemsNamed (snapshot, subject, labels) {
  var wanted = normal(subject).trim();
  if (wanted === 'everything' || wanted === 'all') {
    return sceneItems(snapshot);
  }
  if (/^(?:it|that|this|selected|selection|selected (?:neuron|item|image|region)s?)$/.test(wanted)) {
    return sceneItems(snapshot, true);
  }
  return sceneItems(snapshot).filter(function (item) {
    return variants(item.name).indexOf(wanted) > -1 || variants((labels || {})[item.id]).indexOf(wanted) > -1 || item.id.toLowerCase() === String(subject).trim().toLowerCase();
  });
}
