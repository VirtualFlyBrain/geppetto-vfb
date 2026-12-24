import { pickExactTerm, pickNamedTerm, contentWords, regionTerms } from './sceneIntent';

/*
 * The two VFB lookups the chat and the search box make themselves: the site's
 * term search (Solr) and get_term_info. Neither involves the chat service, so
 * what is built on them answers in a second or so.
 */

const TERM_INFO = 'https://v3-cached.virtualflybrain.org/get_term_info?id=';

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

export function searchUrl (base, text, all) {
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
    'rows': '60',
    'wt': 'json'
  };
  var query = Object.keys(settings).map(key => key + '=' + encodeURIComponent(settings[key]));
  ['(short_form:VFB_* OR short_form:FBbt_* OR short_form:VFBexp*) AND NOT short_form:VFBc_*', 'NOT facets_annotation:Deprecated'].forEach(function (filter) {
    query.push('fq=' + encodeURIComponent(filter));
  });
  return base + '?' + query.join('&');
}

var search = function (text, all) {
  return getJson(searchUrl(solrUrl, text, all)).then(data => (data.response && data.response.docs) || []);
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

// Regions of the open template are known without a search.
var regionsOf = function (template) {
  return template ? termInfo(template).then(regionTerms).catch(() => []) : Promise.resolve([]);
};

/** The term with exactly this name, or this id: { short_form, label } or undefined. */
export function findExactTerm (name, template) {
  if (/^(?:VFB|FBbt)[a-z]*_[a-z0-9]+$/i.test(name)) {
    return termInfo(name).then(info => info && info.Id ? { short_form: info.Id, label: info.Name || info.Id } : undefined);
  }
  var tryName = attempt => search(attempt, true).then(docs => pickExactTerm(docs, name) || pickExactTerm(docs, attempt));
  return regionsOf(template).then(regions => pickExactTerm(regions, name) || tryName(name)).then(function (found) {
    return found === undefined && /s$/i.test(name) ? tryName(name.replace(/s$/i, '')) : found;
  });
}

/** The VFB term a question names, or undefined. */
export function findNamedTerm (question, template) {
  var words = contentWords(question);
  if (words.length === 0) {
    return Promise.resolve(undefined);
  }
  return Promise.all([regionsOf(template), search(words.join(' '), false)]).then(found => pickNamedTerm(found[0].concat(found[1]), question));
}
