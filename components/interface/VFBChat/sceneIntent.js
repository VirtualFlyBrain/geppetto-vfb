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

var POLITE = "^(?:(?:please|can you|could you|can i|now|just|then|also|ok)\\s+)*";
var SHOW = new RegExp(POLITE + "(?:show|display|add|load|open|visuali[sz]e)(?:\\s+me)?\\s+(.+)$", "i");
var HIDE = new RegExp(POLITE + "hide\\s+(.+)$", "i");
var REMOVE = new RegExp(POLITE + "(?:remove|delete|unload)\\s+(.+)$", "i");
var UNDO = new RegExp(POLITE + "undo(?:\\s+(?:that|this|it|the last change))?$", "i");
var ZOOM = new RegExp(POLITE + "(?:zoom|cent(?:er|re))(?:\\s+in)?(?:\\s+(?:on|to|into))?\\s+(.+)$", "i");
var SELECT = new RegExp(POLITE + "(?:select|highlight)\\s+(.+)$", "i");
var ONLY = new RegExp(POLITE + "(?:(?:only\\s+show|show\\s+only|show\\s+just)(?:\\s+me)?|isolate)\\s+(.+)$", "i");
var CLEAR = new RegExp(POLITE + "(?:clear|empty|reset)\\s+(?:the|my|this)?\\s*(?:scene|viewer|view|canvas)$", "i");
var COLOURS = { red: '#e6194b', green: '#3cb44b', blue: '#4363d8', yellow: '#ffe119', orange: '#f58231', purple: '#911eb4', cyan: '#42d4f4', magenta: '#f032e6', pink: '#fabed4', white: '#ffffff', grey: '#a9a9a9', gray: '#a9a9a9', brown: '#9a6324' };
var COLOUR = new RegExp(POLITE + "(?:colou?r|make|paint|turn)\\s+(.+?)\\s+(?:in\\s+)?(" + Object.keys(COLOURS).join('|') + "|#[0-9a-f]{6})$", "i");
var TABS = { 'term info': 'termInfo', '3d viewer': 'canvas', 'slice viewer': 'sliceViewer', 'stack viewer': 'sliceViewer', 'template roi browser': 'treeBrowser', 'roi browser': 'treeBrowser', 'term context': 'vfbGraph', 'layers': 'vfbListViewer', 'circuit browser': 'vfbCircuitBrowser' };
var TAB = new RegExp(POLITE + "(?:open|show|go to|switch to)(?:\\s+me)?\\s+(?:the\\s+)?(" + Object.keys(TABS).join('|') + ")(?:\\s+(?:tab|panel))?$", "i");
var ENDING = /[\s,]+(?:please|thanks|thank you|for me|too|as well|again)$/i;
var LOOKS_LIKE = /^(?:what|how)\s+(.+?)\s+looks?(?:\s+like)?(?:\s+in\s+3d)?$/i;
var PLACE = /\s+(?:in|on|to|into|onto|from|of)\s+(?:the|my|this)\s+(?:scene|viewer|view|canvas|3d\s*view(?:er)?|3d)$/i;

var IMAGE_OF = /^(?:(?:the|a|an|some)\s+)?(?:3d\s+)?(?:images?|pictures?|models?|mesh(?:es)?)\s+of\s+/i;
var WHERE_IS = /^where\s+(.+?)\s+(?:is|are)(?:\s+(?:located|found))?$/i;

export function subjectOf (text) {
  return String(text || '').trim().replace(/[.!?]+$/, '').replace(PLACE, '').replace(LOOKS_LIKE, '$1').replace(IMAGE_OF, '').replace(WHERE_IS, '$1').replace(/^(?:the|a|an|my)\s+/i, '').trim();
}

/**
 * { op, subject } or undefined. op is show, hide, remove, zoom, select, only,
 * clear, undo, colour (with colour) or tab (with tab).
 */
export function parseSceneCommand (text) {
  var line = String(text || '').trim().replace(/[.!?]+$/, '').replace(ENDING, '');
  if (line === '' || line.length > 120) {
    return undefined;
  }
  if (UNDO.test(line)) {
    return { op: 'undo', subject: '' };
  }
  if (CLEAR.test(line)) {
    return { op: 'clear', subject: 'everything' };
  }
  var special = line.match(TAB);
  if (special !== null) {
    return { op: 'tab', subject: special[1], tab: TABS[special[1].toLowerCase()] };
  }
  special = line.match(COLOUR);
  if (special !== null && subjectOf(special[1]) !== '') {
    return { op: 'colour', subject: subjectOf(special[1]), colour: COLOURS[special[2].toLowerCase()] || special[2] };
  }
  var match;
  var op;
  if ((match = line.match(ONLY)) !== null) {
    op = 'only';
  } else if ((match = line.match(ZOOM)) !== null) {
    op = 'zoom';
  } else if ((match = line.match(SELECT)) !== null) {
    op = 'select';
  } else if ((match = line.match(SHOW)) !== null) {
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

/**
 * Several commands in one line: "hide the medulla and show the lobula". Undefined
 * unless every part is one, so a name with "and" in it is left whole.
 */
export function parseSceneCommands (text) {
  var parts = String(text || '').trim().split(/\s*(?:,|;|\band\b|\bthen\b)[\s,]*(?:(?:and|then)\s+)?(?=(?:show|display|add|load|open|hide|remove|delete|unload|zoom|cent(?:er|re)|select|highlight|isolate|colou?r|make|paint|undo)\b)/i);
  var commands = parts.map(parseSceneCommand);
  return parts.length > 1 && commands.every(command => command !== undefined) ? commands : undefined;
}

/** "show me DA1 lPN and tell me its neurotransmitter": the command in front of a question. */
export function commandBeforeQuestion (text) {
  var match = String(text || '').trim().match(/^(.+?)\s*(?:,|;|\band\b|\bthen\b)\s*(?:and\s+)?(?:tell|what|which|how|where|why|explain|describe|list|give)\b/i);
  var command = match === null ? undefined : parseSceneCommand(match[1]);
  return command !== undefined && command.op === 'show' ? command : undefined;
}

/** The things in "the medulla and the lobula", or just the one. */
export function subjectsOf (subject) {
  return String(subject || '').split(/\s*(?:,|&|\+|\band\b)\s*/i).map(subjectOf).filter(part => part !== '').slice(0, 8);
}

/** "it", "them": whatever was shown or talked about last. */
export function isPronoun (subject) {
  return /^(?:it|that|this|them|these|those|one)$/i.test(String(subject || '').trim());
}

var KNOWN_ABOUT = /^what (?:can|do|does|information (?:does|do))\s+(?:vfb|you|we|i)\s+(?:(?:tell me|know|have|say|hold)\s+)+(?:about|on|for)\s+(.+)$/i;
var ABOUT = /^(?:(?:please|can you|could you)\s+)*(?:what(?:'s|\s+is|\s+are|\s+does|\s+do)|where(?:'s|\s+is|\s+are)|tell me (?:more )?about|describe|explain)\s+(.+?)(?:\s+(?:look like|located|found|do))?$/i;

/**
 * What a question is about when it is about one thing: "medulla" for "what is
 * the medulla?" and "where is the medulla?". Only a candidate: the caller looks
 * it up, and "inputs of the medulla" is the name of nothing.
 */
export function aboutSubject (text) {
  var line = String(text || '').trim().replace(/[.!?]+$/, '');
  var match = line.length > 120 ? null : line.match(KNOWN_ABOUT) || line.match(ABOUT);
  return match === null ? undefined : subjectOf(match[1]) || undefined;
}

var QUESTION_START = /^(?:what|which|who|where|when|why|how|does|do|did|is|are|can|could|list|compare|find|tell|describe|explain|show|give)\b/i;

/** Reads as a question or request, not as the name of a term. */
export function isQuestion (text) {
  var line = String(text || '').trim();
  return /[?\uFF1F]$/.test(line) || (QUESTION_START.test(line) && line.split(/\s+/).length >= 3) || parseSceneCommand(line) !== undefined || parseSceneCommands(line) !== undefined;
}

/** More than one word, so with no match in the search it is worth reading as a question. */
export function isMultiword (text) {
  return String(text || '').trim().split(/\s+/).length > 1;
}

var LINKING = /^(?:in|into|inside|within|to|from|with|without|between|near|through|via|of|on|at|by|for|and|or|that|which|are|is|has|have|upstream|downstream|inputs|outputs|partners|connects?|connected|connecting|projects|projecting|expressing|expressed|neurons|cells|lines|drivers|images|similar|connectivity)$/i;

/**
 * Words that ask rather than name: "neurons in medulla", "DA1 lPN partners".
 * Names use some of them too ("LC14 to medulla"), so the caller has to check
 * that no result has the whole phrase. A last word counts only if it cannot be
 * the start of something still being typed.
 */
export function hasLinkingWord (text) {
  var words = String(text || '').trim().replace(/[?!.,]+$/, '').split(/\s+/);
  return words.some((word, index) => LINKING.test(word) && !(index === 0 && /^(?:neurons|cells|lines|drivers|images)$/i.test(word)) && (index < words.length - 1 || index > 0 && /^(?:upstream|downstream|inputs|outputs|partners|neurons|cells|lines|drivers|images|connectivity)$/i.test(word)));
}

var FILLER = /^(?:a|an|the|of|to|in|on|at|by|for|from|with|and|or|me|my|i|you|it|its|this|that|these|those|what|which|who|where|when|why|how|does|do|did|is|are|was|were|can|could|have|has|there|any|all|list|compare|find|tell|describe|explain|show|give|about|vfb|please|drosophila|melanogaster|fly|flies|many|much|some|other|between|into|if|so|we|am|be|been|use|used|using)$/i;

/** The words of a question worth searching for. */
export function contentWords (text) {
  return String(text || '').replace(/[?!,;"]/g, ' ').split(/\s+/).filter(function (word) {
    return word !== '' && !FILLER.test(word);
  });
}

var GREEK = { '\u03b1': 'alpha', '\u03b2': 'beta', '\u03b3': 'gamma', '\u03b4': 'delta', '\u03b5': 'epsilon' };

/** Greek letters, primes, subscripts and British "fibre" as VFB's names have them. */
export function plainText (text) {
  return String(text || '').normalize('NFKC').replace(/[\u0370-\u03ff]/g, letter => GREEK[letter.toLowerCase()] || letter).replace(/[\u2032\u2019]/g, "'").replace(/[\u2010-\u2015]/g, '-').replace(/\b(f)ibre(s?)\b/gi, '$1iber$2');
}

var normal = function (text) {
  return ' ' + plainText(text).toLowerCase().replace(/[_\-/]+/g, ' ').replace(/[?!,;:"().]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
};

var variants = function (name) {
  var plain = normal(name).trim();
  if (plain === '') {
    return [];
  }
  return [plain, /s$/.test(plain) ? plain : /[^aeiou]y$/.test(plain) ? plain.replace(/y$/, 'ies') : plain + 's'];
};

var namesOf = function (doc) {
  // People say "DA1 glomerulus"; VFB says "antennal lobe glomerulus DA1".
  var glomerulus = /^antennal lobe glomerulus (\S+)$/.exec(doc.label || '');
  return [doc.label].concat(Array.isArray(doc.synonym) ? doc.synonym : [], glomerulus ? [glomerulus[1] + ' glomerulus', 'glomerulus ' + glomerulus[1]] : []).filter(function (name) {
    return typeof name === 'string' && name !== '';
  });
};

/** The whole phrase, as typed so far, is in this name. */
export function nameContains (name, text) {
  var phrase = normal(text).trim();
  // "Kenyon cells" is the name "Kenyon cell".
  return normal(name).indexOf(phrase) > -1 || normal(name).indexOf(phrase.replace(/s$/, '')) > -1;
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

// A type of thing (FBbt_) says more than one example of it that has the same name.
var isType = doc => /^FBbt_/.test(doc.short_form);

/** Region abbreviations as people type them, in capitals: ME, MB, FB. */
var hasAbbreviation = function (doc, text) {
  var short = [doc.abbreviation].concat((doc.facets_annotation || []).indexOf('Synaptic_neuropil') > -1 ? (doc.synonym || []).filter(name => /^[A-Z]{2,4}$/.test(name)) : []);
  return short.some(name => typeof name === 'string' && name.length > 1
    && new RegExp("(?:^|[^A-Za-z0-9'])" + name.replace(/[^A-Za-z0-9']/g, '') + "(?:$|[^A-Za-z0-9'])").test(text));
};

/** "adult central complex" is what "central complex" means in an adult brain. */
var shortNamesOf = doc => namesOf(doc).filter(name => /^adult /i.test(name)).map(name => name.replace(/^adult /i, ''));

/** The search hit whose label or synonym is exactly this name (or its plural). */
export function pickExactTerm (docs, name) {
  var wanted = normal(name).trim();
  var best;
  var bestScore = 0;
  // One or two letters with no number ("LNs") stand for too many things.
  var vague = /^[a-z]{1,2}s?$/.test(wanted);
  (docs || []).forEach(function (doc) {
    if (typeof doc.short_form !== 'string' || !ID.test(doc.short_form) || wanted === '') {
      return;
    }
    var score = 0;
    if (/^\S+$/.test(String(name).trim()) && hasAbbreviation(doc, String(name).trim())) {
      score = 9;
    } else if (vague) {
      return;
    } else if (variants(doc.label).indexOf(wanted) > -1) {
      score = isType(doc) ? 8 : 5;
    } else if (namesOf(doc).some(entry => variants(entry).indexOf(wanted) > -1)) {
      score = isType(doc) ? 6 : 4;
    } else if (shortNamesOf(doc).some(entry => variants(entry).indexOf(wanted) > -1)) {
      score = 3;
    }
    if (score > bestScore) {
      best = doc;
      bestScore = score;
    }
  });
  return best;
}

// Names of nearly everything: "neurons in the lobula" is about the lobula.
var GENERIC = /^(?:neurons?|cells?|images?|regions?|neuropils?|glia|brains?|nervous systems?|synapses?|adults?|larva|larvae|class|classes|organisms?|anatomical entity|glomerul(?:us|i)|bod(?:y|ies)|lobes?|tracts?|nerves?|layers?|legs?|wings?|eyes?|heads?)$/i;

/** The search hit with the longest name that appears whole in the question. */
export function pickNamedTerm (docs, question) {
  var text = normal(question);
  // "what is a neuron" is about neurons; in any longer question the word is only in passing.
  var onlyGeneric = contentWords(question).every(word => GENERIC.test(word));
  var best;
  var bestScore = 0;
  (docs || []).forEach(function (doc) {
    if (typeof doc.short_form !== 'string' || !ID.test(doc.short_form)) {
      return;
    }
    var consider = function (length, bonus) {
      // In an adult brain "antennal lobe" is the adult one, painted there.
      var score = length * 10 + bonus + (isType(doc) ? 4 : 0) + (doc.painted ? 4 : 0);
      if (score > bestScore) {
        best = doc;
        bestScore = score;
      }
    };
    if (hasAbbreviation(doc, String(question))) {
      consider(4, 3);
    }
    var check = function (name, bonus) {
      variants(name).forEach(function (form) {
        // Two letters ("me", "al") match ordinary words; a letter and a number ("T4") do not.
        if ((form.length > 2 || /^[a-z]\d$/.test(form)) && !FILLER.test(form) && (onlyGeneric || !GENERIC.test(form)) && text.indexOf(' ' + form + ' ') > -1) {
          // A name with a number in it is a particular thing: DNa02, not "descending neuron".
          consider(form.length + (/\d/.test(form) ? 12 : 0), bonus);
        }
      });
    };
    namesOf(doc).forEach((name, index) => check(name, index === 0 ? 5 : 3));
    shortNamesOf(doc).forEach(name => check(name, 0));
    // A connectome's own number for a neuron: "LC4 (FlyWire:720575940622108001)".
    var number = String(doc.label || '').match(/:(\d{6,})\)/);
    if (number !== null && text.indexOf(' ' + number[1] + ' ') > -1) {
      consider(40, 0);
    }
  });
  return best;
}

var distance = function (a, b) {
  var row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (var i = 1; i <= a.length; i++) {
    var last = row[0];
    row[0] = i;
    for (var j = 1; j <= b.length; j++) {
      var next = Math.min(row[j] + 1, row[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = row[j];
      row[j] = next;
    }
  }
  return row[b.length];
};

// Right as they are, however near they come to a name ("connectome", "connective").
var ORDINARY = /^(?:connectomes?|datasets?|data|skeletons?|traced?|closest|nearest|release|latest|definition|wrong|workshop|returned|report|similar\w*|morpholog\w*|connect\w*)$/;

// Word by word, so that "of neurons" is not taken for "eo neuron".
var misspelling = function (piece, form) {
  var typed = piece.split(' ');
  var meant = form.split(' ');
  var total = 0;
  for (var i = 0; i < typed.length; i++) {
    var off = typed[i] === meant[i] ? 0 : distance(typed[i], meant[i]);
    // Numbers name things ("Dm3", "Dm8"): never guess at those, nor at short words.
    if (off > 0 && (typed[i][0] !== meant[i][0] || meant[i].length < 5 || /\d/.test(typed[i] + meant[i]) || ORDINARY.test(typed[i]) || GENERIC.test(typed[i]) || off > (meant[i].length < 9 ? 1 : 2))) {
      return 0;
    }
    total += off;
  }
  return total;
};

/** The term whose name is a letter or two away from words of the text: "elipsoid body". */
export function pickMisspelt (docs, text) {
  var words = normal(text).trim().split(' ');
  var best;
  var bestScore = 0;
  if (contentWords(text).length > 6) {
    return undefined;
  }
  (docs || []).filter(doc => typeof doc.short_form === 'string' && isType(doc)).forEach(function (doc) {
    namesOf(doc).concat(shortNamesOf(doc)).forEach(function (name) {
      variants(name).forEach(function (form) {
        var size = form.split(' ').length;
        if (form.length < 6 || GENERIC.test(form)) {
          return;
        }
        for (var start = 0; start + size <= words.length; start++) {
          var piece = words.slice(start, start + size).join(' ');
          var off = misspelling(piece, form);
          var score = off > 0 ? form.length * 10 - off * 5 : 0;
          if (score > bestScore) {
            best = doc;
            bestScore = score;
          }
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
    painted: true,
    synonym: [domain.type_label.replace(/^(?:adult|larval|embryonic\/larval) /, '')],
    abbreviation: (/^(\S{2,6}) on /.exec(domain.label || '') || [])[1]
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
  var add = function (entry, painted) {
    if (entry && typeof entry.id === 'string' && ID.test(entry.id) && entry.id !== template && images.length < limit
      && !images.some(image => image.id === entry.id)) {
      images.push({ id: entry.id, label: entry.label || entry.id, thumbnail: entry.thumbnail_transparent || entry.thumbnail, painted: painted === true });
    }
  };
  var byTemplate = (info && (info.IsIndividual ? info.Images : info.Examples)) || {};
  if (info && !info.IsIndividual) {
    var domains = (templateInfo && templateInfo.Domains) || {};
    Object.keys(domains).forEach(function (key) {
      if (domains[key] && domains[key].type_id === info.Id) {
        add(domains[key], true);
      }
    });
  }
  (byTemplate[template] || []).forEach(entry => add(entry));
  return {
    // Several neurons often share a name: tell those apart by id.
    images: images.map(image => images.filter(other => other.label === image.label).length > 1
      ? Object.assign({}, image, { label: image.label + ' [' + image.id + ']' })
      : image),
    otherTemplates: Object.keys(byTemplate).filter(id => id !== template && (byTemplate[id] || []).length > 0)
  };
}

// What people call things, and the words in the labels of VFB's queries.
var WANTED = [
  [/\b(?:gal4|split|splits|lexa|drivers?|driver lines?|lines|stocks?|genetic tools?)\b/i, /transgene|splits specifically|stocks/i],
  [/\b(?:rna|scrna\w*|rnaseq|transcript\w*|genes?|marker)\b/i, /scrnaseq/i],
  [/\b(?:parts|subdivisions|components|regions|layers|structure)\b/i, /^(?:parts|components) of/i],
  [/\b(?:types|kinds|subtypes|subclasses|classes|subdivisions|hierarchy)\b/i, /^subclasses/i],
  [/\b(?:similar|nblast|morpholog\w*|resembl\w*)\b/i, /similar/i],
  [/\b(?:partners?|connect\w*|circuit|wiring)\b/i, /downstream|upstream|connect/i],
  [/\b(?:lineages?|clones?|hemilineages?)\b/i, /lineage/i],
  [/\b(?:tracts?|nerves?)\b/i, /tract|nerve/i],
  [/\bneurons?\b/i, /^neurons with some part/i],
  [/\b(?:images?|pictures?|look|looks|3d)\b/i, /^list all available images/i]
];

/** Queries VFB offers for a term, the ones closest to the question first. */
export function suggestedQueries (info, question, max) {
  var text = String(question || '');
  var words = contentWords(text).map(word => word.toLowerCase().replace(/s$/, '')).filter(word => /^[a-z]{4,}$/.test(word));
  return ((info && info.Queries) || []).filter(query => query && query.query && query.label && query.count !== 0).map(function (query, index) {
    var label = query.label.toLowerCase();
    // Whole short words only: "line" is not "lineage".
    var score = words.filter(word => word.length > 6 ? label.indexOf(word.slice(0, 7)) > -1 : new RegExp('\\b' + word + '(?:s|es)?\\b').test(label)).length;
    WANTED.forEach(function (pair) {
      score += pair[0].test(text) && pair[1].test(query.label) ? 2 : 0;
    });
    // Cells that receive a region's output have their postsynaptic side in it.
    if (/downstream|connects? to|output/i.test(text) && /downstream|postsynaptic/i.test(label)) {
      score += 3;
    }
    if (/upstream|input/i.test(text) && /upstream|presynaptic/i.test(label)) {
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
    var label = (labels || {})[item.id];
    return [item.name, label, String(label || '').replace(/^adult /i, '')].some(name => variants(name).indexOf(wanted) > -1) || item.id.toLowerCase() === String(subject).trim().toLowerCase();
  });
}
