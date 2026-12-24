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
  var loaded = (snapshot.loaded || []).map(function (item) {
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
    return ordered.indexOf(id) > -1;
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

/** True when the wording refers to a selection ("the selected neuron"). */
export function mentionsSelection (question) {
  return /(?:^|[^a-z])(?:selected|my selection|the selection|highlighted)(?:[^a-z]|$)/i.test(String(question || ''));
}

/** Only http(s) links are rendered as links. */
export function safeHref (href) {
  return typeof href === 'string' && /^https?:\/\/[^\s]+$/i.test(href) ? href : undefined;
}

/**
 * Inline markdown to tokens: { type: 'text' | 'bold' | 'code' | 'link', text, href?, title? }.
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
      tokens.push({ type: 'bold', text: match[4] });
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
    return (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string' && message.content !== '';
  }).map(function (message) {
    var item = { role: message.role, content: message.content };
    if (Array.isArray(message.followOns) && message.followOns.length > 0) {
      item.followOns = message.followOns;
    }
    return item;
  });
}
