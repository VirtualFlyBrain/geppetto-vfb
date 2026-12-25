/*
 * The parts of the chat tab that are not React: where the chat service is, what
 * the viewer tells it about the scene, reading its event stream, and turning the
 * answer's markdown into something safe to render. Kept apart from the
 * component so they can be exercised without a browser.
 */

export const DEFAULT_CHAT_URL = 'https://chat.virtualflybrain.org';

/*
 * Ids sent with a question. The scene can hold hundreds of items; the service
 * only needs enough to resolve "this" and "my scene".
 */
export const MAX_SCENE_IDS = 50;

var ID_PATTERN = /^[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+$/;

/** Base URL of the chat service. window.vfbChatUrl overrides it for testing. */
export function chatBaseUrl (win) {
  var override = win && win.vfbChatUrl;
  if (typeof override === 'string' && /^https?:\/\//.test(override)) {
    return override.replace(/\/+$/, '');
  }
  return DEFAULT_CHAT_URL;
}

/**
 * The scene as the chat service takes it. `id` and `i` are the viewer's own URL
 * parameters (focus term; template first, then what is loaded), which is what
 * the service already understands. The rest is ids only: no labels, no text.
 */
export function sceneForChat (snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return {};
  }
  var loaded = (snapshot.loaded || []).filter(item => item.hasGeometry !== false).map(function (item) {
    return item.id;
  }).filter(function (id) {
    return typeof id === 'string' && ID_PATTERN.test(id);
  });
  var template = typeof snapshot.template === 'string' && ID_PATTERN.test(snapshot.template) ? snapshot.template : undefined;
  var others = loaded.filter(function (id) {
    return id !== template;
  }).slice(0, MAX_SCENE_IDS);
  var ordered = (template ? [template] : []).concat(others);
  var selected = (snapshot.selected || []).filter(function (id) {
    // The template is selected whenever nothing else is; that is not a choice.
    return ordered.indexOf(id) > -1 && id !== template;
  });
  return {
    v: 2,
    id: typeof snapshot.focus === 'string' && ID_PATTERN.test(snapshot.focus) ? snapshot.focus : '',
    i: ordered.join(','),
    template: template,
    selected: selected,
    loaded: ordered
  };
}

/**
 * Incremental parser for a text/event-stream body. Returns feed(text); each
 * complete "event:" + "data:" pair is passed to onEvent(name, parsedJson).
 * Data that is not JSON is skipped: one bad line must not end the answer.
 */
export function createSseParser (onEvent) {
  var buffer = '';
  var current = 'message';
  return function feed (text) {
    buffer += text;
    var lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(function (raw) {
      var line = raw.replace(/\r$/, '');
      if (line.indexOf('event: ') === 0) {
        current = line.slice(7).trim();
      } else if (line.indexOf('data: ') === 0) {
        var data;
        try {
          data = JSON.parse(line.slice(6));
        } catch (e) {
          return;
        }
        onEvent(current, data);
      } else if (line === '') {
        current = 'message';
      }
    });
  };
}

/** A VFB term id if this link points at a term (report page or viewer URL). */
export function vfbIdFromUrl (href) {
  if (typeof href !== 'string') {
    return undefined;
  }
  var report = href.match(/^https?:\/\/(?:[a-z0-9-]+\.)*virtualflybrain\.org\/reports\/([A-Za-z0-9_]+)\/?(?:[?#].*)?$/i);
  if (report && ID_PATTERN.test(report[1])) {
    return report[1];
  }
  var viewer = href.match(/^https?:\/\/(?:[a-z0-9-]+\.)*virtualflybrain\.org\/[^?#]*geppetto\?(?:[^#]*&)?id=([A-Za-z0-9_]+)/i);
  if (viewer && ID_PATTERN.test(viewer[1])) {
    return viewer[1];
  }
  return undefined;
}

/**
 * The question carried by a link back to the chat site (…/?query=<question>).
 * Answers suggest follow-up questions this way; in the tab they are asked in
 * place instead of opening the chat site.
 */
export function chatQueryFromUrl (href) {
  if (typeof href !== 'string') {
    return undefined;
  }
  var match = href.match(/^https?:\/\/chat\.virtualflybrain\.org\/?\?(?:[^#]*&)?query=([^&#]+)/i);
  if (!match) {
    return undefined;
  }
  try {
    var question = decodeURIComponent(match[1].replace(/\+/g, ' ')).trim();
    return question !== '' && question.length <= 500 ? question : undefined;
  } catch (e) {
    return undefined;
  }
}

/**
 * The VFB query behind a count link (…/geppetto?q=<id>,<query>), so it can run
 * in this viewer. Only a single query: a compound one (;) keeps its link.
 */
export function vfbQueryFromUrl (href) {
  if (typeof href !== 'string') {
    return undefined;
  }
  var match = href.match(/^https?:\/\/(?:[a-z0-9-]+\.)*virtualflybrain\.org\/[^?#]*geppetto\?(?:[^#]*&)?q=([A-Za-z0-9_]+)(?:,|%2C)([A-Za-z0-9_]+)(?:[&#]|$)/i);
  return match && ID_PATTERN.test(match[1]) ? { id: match[1], query: match[2] } : undefined;
}

/** Only http(s) links are rendered as links. */
export function safeHref (href) {
  return typeof href === 'string' && /^https?:\/\/[^\s]+$/i.test(href) ? href : undefined;
}

/**
 * Inline markdown to tokens: { type: 'text' | 'bold' | 'code' | 'link', text, href?, title?, children? }.
 * Deliberately small: links, **bold** and `code`. Anything else stays text, so
 * nothing in an answer can become markup.
 */
export function parseInline (text) {
  var tokens = [];
  var source = String(text === undefined || text === null ? '' : text);
  /*
   * A link may carry a title: [label](url "title"). The service writes one on
   * every term and count link, so without it the raw markdown was shown.
   */
  var pattern = /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"([^"\n]*)")?\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;
  var last = 0;
  var match;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index > last) {
      tokens.push({ type: 'text', text: source.slice(last, match.index) });
    }
    if (match[1] !== undefined) {
      var href = safeHref(match[2]);
      if (href) {
        tokens.push({ type: 'link', text: match[1], href: href, title: match[3] });
      } else {
        tokens.push({ type: 'text', text: match[1] });
      }
    } else if (match[4] !== undefined) {
      // Names are often a link inside bold: **[name](url "title")**.
      tokens.push({ type: 'bold', text: match[4], children: parseInline(match[4]) });
    } else {
      tokens.push({ type: 'code', text: match[5] });
    }
    last = pattern.lastIndex;
  }
  if (last < source.length) {
    tokens.push({ type: 'text', text: source.slice(last) });
  }
  return tokens;
}

var isTableLine = function (line) {
  return /^\s*\|.*\|\s*$/.test(line);
};

var isTableRule = function (line) {
  return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.indexOf('-') > -1;
};

var cellsOf = function (line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (cell) {
    return cell.trim();
  });
};

/**
 * Block markdown to blocks: { type: 'heading' | 'paragraph' | 'list' | 'table' }.
 * list has items[]; table has header[] and rows[][]; the others have text.
 */
export function parseBlocks (markdown) {
  var lines = String(markdown === undefined || markdown === null ? '' : markdown).replace(/\r/g, '').split('\n');
  var blocks = [];
  var paragraph = [];
  var flush = function () {
    if (paragraph.length > 0) {
      blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
      paragraph = [];
    }
  };
  var i = 0;
  while (i < lines.length) {
    var line = lines[i];
    if (line.trim() === '') {
      flush();
      i++;
    } else if (/^\s*#{1,6}\s+/.test(line)) {
      flush();
      blocks.push({ type: 'heading', text: line.replace(/^\s*#{1,6}\s+/, '') });
      i++;
    } else if (isTableLine(line) && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      flush();
      var table = { type: 'table', header: cellsOf(line), rows: [] };
      i += 2;
      while (i < lines.length && isTableLine(lines[i])) {
        table.rows.push(cellsOf(lines[i]));
        i++;
      }
      blocks.push(table);
    } else if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
      flush();
      var list = { type: 'list', items: [] };
      while (i < lines.length && /^\s*(?:[-*]|\d+\.)\s+/.test(lines[i])) {
        list.items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''));
        i++;
      }
      blocks.push(list);
    } else {
      paragraph.push(line.trim());
      i++;
    }
  }
  flush();
  return blocks;
}

/** The conversation as the service takes it: user and assistant turns only. */
export function transcriptOf (messages) {
  return (messages || []).filter(function (message) {
    return (message.role === 'user' || message.role === 'assistant') && !message.local && !message.streaming && typeof message.content === 'string' && message.content !== '';
  }).map(function (message) {
    var item = { role: message.role, content: message.sent || message.content };
    if (Array.isArray(message.followOns) && message.followOns.length > 0) {
      item.followOns = message.followOns;
    }
    return item;
  });
}

/** Table cell as text: thousands separated, at most two decimals. */
export function formatCell (value) {
  if (value === undefined || value === null || value === '') {
    return '–';
  }
  return typeof value === 'number' ? value.toLocaleString('en-GB', { maximumFractionDigits: 2 }) : String(value);
}

/** Rows ordered by one column; numbers before text, blanks last, ties stable. */
export function sortRows (rows, key, descending) {
  if (!key) {
    return rows;
  }
  var valueOf = row => key === 'name' ? row.name : (row.cells || {})[key];
  return rows.map((row, index) => ({ row: row, index: index, value: valueOf(row) })).sort(function (a, b) {
    var blankA = a.value === undefined || a.value === null || a.value === '';
    var blankB = b.value === undefined || b.value === null || b.value === '';
    if (blankA || blankB) {
      return blankA === blankB ? a.index - b.index : (blankA ? 1 : -1);
    }
    var order = typeof a.value === 'number' && typeof b.value === 'number'
      ? a.value - b.value
      : String(a.value).localeCompare(String(b.value), 'en', { numeric: true });
    return (descending ? -order : order) || a.index - b.index;
  }).map(entry => entry.row);
}

/**
 * What to call a term from an answer. Its name is what was looked up, which is
 * only an id when the question was about the selected item.
 */
export function termName (term) {
  return /^(?:VFB|FBbt)[a-z]*_[a-z0-9]+$/i.test(term.name || '') ? term.label || term.name : term.name || term.label;
}

/** Words of a label over at most maxLines lines, the last one cut with an ellipsis. */
export function wrapLabel (label, maxChars, maxLines) {
  var lines = [''];
  String(label || '').split(/\s+/).filter(Boolean).forEach(function (word) {
    var last = lines[lines.length - 1];
    if (last !== '' && (last + ' ' + word).length > maxChars) {
      lines.push(word);
    } else {
      lines[lines.length - 1] = last === '' ? word : last + ' ' + word;
    }
  });
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, maxChars - 1) + '…';
  }
  return lines;
}

/**
 * Column layout for a service graph: what only sends on the left, what only
 * receives on the right, the rest in the middle. Edges that name a missing
 * node are dropped. Returns { width, height, nodes, edges } in user units.
 */
export function layoutGraph (graph, options) {
  var settings = Object.assign({ width: 440, row: 46, box: 128, max: 24 }, options);
  var nodes = ((graph && graph.nodes) || []).filter(node => node && node.id !== undefined).slice(0, settings.max);
  var known = {};
  nodes.forEach(function (node) {
    known[String(node.id)] = { out: 0, in: 0 };
  });
  var edges = ((graph && graph.edges) || []).filter(edge => edge && known[String(edge.source)] && known[String(edge.target)] && edge.source !== edge.target);
  edges.forEach(function (edge) {
    known[String(edge.source)].out++;
    known[String(edge.target)].in++;
  });
  var columns = [[], [], []];
  nodes.forEach(function (node) {
    var degree = known[String(node.id)];
    columns[degree.out > 0 && degree.in === 0 ? 0 : (degree.in > 0 && degree.out === 0 ? 2 : 1)].push(node);
  });
  columns = columns.filter(column => column.length > 0);
  var tallest = Math.max.apply(null, columns.map(column => column.length).concat([1]));
  var height = tallest * settings.row;
  var placed = {};
  columns.forEach(function (column, c) {
    var x = columns.length === 1 ? settings.width / 2 : settings.box / 2 + c * (settings.width - settings.box) / (columns.length - 1);
    column.forEach(function (node, r) {
      placed[String(node.id)] = { id: String(node.id), label: node.label || String(node.id), x: x, y: (r + 0.5) * height / column.length };
    });
  });
  var heaviest = Math.max.apply(null, edges.map(edge => Number(edge.weight) || 0).concat([1]));
  return {
    width: settings.width,
    height: height,
    box: settings.box,
    nodes: Object.keys(placed).map(id => placed[id]),
    edges: edges.map(function (edge) {
      return { source: placed[String(edge.source)], target: placed[String(edge.target)], label: edge.label, weight: Number(edge.weight) || 0, width: 1 + 4 * (Number(edge.weight) || 0) / heaviest };
    })
  };
}
