import React, { Component } from 'react';
import { createPortal } from 'react-dom';
import { getResultsSOLR } from '@geppettoengine/geppetto-ui/search/datasources/SOLRclient';
import { isQuestion, isMultiword, hasLinkingWord, nameContains, quickQuery, mergeResults, parseSceneCommand, parseSceneCommands, commandBeforeQuestion, suggestedQueries } from './sceneIntent';
import { findExactTerm, findNamedTerm, findMisspelt, termInfo } from './vfbLookup';
import { chatBaseUrl, formatCell } from './chatClient';
import { chatStore } from './chatStore';
import ChatMessage, { Progress } from './ChatMessage';
import STYLES from './chatStyles';

/*
 * What the search box adds when the text reads as a question: queries VFB can
 * run for the term it names, and an answer from the chat service. The normal
 * results stay below. Typing the name of a term changes nothing. Several words
 * that match no term are taken for a question too ("medulla inputs"), and so are
 * words like "in" when no name has the whole phrase ("neurons in medulla").
 *
 * geppetto-ui's Search has no slot for this, so the panel is drawn into its
 * container, which also keeps its click-outside handler from closing it. The
 * search calls getResults for every keystroke; that is how this hears the text.
 */
const PAUSE_MS = 300;
// Rows drawn at a time, and asked for by the quick search. Drawing 1,500 took a second.
const PAGE = 100;
const RESULTS_GAP = 14;
const COMMAND_LABELS = { show: 'Show it', hide: 'Hide it', remove: 'Remove it', undo: 'Undo', zoom: 'Zoom to it', select: 'Select it', only: 'Show only this', colour: 'Change the colour', clear: 'Clear the scene', tab: 'Open it' };

// Is the user filtering? Leaving out deprecated terms is the default.
function hasFilters (configuration) {
  var clauses = (configuration && configuration.query_settings && configuration.query_settings.fq) || [];
  return clauses.some(clause => /^(?:NOT )?facets_annotation:/.test(clause) && !/Deprecated/.test(clause));
}

export default class VFBSearchAssist extends Component {

  constructor (props) {
    super(props);
    this.store = chatStore();
    this.state = { text: '', term: undefined, queries: [], assumed: false, guessed: undefined, filtered: false, host: undefined, askedId: undefined, chat: this.store.getState() };
    this.request = 0;
    this.onScroll = this.onScroll.bind(this);
    this.panelRef = React.createRef();
    this.getResults = this.getResults.bind(this);
    this.onKeyDown = this.onKeyDown.bind(this);
    // A click may open or close the filter list.
    this.afterClick = () => setTimeout(() => this.makeRoom(), 0);
  }

  componentDidMount () {
    this.unsubscribe = this.store.subscribe(() => this.setState({ chat: this.store.getState() }));
    // Capture: the search box's own handlers must not see an Enter that asks.
    document.addEventListener('keydown', this.onKeyDown, true);
    document.addEventListener('click', this.afterClick);
    // Capture: scrolling does not bubble.
    document.addEventListener('scroll', this.onScroll, true);
  }

  componentDidUpdate () {
    var open = this.isOpen();
    if (open && !this.wasOpen) {
      setTimeout(() => this.closeFilters(), 0);
    }
    this.wasOpen = open;
    this.makeRoom();
  }

  /*
   * The filter list starts open and would cover the panel. geppetto-ui keeps
   * that state to itself, so close it with its own button, which also opens it
   * again. Filters already set stay set.
   */
  closeFilters () {
    var filters = document.getElementById('paperFilters');
    var button = filters && filters.parentNode.querySelector('svg');
    if (button) {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }
  }

  componentWillUnmount () {
    this.unsubscribe();
    clearTimeout(this.timer);
    document.removeEventListener('keydown', this.onKeyDown, true);
    document.removeEventListener('click', this.afterClick);
    document.removeEventListener('scroll', this.onScroll, true);
  }

  /* The normal results start below the panel, wherever it ends. */
  makeRoom () {
    var results = document.getElementById('paperResults');
    if (results !== null) {
      var panel = this.isOpen() ? this.panelRef.current : null;
      results.style.marginTop = panel ? panel.offsetHeight + RESULTS_GAP + 'px' : '';
      results.style.height = panel ? 'calc(80vh - ' + (panel.offsetHeight + 90) + 'px)' : '50%';
    }
    // Opened again by the user, the filter list floats over the right of the box.
    if (this.panelRef.current) {
      var filters = document.getElementById('paperFilters');
      var covered = filters === null ? 0 : this.panelRef.current.getBoundingClientRect().right - filters.getBoundingClientRect().left;
      this.panelRef.current.style.paddingRight = Math.max(14, covered + 10) + 'px';
    }
  }

  isOpen () {
    return this.state.host !== undefined && this.state.host.isConnected && (isQuestion(this.state.text) || this.state.assumed);
  }

  // A node of ours inside the search box, made again each time the box opens.
  hostNode () {
    if (this.state.host !== undefined && this.state.host.isConnected) {
      return this.state.host;
    }
    var input = document.getElementById('searchInput');
    var grid = input && input.closest('.MuiGrid-container');
    if (!grid || !grid.parentNode) {
      return undefined;
    }
    var host = document.createElement('div');
    host.style.cssText = 'position:absolute;top:62px;left:14%;width:70%;z-index:5;';
    grid.parentNode.appendChild(host);
    return host;
  }

  /*
   * The search box's data source. A question is searched for by the term it
   * names, because the whole sentence matches nothing; anything else goes
   * through untouched, unless it is several words and nothing matches them.
   */
  getResults (text, returnResults, sorter, queryNumber, configuration) {
    var request = ++this.request;
    var give = rows => {
      returnResults('OK', rows, text, queryNumber);
      setTimeout(() => this.makeRoom(), 0);
    };
    var search = (value, settled) => this.search(value, request, give, settled, sorter, configuration);
    this.showMore = undefined;
    clearTimeout(this.timer);
    var fresh = this.state.host === undefined || !this.state.host.isConnected;
    var question = isQuestion(text);
    // Several words keep the panel as it is until the search has answered, so it does not flicker.
    var several = !question && isMultiword(text);
    this.setState({ text: text, host: this.hostNode(), askedId: fresh ? undefined : this.state.askedId, assumed: several && !fresh && this.state.assumed, guessed: undefined, filtered: hasFilters(configuration) });
    if (!question && !several) {
      this.setState({ term: undefined, queries: [] });
    }
    if (text.trim() === '') {
      give([]);
      return;
    }
    // One search per pause in the typing, not one per letter: each takes a second or more.
    this.timer = setTimeout(() => {
      if (question) {
        this.lookUp(text, this.findTerm(text), () => request === this.request, search);
      } else if (several) {
        this.searchWords(text, request, search);
      } else {
        search(text, (rows, moreToCome) => {
          if (rows.length === 0 && !moreToCome && /^[a-z]{5,}$/i.test(text.trim())) {
            this.trySpelling(text, () => request === this.request, search);
          }
        });
      }
    }, PAUSE_MS);
  }

  /*
   * Two searches at once: a quick one for words that start with the text, which
   * is on screen in half the time, and the site's full one, whose further hits
   * go below. settled(rows, moreToCome, takeBack) is called after each answer.
   * A later search takes the list over; takeBack() puts this one's rows back.
   */
  search (value, request, give, settled, sorter, configuration) {
    var mine = this.listOwner = {};
    var rows = [];
    var shown = 0;
    var full = false;
    var show = count => {
      shown = count;
      give(rows.slice(0, count));
    };
    var receive = (found, last) => {
      if (request !== this.request || (full && !last)) {
        return;
      }
      full = last;
      var before = rows.length;
      rows = mergeResults(rows, found);
      // Leave the list alone if what is drawn of it stays the same.
      var changed = rows.length > before && before < PAGE || last && rows.length === 0;
      var draw = () => {
        show(Math.max(PAGE, shown));
        this.showMore = () => rows.length > shown && show(shown + PAGE);
      };
      if (mine === this.listOwner) {
        if (changed) {
          draw();
        }
        this.showMore = () => rows.length > shown && show(shown + PAGE);
      }
      if (settled) {
        settled(rows, !last, () => {
          this.listOwner = mine;
          draw();
        });
      }
    };
    var quick = quickQuery(value);
    if (quick !== '') {
      var settings = Object.assign({}, configuration.query_settings, { q: quick, rows: String(PAGE) });
      getResultsSOLR(value, (status, data) => status === 'OK' && receive(data, false), sorter, 0, Object.assign({}, configuration, { query_settings: settings }));
    }
    getResultsSOLR(value, (status, data) => receive(status === 'OK' ? data : [], true), sorter, 0, configuration);
  }

  /* The rest of the results, a page at a time. */
  onScroll (event) {
    var list = event.target;
    if (this.showMore && list && list.id === 'paperResults' && list.scrollTop + list.clientHeight > list.scrollHeight - 400) {
      this.showMore();
    }
  }

  /*
   * Several words: a name if the list then shows a good match, else a question.
   * The term is looked up meanwhile, in case it is a question.
   */
  searchWords (text, request, search) {
    var linking = hasLinkingWord(text);
    // A plain name needs no look-up: wait and see whether the quick search finds it.
    var finding = linking ? this.findTerm(text, true) : undefined;
    var outcome;
    search(text, (rows, moreToCome, takeBack) => {
      if (outcome === 'name') {
        return;
      }
      /*
       * Ask the list on screen, not only the data: the search box also drops
       * hits (deprecated, filtered out). With a linking word ("neurons in
       * medulla") a loose match is not enough.
       */
      var good = linking ? rows.some(row => nameContains(row.label, text)) : rows.length > 0 && document.getElementsByClassName('searchResult').length > 0;
      if (good) {
        if (outcome === 'question') {
          // The full search found the name after all. An answer being read stays.
          if (this.state.askedId !== undefined) {
            return;
          }
          takeBack();
        }
        outcome = 'name';
        this.setState({ assumed: false, term: undefined, queries: [] });
      } else if (outcome === undefined && !linking && moreToCome) {
        finding = finding || this.findTerm(text, true);
      } else if (outcome === undefined) {
        // The quick search finds a whole phrase, so with a linking word its answer will do.
        outcome = 'question';
        this.setState({ assumed: true });
        this.lookUp(text, finding || this.findTerm(text), () => request === this.request && outcome === 'question', search);
      }
    });
  }

  /* The term a question names, or undefined. withInfo fetches its Term Info ahead. */
  findTerm (text, withInfo) {
    var command = parseSceneCommand(text);
    var named = () => findNamedTerm(text, window.templateID);
    return (command && command.subject ? findExactTerm(command.subject, window.templateID).then(term => term || named()) : named()).catch(() => undefined).then(term => {
      if (term !== undefined && withInfo) {
        termInfo(term.short_form).catch(() => undefined);
      }
      return term;
    });
  }

  /* Show the results of the term a question names, and offer its queries. */
  lookUp (text, finding, wanted, search) {
    return finding.then(term => {
      if (!wanted()) {
        return undefined;
      }
      if (term === undefined) {
        search(text.replace(/[?!]/g, ''));
        this.setState({ term: undefined, queries: [] });
        return this.trySpelling(text, wanted, search);
      }
      search(term.label);
      this.setState({ term: term, queries: [] });
      return termInfo(term.short_form).then(info => {
        if (wanted()) {
          this.setState({ queries: suggestedQueries(info, text, 4) });
        }
      }).catch(() => undefined);
    });
  }

  /* Nothing found: "elipsoid body" was probably meant to be a name VFB has. */
  trySpelling (text, wanted, search) {
    return findMisspelt(text).catch(() => undefined).then(term => {
      if (term !== undefined && wanted()) {
        this.setState({ assumed: true, guessed: term.label });
        return this.lookUp(text, Promise.resolve(term), wanted, search);
      }
      return undefined;
    });
  }

  onKeyDown (event) {
    if (event.key === 'Enter' && event.target && event.target.id === 'searchInput' && this.isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.ask();
    }
  }

  ask () {
    if (this.state.chat.busy) {
      return;
    }
    this.store.say(this.state.text);
    var users = this.store.getState().messages.filter(message => message.role === 'user');
    this.setState({ askedId: users[users.length - 1].id });
  }

  run (query) {
    if (window.vfbRunQuery && window.vfbRunQuery(query.id, query.query) === true) {
      this.props.closeSearch();
    }
  }

  render () {
    if (!this.isOpen()) {
      return null;
    }
    var state = this.state;
    var chat = state.chat;
    var answers = state.askedId === undefined ? [] : chat.messages.filter(message => message.id > state.askedId);
    var asked = state.askedId !== undefined;
    var several = parseSceneCommands(state.text);
    var command = commandBeforeQuestion(state.text) ? undefined : several ? several[0] : parseSceneCommand(state.text);
    // The text of a "show" goes to the service if VFB has no term of that name.
    var mayAsk = !command || !several && command.op === 'show' && state.term === undefined;
    return createPortal(
      <div id="vfbSearchAssist" ref={this.panelRef} style={STYLES.assist}>
        {state.guessed !== undefined && !asked && <div style={STYLES.hint}>Nothing matches as typed. Showing <b>{state.guessed}</b>.</div>}
        {state.assumed && state.guessed === undefined && !asked && <div style={STYLES.hint}>Nothing matches these words as a name, so they are read as a question.{state.filtered ? ' Your filters may also be hiding matches.' : ''}</div>}
        {state.queries.length > 0 && (<div>
          <div style={Object.assign({}, STYLES.label, { marginTop: state.assumed && !asked ? 6 : 0 })}>Queries for {state.term.label}</div>
          <div style={STYLES.chips}>
            {state.queries.map(query => (<button key={query.query} type="button" style={STYLES.termChip} onClick={() => this.run(query)}>
              {query.label}{query.count > 0 ? ' (' + formatCell(query.count) + ')' : ''}
            </button>))}
          </div>
        </div>)}
        <div style={STYLES.buttons}>
          {!asked && <button type="button" style={STYLES.primary} disabled={chat.busy} onClick={() => this.ask()}>{several ? 'Do it' : command ? COMMAND_LABELS[command.op] : 'Answer with chat'}</button>}
          {!asked && <span style={STYLES.hint}>{chat.busy ? 'The chat is still answering your last question.' : 'or press Enter.'}{mayAsk && <span> Answers are written by an AI model; your question and the ids in this scene are sent to the VFB chat service.{' '}
            <a href={chatBaseUrl(window) + '/privacy'} target="_blank" rel="noopener noreferrer" style={STYLES.link}>Privacy</a></span>}</span>}
          {asked && <button type="button" style={STYLES.secondary} onClick={() => this.props.openChat()}>Continue in the Chat tab</button>}
          {asked && !chat.busy && <button type="button" style={STYLES.secondary} onClick={() => this.setState({ askedId: undefined })}>Ask again</button>}
        </div>
        {asked && answers.map(message => <ChatMessage key={message.id} message={message} busy={chat.busy} />)}
        {asked && chat.busy && <Progress steps={chat.steps} elapsed={chat.elapsed} />}
      </div>, state.host);
  }
}
