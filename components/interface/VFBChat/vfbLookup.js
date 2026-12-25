import { pickExactTerm, pickNamedTerm, pickMisspelt, plainText, contentWords, regionTerms } from './sceneIntent';

/*
 * The two VFB lookups the chat and the search box make themselves: the site's
 * term search (Solr) and get_term_info. Neither involves the chat service, so
 * what is built on them answers in a second or so.
 */

const TERM_INFO = 'https://v3-cached.virtualflybrain.org/get_term_info?id=';
const RUN_QUERY = 'https://v3-cached.virtualflybrain.org/run_query';

var solrUrl = 'https://solr.virtualflybrain.org/solr/ontology/select';
var infoCache = {};

/** Use the search server the build was configured with. */
export function configureLookup (url) {
  if (typeof url === 'string' && url !== '') {
    solrUrl = url;
  }
}

var getJson = function (url) {
  return fetch(url).then(function (response) {
    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }
    return response.json();
  });
};

export function searchUrl (base, text, all, typesOnly) {
  // Escape what the query parser reads as syntax.
  var words = String(text || '').replace(/([+\-!(){}[\]^"~*?:\\/&|])/g, ' ').replace(/\s+/g, ' ').trim();
  var settings = {
    'q': words,
    'q.op': 'OR',
    'defType': 'edismax',
    'mm': all ? '100%' : '1',
    'qf': 'label^110 synonym^100 label_autosuggest synonym_autosuggest shortform_autosuggest',
    'pf': 'label^250 synonym^120',
    'bq': 'label:"' + words + '"^3000 synonym:"' + words + '"^1500 facets_annotation:Class^200',
    'fl': 'short_form,label,synonym,facets_annotation',
    'rows': '100',
    'wt': 'json'
  };
  var query = Object.keys(settings).map(key => key + '=' + encodeURIComponent(settings[key]));
  [typesOnly ? 'short_form:FBbt_*' : '(short_form:VFB_* OR short_form:FBbt_* OR short_form:VFBexp*) AND NOT short_form:VFBc_*', 'NOT facets_annotation:Deprecated'].forEach(function (filter) {
    query.push('fq=' + encodeURIComponent(filter));
  });
  return base + '?' + query.join('&');
}

// Types only, each word up to two letters out.
var fuzzySearch = function (text) {
  var words = plainText(text).replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(word => /^[a-z]{5,}$/i.test(word)).slice(0, 8);
  if (words.length === 0) {
    return Promise.resolve([]);
  }
  var query = words.map(word => word.toLowerCase() + '~' + (word.length < 8 ? 1 : 2)).join(' OR ');
  return getJson(solrUrl + '?' + [['q', query], ['defType', 'edismax'], ['qf', 'label^3 synonym'], ['fq', 'short_form:FBbt_*'], ['fq', 'NOT facets_annotation:Deprecated'], ['fl', 'short_form,label,synonym'], ['rows', '100'], ['wt', 'json']]
    .map(pair => pair[0] + '=' + encodeURIComponent(pair[1])).join('&')).then(data => (data.response && data.response.docs) || []);
};

var search = function (text, all) {
  // Types get a search of their own: hundreds of single neurons are called "LC4".
  return Promise.all([true, false].map(typesOnly => getJson(searchUrl(solrUrl, text, all, typesOnly)).then(data => (data.response && data.response.docs) || []))).then(found => found[0].concat(found[1]));
};

/** get_term_info, once per term per page. */
export function termInfo (id) {
  if (infoCache[id] === undefined) {
    infoCache[id] = getJson(TERM_INFO + encodeURIComponent(id)).catch(function (error) {
      delete infoCache[id];
      throw error;
    });
  }
  return infoCache[id];
}

/**
 * Images of a type that has no example of its own on this template, such as
 * Kenyon cell: from the list of all its images, which takes in its subtypes'.
 */
export function listedImages (id, template) {
  return getJson(RUN_QUERY + '?id=' + encodeURIComponent(id) + '&query_type=ListAllAvailableImages&limit=100').then(function (data) {
    return ((data && data.rows) || []).filter(row => String(row.template || '').indexOf('(' + template + ')') > -1).map(function (row) {
      var name = /^\[(.*)\]\([^)]*\)$/.exec(row.label || '');
      var picture = /\((https?:[^\s)]+)/.exec(row.thumbnail || '');
      return { id: row.id, label: name ? name[1] : row.id, thumbnail: picture ? picture[1].replace(/^http:/, 'https:') : undefined };
    });
  }).catch(() => []);
}

// Regions of the open template are known without a search.
var regionsOf = function (template) {
  return template ? termInfo(template).then(regionTerms).catch(() => []) : Promise.resolve([]);
};

/** The term with exactly this name, or this id: { short_form, label } or undefined. */
export function findExactTerm (name, template) {
  if (/^(?:VFB|FBbt)[a-z]*[_:][a-z0-9]+$/i.test(name)) {
    return termInfo(name.replace(':', '_')).then(info => info && info.Id ? { short_form: info.Id, label: info.Name || info.Id } : undefined);
  }
  var tryName = attempt => search(plainText(attempt), true).then(docs => pickExactTerm(docs, name) || pickExactTerm(docs, attempt));
  return regionsOf(template).then(regions => pickExactTerm(regions, name) || tryName(name)).then(function (found) {
    return found === undefined && /s$/i.test(name) ? tryName(name.replace(/ies$/i, 'y').replace(/s$/i, '')) : found;
  }).then(function (found) {
    // "EPG neurons" is the type EPG, but "medulla neurons" is not the medulla.
    var bare = name.replace(/\s+(?:neurons?|cells?)$/i, '');
    return found !== undefined || bare === name ? found : tryName(bare).then(term => term && (term.facets_annotation || []).indexOf('Neuron') > -1 ? term : undefined);
  });
}

/** The VFB term a question names, or undefined. */
export function findNamedTerm (question, template) {
  var words = contentWords(question);
  if (words.length === 0) {
    return Promise.resolve(undefined);
  }
  var id = /\b(?:VFB|FBbt)_[A-Za-z0-9]{6,}\b/.exec(question);
  if (id !== null) {
    return findExactTerm(id[0], template);
  }
  // A connectome's own number for a neuron.
  var number = /\b\d{6,}\b/.exec(question);
  var numbered = number === null ? [] : getJson(solrUrl + '?q=' + number[0] + '*&defType=edismax&qf=label%20label_autosuggest%20synonym_autosuggest&fq=short_form:VFB_*&fl=short_form,label,synonym&rows=5&wt=json').then(data => data.response.docs).catch(() => []);
  // VFB's names are singular, and its index does not know plurals.
  var forms = words.map(plainText).reduce((all, word) => all.concat(/[^s]s$/i.test(word) && word.length > 3 ? [word, word.replace(/ies$/i, 'y').replace(/s$/i, '')] : [word]), []);
  var phrase = words.map(word => plainText(word).replace(/([^s])s$/i, '$1')).join(' ');
  return Promise.all([regionsOf(template), search(forms.join(' '), false), words.length > 1 && words.length < 7 ? search(phrase, true).catch(() => []) : [], numbered])
    .then(found => pickNamedTerm(found[0].concat(found[1], found[2], found[3]), question));
}

/** The term a misspelt name was meant to be, or undefined. */
export function findMisspelt (text) {
  return fuzzySearch(text).then(docs => pickMisspelt(docs, text));
}
